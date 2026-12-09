#!/usr/bin/env python3
"""
AniRig Studio — Nano Banana 3 Character & Layer Sheet Generator.

Generates a full Live2D character sheet + pixel-locked in-place separated layers
directly from Nano Banana 3 (including armless torso + independent left & right arms
with cleanly inpainted shoulder caps for FK arm articulation).

Supports two modes:
  1. --mode api   : Calls Google GenAI (gemini-nano-banana-3) via GEMINI_API_KEY
  2. --mode flow  : Saves a ready-to-use Google Flow prompt pack JSON
"""
from __future__ import annotations
import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from PIL import Image


def build_prompt_pack(
    character_desc: str,
    include_arms: bool = True,
    include_back_accessory: bool = False,
    preset: str = "standard",
) -> list[dict]:
    """Return the ordered list of Nano Banana 3 generation & in-place layer edit prompts."""
    prompts = [
        {
            "id": "00_master_portrait",
            "parent": None,
            "prompt": (
                f"Live2D VTuber model reference sheet of {character_desc} in high-detail modern "
                "Japanese anime illustration style. Strictly front-facing symmetrical waist-up portrait, "
                "head centered and level, looking straight forward, gentle closed-mouth smile, relaxed "
                "symmetrical A-pose standing posture with BOTH arms hanging naturally and slightly angled "
                "away from the torso (clear green gap between arms and waist, both hands visible). "
                "Solid flat pure bright green chroma-key background (#00FF00), zero cast shadows, "
                "zero green tint on skin or hair, zero green clothing, crisp dark anime lineart, "
                "smooth cel shading, centered composition with generous green margin around head, hair, and arms."
            ),
        },
        {
            "id": "01_body_clean",
            "parent": "00_master_portrait",
            "prompt": (
                "In-place Live2D layer extraction: keep ONLY the central torso, neck, collarbone, "
                "shoulders, chest, outfit/top, waist, and skirt in the exact same pixel position and scale. "
                + (
                    "Completely remove BOTH the left arm and right arm cleanly at the shoulder seams, "
                    "and cleanly inpaint the side of the torso and shoulder edges where the arms met the body. "
                    if include_arms
                    else ""
                )
                + "Completely remove the head, face, ears, and ALL hair (front bangs and back hair), "
                "cleanly inpainting the neck, collarbone, and shoulders where hair used to cover them. "
                "Fill everything else with solid flat pure bright chroma-key green (#00FF00). "
                "Do not move or resize the torso by even 1 pixel."
            ),
        },
    ]

    if include_arms:
        prompts.extend([
            {
                "id": "01b_arm_left",
                "parent": "00_master_portrait",
                "prompt": (
                    "In-place Live2D layer extraction: keep ONLY the character's LEFT arm "
                    "(the arm on the RIGHT side of the image) from the shoulder cap down through the "
                    "upper arm, elbow, forearm, glove/sleeve, and hand in the exact same pixel position and scale. "
                    "Cleanly complete and round off the top shoulder joint cap so it can rotate smoothly in Live2D. "
                    "Completely remove the torso, neck, outfit center, the other arm, head, face, and ALL hair. "
                    "Fill everything else with solid flat pure bright chroma-key green (#00FF00). "
                    "Do not move or resize the arm by even 1 pixel."
                ),
            },
            {
                "id": "01c_arm_right",
                "parent": "00_master_portrait",
                "prompt": (
                    "In-place Live2D layer extraction: keep ONLY the character's RIGHT arm "
                    "(the arm on the LEFT side of the image) from the shoulder cap down through the "
                    "upper arm, elbow, forearm, glove/sleeve, and hand in the exact same pixel position and scale. "
                    "Cleanly complete and round off the top shoulder joint cap so it can rotate smoothly in Live2D. "
                    "Completely remove the torso, neck, outfit center, the other arm, head, face, and ALL hair. "
                    "Fill everything else with solid flat pure bright chroma-key green (#00FF00). "
                    "Do not move or resize the arm by even 1 pixel."
                ),
            },
        ])

    prompts.extend([
        {
            "id": "02_back_hair",
            "parent": "00_master_portrait",
            "prompt": (
                "In-place Live2D layer extraction: keep ONLY the back hair that hangs behind the head, "
                "neck, shoulders, and torso in the exact same pixel position and scale. Completely remove "
                "the face, head, front bangs, side locks, ears, neck, torso, clothes, and BOTH arms. Cleanly "
                "inpaint the hidden central mass of the back hair where the head and body used to cover it. "
                "Fill everything else with solid flat pure bright chroma-key green (#00FF00). Do not move "
                "or resize the hair by even 1 pixel."
            ),
        },
        {
            "id": "04_front_hair",
            "parent": "00_master_portrait",
            "prompt": (
                "In-place Live2D layer extraction: keep ONLY the front hair bangs, top crown hair, and "
                "side framing locks that sit in front of the forehead and cheeks in the exact same pixel "
                "position and scale. Completely remove the face, eyes, eyebrows, nose, mouth, ears, neck, "
                "body, clothes, arms, and lower back hair. Fill everything else with solid flat pure bright "
                "chroma-key green (#00FF00). Do not move or resize the front hair by even 1 pixel."
            ),
        },
        {
            "id": "06_head_clean",
            "parent": "00_master_portrait",
            "prompt": (
                "In-place Live2D layer extraction: keep ONLY the head, bare forehead, face, eyebrows, "
                "open eyes, nose, gentle closed smile, cheeks, chin, and ears in the exact same pixel "
                "position and scale. Completely remove ALL hair (front bangs, side locks, top hair, and "
                "back hair), cleanly inpainting the bare skin of the forehead and temples. Completely remove "
                "the neck, body, clothes, and arms. Fill everything else with solid flat pure bright "
                "chroma-key green (#00FF00). Do not move or resize the head or facial features by even 1 pixel."
            ),
        },
        {
            "id": "07_face_closed_eyes",
            "parent": "06_head_clean",
            "prompt": (
                "In-place Live2D expression edit: keep the exact same bald head, skin tone, lighting, "
                "eyebrows, nose, closed smile, ears, and solid flat pure bright chroma-key green (#00FF00) "
                "background without moving or resizing anything by even 1 pixel. Change ONLY the two open "
                "eyes into gently closed happy anime eyes (clean dark curved eyelash lines over smooth "
                "matching eyelid skin). Do not add any hair."
            ),
        },
        {
            "id": "08_face_open_mouth",
            "parent": "06_head_clean",
            "prompt": (
                "In-place Live2D expression edit: keep the exact same bald head, skin tone, eyes, "
                "eyebrows, nose, ears, and solid flat pure bright chroma-key green (#00FF00) background "
                "without moving or resizing anything by even 1 pixel. Change ONLY the closed mouth into "
                "a cheerful open speaking anime mouth (warm coral-pink interior, subtle upper teeth, crisp "
                "dark anime outline). Do not add any hair."
            ),
        },
        {
            "id": "09_face_blank_skin",
            "parent": "06_head_clean",
            "prompt": (
                "In-place Live2D base skin extraction: keep the exact same bald head shape, jawline, "
                "skin tone, shading, subtle anime nose, ears, and solid flat pure bright chroma-key green "
                "(#00FF00) background without moving or resizing anything by even 1 pixel. Completely erase "
                "both eyes, eyelashes, both eyebrows, and the mouth, filling those regions seamlessly with "
                "smooth matching skin. Do not add any hair."
            ),
        },
    ])

    if include_back_accessory:
        prompts.insert(
            4 if include_arms else 2,
            {
                "id": "03_accessory_back",
                "parent": "00_master_portrait",
                "prompt": (
                    "In-place Live2D layer extraction: keep ONLY the back accessory (tail, wings, cape, "
                    "or weapon behind the body) in the exact same pixel position and scale. Remove the "
                    "character, hair, arms, and outfit completely, cleanly inpainting the root of the accessory. "
                    "Fill everything else with solid flat pure bright chroma-key green (#00FF00)."
                ),
            },
        )

    if preset == "pro47":
        prompts.extend([
            {
                "id": "10_mouth_aiueo_sheet",
                "parent": "06_head_clean",
                "prompt": (
                    "In-place Live2D AIUEO mouth edit: keep the exact same bald head, skin tone, eyes, "
                    "eyebrows, nose, ears, and solid flat pure bright chroma-key green (#00FF00) background "
                    "without moving or resizing anything by even 1 pixel. Change ONLY the mouth into a small "
                    "rounded anime 'U/O' vowel mouth shape (soft coral interior, crisp outline). Do not add hair."
                ),
            },
            {
                "id": "11_eye_highlights_jelly",
                "parent": "06_head_clean",
                "prompt": (
                    "In-place Live2D jelly-eye highlight extraction: keep ONLY the bright white specular "
                    "highlights and starry light reflections inside both eyes in the exact same pixel position "
                    "and scale. Fill everything else with solid flat pure bright chroma-key green (#00FF00)."
                ),
            },
            {
                "id": "12_clothing_outer_layer",
                "parent": "01_body_clean",
                "prompt": (
                    "In-place Live2D clothing separation: keep ONLY the outer jacket, collar, ribbons, or "
                    "loose cloth accents in the exact same pixel position and scale for secondary Physics3 "
                    "sway. Fill everything else with solid flat pure bright chroma-key green (#00FF00)."
                ),
            },
        ])
    return prompts


def call_gemini_image_api(
    prompt: str,
    api_key: str,
    model: str,
    ref_image_path: Path | None = None,
    aspect_ratio: str = "3:4",
) -> bytes:
    """Call Google GenAI generateContent endpoint with IMAGE modality (Nano Banana 3)."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    parts = []
    if ref_image_path is not None:
        raw_bytes = ref_image_path.read_bytes()
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        mime = "image/png" if ref_image_path.suffix.lower() == ".png" else "image/jpeg"
        parts.append({"inlineData": {"mimeType": mime, "data": b64}})
    parts.append({"text": prompt})

    payload = {
        "contents": [{"parts": parts}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {
                "aspectRatio": aspect_ratio,
            },
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key.strip(),
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="ignore")[:400]
        # Fallback if imageConfig is rejected by an older model variant
        if e.code == 400 and "imageConfig" in err_body:
            payload["generationConfig"].pop("imageConfig", None)
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key.strip(),
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=180) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        else:
            raise RuntimeError(f"HTTP {e.code} from {model}: {err_body}") from e

    for cand in data.get("candidates", []):
        for p in cand.get("content", {}).get("parts", []):
            inline = p.get("inlineData") or p.get("inline_data")
            if inline and inline.get("data"):
                return base64.b64decode(inline["data"])
    raise RuntimeError(f"No image returned by model '{model}'. Response keys: {list(data.keys())}")


def main():
    parser = argparse.ArgumentParser(description="AniRig Studio — Nano Banana 3 Layer Sheet Generator")
    parser.add_argument("--character", required=True, help="Character folder id under characters/ (e.g. 'tifa')")
    parser.add_argument("--desc", required=True, help="Character visual description for Nano Banana 3")
    parser.add_argument("--mode", choices=["api", "flow"], default="flow", help="api = Google GenAI API, flow = Google Flow prompt pack")
    parser.add_argument("--model", default="gemini-nano-banana-3", help="Google GenAI model id for --mode api (default: Nano Banana 3)")
    parser.add_argument("--preset", choices=["standard", "pro47"], default="standard", help="standard = 10 sheets (with arms), pro47 = extended jelly-eye + AIUEO + clothing")
    parser.add_argument("--aspect", default="3:4", help="Target aspect ratio for API image generation")
    parser.add_argument("--no-arms", action="store_true", help="Disable separate left/right arm sheets")
    parser.add_argument("--back-accessory", action="store_true", help="Include 03_accessory_back layer (tail/wings/cape)")
    parser.add_argument("--skip-existing", action="store_true", help="Skip sheets that already exist in raw_flow/")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    char_dir = repo_root / "characters" / args.character
    raw_dir = char_dir / "raw_flow"
    raw_dir.mkdir(parents=True, exist_ok=True)

    prompts = build_prompt_pack(
        args.desc,
        include_arms=not args.no_arms,
        include_back_accessory=args.back_accessory,
        preset=args.preset,
    )
    pack_path = char_dir / "flow_prompts.json"
    pack_path.write_text(json.dumps(prompts, indent=2, ensure_ascii=False))

    if args.mode == "flow":
        print(f"Prompt pack saved to: {pack_path}")
        print(f"Generate each sheet in Google Flow ({args.aspect}, 2K, Nano Banana 3) and save into: {raw_dir}")
        for idx, item in enumerate(prompts, 1):
            parent = f" (edit from {item['parent']})" if item["parent"] else " (new generation)"
            print(f"  {idx}. {item['id']}.png{parent}")
        return

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not api_key:
        print("Error: set GEMINI_API_KEY or GOOGLE_API_KEY environment variable for --mode api.", file=sys.stderr)
        sys.exit(1)

    master_size = None
    for item in prompts:
        out_path = raw_dir / f"{item['id']}.png"
        if args.skip_existing and out_path.exists():
            if item["id"] == "00_master_portrait":
                with Image.open(out_path) as im:
                    master_size = im.size
            print(f"Skipping existing {out_path.name}")
            continue
        parent_path = raw_dir / f"{item['parent']}.png" if item["parent"] else None
        print(f"Generating {item['id']} via {args.model}...", flush=True)
        img_bytes = call_gemini_image_api(
            item["prompt"],
            api_key,
            args.model,
            parent_path,
            aspect_ratio=args.aspect,
        )
        tmp_path = raw_dir / f".{item['id']}.tmp"
        tmp_path.write_bytes(img_bytes)
        with Image.open(tmp_path) as im:
            rgb = im.convert("RGB")
            if master_size is None:
                master_size = rgb.size
            elif rgb.size != master_size:
                rgb = rgb.resize(master_size, Image.Resampling.LANCZOS)
            rgb.save(out_path, "PNG")
        tmp_path.unlink(missing_ok=True)
        print(f"  Saved {out_path.name} ({master_size[0]}x{master_size[1]})", flush=True)

    print(f"All sheets ready! Run: python3 pipeline/auto_rig.py --character {args.character}")


if __name__ == "__main__":
    main()
