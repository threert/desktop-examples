#!/usr/bin/env python3
"""README images from tests/readme.js renders (the sample library only): docs/myriad.jpg (the hero
strip) and docs/myriad-lenses.jpg (the lenses).
  python3 apps/myriad/tools/readme-images.py /tmp/myriad-readme docs
"""
import os, sys
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
def load(n, w, h):
    im = Image.open(os.path.join(src, n + ".png")).convert("RGB")
    return im.resize((w, h), Image.LANCZOS)

W = 1600
big = load("galaxy", W, 1000)
row = [load(n, W // 3, 1000 // 3) for n in ("close", "photo", "dive")]
hero = Image.new("RGB", (W, 1000 + 1000 // 3 + 6), (5, 6, 13))
hero.paste(big, (0, 0))
for k, im in enumerate(row): hero.paste(im, (k * (W // 3 + 3), 1000 + 6))
hero.save(os.path.join(dst, "myriad.jpg"), quality=84, optimize=True, progressive=True)

lens = [load(n, W // 2, 500) for n in ("seasons", "colour", "places", "people")]
grid = Image.new("RGB", (W + 6, 1006), (5, 6, 13))
for k, im in enumerate(lens): grid.paste(im, ((k % 2) * (W // 2 + 6), (k // 2) * 506))
grid.save(os.path.join(dst, "myriad-lenses.jpg"), quality=84, optimize=True, progressive=True)
for f in ("myriad.jpg", "myriad-lenses.jpg"): print(f, os.path.getsize(os.path.join(dst, f)) // 1024, "KiB")
