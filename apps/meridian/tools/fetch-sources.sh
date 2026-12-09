#!/bin/sh
# Download the public-domain sources Meridian's Earth and gazetteer are made from into <dir>
# (outside the repository), then run prepare-assets.py on it:
#   sh apps/meridian/tools/fetch-sources.sh /tmp/meridian-src
#   python3 -I apps/meridian/tools/prepare-assets.py /tmp/meridian-src apps/meridian/assets
# Sources (all public domain):
#   NASA Visible Earth, Blue Marble "land and oceans" (via Wikimedia Commons, 24000 x 12000)
#   NASA Earth Observatory, "Earth at Night" 2012, Suomi NPP VIIRS (via Wikimedia Commons)
#   Natural Earth 1:10m land, lakes, coastline, populated places; 1:50m admin-0 boundary lines
set -e
dir=${1:?usage: fetch-sources.sh <download dir>}
mkdir -p "$dir"
cd "$dir"
ua="meridian-assets/0.1"
get() { [ -s "$1" ] || curl -fsSL --retry 3 -A "$ua" -o "$1" "$2"; }
get world-land-oceans-24000.jpg "https://upload.wikimedia.org/wikipedia/commons/8/8f/Whole_world_-_land_and_oceans_12000.jpg"
get earth-at-night-13500.jpg "https://upload.wikimedia.org/wikipedia/commons/b/ba/The_earth_at_night.jpg"
ne=https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson
for f in ne_10m_land ne_10m_lakes ne_10m_coastline ne_10m_populated_places ne_50m_coastline ne_50m_admin_0_boundary_lines_land; do
  get $f.geojson $ne/$f.geojson
done
ls -l
