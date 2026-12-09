# The app icon: a bubble-wand ring holding a disc of the film, on a near-black macOS squircle.
#   python3 apps/lamella/tools/make-icon.py <film.png> <out dir>   (tools/make-icon.sh runs it all)
# Writes <out>/icon-1024.png and <out>/Lamella.icns (via iconutil).
import math, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFilter, ImageChops

film_path, out = sys.argv[1], sys.argv[2]
S = 1024
SS = 4  # supersampling for the vector parts
os.makedirs(out, exist_ok=True)

def squircle_mask(size, inset, radius):
    m = Image.new("L", (size * SS, size * SS), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([inset * SS, inset * SS, (size - inset) * SS - 1, (size - inset) * SS - 1], radius=radius * SS, fill=255)
    return m.resize((size, size), Image.LANCZOS)

# macOS (Big Sur and later) grid: an 824 px body centred on the 1024 canvas, ~185 px corners
inset, radius = 100, 185
body = squircle_mask(S, inset, radius)

# the body: near-black, a breath of warmth from the top
bg = Image.new("RGB", (S, S), (6, 7, 10))
glow = Image.new("L", (S, S), 0)
ImageDraw.Draw(glow).ellipse([200, 40, 824, 560], fill=60)
glow = glow.filter(ImageFilter.GaussianBlur(120))
bg = Image.composite(Image.new("RGB", (S, S), (54, 34, 18)), bg, glow)

# the film disc
cx, cy, r = S // 2, S // 2 + 8, 300
film = Image.open(film_path).convert("RGB")
fw, fh = film.size
side = min(fw, fh)
film = film.crop(((fw - side) // 2, (fh - side) // 2, (fw + side) // 2, (fh + side) // 2)).resize((2 * r, 2 * r), Image.LANCZOS)
disc = Image.new("L", (2 * r * SS, 2 * r * SS), 0)
ImageDraw.Draw(disc).ellipse([0, 0, 2 * r * SS - 1, 2 * r * SS - 1], fill=255)
disc = disc.resize((2 * r, 2 * r), Image.LANCZOS)
bg.paste(film, (cx - r, cy - r), disc)

# the ring: warm metal, a bright edge on top, darker below; its handle down to the right
ring = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
d = ImageDraw.Draw(ring)
w = 26
for i in range(w * SS):
    k = i / (w * SS)
    # light across the ring's section: bright at the outer top edge
    c = (int(255 - 70 * k), int(214 - 90 * k), int(160 - 100 * k), 255)
    rr = (r + w / 2) * SS - i
    d.ellipse([cx * SS - rr, cy * SS - rr, cx * SS + rr, cy * SS + rr], outline=c, width=1)
ring = ring.resize((S, S), Image.LANCZOS)
# shade the lower half of the ring
shade = Image.new("L", (S, S), 0)
ImageDraw.Draw(shade).rectangle([0, cy, S, S], fill=110)
shade = shade.filter(ImageFilter.GaussianBlur(90))
ring_rgb = ring.convert("RGB")
ring_rgb = Image.composite(Image.new("RGB", (S, S), (70, 40, 18)), ring_rgb, shade)
bg.paste(ring_rgb, (0, 0), ring.split()[3])

# a soft specular highlight on the film, top left (a window reflected in it)
hl = Image.new("L", (S, S), 0)
ImageDraw.Draw(hl).ellipse([cx - 210, cy - 250, cx - 40, cy - 150], fill=70)
hl = hl.filter(ImageFilter.GaussianBlur(26))
hl = ImageChops.multiply(hl, squircle_mask(S, 0, 0))
bg = Image.composite(Image.new("RGB", (S, S), (255, 244, 225)), bg, hl)

# compose: the body with its shadow on a transparent canvas
icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
shadow = body.filter(ImageFilter.GaussianBlur(14)).point(lambda v: int(v * 0.45))
shadow_img = Image.new("RGBA", (S, S), (0, 0, 0, 255))
icon.paste(shadow_img, (0, 10), shadow)
body_img = bg.convert("RGBA")
icon.paste(body_img, (0, 0), body)
# a hairline rim on the body
rim = squircle_mask(S, inset, radius)
inner = squircle_mask(S, inset + 2, radius - 2)
edge = ImageChops.subtract(rim, inner).point(lambda v: int(v * 0.18))
icon.paste(Image.new("RGBA", (S, S), (255, 255, 255, 255)), (0, 0), edge)
icon.save(os.path.join(out, "icon-1024.png"))

iconset = os.path.join(out, "Lamella.iconset")
os.makedirs(iconset, exist_ok=True)
for size in (16, 32, 128, 256, 512):
    icon.resize((size, size), Image.LANCZOS).save(os.path.join(iconset, f"icon_{size}x{size}.png"))
    icon.resize((size * 2, size * 2), Image.LANCZOS).save(os.path.join(iconset, f"icon_{size}x{size}@2x.png"))
subprocess.run(["iconutil", "-c", "icns", iconset, "-o", os.path.join(out, "Lamella.icns")], check=True)
print(os.path.join(out, "Lamella.icns"))
