# Small-multiples bar chart of a bench/measure.mjs result: native (slot 1, blue) vs Electron
# (slot 2, orange), one row per metric, each row on its own scale with value labels.
#   python3 bench/chart.py bench/results/<file>.json docs/bench-<id>.png "Title"   (needs Pillow)
import json, sys
from PIL import Image, ImageDraw, ImageFont

src, out, title = sys.argv[1], sys.argv[2], sys.argv[3]
r = json.load(open(src))
S = 2  # supersample
SURF, INK, INK2, MUTED, GRID = "#fcfcfb", "#0b0b0b", "#52514e", "#8a8984", "#e6e5e1"
NAT, EL = "#2a78d6", "#eb6834"
F = lambda size, w="Regular": ImageFont.truetype("/System/Library/Fonts/HelveticaNeue.ttc", size * S, index={"Regular": 0, "Bold": 1, "Medium": 10}.get(w, 0))

row = {(x["scenario"], x["target"]): x for x in r["summary"]}
scen = sorted({x["scenario"] for x in r["summary"]}, key=lambda s: ["idle", "spin", "work"].index(s) if s in ["idle", "spin", "work"] else 9)
label = {"idle": "at rest", "spin": "spinning, 60 fps", "work": "agent working, 30 fps"}
def ttff(t):
    v = sorted(x["ttffMs"] / 1000 for x in r["results"] if x["target"] == t and x["valid"] and x["ttffMs"] is not None)
    m = len(v) // 2
    return v[m] if len(v) % 2 else (v[m - 1] + v[m]) / 2
metrics = [("On disk", "MiB", r["sizes"]["native"], r["sizes"]["electron"], "{:.1f}"),
           ("Processes", "", row[(scen[0], "native")]["processes"], row[(scen[0], "electron")]["processes"], "{:.0f}"),
           ("First frame after launch", "s, all launches", ttff("native"), ttff("electron"), "{:.2f}")]
for s in scen:
    metrics.append((f"CPU, {label.get(s, s)}", "% of a core", row[(s, "native")]["cpu"], row[(s, "electron")]["cpu"], "{:.2f}"))
for s in scen:
    metrics.append((f"Memory, {label.get(s, s)}", "MB", row[(s, "native")]["mem"], row[(s, "electron")]["mem"], "{:.0f}"))

W, LEFT, RIGHT, TOP = 1000, 250, 120, 118
BAR, GAP, ROWGAP = 16, 2, 26
H = TOP + len(metrics) * (2 * BAR + GAP + ROWGAP) + 40
im = Image.new("RGB", (W * S, H * S), SURF)
d = ImageDraw.Draw(im)
d.text((24 * S, 20 * S), title, font=F(22, "Bold"), fill=INK)
n = r["summary"][0]["n"]
d.text((24 * S, 52 * S), f"{r['machine']} · macOS {r['os']} · median of {n} interleaved runs · lower is better", font=F(13), fill=INK2)
# legend
lx = 24
for name, c in [("ThreeRT native host", NAT), (f"Electron {r.get('electron', '')}", EL)]:
    d.rounded_rectangle([lx * S, 82 * S, (lx + 14) * S, 96 * S], radius=3 * S, fill=c)
    d.text(((lx + 20) * S, 81 * S), name, font=F(13, "Medium"), fill=INK)
    lx += 20 + int(d.textlength(name, font=F(13, "Medium")) / S) + 28
y = TOP
for name, unit, a, b, fmt in metrics:
    hi = max(a, b) or 1
    d.text((24 * S, (y + BAR - 9) * S), name, font=F(14, "Medium"), fill=INK)
    if unit: d.text((24 * S, (y + BAR + 8) * S), unit, font=F(12), fill=MUTED)
    d.line([(LEFT * S, (y - 4) * S), (LEFT * S, (y + 2 * BAR + GAP + 4) * S)], fill=GRID, width=S)
    for k, (v, c) in enumerate([(a, NAT), (b, EL)]):
        top = y + k * (BAR + GAP)
        w = max(2, (W - LEFT - RIGHT) * v / hi)
        d.rounded_rectangle([LEFT * S, top * S, (LEFT + w) * S, (top + BAR) * S], radius=4 * S, fill=c)
        d.rectangle([LEFT * S, top * S, (LEFT + min(w, 4)) * S, (top + BAR) * S], fill=c)  # square at the baseline
        d.text(((LEFT + w + 8) * S, (top + 1) * S), fmt.format(v), font=F(13, "Medium"), fill=INK)
    y += 2 * BAR + GAP + ROWGAP
im.resize((W, H), Image.LANCZOS).save(out)
print("wrote", out, W, H)
