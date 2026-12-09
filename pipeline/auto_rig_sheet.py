#!/usr/bin/env python3
"""
AniRig Studio — Native Layer-Sheet Auto-Rigger (2x4 Nano Banana 3 Parts Sheet).

Takes a single 2K Live2D Parts Breakdown Sheet generated natively with all layers
already separated from the start (2 rows x 4 columns on chroma-key #00FF00):
  Row 0: [0] Reference Pose | [1] Back Hair | [2] Raised Arms | [3] Hips & Skirt
  Row 1: [4] Upper Torso    | [5] Head Open | [6] Front Hair  | [7] Head Happy/OpenMouth

Extracts every layer cleanly (with green despill), aligns and scales each layer
precisely to the unified 1200x1600 Live2D canvas using the Reference Pose,
extracts facial sub-parts (eyes, irises, closed eyes, open mouth, brows),
and outputs a ready-to-animate .anirig bundle (character.json + parts/*.png).
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter


def _blur_f32(arr: np.ndarray, sigma: float) -> np.ndarray:
    im = Image.fromarray(np.clip(arr * 255.0, 0, 255).astype(np.uint8), mode="L")
    return np.asarray(im.filter(ImageFilter.GaussianBlur(radius=sigma)), dtype=np.float32) / 255.0


def _dilate_bool(mask: np.ndarray, iters: int = 1) -> np.ndarray:
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    for _ in range(iters):
        im = im.filter(ImageFilter.MaxFilter(3))
    return np.asarray(im) > 127


def _erode_bool(mask: np.ndarray, iters: int = 1) -> np.ndarray:
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    for _ in range(iters):
        im = im.filter(ImageFilter.MinFilter(3))
    return np.asarray(im) > 127


def _label_components(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """Fast 4-connected component labeling in pure Python/NumPy (downsampled if large)."""
    h, w = mask.shape
    scale = 2 if (h * w > 500_000) else 1
    m = mask[::scale, ::scale] if scale > 1 else mask
    mh, mw = m.shape
    labels = np.zeros((mh, mw), dtype=np.int32)
    cur = 0
    for y in range(mh):
        row = m[y]
        if not row.any():
            continue
        for x in range(mw):
            if row[x] and labels[y, x] == 0:
                cur += 1
                stack = [(y, x)]
                labels[y, x] = cur
                while stack:
                    cy, cx = stack.pop()
                    if cy > 0 and m[cy - 1, cx] and labels[cy - 1, cx] == 0:
                        labels[cy - 1, cx] = cur
                        stack.append((cy - 1, cx))
                    if cy + 1 < mh and m[cy + 1, cx] and labels[cy + 1, cx] == 0:
                        labels[cy + 1, cx] = cur
                        stack.append((cy + 1, cx))
                    if cx > 0 and m[cy, cx - 1] and labels[cy, cx - 1] == 0:
                        labels[cy, cx - 1] = cur
                        stack.append((cy, cx - 1))
                    if cx + 1 < mw and m[cy, cx + 1] and labels[cy, cx + 1] == 0:
                        labels[cy, cx + 1] = cur
                        stack.append((cy, cx + 1))
    if scale > 1:
        up = np.repeat(np.repeat(labels, scale, axis=0), scale, axis=1)[:h, :w]
        return np.where(mask, up, 0), cur
    return labels, cur


def chroma_key_clean(rgba_or_rgb: Image.Image) -> np.ndarray:
    """Remove #00FF00 chroma-key background cleanly with edge despill."""
    arr = np.asarray(rgba_or_rgb.convert("RGB"), dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]

    # Green dominance metric
    rb_max = np.maximum(r, b)
    green_excess = g - rb_max

    # Soft alpha ramp for anti-aliased edges
    alpha = np.clip(1.0 - (green_excess - 26.0) / 54.0, 0.0, 1.0)
    # Hard kill pure/near-pure background green
    alpha[green_excess > 82.0] = 0.0

    # Remove tiny 1-2px isolated specks
    mask = alpha > 0.15
    mask = _dilate_bool(_erode_bool(mask, 1), 1)
    labeled, n = _label_components(mask)
    if n > 0:
        counts = np.bincount(labeled.ravel())
        keep = counts >= 120
        keep[0] = False
        alpha = np.where(keep[labeled], alpha, 0.0)

    # Despill green fringe on semi-transparent & border pixels
    g_despilled = np.minimum(g, rb_max + 8.0)
    edge_weight = np.clip((green_excess - 8.0) / 36.0, 0.0, 1.0)
    g_out = g * (1.0 - edge_weight) + g_despilled * edge_weight

    out = np.zeros((arr.shape[0], arr.shape[1], 4), dtype=np.uint8)
    out[:, :, 0] = np.clip(r, 0, 255).astype(np.uint8)
    out[:, :, 1] = np.clip(g_out, 0, 255).astype(np.uint8)
    out[:, :, 2] = np.clip(b, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return out


def tight_crop(rgba: np.ndarray, pad: int = 2) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    """Crop RGBA array tightly to alpha > 16."""
    ys, xs = np.where(rgba[:, :, 3] > 16)
    if len(xs) == 0:
        return rgba, (0, 0, rgba.shape[1], rgba.shape[0])
    h, w = rgba.shape[:2]
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(w, int(xs.max()) + 1 + pad)
    y1 = min(h, int(ys.max()) + 1 + pad)
    return rgba[y0:y1, x0:x1], (x0, y0, x1, y1)


def split_left_right_components(rgba: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Split an image containing two disconnected halves (e.g. left & right raised arms)."""
    mask = rgba[:, :, 3] > 20
    labeled, n = _label_components(mask)
    if n < 2:
        mid = rgba.shape[1] // 2
        left_side = rgba.copy()
        left_side[:, mid:, 3] = 0
        right_side = rgba.copy()
        right_side[:, :mid, 3] = 0
        return left_side, right_side

    # Sort components by area and take the two largest, then order by X centroid
    comps = []
    for idx in range(1, n + 1):
        m = labeled == idx
        area = int(m.sum())
        if area < 500:
            continue
        xs = np.where(m)[1]
        comps.append((area, float(xs.mean()), idx))
    comps.sort(reverse=True)
    top2 = comps[:2]
    top2.sort(key=lambda t: t[1])  # left-on-screen (character right) first

    comp_r_img = np.zeros_like(rgba)
    comp_l_img = np.zeros_like(rgba)
    # Assign every pixel to nearest of the two main components by X
    m_r = labeled == top2[0][2]
    m_l = labeled == top2[1][2]
    comp_r_img[m_r] = rgba[m_r]
    comp_l_img[m_l] = rgba[m_l]
    return comp_r_img, comp_l_img  # viewer-left = arm_right, viewer-right = arm_left


def place_part(
    canvas: np.ndarray,
    part_rgba: np.ndarray,
    target_cx: float,
    target_y: float,
    scale: float,
    anchor_y: str = "top",
) -> np.ndarray:
    """Resize part_rgba by scale and paste onto a blank canvas of shape canvas.shape."""
    H, W = canvas.shape[:2]
    im = Image.fromarray(part_rgba, mode="RGBA")
    nw = max(4, int(round(im.width * scale)))
    nh = max(4, int(round(im.height * scale)))
    im_rs = im.resize((nw, nh), Image.Resampling.LANCZOS)

    x0 = int(round(target_cx - nw / 2.0))
    if anchor_y == "top":
        y0 = int(round(target_y))
    elif anchor_y == "bottom":
        y0 = int(round(target_y - nh))
    else:
        y0 = int(round(target_y - nh / 2.0))

    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    layer.paste(im_rs, (x0, y0), im_rs)
    return np.array(layer, dtype=np.uint8)


def extract_head_subparts(head_open_c: np.ndarray, head_happy_c: np.ndarray) -> dict[str, np.ndarray]:
    """
    From aligned open-eye/closed-mouth head and happy-closed-eye/open-mouth head,
    extract clean blinking eyes, irises, sclera, brows, and open/closed mouths.
    """
    H, W = head_open_c.shape[:2]
    ys, xs = np.where(head_open_c[:, :, 3] > 30)
    hx0, hx1 = int(xs.min()), int(xs.max())
    hy0, hy1 = int(ys.min()), int(ys.max())
    hw, hh = hx1 - hx0, hy1 - hy0
    hcx = (hx0 + hx1) / 2.0

    # Diff between open and happy heads isolates eyes + mouth regions cleanly!
    rgb_o = head_open_c[:, :, :3].astype(np.float32)
    rgb_h = head_happy_c[:, :, :3].astype(np.float32)
    diff = np.linalg.norm(rgb_o - rgb_h, axis=2) * (head_open_c[:, :, 3] > 40)

    # Eye band: ~42% to 66% of head height
    ey_top = int(hy0 + hh * 0.42)
    ey_bot = int(hy0 + hh * 0.67)
    # Mouth band: ~67% to 88% of head height
    my_top = int(hy0 + hh * 0.67)
    my_bot = int(hy0 + hh * 0.89)
    # Brow band: ~36% to 49% of head height
    by_top = int(hy0 + hh * 0.35)
    by_bot = int(hy0 + hh * 0.49)

    # Estimate cheek/forehead skin color from middle of face
    skin_patch = rgb_o[int(hy0 + hh * 0.28):int(hy0 + hh * 0.37), int(hcx - hw * 0.14):int(hcx + hw * 0.14)]
    skin_rgb = np.median(skin_patch.reshape(-1, 3), axis=0) if skin_patch.size else np.array([245.0, 215.0, 198.0])

    def build_soft_mask(y0, y1, x0, x1, thr=18.0, dilate=5, blur=2.2):
        m = np.zeros((H, W), dtype=np.float32)
        sub = diff[y0:y1, x0:x1] > thr
        sub = _dilate_bool(sub, iterations=dilate) if False else _dilate_bool(sub, dilate)
        m[y0:y1, x0:x1] = sub.astype(np.float32)
        m = _blur_f32(m, blur)
        m = np.clip(m * 1.35, 0.0, 1.0)
        return m

    # Restrict eye masks strictly away from the nose bridge (gap of 0.09 * hw on each side)
    mid_x = int(round(hcx))
    nose_gap = int(hw * 0.09)
    el_mask = build_soft_mask(ey_top, ey_bot, int(hx0 + hw * 0.11), mid_x - nose_gap, thr=16.0, dilate=4, blur=1.8)
    er_mask = build_soft_mask(ey_top, ey_bot, mid_x + nose_gap, int(hx1 - hw * 0.11), thr=16.0, dilate=4, blur=1.8)
    mo_mask = build_soft_mask(my_top, my_bot, int(hcx - hw * 0.16), int(hcx + hw * 0.16), thr=18.0, dilate=3, blur=1.6)

    # Create face_base with clean skin under eyes & mouth? Better: keep head_open_c as face_base
    # and overlay eye_closed / mouth_open cleanly using soft masks (zero seam!), PLUS iris gaze patch!
    eye_left_closed = np.zeros((H, W, 4), dtype=np.uint8)
    eye_left_closed[:, :, :3] = head_happy_c[:, :, :3]
    eye_left_closed[:, :, 3] = np.clip(el_mask * head_happy_c[:, :, 3], 0, 255).astype(np.uint8)

    eye_right_closed = np.zeros((H, W, 4), dtype=np.uint8)
    eye_right_closed[:, :, :3] = head_happy_c[:, :, :3]
    eye_right_closed[:, :, 3] = np.clip(er_mask * head_happy_c[:, :, 3], 0, 255).astype(np.uint8)

    mouth_open = np.zeros((H, W, 4), dtype=np.uint8)
    mouth_open[:, :, :3] = head_happy_c[:, :, :3]
    mouth_open[:, :, 3] = np.clip(mo_mask * head_happy_c[:, :, 3], 0, 255).astype(np.uint8)

    mouth_closed = np.zeros((H, W, 4), dtype=np.uint8)
    mouth_closed[:, :, :3] = head_open_c[:, :, :3]
    mouth_closed[:, :, 3] = np.clip(mo_mask * head_open_c[:, :, 3], 0, 255).astype(np.uint8)

    # Extract iris + sclera from head_open_c inside eye masks for gaze tracking!
    def split_eye_iris_sclera(eye_m: np.ndarray):
        sclera = np.zeros((H, W, 4), dtype=np.uint8)
        iris = np.zeros((H, W, 4), dtype=np.uint8)
        em = eye_m > 0.25
        if not em.any():
            return sclera, iris, (hcx, (ey_top + ey_bot) / 2.0)
        # Inside eye mask, sclera is bright white-ish (high R,G,B and low saturation)
        r, g, b = rgb_o[:, :, 0], rgb_o[:, :, 1], rgb_o[:, :, 2]
        sat = (np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)) / (np.maximum(np.maximum(r, g), b) + 1.0)
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        # Iris is colored/dark (crimson red or dark pupil)
        skin_dist = np.linalg.norm(rgb_o - skin_rgb[None, None, :], axis=2)
        is_iris = em & (skin_dist > 45.0) & ((lum < 175.0) | (sat > 0.25))
        # Exclude upper lash line (top 22% of eye bbox)
        eys, exs = np.where(is_iris)
        if len(eys) > 20:
            ey0_i, ey1_i = int(eys.min()), int(eys.max())
            iris_mask = is_iris.copy()
            # Keep compact center of iris
            iris_mask = _dilate_bool(_erode_bool(iris_mask, 1), 1)
            iris_soft = _blur_f32(iris_mask.astype(np.float32), 1.0)
            iris[:, :, :3] = head_open_c[:, :, :3]
            iris[:, :, 3] = np.clip(iris_soft * 255.0, 0, 255).astype(np.uint8)

            # Sclera = eye white + filled behind iris
            scl_mask = em & ((lum > 185.0) & (sat < 0.22) | iris_mask)
            scl_mask = _erode_bool(_dilate_bool(scl_mask, 2), 2)
            scl_soft = _blur_f32(scl_mask.astype(np.float32), 1.0)
            sclera[:, :, :3] = np.array([250, 248, 250], dtype=np.uint8)
            sclera[:, :, 3] = np.clip(scl_soft * 255.0, 0, 255).astype(np.uint8)
            cx = float(exs.mean())
            cy = float(eys.mean())
            return sclera, iris, (cx, cy)
        return sclera, iris, (hcx, (ey_top + ey_bot) / 2.0)

    el_scl, el_iris, eyeL_pt = split_eye_iris_sclera(el_mask)
    er_scl, er_iris, eyeR_pt = split_eye_iris_sclera(er_mask)

    # Mouth center
    mys, mxs = np.where(mo_mask > 0.3)
    mouth_pt = (float(mxs.mean()), float(mys.mean())) if len(mxs) else (hcx, hy0 + hh * 0.77)

    # Eyebrows (dark strokes in brow band)
    def extract_brow(x0, x1):
        br = np.zeros((H, W, 4), dtype=np.uint8)
        sub = rgb_o[by_top:by_bot, x0:x1]
        lum = 0.299 * sub[:, :, 0] + 0.587 * sub[:, :, 1] + 0.114 * sub[:, :, 2]
        m = (lum < 140.0) & (head_open_c[by_top:by_bot, x0:x1, 3] > 200)
        m = _dilate_bool(m, 1)
        soft = _blur_f32(m.astype(np.float32), 0.8)
        br[by_top:by_bot, x0:x1, :3] = head_open_c[by_top:by_bot, x0:x1, :3]
        br[by_top:by_bot, x0:x1, 3] = np.clip(soft * 255.0, 0, 255).astype(np.uint8)
        bys, bxs = np.where(m)
        pt = (x0 + float(bxs.mean()), by_top + float(bys.mean())) if len(bxs) else ((x0 + x1) / 2.0, (by_top + by_bot) / 2.0)
        return br, pt

    brow_l, browL_pt = extract_brow(int(hx0 + hw * 0.14), mid_x - 4)
    brow_r, browR_pt = extract_brow(mid_x + 4, int(hx1 - hw * 0.14))

    return {
        "face_base": head_open_c,
        "eye_left_closed": eye_left_closed,
        "eye_right_closed": eye_right_closed,
        "eye_left_sclera": el_scl,
        "eye_left_iris": el_iris,
        "eye_right_sclera": er_scl,
        "eye_right_iris": er_iris,
        "brow_left": brow_l,
        "brow_right": brow_r,
        "mouth_closed": mouth_closed,
        "mouth_open": mouth_open,
        "mouth_surprised": mouth_open,
        "mouth_pout": mouth_closed,
        "_anchors": {
            "eyeL": eyeL_pt,
            "eyeR": eyeR_pt,
            "browL": browL_pt,
            "browR": browR_pt,
            "mouth": mouth_pt,
            "headBox": (hx0, hy0, hx1, hy1),
        },
    }


def save_layer_png(rgba: np.ndarray, out_path: Path, canvas_w: int, canvas_h: int) -> list[float]:
    """Crop tightly to non-transparent pixels, save PNG, and return normalized bbox [x0,y0,x1,y1]."""
    cropped, (x0, y0, x1, y1) = tight_crop(rgba, pad=4)
    Image.fromarray(cropped, mode="RGBA").save(out_path, optimize=True)
    return [x0 / canvas_w, y0 / canvas_h, x1 / canvas_w, y1 / canvas_h]


def build_from_sheet(sheet_path: Path, out_dir: Path, char_id: str, char_name: str):
    sheet = Image.open(sheet_path).convert("RGB")
    sw, sh = sheet.size
    cw, ch = sw // 4, sh // 2

    # Extract 8 cells (2 rows x 4 cols)
    cells = []
    for r in range(2):
        for c in range(4):
            crop = sheet.crop((c * cw, r * ch, (c + 1) * cw, (r + 1) * ch))
            rgba = chroma_key_clean(crop)
            tight, _ = tight_crop(rgba, pad=2)
            cells.append(tight)

    ref_pose, back_hair_raw, arms_raw, hips_raw = cells[0], cells[1], cells[2], cells[3]
    torso_raw, head_open_raw, front_hair_raw, head_happy_raw = cells[4], cells[5], cells[6], cells[7]

    # Split arms_raw into viewer-left (arm_right) and viewer-right (arm_left)
    arm_right_raw, arm_left_raw = split_left_right_components(arms_raw)
    arm_right_raw, _ = tight_crop(arm_right_raw, pad=2)
    arm_left_raw, _ = tight_crop(arm_left_raw, pad=2)

    # Unified high-res Live2D canvas (1200 x 1600)
    W, H = 1200, 1600
    blank = np.zeros((H, W, 4), dtype=np.uint8)
    cx = W * 0.50

    # --- Anatomical proportion layout matching Slot 1 (Zero Two Dance Reference) ---
    # Target full figure spans y = 130 .. 1540 (total height ~1410px)
    # 1. Hips & Skirt: waist at y=1040, bottom thighs at y=1545 (height ~505px)
    hips_scale = 505.0 / hips_raw.shape[0]
    hips_layer = place_part(blank, hips_raw, cx, 1545.0, hips_scale, anchor_y="bottom")
    # Measure actual waist Y from hips_layer
    hys, hxs = np.where(hips_layer[:, :, 3] > 30)
    waist_y = float(hys.min()) + (float(hys.max()) - float(hys.min())) * 0.16
    hips_w = float(hxs.max() - hxs.min())

    # 2. Upper Torso: trim the protruding upper-arm stubs on torso_raw so arms connect cleanly
    th_raw, tw_raw = torso_raw.shape[:2]
    torso_clean = torso_raw.copy()
    # Stubs sit in the top 34% and outside the central 64% width (outside the black suspender straps)
    yy, xx = np.mgrid[0:th_raw, 0:tw_raw]
    dist_x = np.abs(xx - tw_raw * 0.5) / (tw_raw * 0.5)
    # Smoothly mask off protruding upper-arm flaps outside x=0.66 in top 36% of torso
    stub_zone = (yy < th_raw * 0.38) & (dist_x > 0.64 + (yy / (th_raw * 0.38)) * 0.14)
    torso_clean[stub_zone, 3] = 0
    torso_clean, _ = tight_crop(torso_clean, pad=2)

    # Sits directly over waist with clean overlap (bottom at y=1154)
    torso_scale = (hips_w * 0.78) / torso_clean.shape[1]
    torso_layer = place_part(blank, torso_clean, cx, 1154.0, torso_scale, anchor_y="bottom")
    tys, txs = np.where(torso_layer[:, :, 3] > 30)
    torso_top_y = float(tys.min())
    torso_w = float(txs.max() - txs.min())

    # 3. Head (Open & Happy): chin/neck sits cleanly at top of torso neck!
    head_scale = 342.0 / head_open_raw.shape[0]
    head_bottom_y = torso_top_y + 124.0
    head_open_layer = place_part(blank, head_open_raw, cx, head_bottom_y, head_scale, anchor_y="bottom")
    head_happy_layer = place_part(blank, head_happy_raw, cx, head_bottom_y, head_scale, anchor_y="bottom")
    # Trim lower neck collar on head layers right under the chin so torso neck shows smoothly without a seam
    neck_cut_y = int(torso_top_y + 22)
    fade_h = 18
    for hl in (head_open_layer, head_happy_layer):
        hl[neck_cut_y + fade_h:, :, 3] = 0
        for dy in range(fade_h):
            w_f = 1.0 - dy / float(fade_h)
            hl[neck_cut_y + dy, :, 3] = (hl[neck_cut_y + dy, :, 3].astype(np.float32) * w_f).astype(np.uint8)

    # 4. Front Hair: same scale as head, aligned to crown of head!
    fh_scale = head_scale * 1.05
    head_ys = np.where(head_open_layer[:, :, 3] > 30)[0]
    head_top_y = float(head_ys.min())
    front_hair_layer = place_part(blank, front_hair_raw, cx - 2.0, head_top_y - 26.0, fh_scale, anchor_y="top")

    # 5. Back Hair: behind torso & hips, anchored near top of head, flowing down left side
    bh_scale = 980.0 / back_hair_raw.shape[0]
    back_hair_layer = place_part(blank, back_hair_raw, cx - 84.0, head_top_y - 16.0, bh_scale, anchor_y="top")

    # 6. Raised Arms (Left & Right): scale to match torso shoulders & frame head cleanly!
    arms_scale = (torso_w * 1.72) / arms_raw.shape[1]
    arms_top_y = head_top_y - 78.0
    arms_full = place_part(blank, arms_raw, cx, arms_top_y, arms_scale, anchor_y="top")
    arm_right_layer, arm_left_layer = split_left_right_components(arms_full)

    # Extract facial sub-parts
    face_parts = extract_head_subparts(head_open_layer, head_happy_layer)
    fa = face_parts.pop("_anchors")
    hx0, hy0, hx1, hy1 = fa["headBox"]

    # Shoulder & elbow anchors for raised arms
    def arm_anchors(arm_arr: np.ndarray):
        ays, axs = np.where(arm_arr[:, :, 3] > 30)
        if len(axs) == 0:
            return [0.5, 0.5], [0.5, 0.35]
        # Shoulder is the bottom-most end of the raised arm!
        bot_y = int(ays.max())
        bot_band = ays >= bot_y - 28
        sh_x = float(axs[bot_band].mean())
        sh_y = float(ays[bot_band].mean())
        # Elbow is the outer-most point vertically around mid-height
        el_y = float(ays.min() + (ays.max() - ays.min()) * 0.42)
        el_x = float(axs.min() if sh_x < cx else axs.max())
        return [sh_x / W, sh_y / H], [el_x / W, el_y / H]

    shR, elR = arm_anchors(arm_right_layer)
    shL, elL = arm_anchors(arm_left_layer)

    parts_dir = out_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)

    # Save all layers in exact draw order (back to front)
    layer_specs = [
        ("back_hair", "back_hair", "Back Hair", back_hair_layer, 28, 32, -2.3, [0.85, 0.35, 0.42, 0.45], False),
        ("arm_left", "arm_left", "Left Arm (Raised)", arm_left_layer, 18, 28, -1.7, [0.45, 0.92, 0.65, 0.48], False),
        ("arm_right", "arm_right", "Right Arm (Raised)", arm_right_layer, 18, 28, -1.6, [0.45, 0.92, 0.65, 0.48], False),
        ("hips_skirt", "hips_skirt", "Hips & Skirt", hips_layer, 26, 26, -1.25, [0.95, 0.55, 0.78, 0.48], False),
        ("body", "body", "Upper Torso", torso_layer, 26, 28, -0.95, [0.35, 0.85, 0.75, 0.48], False),
        ("face_base", "face_base", "Face Skin Base", face_parts["face_base"], 24, 24, 0.0, [0.98, 0.72, 0.32, 0.50], False),
        ("eye_left_sclera", "eye_left_sclera", "Left Eye", face_parts["eye_left_sclera"], 12, 10, 0.35, [0.45, 0.85, 1.0, 0.55], False),
        ("eye_left_iris", "eye_left_iris", "Left Iris", face_parts["eye_left_iris"], 12, 12, 0.45, [0.95, 0.35, 0.45, 0.55], True),
        ("eye_left_closed", "eye_left_closed", "Left Eye Closed", face_parts["eye_left_closed"], 12, 10, 0.55, [0.8, 0.8, 1.0, 0.5], True),
        ("eye_right_sclera", "eye_right_sclera", "Right Eye", face_parts["eye_right_sclera"], 12, 10, 0.35, [0.45, 0.85, 1.0, 0.55], False),
        ("eye_right_iris", "eye_right_iris", "Right Iris", face_parts["eye_right_iris"], 12, 12, 0.45, [0.95, 0.35, 0.45, 0.55], True),
        ("eye_right_closed", "eye_right_closed", "Right Eye Closed", face_parts["eye_right_closed"], 12, 10, 0.55, [0.8, 0.8, 1.0, 0.5], True),
        ("brow_left", "brow_left", "Left Brow", face_parts["brow_left"], 10, 6, 0.75, [0.9, 0.7, 0.4, 0.5], True),
        ("brow_right", "brow_right", "Right Brow", face_parts["brow_right"], 10, 6, 0.75, [0.9, 0.7, 0.4, 0.5], True),
        ("mouth_closed", "mouth_closed", "Mouth", face_parts["mouth_closed"], 12, 8, 0.65, [1.0, 0.45, 0.55, 0.55], False),
        ("mouth_open", "mouth_open", "Mouth Open", face_parts["mouth_open"], 12, 10, 0.65, [1.0, 0.45, 0.55, 0.55], True),
        ("mouth_pout", "mouth_pout", "Mouth Pout", face_parts["mouth_pout"], 10, 8, 0.65, [1.0, 0.45, 0.55, 0.55], True),
        ("mouth_surprised", "mouth_surprised", "Mouth Surprised", face_parts["mouth_surprised"], 10, 10, 0.65, [1.0, 0.45, 0.55, 0.55], True),
        ("front_hair", "front_hair", "Front Hair & Bangs", front_hair_layer, 24, 24, 1.25, [0.68, 0.55, 1.0, 0.52], False),
    ]

    layers_json = []
    # Also render a QA composite image so we can inspect exact layer assembly!
    qa = Image.new("RGBA", (W, H), (22, 26, 38, 255))

    for lid, role, label, arr, cols, rows, ez, wcol, hide in layer_specs:
        if (arr[:, :, 3] > 16).sum() < 20:
            continue
        fname = f"parts/{lid}.png"
        bbox = save_layer_png(arr, out_dir / fname, W, H)
        layers_json.append({
            "id": lid,
            "role": role,
            "label": label,
            "file": fname,
            "cols": cols,
            "rows": rows,
            "explodeZ": ez,
            "wireColor": wcol,
            "bbox": bbox,
            "hideInList": hide,
        })
        if lid not in ("eye_left_closed", "eye_right_closed", "mouth_open", "mouth_pout", "mouth_surprised"):
            qa.alpha_composite(Image.fromarray(arr, mode="RGBA"))

    qa.save(out_dir / "qa_assembled.png")

    head_cx = (hx0 + hx1) / (2.0 * W)
    head_cy = (hy0 + hy1) / (2.0 * H)
    manifest = {
        "schemaVersion": "1.2.0",
        "id": char_id,
        "name": char_name,
        "canvasW": W,
        "canvasH": H,
        "armStyle": "raised_dance",
        "anchors": {
            "neck": [cx / W, (torso_top_y + 42.0) / H],
            "headCenter": [head_cx, head_cy],
            "faceRadius": [(hx1 - hx0) / (2.0 * W), (hy1 - hy0) / (2.0 * H)],
            "eyeL": [fa["eyeL"][0] / W, fa["eyeL"][1] / H],
            "eyeR": [fa["eyeR"][0] / W, fa["eyeR"][1] / H],
            "browL": [fa["browL"][0] / W, fa["browL"][1] / H],
            "browR": [fa["browR"][0] / W, fa["browR"][1] / H],
            "eyeLLashDrop": 0.032,
            "eyeRLashDrop": 0.032,
            "mouth": [fa["mouth"][0] / W, fa["mouth"][1] / H],
            "waist": [cx / W, waist_y / H],
            "shoulderL": shL,
            "elbowL": elL,
            "shoulderR": shR,
            "elbowR": elR,
        },
        "blushUV": {
            "left": [0.28, 0.65],
            "right": [0.72, 0.65],
            "radius": [0.15, 0.08],
        },
        "layers": layers_json,
    }
    (out_dir / "character.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[AniRig] Built {char_name} ({len(layers_json)} layers) -> {out_dir / 'character.json'}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheet", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--id", default="tifa_dance")
    ap.add_argument("--name", default="Tifa Lockhart (Zero Two Dance)")
    args = ap.parse_args()
    build_from_sheet(Path(args.sheet), Path(args.out), args.id, args.name)
