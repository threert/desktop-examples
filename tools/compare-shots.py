"""Compare two directories of PNG shots pixel by pixel (RGBA, 8 bit).
   python3 tools/compare-shots.py /tmp/helmet-parity/helmet-three-js /tmp/helmet-parity/helmet [--diff out_dir]"""
import sys, os
from PIL import Image, ImageChops
a_dir, b_dir = sys.argv[1], sys.argv[2]
diff_dir = sys.argv[sys.argv.index("--diff") + 1] if "--diff" in sys.argv else None
worst = 0
for name in sorted(os.listdir(a_dir)):
    if not name.endswith(".png") or not os.path.exists(os.path.join(b_dir, name)): continue
    a = Image.open(os.path.join(a_dir, name)).convert("RGBA"); b = Image.open(os.path.join(b_dir, name)).convert("RGBA")
    if a.size != b.size: print(f"{name}: size {a.size} vs {b.size}"); continue
    d = ImageChops.difference(a, b)
    bands = d.split()
    hist = [0] * 256
    for band in bands:
        for v, n in enumerate(band.histogram()): hist[v] += n
    total = a.size[0] * a.size[1] * 4
    maxd = max(v for v, n in enumerate(hist) if n)
    mean = sum(v * n for v, n in enumerate(hist)) / total
    # pixels with any channel different
    per_px = [max(p) for p in zip(*(band.get_flattened_data() if hasattr(band, "get_flattened_data") else band.getdata() for band in bands))]
    px = sum(1 for v in per_px if v > 0)
    n = a.size[0] * a.size[1]
    close = sum(1 for v in per_px if v <= 2)
    far = sum(1 for v in per_px if v > 32)
    worst = max(worst, maxd)
    print(f"{name:12s} identical px {100 - 100 * px / n:7.3f} %  within 2 levels {100 * close / n:7.3f} %  >32 levels {far:5d} px  max Δ {maxd:3d}  mean Δ {mean:.4f}")
    if diff_dir and px:
        os.makedirs(diff_dir, exist_ok=True)
        amp = Image.merge("RGB", bands[:3]).point(lambda v: min(255, v * 32))
        amp.save(os.path.join(diff_dir, name))
print("worst channel difference:", worst)
