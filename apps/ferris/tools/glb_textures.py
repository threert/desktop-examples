# Re-encode a GLB's embedded JPEG/PNG images at a smaller size (Lanczos), repacking the BIN chunk.
#   python3 -I apps/ferris/tools/glb_textures.py in.glb out.glb 1024 [quality=90]      (needs Pillow)
# export_ferris3d.py asks Blender for 1024² textures, but its glTF exporter writes the packed 4096²
# originals; this makes them 1024²: the same picture in the pet's window (mean difference 0.07/255
# at 2x), half the memory at rest (330 → 167 MB) and a 1.2 MB GLB instead of 2.0 MB.
import io, json, struct, sys
from PIL import Image
src, dst, size = sys.argv[1], sys.argv[2], int(sys.argv[3])
q = int(sys.argv[4]) if len(sys.argv) > 4 else 90
b = open(src, "rb").read()
jl = struct.unpack_from("<I", b, 12)[0]
j = json.loads(b[20:20 + jl])
o = 20 + jl
bl = struct.unpack_from("<I", b, o)[0]
binc = b[o + 8:o + 8 + bl]
views = [binc[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]] for v in j["bufferViews"]]
for im in j["images"]:
    i = im["bufferView"]
    pic = Image.open(io.BytesIO(views[i]))
    mode = "RGB" if im.get("mimeType") == "image/jpeg" else pic.mode
    pic = pic.convert(mode)
    if max(pic.size) > size:
        pic = pic.resize((size, size * pic.size[1] // pic.size[0]), Image.LANCZOS)
    out = io.BytesIO()
    if im.get("mimeType") == "image/jpeg":
        pic.save(out, "JPEG", quality=q, optimize=True, progressive=False, subsampling=0)
    else:
        pic.save(out, "PNG", optimize=True)
    print(im.get("name"), len(views[i]), "->", len(out.getvalue()), pic.size)
    views[i] = out.getvalue()
blob = bytearray()
for v, data in zip(j["bufferViews"], views):
    while len(blob) % 4: blob.append(0)
    v["byteOffset"] = len(blob)
    v["byteLength"] = len(data)
    blob += data
while len(blob) % 4: blob.append(0)
j["buffers"][0]["byteLength"] = len(blob)
js = json.dumps(j, separators=(",", ":")).encode()
js += b" " * ((4 - len(js) % 4) % 4)
total = 12 + 8 + len(js) + 8 + len(blob)
out = struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob)
open(dst, "wb").write(out)
print(dst, len(b), "->", len(out))
