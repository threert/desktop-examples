"""Compress exported mip chains to ASTC and pack them for lite (one .ltx per image).

   python3 tools/astc-pack.py <model.glb> <mips dir> <out dir> <block 4x4|8x8> [--astcenc PATH] [--quality -thorough] [--drop N]

<mips dir> is what examples/helmet/tools/export-mips.js writes: the GPU-built mip chain of every
map (identical to three.js's), so the only difference to the reference is the compression. The
GLB says what each image is for, which sets astcenc's mode and channel weights (unused channels
cost nothing). astcenc: https://github.com/ARM-software/astc-encoder (Apache-2.0), built locally.

.ltx: "LTX1", u32 JSON length, JSON {format, width, height, levels: [[offset, size, w, h], ...]},
zero padding to 4 bytes, then the levels' ASTC blocks (row-major, 16 bytes each)."""
import json, os, struct, subprocess, sys, tempfile
from PIL import Image

glb_path, mips_dir, out_dir, block = sys.argv[1:5]
opt = lambda k, d: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
astcenc = opt("--astcenc", "astcenc")
quality = opt("--quality", "-thorough")
drop = int(opt("--drop", "0"))  # leave out the top N levels (a 2048² chain from 1024² down with 1)
bw, bh = (int(x) for x in block.split("x"))

# what each image is for (from the glTF materials)
data = open(glb_path, "rb").read()
jlen = struct.unpack_from("<I", data, 12)[0]
gltf = json.loads(data[20:20 + jlen])
role = {}
def note(ref, r):
    if ref is not None: role[gltf["textures"][ref["index"]]["source"]] = r
for m in gltf.get("materials", []):
    pbr = m.get("pbrMetallicRoughness", {})
    note(pbr.get("baseColorTexture"), "color")
    note(pbr.get("metallicRoughnessTexture"), "metal-rough")
    note(m.get("normalTexture"), "normal")
    note(m.get("occlusionTexture"), "occlusion")
    note(m.get("emissiveTexture"), "color")
# channel weights: glTF packs roughness in G, metalness in B, occlusion in R; alpha is unused here
weights = {"color": "1 1 1 0", "metal-rough": "0 1 1 0", "normal": "1 1 1 0", "occlusion": "1 0 0 0"}

os.makedirs(out_dir, exist_ok=True)
manifest = json.load(open(os.path.join(mips_dir, "manifest.json")))
for m in manifest:
    image, srgb, levels = m["image"], m["srgb"], m["levels"][drop:]
    r = role.get(image, "color")
    fmt = f"astc-{bw}x{bh}-unorm" + ("-srgb" if srgb else "")
    blobs, table, off = [], [], 0
    with tempfile.TemporaryDirectory() as tmp:
        for i, (w, h) in enumerate(levels):
            raw = open(os.path.join(m["dir"], f"L{i + drop}.rgba"), "rb").read()
            png = os.path.join(tmp, f"L{i}.png")
            Image.frombytes("RGBA", (w, h), raw).save(png)
            astc = os.path.join(tmp, f"L{i}.astc")
            subprocess.run([astcenc, "-cs" if srgb else "-cl", png, astc, block, quality, "-cw", *weights[r].split(), "-silent"], check=True)
            body = open(astc, "rb").read()[16:]  # drop the .astc header: lite's header has the sizes
            blobs.append(body)
            table.append([off, len(body), w, h])
            off += len(body)
    header = json.dumps({"format": fmt, "width": levels[0][0], "height": levels[0][1], "levels": table}, separators=(",", ":")).encode()
    pad = (-(8 + len(header))) % 4
    path = os.path.join(out_dir, f"{image}.ltx")
    with open(path, "wb") as f:
        f.write(b"LTX1" + struct.pack("<I", len(header) + pad) + header + b" " * pad)
        for b in blobs: f.write(b)
    print(f"{path}: {r}, {fmt}, {len(levels)} levels, {off / 1048576:.2f} MiB")
