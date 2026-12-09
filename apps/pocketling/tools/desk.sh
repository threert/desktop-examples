#!/bin/sh
# Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
#
# The resources for a recording on the simulated desk (`--scene desk`): the app's own resources plus a
# stock macOS wallpaper, converted from /System/Library/Desktop Pictures (never your own desktop).
# Nothing of it goes into the app or the repository.
#   apps/pocketling/tools/desk.sh [out-dir] [wallpaper name] [WxH]
set -e
here=$(cd "$(dirname "$0")/../../.." && pwd)
out=${1:-/tmp/pocketling-desk}
name=${2:-Sonoma}
size=${3:-1920x1200}
w=${size%x*}; h=${size#*x}
rm -rf "$out"; mkdir -p "$out"
for f in "$here"/out/pocketling/*; do ln -s "$f" "$out/"; done
src="/System/Library/Desktop Pictures/$name.heic"
tmp=$(mktemp -d)
sips -s format jpeg "$src" --out "$tmp/full.jpg" >/dev/null
# cover-crop to WxH: scale the short side, then crop the middle (a little above, for the hills)
python3 - "$tmp/full.jpg" "$out/desk-wallpaper.jpg" "$w" "$h" <<'PY'
import sys
from PIL import Image
src, dst, w, h = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src).convert('RGB')
s = max(w / im.width, h / im.height)
im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
x = (im.width - w) // 2; y = int((im.height - h) * 0.42)
im.crop((x, y, x + w, y + h)).save(dst, quality=92)
PY
rm -rf "$tmp"
echo "$out (wallpaper: $name, $size)"
