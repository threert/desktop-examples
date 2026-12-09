#!/bin/sh
# The app icon, rendered by the app itself: the film after a stir (headless, square), then
# tools/make-icon.py puts it in a bubble-wand ring on a macOS squircle and makes the .icns.
#   apps/lamella/tools/make-icon.sh   (after node build.mjs lamella --app --release)
set -e
here=$(cd "$(dirname "$0")/../../.." && pwd)
out=/tmp/lamella-icon
mkdir -p "$out"
"$here/target/release/lamella" --headless 1024x1024@1 --resources "$here/out/lamella" --test "$here/apps/lamella/tools/icon.js" --timeout 120
python3 "$here/apps/lamella/tools/make-icon.py" "$out/film.png" "$out"
cp "$out/Lamella.icns" "$here/apps/lamella/targets/desktop/Lamella.icns"
echo "apps/lamella/targets/desktop/Lamella.icns (preview: $out/icon-1024.png)"
