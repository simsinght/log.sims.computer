#!/usr/bin/env python3
"""Outline the social card's two lines of text to SVG paths.

The card (scripts/build-icons.mjs -> public/og/tvlog-card.png) draws its text
as paths so the render never depends on which fonts the machine has. This is
the one step that needs a font: run it only when the wordmark or tagline
changes, then rerun `node scripts/build-icons.mjs`.

    python3 -m venv /tmp/ft && /tmp/ft/bin/pip install fonttools
    /tmp/ft/bin/python scripts/outline-og-text.py "Log what you watch." "Keep it yours."

(one argument per tagline line).

Fonts: Arial Bold / Arial (the app's font stack: globals.css sets
`Arial, Helvetica, sans-serif`; the wordmark is bold with Tailwind's
tracking-tight, -0.025em). Paths are written to assets/og/text-paths.json in
units of 1/1000 em, baseline at y=0, starting at x=0.
"""

import json
import os
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "assets/og/text-paths.json")
FONT_DIR = "/System/Library/Fonts/Supplemental"


def kern_pairs(font):
    if "kern" not in font:
        return {}
    pairs = {}
    for table in font["kern"].kernTables:
        pairs.update(getattr(table, "kernTable", {}))
    return pairs


def outline(font_file, text, tracking_em):
    font = TTFont(os.path.join(FONT_DIR, font_file))
    upem = font["head"].unitsPerEm
    k = 1000 / upem
    cmap = font.getBestCmap()
    glyphs = font.getGlyphSet()
    hmtx = font["hmtx"]
    kerns = kern_pairs(font)
    pen = SVGPathPen(glyphs)
    x = 0.0
    prev = None
    for i, ch in enumerate(text):
        name = cmap[ord(ch)]
        if prev is not None:
            x += kerns.get((prev, name), 0) * k
        glyphs[name].draw(TransformPen(pen, (k, 0, 0, -k, x, 0)))
        x += hmtx[name][0] * k
        if i < len(text) - 1:
            x += tracking_em * 1000
        prev = name
    d = pen.getCommands()
    # Round to 0.1 unit to keep the file small.
    import re

    d = re.sub(r"-?\d+\.\d+", lambda m: f"{float(m.group()):.1f}".rstrip("0").rstrip("."), d)
    return {"text": text, "font": font_file, "advance": round(x, 1), "d": d}


def main():
    lines = sys.argv[1:] or ["Log what you watch.", "Keep it yours."]
    data = {
        "wordmark": outline("Arial Bold.ttf", "tvlog", -0.025),
        "tagline": [outline("Arial.ttf", line, 0) for line in lines],
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    print(f"wrote {os.path.relpath(OUT, ROOT)}")


if __name__ == "__main__":
    main()
