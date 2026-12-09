#!/bin/sh
# The resources for a headless render or recording: the app's own resources plus a stock macOS
# desktop picture (from /System/Library/Desktop Pictures, never your own desktop), cover-cropped to
# the screen. Nothing of it goes into the app or the repository.
#   apps/lamella/tools/desk.sh [out-dir] [picture name] [WxH]
set -e
here=$(cd "$(dirname "$0")/../../.." && pwd)
out=${1:-/tmp/lamella-desk}
name=${2:-Sonoma}
size=${3:-3024x1964}
w=${size%x*}; h=${size#*x}
rm -rf "$out"; mkdir -p "$out"
for f in "$here"/out/lamella/*; do ln -s "$f" "$out/"; done
tmp=$(mktemp -d)
sips -s format jpeg "/System/Library/Desktop Pictures/$name.heic" --out "$tmp/full.jpg" >/dev/null
python3 - "$tmp/full.jpg" "$out/desk-wallpaper.jpg" "$w" "$h" <<'PY'
import sys
from PIL import Image
src, dst, w, h = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src).convert('RGB')
s = max(w / im.width, h / im.height)
im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
x = (im.width - w) // 2; y = (im.height - h) // 2
im.crop((x, y, x + w, y + h)).save(dst, quality=92)
PY
rm -rf "$tmp"
echo "$out (desktop picture: $name, $size)"
