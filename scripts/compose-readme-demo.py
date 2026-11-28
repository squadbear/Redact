"""Make a diagonal before-and-after image from two aligned screenshots.

Requires Pillow 10.1+. Run with the highlighted screenshot first:
    python3 scripts/compose-readme-demo.py detected.jpg masked.jpg
"""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


OUTPUT = Path(__file__).resolve().parents[1] / "docs/images/detection-and-masking.png"
# Coordinates in the original captures. The cut passes between the address blocks.
PAGE = (245, 153, 868, 649)
CUT_TOP_X = 448
CUT_BOTTOM_X = 643


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("detected", type=Path)
    parser.add_argument("masked", type=Path)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()

    with Image.open(args.detected) as detected, Image.open(args.masked) as masked:
        if detected.size != (1224, 682) or masked.size != detected.size:
            parser.error("The invoice boundaries require two aligned 1224 × 682 screenshots.")

        left, top, right, bottom = PAGE
        width, height = right - left, bottom - top
        cut_top, cut_bottom = CUT_TOP_X - left, CUT_BOTTOM_X - left
        mask = Image.new("L", (width, height))
        ImageDraw.Draw(mask).polygon(
            [(cut_top, 0), (width, 0), (width, height), (cut_bottom, height)], fill=255
        )
        canvas = detected.convert("RGB")
        canvas.paste(masked.crop(PAGE), (left, top), mask)

        # Draw the divider and labels at 3× for smooth edges over the original pixels.
        scale = 3
        overlay = Image.new("RGBA", (width * scale, height * scale))
        draw = ImageDraw.Draw(overlay)
        seam = [(cut_top * scale, 0), (cut_bottom * scale, height * scale)]
        draw.line(seam, fill="white", width=5 * scale)
        draw.line(seam, fill="#6054c8", width=2 * scale)
        font = ImageFont.load_default(size=15 * scale)
        for text, x, background in [("Detected", cut_top - 90, "#5146ae"), ("Masked", cut_top + 19, "#302f38")]:
            label_width = draw.textlength(text, font=font) + 20 * scale
            x *= scale
            draw.rounded_rectangle(
                (x, 6 * scale, x + label_width, 32 * scale), radius=6 * scale, fill=background
            )
            draw.text((x + label_width / 2, 19 * scale), text, font=font, anchor="mm", fill="white")
        overlay = overlay.resize((width, height), Image.Resampling.LANCZOS)
        canvas.paste(overlay, (left, top), overlay)

        args.output.parent.mkdir(parents=True, exist_ok=True)
        canvas.save(args.output, format="PNG", optimize=True)


if __name__ == "__main__":
    main()
