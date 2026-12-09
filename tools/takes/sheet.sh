#!/bin/sh
# A contact sheet of a take: one frame every <step> s, tiled, over a checker-free grey.
#   tools/takes/sheet.sh <video> <out.png> [step=1] [cols=6] [width=300]
set -e
v=$1; out=$2; step=${3:-1}; cols=${4:-6}; w=${5:-300}
dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$v")
n=$(python3 -c "import math; print(max(1, math.ceil($dur / $step)))")
rows=$(( (n + cols - 1) / cols ))
ffmpeg -v error -y -i "$v" -vf "fps=1/$step,scale=$w:-2,tile=${cols}x${rows}:padding=4:margin=4:color=0x3a3f4a" -frames:v 1 -update 1 "$out"
echo "$out ($n frames, every $step s)"
