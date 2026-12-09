#!/usr/bin/env python3
"""Build Meridian's shipped Earth and gazetteer from the public-domain sources fetch-sources.sh
downloads. Run with `python3 -I` (needs Pillow; avifenc for the textures).

  python3 -I apps/meridian/tools/prepare-assets.py <download dir> apps/meridian/assets

Writes:
  earth-day.avif    4096 x 2048 Blue Marble colour (equirectangular, lon -180..180 left to right)
  earth-aux.avif    4096 x 2048: R = night lights (Black Marble 2012), G = land (1) / water (0)
  earth-tiny.jpg    256 x 128 colour: the globe's first frame while the big ones decode
  earth-tiny-aux.png  256 x 128 lights + land, likewise
  lines.bin         coastline + country boundary polylines (see "lines.bin" below)
  places.json       gazetteer: Natural Earth populated places with English and Chinese names
"""
import json
import math
import os
import struct
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
W, H = 4096, 2048


def avif(img, path, q, extra=()):
    with tempfile.TemporaryDirectory() as t:
        p = os.path.join(t, "in.png")
        img.save(p)
        subprocess.run(["avifenc", "-q", str(q), "-s", "4", "-y", "444", *extra, p, path], check=True, stdout=subprocess.DEVNULL)


def geo(name):
    with open(os.path.join(src, name + ".geojson"), encoding="utf-8") as f:
        return json.load(f)


def rings(g):
    t, c = g["type"], g["coordinates"]
    if t == "Polygon":
        return [c]
    if t == "MultiPolygon":
        return c
    return []


def lines_of(g):
    t, c = g["type"], g["coordinates"]
    if t == "LineString":
        return [c]
    if t == "MultiLineString":
        return c
    if t == "Polygon":
        return c
    if t == "MultiPolygon":
        return [r for p in c for r in p]
    return []


# ---- colour
day = Image.open(os.path.join(src, "world-land-oceans-24000.jpg")).convert("RGB")
day4k = day.resize((W, H), Image.LANCZOS)
del day
avif(day4k, os.path.join(out, "earth-day.avif"), 72)
day4k.resize((256, 128), Image.LANCZOS).save(os.path.join(out, "earth-tiny.jpg"), quality=82)

# ---- land mask (supersampled 2x, water bodies cut out) and night lights
S = 2
mask = Image.new("L", (W * S, H * S), 0)
d = ImageDraw.Draw(mask)
px = lambda lon, lat: ((lon + 180) / 360 * W * S, (90 - lat) / 180 * H * S)
for f in geo("ne_10m_land")["features"]:
    for poly in rings(f["geometry"]):
        d.polygon([px(*p[:2]) for p in poly[0]], fill=255)
        for hole in poly[1:]:
            d.polygon([px(*p[:2]) for p in hole], fill=0)
for f in geo("ne_10m_lakes")["features"]:
    if f["properties"].get("scalerank", 0) > 6:
        continue
    for poly in rings(f["geometry"]):
        d.polygon([px(*p[:2]) for p in poly[0]], fill=0)
mask = mask.resize((W, H), Image.BOX).filter(ImageFilter.GaussianBlur(0.6))
night = Image.open(os.path.join(src, "earth-at-night-13500.jpg")).convert("L").resize((W, H), Image.LANCZOS)
# lights only: the composite shades land dark grey (<= ~28) and has no data past 75 N (a flat grey band)
night = night.point(lambda v: max(0, min(255, round((v - 26) * 255 / 200))))
night.paste(0, (0, 0, W, int(H * (90 - 74) / 180)))
night.paste(0, (0, int(H * (90 + 60) / 180), W, H))
aux = Image.merge("RGB", (night, mask, Image.new("L", (W, H), 0)))
avif(aux, os.path.join(out, "earth-aux.avif"), 70)
aux.resize((256, 128), Image.BOX).save(os.path.join(out, "earth-tiny-aux.png"), optimize=True)

# ---- lines.bin: "MRDL", u32 layer count, then per layer: u32 kind (0 coast, 1 border), u32 parts,
# u32 total points, u32 bytes of data, then each part: varint point count, then points as zigzag
# varint deltas of (lon, lat) quantised to 1/4096 degree (first point relative to 0, 0).
Q = 4096


def varint(v, buf):
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            buf.append(b | 0x80)
        else:
            buf.append(b)
            return


def zig(v):
    return (v << 1) if v >= 0 else ((-v << 1) - 1)


def simplify(pts, tol):
    """Douglas-Peucker in degrees (iterative)."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            x, y = pts[i]
            if l2 == 0:
                dd = (x - ax) ** 2 + (y - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
                dd = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2
            if dd > best:
                best, bi = dd, i
        if bi >= 0 and best > tol * tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def layer(kind, parts, tol):
    buf = bytearray()
    n = total = 0
    for pts in parts:
        pts = simplify([(p[0], p[1]) for p in pts], tol)
        q = []
        for lon, lat in pts:
            v = (round(lon * Q), round(lat * Q))
            if not q or v != q[-1]:
                q.append(v)
        if len(q) < 2:
            continue
        varint(len(q), buf)
        px_, py_ = 0, 0
        for x, y in q:
            varint(zig(x - px_), buf)
            varint(zig(y - py_), buf)
            px_, py_ = x, y
        n += 1
        total += len(q)
    print(f"  layer {kind}: {n} parts, {total} points, {len(buf) / 1024:.0f} KiB")
    return struct.pack("<4I", kind, n, total, len(buf)) + bytes(buf)


coast = [l for f in geo("ne_10m_coastline")["features"] for l in lines_of(f["geometry"])]
coast += [l for f in geo("ne_10m_lakes")["features"] if f["properties"].get("scalerank", 9) <= 3 for l in lines_of(f["geometry"])]
borders = [l for f in geo("ne_50m_admin_0_boundary_lines_land")["features"] for l in lines_of(f["geometry"])]
layers = [layer(0, coast, 0.006), layer(1, borders, 0.01)]
with open(os.path.join(out, "lines.bin"), "wb") as f:
    f.write(b"MRDL" + struct.pack("<I", len(layers)) + b"".join(layers))

# ---- places.json: [[lat, lon, en, zh, rank], ...] rank 0 (world city) .. 10; zh "" when it equals en
places = []
for f in geo("ne_10m_populated_places")["features"]:
    p = f["properties"]
    en = p.get("NAME_EN") or p.get("NAME") or ""
    zh = p.get("NAME_ZH") or ""
    if not en:
        continue
    # importance: Natural Earth's scale rank, or the population's when that says more (the 10m
    # file ranks some megacities 10)
    pop = max(1, int(p.get("POP_MAX") or 0))
    pop_rank = max(0, min(10, round(8.0 - 2.2 * math.log10(max(1, pop / 10000)))))
    rank = min(int(p.get("SCALERANK") if p.get("SCALERANK") is not None else 10), pop_rank)
    places.append([round(p["LATITUDE"], 3), round(p["LONGITUDE"], 3), en, "" if zh == en else zh, rank])
places.sort(key=lambda r: r[4])
with open(os.path.join(out, "places.json"), "w", encoding="utf-8") as f:
    json.dump({"source": "Natural Earth 1:10m populated places (public domain)", "fields": ["lat", "lon", "en", "zh", "rank"], "places": places}, f, ensure_ascii=False, separators=(",", ":"))

for n in sorted(os.listdir(out)):
    print(f"{n:18s} {os.path.getsize(os.path.join(out, n)) / 1024:8.1f} KiB")
