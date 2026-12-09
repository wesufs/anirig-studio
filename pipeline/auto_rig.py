#!/usr/bin/env python3
"""
AniRig Studio — Universal Character-Agnostic Auto-Rig Extractor.

Processes Nano Banana 3 chroma-key sheets in characters/<id>/raw_flow/ into a portable
.anirig character bundle (character.json + tight-cropped RGBA PNGs) usable in BOTH:
  - AniRig WebGL2 Studio / Web SDK
  - AniRig Unity C# Runtime

Works with ANY anime/2D character and ANY eye color (red, blue, green, gold, purple, brown).
"""
import argparse
import json
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def chroma_key_green(img: Image.Image) -> np.ndarray:
    """High-precision green chroma key removal with zero green fringe & edge despill."""
    rgba = np.array(img.convert("RGBA"), dtype=np.float32)
    r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
    rb_max = np.maximum(r, b)
    green_excess = g - rb_max

    low_t, high_t = 14.0, 82.0
    alpha = 1.0 - np.clip((green_excess - low_t) / (high_t - low_t), 0.0, 1.0)
    alpha = np.where(alpha < 0.04, 0.0, alpha)
    alpha = np.where(alpha > 0.97, 1.0, alpha)

    spill = np.maximum(0.0, g - rb_max)
    g_clean = g - spill

    edge = (alpha > 0.04) & (alpha < 0.97)
    safe_a = np.where(edge, np.maximum(alpha, 0.22), 1.0)
    r_out = np.where(edge, np.clip(r / safe_a, 0, 255), r)
    b_out = np.where(edge, np.clip(b / safe_a, 0, 255), b)
    g_out = np.where(edge, np.minimum(g_clean / safe_a, np.maximum(r_out, b_out)), g_clean)

    vis = alpha > 0.0
    out = np.zeros_like(rgba, dtype=np.uint8)
    out[..., 0] = np.where(vis, np.clip(r_out, 0, 255), 0).astype(np.uint8)
    out[..., 1] = np.where(vis, np.clip(g_out, 0, 255), 0).astype(np.uint8)
    out[..., 2] = np.where(vis, np.clip(b_out, 0, 255), 0).astype(np.uint8)
    out[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return out


def clean_alpha_specks(arr: np.ndarray, min_alpha: int = 12) -> np.ndarray:
    out = arr.copy()
    out[out[..., 3] < min_alpha] = 0
    return out


def bleed_rgb_into_transparent(arr: np.ndarray, iters: int = 3) -> np.ndarray:
    """Dilate RGB into 0-alpha neighbors to eliminate mipmap/linear-filtering edge seams."""
    out = arr.copy()
    rgb = out[..., :3].astype(np.float32)
    a = out[..., 3] > 20
    for _ in range(iters):
        up_a = np.pad(a[:-1, :], ((1, 0), (0, 0)), constant_values=False)
        dn_a = np.pad(a[1:, :], ((0, 1), (0, 0)), constant_values=False)
        lt_a = np.pad(a[:, :-1], ((0, 0), (1, 0)), constant_values=False)
        rt_a = np.pad(a[:, 1:], ((0, 0), (0, 1)), constant_values=False)

        cnt = up_a.astype(np.float32) + dn_a + lt_a + rt_a
        fill = (~a) & (cnt > 0)
        if not np.any(fill):
            break
        acc = np.zeros_like(rgb)
        acc += np.pad(rgb[:-1, :], ((1, 0), (0, 0), (0, 0))) * up_a[..., None]
        acc += np.pad(rgb[1:, :], ((0, 1), (0, 0), (0, 0))) * dn_a[..., None]
        acc += np.pad(rgb[:, :-1], ((0, 0), (1, 0), (0, 0))) * lt_a[..., None]
        acc += np.pad(rgb[:, 1:], ((0, 0), (0, 1), (0, 0))) * rt_a[..., None]
        rgb[fill] = acc[fill] / cnt[fill, None]
        a = a | fill
    out[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    return out


def keep_main_strokes(arr: np.ndarray, min_area: int = 14, max_dist_from_main: float = 55.0) -> np.ndarray:
    out = arr.copy()
    mask = out[..., 3] > 22
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return out
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    sub = mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    visited = np.zeros((sh, sw), dtype=bool)
    comps = []
    for r in range(sh):
        for c in range(sw):
            if sub[r, c] and not visited[r, c]:
                stack = [(r, c)]
                visited[r, c] = True
                pts = []
                while stack:
                    cr, cc = stack.pop()
                    pts.append((cr, cc))
                    for dr in (-1, 0, 1):
                        for dc in (-1, 0, 1):
                            nr, nc = cr + dr, cc + dc
                            if 0 <= nr < sh and 0 <= nc < sw and sub[nr, nc] and not visited[nr, nc]:
                                visited[nr, nc] = True
                                stack.append((nr, nc))
                comps.append(pts)
    if not comps:
        return out
    comps.sort(key=len, reverse=True)
    main_pts = np.array(comps[0])
    m_cy, m_cx = main_pts[:, 0].mean(), main_pts[:, 1].mean()
    keep = np.zeros((sh, sw), dtype=bool)
    for idx, pts in enumerate(comps):
        if idx == 0:
            for r, c in pts:
                keep[r, c] = True
            continue
        if len(pts) < min_area:
            continue
        arr_p = np.array(pts)
        cy, cx = arr_p[:, 0].mean(), arr_p[:, 1].mean()
        d = math.hypot(cx - m_cx, cy - m_cy)
        span_x = arr_p[:, 1].max() - arr_p[:, 1].min() + 1
        span_y = arr_p[:, 0].max() - arr_p[:, 0].min() + 1
        if d <= max_dist_from_main and not (span_y > span_x * 2.6 and len(pts) < 90):
            for r, c in pts:
                keep[r, c] = True
    keep_im = Image.fromarray((keep * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5))
    keep_dil = np.array(keep_im) > 128
    sub_out = out[y0:y1, x0:x1]
    sub_out[~keep_dil] = 0
    out[y0:y1, x0:x1] = sub_out
    return out


def extract_diff_feature(src_arr: np.ndarray, blank_arr: np.ndarray, box, interior_mask: np.ndarray, diff_lo=16.0, diff_hi=44.0):
    x0, y0, x1, y1 = box
    H, W = src_arr.shape[:2]
    out = np.zeros((H, W, 4), dtype=np.uint8)
    s = src_arr[y0:y1, x0:x1].astype(np.float32)
    b = blank_arr[y0:y1, x0:x1].astype(np.float32)
    valid = interior_mask[y0:y1, x0:x1]
    dist = np.sqrt(np.sum((s[..., :3] - b[..., :3]) ** 2, axis=-1))
    alpha = np.clip((dist - diff_lo) / (diff_hi - diff_lo), 0.0, 1.0) * valid.astype(np.float32)
    bh, bw = y1 - y0, x1 - x0
    yy, xx = np.mgrid[0:bh, 0:bw]
    edge_fade = np.minimum(
        np.minimum(xx / 6.0, (bw - 1 - xx) / 6.0),
        np.minimum(yy / 6.0, (bh - 1 - yy) / 6.0),
    )
    alpha *= np.clip(edge_fade, 0.0, 1.0)
    alpha = np.where(alpha < 0.08, 0.0, alpha)

    sub = np.zeros((bh, bw, 4), dtype=np.uint8)
    sub[..., :3] = s[..., :3].astype(np.uint8)
    sub[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    out[y0:y1, x0:x1] = sub
    return out


def split_universal_eye(head_arr: np.ndarray, blank_arr: np.ndarray, eye_box, interior_mask: np.ndarray):
    """
    Color-agnostic eye splitter: works for ANY iris color (red, blue, green, gold, purple, brown).
    Detects iris via color distance from blank skin + non-white sclera + saturation/darkness.
    """
    x0, y0, x1, y1 = eye_box
    H, W = head_arr.shape[:2]
    s = head_arr[y0:y1, x0:x1].astype(np.float32)
    b = blank_arr[y0:y1, x0:x1].astype(np.float32)
    valid = interior_mask[y0:y1, x0:x1]
    bh, bw = y1 - y0, x1 - x0

    r, g, bl = s[..., 0], s[..., 1], s[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * bl
    cmax = np.maximum(np.maximum(r, g), bl)
    cmin = np.minimum(np.minimum(r, g), bl)
    sat = (cmax - cmin) / np.maximum(cmax, 1.0)
    dist = np.sqrt(np.sum((s[..., :3] - b[..., :3]) ** 2, axis=-1)) * valid.astype(np.float32)

    eye_a = np.clip((dist - 16.0) / 36.0, 0.0, 1.0) * valid.astype(np.float32)
    eye_mask = eye_a > 0.25

    # Universal iris seed: strongly different from skin, colored OR mid-dark pupil interior (not bright white sclera, not top lash border)
    is_white_sclera = (lum > 180.0) & (sat < 0.18)
    yy, xx = np.mgrid[0:bh, 0:bw]
    iris_seed = eye_mask & (~is_white_sclera) & (dist > 45.0) & (lum > 22.0) & (lum < 185.0) & (sat > 0.22)
    iy, ix = np.where(iris_seed)
    if len(ix) < 20:
        # Fallback for low-saturation dark/grey/black anime eyes
        iris_seed = eye_mask & (~is_white_sclera) & (dist > 55.0) & (lum < 140.0) & (yy > bh * 0.22)
        iy, ix = np.where(iris_seed)
    if len(ix) < 15:
        raise RuntimeError(f"Could not detect iris inside {eye_box} (found {len(ix)} px)")

    icx = float(np.median(ix))
    icy = float(np.median(iy))
    rx = max(14.0, (np.percentile(ix, 97) - np.percentile(ix, 3)) * 0.56)
    ry = max(14.0, (np.percentile(iy, 97) - np.percentile(iy, 3)) * 0.58)

    iris_r = np.sqrt(((xx - icx) / (rx * 1.04)) ** 2 + ((yy - icy) / (ry * 1.05)) ** 2)

    # Eyelash mask: dark ink strictly above iris body + outer corner wing + eyelid crease
    inside_iris_rim = (iris_r < 1.06) & (yy > icy - ry * 0.78)
    lash_ink = np.clip((74.0 - lum) / 34.0, 0.0, 1.0) * eye_a * (~inside_iris_rim).astype(np.float32)
    upper_lash_zone = (yy < icy - ry * 0.25) | ((np.abs(xx - icx) > rx * 1.15) & (yy < icy + ry * 0.16))
    lash_alpha = np.where(upper_lash_zone, lash_ink, 0.0)
    crease_zone = (yy < icy - ry * 0.80) & (yy > icy - ry * 1.42) & (dist > 16.0) & (lum < 185.0) & (np.abs(xx - icx) < rx * 1.55)
    lash_alpha = np.maximum(lash_alpha, np.where(crease_zone, eye_a * 0.72, 0.0))
    lash_alpha = np.where(lash_alpha < 0.12, 0.0, lash_alpha)

    lash_tmp = np.zeros((bh, bw, 4), dtype=np.uint8)
    lash_tmp[..., :3] = s[..., :3].astype(np.uint8)
    lash_tmp[..., 3] = np.clip(lash_alpha * 255.0, 0, 255).astype(np.uint8)
    lash_tmp = keep_main_strokes(lash_tmp, min_area=12, max_dist_from_main=55.0)
    lash_alpha = lash_tmp[..., 3].astype(np.float32) / 255.0

    # Iris alpha & color
    iris_disk = np.clip(1.0 - (iris_r - 0.86) / 0.16, 0.0, 1.0)
    iris_alpha = iris_disk * np.maximum(eye_a, (iris_r < 0.82).astype(np.float32))
    iris_rgb = s[..., :3].copy()
    iris_alpha = np.where(iris_alpha < 0.06, 0.0, iris_alpha)

    # Sclera mask clipped cleanly at lower eyelid so no white halo appears under the eye
    sclera_px = (lum > 180.0) & ((r - bl) < 24.0) & (dist > 24.0)
    sclera_region = ((sclera_px & (yy >= icy - ry * 1.02)) | (iris_r < 0.88)) & (yy <= icy + ry * 0.72)
    sclera_region = sclera_region & valid
    sm_img = Image.fromarray((sclera_region * 255).astype(np.uint8))
    sm_img = sm_img.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(0.8))
    sclera_alpha = (np.array(sm_img, dtype=np.float32) / 255.0) * valid.astype(np.float32)
    sclera_alpha = np.where(sclera_alpha < 0.25, 0.0, np.clip((sclera_alpha - 0.25) / 0.55, 0.0, 1.0))

    sclera_rgb = np.zeros((bh, bw, 3), dtype=np.float32)
    top_shade = np.clip((icy - ry * 0.16 - yy) / (ry * 0.85), 0.0, 1.0)
    sclera_rgb[..., 0] = 253.0 - top_shade * 22.0
    sclera_rgb[..., 1] = 251.0 - top_shade * 22.0
    sclera_rgb[..., 2] = 253.0 - top_shade * 14.0

    # Curved upper eyelid skin cover fitted to upper lash arch
    lid_skin_full = np.zeros((H, W, 4), dtype=np.uint8)
    arch_xs, arch_ys = [], []
    for col in range(bw):
        ys_col = np.where((lash_alpha[:, col] > 0.35) & (yy[:, col] < icy))[0]
        if len(ys_col) > 0:
            arch_xs.append(float(col))
            arch_ys.append(float(np.percentile(ys_col, 72)))
    lid_alpha = np.zeros((bh, bw), dtype=np.float32)
    if len(arch_xs) >= 10:
        ax_arr, ay_arr = np.array(arch_xs), np.array(arch_ys)
        coeffs = np.polyfit(ax_arr, ay_arr, 2)
        x_lo, x_hi = ax_arr.min() - 3.0, ax_arr.max() + 3.0
        for col in range(bw):
            if x_lo <= col <= x_hi:
                y_curve = float(np.polyval(coeffs, col))
                h_fade = min(1.0, (col - x_lo) / 6.0, (x_hi - col) / 6.0)
                v_bot = np.clip((y_curve + 1.5 - yy[:, col]) / 2.2, 0.0, 1.0)
                v_top = np.clip((yy[:, col] - (y_curve - 34.0)) / 13.0, 0.0, 1.0)
                lid_alpha[:, col] = v_bot * v_top * h_fade
        lid_alpha *= valid.astype(np.float32)
        lid_alpha = np.where(lid_alpha < 0.03, 0.0, lid_alpha)

    lid_skin_full[y0:y1, x0:x1, :3] = b[..., :3].astype(np.uint8)
    lid_skin_full[y0:y1, x0:x1, 3] = np.clip(lid_alpha * 255.0, 0, 255).astype(np.uint8)

    sclera_full = np.zeros((H, W, 4), dtype=np.uint8)
    sclera_full[y0:y1, x0:x1, :3] = sclera_rgb.astype(np.uint8)
    sclera_full[y0:y1, x0:x1, 3] = np.clip(sclera_alpha * 255.0, 0, 255).astype(np.uint8)

    iris_full = np.zeros((H, W, 4), dtype=np.uint8)
    iris_full[y0:y1, x0:x1, :3] = iris_rgb.astype(np.uint8)
    iris_full[y0:y1, x0:x1, 3] = np.clip(iris_alpha * 255.0, 0, 255).astype(np.uint8)

    lash_full = np.zeros((H, W, 4), dtype=np.uint8)
    lash_full[y0:y1, x0:x1] = lash_tmp

    ly_px, _ = np.where(lash_alpha > 0.35)
    lash_cy = (y0 + float(np.mean(ly_px))) / H if len(ly_px) else (y0 + icy - ry * 0.5) / H
    return sclera_full, iris_full, lid_skin_full, lash_full, ((x0 + icx) / W, (y0 + icy) / H), lash_cy


def make_extra_mouths(W: int, H: int, mouth_cx: float, mouth_cy: float):
    bw, bh, s = 104, 78, 4
    x0, y0 = int(round(mouth_cx - bw / 2)), int(round(mouth_cy - bh / 2))

    p_im = Image.new("RGBA", (bw * s, bh * s), (0, 0, 0, 0))
    pd = ImageDraw.Draw(p_im)
    cx, cy = (bw * s) / 2.0, (bh * s) / 2.0
    pd.ellipse([cx - 28, cy + 4, cx + 28, cy + 30], fill=(238, 168, 166, 90))
    pts = [(cx + ((i / 40.0) * 2.0 - 1.0) * 56.0, cy - 6.0 + (((i / 40.0) * 2.0 - 1.0) ** 2) * 22.0 - math.exp(-(((i / 40.0) * 2.0 - 1.0) ** 2) * 6.0) * 5.0) for i in range(41)]
    pd.line(pts, fill=(92, 56, 62, 245), width=9, joint="curve")
    pd.line(pts[10:31], fill=(74, 42, 48, 255), width=10, joint="curve")
    pout_full = np.zeros((H, W, 4), dtype=np.uint8)
    pout_full[y0:y0 + bh, x0:x0 + bw] = np.array(p_im.resize((bw, bh), Image.Resampling.LANCZOS))

    o_im = Image.new("RGBA", (bw * s, bh * s), (0, 0, 0, 0))
    od = ImageDraw.Draw(o_im)
    rx, ry, oy = 40.0, 50.0, cy + 8.0
    od.ellipse([cx - rx - 7, oy - ry - 7, cx + rx + 7, oy + ry + 7], fill=(82, 48, 56, 255))
    od.ellipse([cx - rx, oy - ry, cx + rx, oy + ry], fill=(196, 92, 102, 255))
    od.ellipse([cx - rx * 0.78, oy - ry * 0.12, cx + rx * 0.78, oy + ry * 0.92], fill=(246, 152, 158, 255))
    od.ellipse([cx - rx * 0.40, oy + ry * 0.15, cx + rx * 0.40, oy + ry * 0.65], fill=(255, 190, 192, 175))
    od.pieslice([cx - rx * 0.68, oy - ry * 0.96, cx + rx * 0.68, oy - ry * 0.25], start=195, end=345, fill=(255, 250, 248, 210))
    surp_full = np.zeros((H, W, 4), dtype=np.uint8)
    surp_full[y0:y0 + bh, x0:x0 + bw] = np.array(o_im.resize((bw, bh), Image.Resampling.LANCZOS))
    return pout_full, surp_full


def save_cropped_part(arr: np.ndarray, out_dir: Path, filename: str, pad: int = 10):
    H, W = arr.shape[:2]
    ys, xs = np.where(arr[..., 3] > 10)
    if len(xs) == 0:
        return None, None
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(W, int(xs.max()) + 1 + pad)
    y1 = min(H, int(ys.max()) + 1 + pad)
    crop = bleed_rgb_into_transparent(arr[y0:y1, x0:x1])
    Image.fromarray(crop).save(out_dir / filename)
    return [x0 / W, y0 / H, x1 / W, y1 / H], (x0, y0, x1, y1)


def build_character(char_id: str, display_name: str):
    repo_root = Path(__file__).resolve().parent.parent
    char_dir = repo_root / "characters" / char_id
    raw_dir = char_dir / "raw_flow"
    parts_dir = char_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)

    required = [
        "00_master_portrait",
        "01_body_clean",
        "02_back_hair",
        "04_front_hair",
        "06_head_clean",
        "07_face_closed_eyes",
        "08_face_open_mouth",
        "09_face_blank_skin",
    ]
    sheets = {}
    for name in required:
        p = raw_dir / f"{name}.png"
        if not p.exists():
            raise FileNotFoundError(f"Missing required sheet: {p}")
        sheets[name] = clean_alpha_specks(chroma_key_green(Image.open(p)))

    for opt in ["01b_arm_left", "01c_arm_right", "03_accessory_back", "05_accessory_head"]:
        p = raw_dir / f"{opt}.png"
        if p.exists():
            sheets[opt] = clean_alpha_specks(chroma_key_green(Image.open(p)))

    H, W = sheets["00_master_portrait"].shape[:2]
    head_open = sheets["06_head_clean"]
    head_closed = sheets["07_face_closed_eyes"]
    head_mouth = sheets["08_face_open_mouth"]
    head_blank = sheets["09_face_blank_skin"]

    head_solid = Image.fromarray(((head_blank[..., 3] > 200) * 255).astype(np.uint8))
    interior_mask = np.array(head_solid.filter(ImageFilter.MinFilter(25))) > 128

    hy, hx = np.where(head_blank[..., 3] > 30)
    hx0, hy0, hx1, hy1 = int(hx.min()), int(hy.min()), int(hx.max()), int(hy.max())
    hcx, hcy = 0.5 * (hx0 + hx1), 0.5 * (hy0 + hy1)
    hw, hh = hx1 - hx0, hy1 - hy0
    mid_x = int(round(hcx))

    # Proportional anatomical bands (works across character heights & styles)
    brow_y0, brow_y1 = hy0 + int(hh * 0.39), hy0 + int(hh * 0.485)
    eye_y0, eye_y1 = hy0 + int(hh * 0.48), hy0 + int(hh * 0.67)
    mouth_y0, mouth_y1 = hy0 + int(hh * 0.72), hy0 + int(hh * 0.96)

    brow_l_box = (hx0 + 20, brow_y0, mid_x - 8, brow_y1)
    brow_r_box = (mid_x + 8, brow_y0, hx1 - 20, brow_y1)
    eye_l_box = (hx0 + 16, eye_y0, mid_x - 6, eye_y1)
    eye_r_box = (mid_x + 6, eye_y0, hx1 - 16, eye_y1)
    mouth_box = (int(hcx - 0.25 * hw), mouth_y0, int(hcx + 0.25 * hw), mouth_y1)

    # Sample character's natural brow ink color from darkest brow pixels
    def clean_brow(arr: np.ndarray) -> np.ndarray:
        out = keep_main_strokes(arr, min_area=16, max_dist_from_main=38.0)
        a = out[..., 3].astype(np.float32) / 255.0
        strong = a > 0.45
        if np.any(strong):
            ink = np.percentile(out[strong, :3], 25, axis=0)
        else:
            ink = np.array([54, 42, 46])
        a_boost = np.clip(a * 1.15, 0.0, 1.0)
        vis = a_boost > 0.04
        for ch in range(3):
            out[..., ch] = np.where(vis, int(ink[ch]), 0).astype(np.uint8)
        out[..., 3] = np.clip(a_boost * 255.0, 0, 255).astype(np.uint8)
        return out

    brow_l = clean_brow(extract_diff_feature(head_open, head_blank, brow_l_box, interior_mask, 16, 38))
    brow_r = clean_brow(extract_diff_feature(head_open, head_blank, brow_r_box, interior_mask, 16, 38))

    el_sclera, el_iris, el_lid, el_lash, el_ctr, el_lash_cy = split_universal_eye(head_open, head_blank, eye_l_box, interior_mask)
    er_sclera, er_iris, er_lid, er_lash, er_ctr, er_lash_cy = split_universal_eye(head_open, head_blank, eye_r_box, interior_mask)

    el_closed = keep_main_strokes(extract_diff_feature(head_closed, head_blank, eye_l_box, interior_mask, 18, 42))
    er_closed = keep_main_strokes(extract_diff_feature(head_closed, head_blank, eye_r_box, interior_mask, 18, 42))

    bl_ys, bl_xs = np.where(brow_l[..., 3] > 30)
    br_ys, br_xs = np.where(brow_r[..., 3] > 30)
    brow_l_ctr = [float(np.mean(bl_xs)) / W, float(np.mean(bl_ys)) / H]
    brow_r_ctr = [float(np.mean(br_xs)) / W, float(np.mean(br_ys)) / H]

    elc_ys, _ = np.where(el_closed[..., 3] > 35)
    erc_ys, _ = np.where(er_closed[..., 3] > 35)
    el_closed_cy = float(np.mean(elc_ys)) / H
    er_closed_cy = float(np.mean(erc_ys)) / H

    mouth_closed = keep_main_strokes(extract_diff_feature(head_open, head_blank, mouth_box, interior_mask, 14, 36))
    mouth_open = keep_main_strokes(extract_diff_feature(head_mouth, head_blank, mouth_box, interior_mask, 16, 40), min_area=16, max_dist_from_main=65.0)
    mc_ys, mc_xs = np.where(mouth_closed[..., 3] > 20)
    mouth_ctr = [float(np.mean(mc_xs)) / W, float(np.mean(mc_ys)) / H]
    mouth_pout, mouth_surprised = make_extra_mouths(W, H, float(np.mean(mc_xs)), float(np.mean(mc_ys)))

    candidate_layers = [
        ("accessory_back",   "Back Accessory",     "accessory_back.png",   sheets.get("03_accessory_back"), 24, 24, -3.4, [0.30, 0.72, 1.0, 0.45], False, None),
        ("back_hair",        "Back Hair",          "back_hair.png",        sheets["02_back_hair"],          28, 32, -2.3, [0.85, 0.35, 0.42, 0.45], False, None),
        ("arm_left",         "Left Arm",           "arm_left.png",         sheets.get("01b_arm_left"),      16, 32, -1.65, [0.45, 0.92, 0.65, 0.48], False, None),
        ("arm_right",        "Right Arm",          "arm_right.png",        sheets.get("01c_arm_right"),     16, 32, -1.55, [0.45, 0.92, 0.65, 0.48], False, None),
        ("body",             "Body & Outfit",      "body.png",             sheets["01_body_clean"],         30, 36, -1.2, [0.95, 0.85, 0.85, 0.40], False, None),
        ("accessory_head",   "Head Accessory",     "accessory_head.png",   sheets.get("05_accessory_head"), 20, 16,  0.2, [0.92, 0.94, 1.0, 0.45], False, None),
        ("face_base",        "Face Skin Base",     "face_base.png",        head_blank,                      32, 32,  0.8, [1.0, 0.65, 0.78, 0.45], False, None),
        ("eye_left_sclera",  "Left Eye",           "eye_left_sclera.png",  el_sclera,                       14, 14,  1.45, [0.95, 0.35, 0.45, 0.50], False, ["eye_left_iris", "eye_left_lid", "eye_left_lash", "eye_left_closed"]),
        ("eye_left_iris",    "Left Iris",          "eye_left_iris.png",    el_iris,                         12, 12,  1.50, [1.0, 0.25, 0.35, 0.65], True,  None),
        ("eye_left_lid",     "Left Eyelid Skin",   "eye_left_lid.png",     el_lid,                          14, 12,  1.53, [1.0, 0.70, 0.80, 0.40], True,  None),
        ("eye_left_lash",    "Left Lashes",        "eye_left_lash.png",    el_lash,                         14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("eye_left_closed",  "Left Eye Closed",    "eye_left_closed.png",  el_closed,                       14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("eye_right_sclera", "Right Eye",          "eye_right_sclera.png", er_sclera,                       14, 14,  1.45, [0.95, 0.35, 0.45, 0.50], False, ["eye_right_iris", "eye_right_lid", "eye_right_lash", "eye_right_closed"]),
        ("eye_right_iris",   "Right Iris",         "eye_right_iris.png",   er_iris,                         12, 12,  1.50, [1.0, 0.25, 0.35, 0.65], True,  None),
        ("eye_right_lid",    "Right Eyelid Skin",  "eye_right_lid.png",    er_lid,                          14, 12,  1.53, [1.0, 0.70, 0.80, 0.40], True,  None),
        ("eye_right_lash",   "Right Lashes",       "eye_right_lash.png",   er_lash,                         14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("eye_right_closed", "Right Eye Closed",   "eye_right_closed.png", er_closed,                       14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("brow_left",        "Left Eyebrow",       "brow_left.png",        brow_l,                          12,  8,  2.55, [0.95, 0.75, 0.75, 0.50], True,  None),
        ("brow_right",       "Right Eyebrow",      "brow_right.png",       brow_r,                          12,  8,  2.55, [0.95, 0.75, 0.75, 0.50], True,  None),
        ("mouth_closed",     "Mouth",              "mouth_closed.png",     mouth_closed,                    12,  8,  1.60, [1.0, 0.55, 0.72, 0.55], False, ["mouth_open", "mouth_pout", "mouth_surprised"]),
        ("mouth_open",       "Mouth Open",         "mouth_open.png",       mouth_open,                      12, 10,  1.60, [1.0, 0.55, 0.72, 0.55], True,  None),
        ("mouth_pout",       "Mouth Pout",         "mouth_pout.png",       mouth_pout,                      12,  8,  1.60, [1.0, 0.55, 0.72, 0.55], True,  None),
        ("mouth_surprised",  "Mouth Surprised",    "mouth_surprised.png",  mouth_surprised,                 12, 10,  1.60, [1.0, 0.55, 0.72, 0.55], True,  None),
        ("front_hair",       "Front Hair & Bangs", "front_hair.png",       sheets["04_front_hair"],         30, 30,  2.4,  [1.0, 0.45, 0.50, 0.48], False, None),
    ]

    layers = []
    bboxes = {}
    for (role, label, fname, arr, cols, rows, explodeZ, wcol, hide_list, linked) in candidate_layers:
        if arr is None:
            continue
        norm_bbox, px_box = save_cropped_part(arr, parts_dir, fname, pad=10)
        if norm_bbox is None:
            continue
        bboxes[role] = px_box
        entry = {
            "id": role,
            "role": role,
            "label": label,
            "file": f"parts/{fname}",
            "cols": cols,
            "rows": rows,
            "explodeZ": explodeZ,
            "wireColor": wcol,
            "bbox": norm_bbox,
            "hideInList": hide_list,
        }
        if linked:
            entry["linkedIds"] = linked
        layers.append(entry)

    body_box = bboxes["body"]
    fb = bboxes["face_base"]
    fb_w, fb_h = fb[2] - fb[0], fb[3] - fb[1]

    def compute_arm_pivots(arr, side):
        if arr is None:
            return None, None
        ys, xs = np.where(arr[..., 3] > 40)
        if len(xs) == 0:
            return None, None
        ay0, ay1 = int(ys.min()), int(ys.max())
        ah = max(ay1 - ay0, 1)
        # Shoulder ball-joint center: ~7% down from top of arm cap, centered on upper cap band
        sh_y = ay0 + int(ah * 0.085)
        sh_band = (ys >= ay0) & (ys <= ay0 + int(ah * 0.16))
        sh_x = float(np.mean(xs[sh_band])) if np.any(sh_band) else float(np.mean(xs))
        # Elbow pivot: ~46% down from shoulder cap, centered on arm pixels in that band
        el_y = ay0 + int(ah * 0.46)
        el_band = (ys >= el_y - int(ah * 0.04)) & (ys <= el_y + int(ah * 0.04))
        el_x = float(np.mean(xs[el_band])) if np.any(el_band) else sh_x
        return [sh_x / W, sh_y / H], [el_x / W, el_y / H]

    sh_l, el_l = compute_arm_pivots(sheets.get("01b_arm_left"), "left")
    sh_r, el_r = compute_arm_pivots(sheets.get("01c_arm_right"), "right")

    anchors = {
        "neck": [hcx / W, (hy1 + 18) / H],
        "headCenter": [hcx / W, hcy / H],
        "faceRadius": [(hw * 0.5) / W, (hh * 0.5) / H],
        "eyeL": list(el_ctr),
        "eyeR": list(er_ctr),
        "browL": brow_l_ctr,
        "browR": brow_r_ctr,
        "eyeLLashDrop": float((el_closed_cy - el_lash_cy) * 2.0),
        "eyeRLashDrop": float((er_closed_cy - er_lash_cy) * 2.0),
        "mouth": mouth_ctr,
        "waist": [hcx / W, (body_box[1] + 0.55 * (body_box[3] - body_box[1])) / H],
    }
    if sh_l and el_l:
        anchors["shoulderL"] = sh_l
        anchors["elbowL"] = el_l
    if sh_r and el_r:
        anchors["shoulderR"] = sh_r
        anchors["elbowR"] = el_r

    manifest = {
        "schemaVersion": "1.1.0",
        "id": char_id,
        "name": display_name,
        "canvasW": W,
        "canvasH": H,
        "anchors": anchors,
        "blushUV": {
            "left": [((el_ctr[0] * W - 6) - fb[0]) / fb_w, ((el_ctr[1] * H + 52) - fb[1]) / fb_h],
            "right": [((er_ctr[0] * W + 6) - fb[0]) / fb_w, ((er_ctr[1] * H + 52) - fb[1]) / fb_h],
            "radius": [0.16, 0.085],
        },
        "layers": layers,
    }

    manifest_path = char_dir / "character.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    print(f"[AniRig] Built '{display_name}' ({len(layers)} active layers) -> {manifest_path}")


def main():
    parser = argparse.ArgumentParser(description="AniRig Studio — Universal Auto-Rig Extractor")
    parser.add_argument("--character", required=True, help="Character folder id under characters/")
    parser.add_argument("--name", default=None, help="Display name (defaults to capitalized id)")
    args = parser.parse_args()
    build_character(args.character, args.name or args.character.replace("_", " ").title())


if __name__ == "__main__":
    main()
