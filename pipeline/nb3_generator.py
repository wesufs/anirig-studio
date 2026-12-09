#!/usr/bin/env python3
"""
AniRig Studio — Nano Banana 3 Character & Layer Sheet Generator.

Supports two modes:
  1. --mode api   : Calls Google GenAI (Nano Banana 3) via GEMINI_API_KEY to generate
                    the master portrait and all pixel-locked in-place layer sheets automatically.
  2. --mode flow  : Generates a ready-to-use Google Flow (0 credits) prompt pack JSON/Markdown
                    and optionally imports downloaded Flow JPEGs/PNGs into raw_flow/.
"""
from __future__ import annotations
import argparse
import base64
import json
import os
import sys
import urllib.request
from pathlib import Path
from PIL import Image


def build_prompt_pack(character_desc: str, include_back_accessory: bool = False, preset: str = "standard") -> list[dict]:
    """Return the ordered list of Nano Banana 3 generation & in-place layer edit prompts."""
    prompts = [
        {
            "id": "00_master_portrait",
            "parent": None,
            "prompt": (
                f"Live2D VTuber model reference sheet of {character_desc} in high-detail modern "
                "Japanese anime illustration style. Strictly front-facing symmetrical waist-up portrait, "
                "head centered and level, looking straight forward, gentle closed-mouth smile, relaxed "
                "symmetrical standing posture with arms slightly down at sides. Solid flat pure bright "
                "green chroma-key background (#00FF00), zero cast shadows, zero green tint on skin or hair, "
                "zero green clothing, crisp dark anime lineart, smooth cel shading, centered composition "
                "with generous green margin around head and hair."
            ),
        },
        {
            "id": "01_body_clean",
            "parent": "00_master_portrait",
            "prompt": (
                "In-place Live2D layer extraction: keep ONLY the body, neck, shoulders, outfit, arms, "
                "and hands in the exact same pixel position and scale. Completely remove the head, face, "
                "ears, and ALL hair (front bangs and back hair), cleanly inpainting the shoulders, collar, "
                "and neck where hair used to cover them. Fill everything else with solid flat pure bright "
                "chroma-key green (#00FF00). Do not move or resize the body by even 1 pixel."
            ),
        },
        {
            "id": "02_back_hair",
            "parent": "00_master_portrait",
            "prompt": (
                "In-place Live2D layer extraction: keep ONLY the back hair that hangs behind the head, "
                "neck, shoulders, and torso in the exact same pixel position and scale. Completely remove "
                "the face, head, front bangs, side locks, ears, neck, body, clothes, and arms. Cleanly "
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
    ]
    if include_back_accessory:
        prompts.insert(
            3,
            {
                "id": "03_accessory_back",
                "parent": "00_master_portrait",
                "prompt": (
                    "In-place Live2D layer extraction: keep ONLY the back accessory (tail, wings, cape, "
                    "or weapon behind the body) in the exact same pixel position and scale. Remove the "
                    "character, hair, and outfit completely, cleanly inpainting the root of the accessory. "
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


def call_gemini_image_api(prompt: str, api_key: str, model: str, ref_image_path: Path | None = None) -> bytes:
    """Call Google GenAI generateContent endpoint with IMAGE modality (Nano Banana 3 / Gemini Image)."""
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
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    for cand in data.get("candidates", []):
        for p in cand.get("content", {}).get("parts", []):
            inline = p.get("inlineData") or p.get("inline_data")
            if inline and inline.get("data"):
                return base64.b64decode(inline["data"])
    raise RuntimeError(f"No image returned by model '{model}'. Response keys: {list(data.keys())}")


def main():
    parser = argparse.ArgumentParser(description="AniRig Studio — Nano Banana 3 Layer Sheet Generator")
    parser.add_argument("--character", required=True, help="Character folder id under characters/ (e.g. 'tifa', 'hero')")
    parser.add_argument("--desc", required=True, help="Character visual description for Nano Banana 3")
    parser.add_argument("--mode", choices=["api", "flow"], default="flow", help="api = Google GenAI API, flow = Google Flow prompt pack")
    parser.add_argument("--model", default="gemini-nano-banana-3", help="Google GenAI model id for --mode api (default: Nano Banana 3)")
    parser.add_argument("--preset", choices=["standard", "pro47"], default="standard", help="standard = 8 sheets (20-25 parts), pro47 = extended jelly-eye + AIUEO + clothing sheets")
    parser.add_argument("--back-accessory", action="store_true", help="Include 03_accessory_back layer (tail/wings/cape)")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    char_dir = repo_root / "characters" / args.character
    raw_dir = char_dir / "raw_flow"
    raw_dir.mkdir(parents=True, exist_ok=True)

    prompts = build_prompt_pack(args.desc, include_back_accessory=args.back_accessory, preset=args.preset)
    pack_path = char_dir / "flow_prompts.json"
    pack_path.write_text(json.dumps(prompts, indent=2, ensure_ascii=False))

    if args.mode == "flow":
        print(f"Prompt pack saved to: {pack_path}")
        print(f"Generate each sheet in Google Flow (3:4, 2K, Nano Banana 3, 0 credits) and save into: {raw_dir}")
        for idx, item in enumerate(prompts, 1):
            parent = f" (edit from {item['parent']})" if item["parent"] else " (new generation)"
            print(f"  {idx}. {item['id']}.png{parent}")
        return

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not api_key:
        print("Error: set GEMINI_API_KEY or GOOGLE_API_KEY environment variable for --mode api.", file=sys.stderr)
        sys.exit(1)

    for item in prompts:
        out_path = raw_dir / f"{item['id']}.png"
        parent_path = raw_dir / f"{item['parent']}.png" if item["parent"] else None
        print(f"Generating {item['id']} via {args.model}...")
        img_bytes = call_gemini_image_api(item["prompt"], api_key, args.model, parent_path)
        tmp_path = raw_dir / f".{item['id']}.tmp"
        tmp_path.write_bytes(img_bytes)
        with Image.open(tmp_path) as im:
            im.convert("RGB").save(out_path, "PNG")
        tmp_path.unlink(missing_ok=True)
        print(f"  Saved {out_path}")

    print(f"All sheets ready! Run: python3 pipeline/auto_rig.py --character {args.character}")


if __name__ == "__main__":
    main()
