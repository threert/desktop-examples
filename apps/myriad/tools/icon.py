#!/usr/bin/env python3
"""The 1024 px app icon from brand/icon.svg, with its transparency.

qlmanage (WebKit) renders SVG onto white only, so the icon is rendered twice, on white and on
black, and the alpha recovered per pixel: a = 1 - (white - black) / 255, colour = black / a.
  node apps/myriad/tools/logo.ts && python3 apps/myriad/tools/icon.py
"""
import os, subprocess, sys, tempfile
from PIL import Image, ImageChops, ImageFilter

here = os.path.dirname(os.path.abspath(__file__))
brand = os.path.join(here, "..", "brand")
src = open(os.path.join(brand, "icon.svg")).read()
tmp = tempfile.mkdtemp(prefix="myriad-icon-")

def render(name, bg):
    svg = src if bg is None else src.replace("<defs>", f'<rect width="1024" height="1024" fill="{bg}"/>\n  <defs>', 1)
    p = os.path.join(tmp, name + ".svg")
    open(p, "w").write(svg)
    # rendered at 2× and filtered down: smoother gradients (WebKit dithers them), which also
    # compress far better
    subprocess.run(["qlmanage", "-t", "-s", "2048", "-o", tmp, p], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return Image.open(p + ".png").convert("RGB").resize((1024, 1024), Image.LANCZOS)

w = render("white", None)
b = render("black", "#000000")
out = Image.new("RGBA", w.size)
wp, bp, op = w.load(), b.load(), out.load()
for y in range(w.size[1]):
    for x in range(w.size[0]):
        W, B = wp[x, y], bp[x, y]
        a = 1 - sum(W[i] - B[i] for i in range(3)) / (3 * 255)
        a = min(1, max(0, a))
        if a < 1 / 255:
            op[x, y] = (0, 0, 0, 0)
        else:
            op[x, y] = tuple(min(255, round(B[i] / a)) for i in range(3)) + (round(a * 255),)
# WebKit dithers its gradients: in flat regions (away from any edge by more than the blur's reach)
# the grain is smoothed out — invisible, and the PNG is ~40 % smaller (it shrinks the app's icns)
lum = out.convert("L")
spread = ImageChops.subtract(lum.filter(ImageFilter.MaxFilter(13)), lum.filter(ImageFilter.MinFilter(13)))
flat = spread.point(lambda v: 255 if v < 12 else 0)
smooth = Image.composite(out.filter(ImageFilter.GaussianBlur(3)), out, flat)
smooth.putalpha(out.split()[3])
out = smooth
dst = os.path.join(brand, "icon-1024.png")
out.save(dst, optimize=True)
print(f"wrote {dst}")
