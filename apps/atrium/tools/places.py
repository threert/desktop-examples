#!/usr/bin/env python3
"""Compile the offline gazetteer (apps/atrium/assets/places.json) from Natural Earth (public domain).

  curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places.geojson
  curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson
  python3 -I apps/atrium/tools/places.py ne_10m_populated_places.geojson ne_110m_admin_0_countries.geojson apps/atrium/assets/places.json

Output: {"c": [[a3, english, chinese], ...], "p": [lat*100, lon*100, english, chinese, country index, admin-1 (english)] flattened}.
"""
import json
import sys

places_path, countries_path, out_path = sys.argv[1:4]
countries = {}
for f in json.load(open(countries_path, encoding="utf-8"))["features"]:
    p = f["properties"]
    a3 = p.get("ADM0_A3") or p.get("ISO_A3")
    countries[a3] = (p.get("NAME_EN") or p.get("NAME"), p.get("NAME_ZH") or "")

# the names a person would say
RENAME = {"Hong Kong S.A.R.": "Hong Kong", "Macao S.A.R": "Macau", "United States of America": "United States",
          "People's Republic of China": "China", "Republic of Korea": "South Korea", "Korea, South": "South Korea"}
RENAME_ZH = {"HKG": "香港", "MAC": "澳门", "TWN": "台湾", "CHN": "中国", "USA": "美国", "GBR": "英国", "KOR": "韩国", "JPN": "日本",
             "SGP": "新加坡", "VAT": "梵蒂冈", "MCO": "摩纳哥"}

table = []
index = {}
rows = []
for f in json.load(open(places_path, encoding="utf-8"))["features"]:
    p = f["properties"]
    a3 = p.get("ADM0_A3") or ""
    if a3 not in index:
        en, zh = countries.get(a3, (p.get("ADM0NAME") or "", ""))
        en = RENAME.get(p.get("ADM0NAME") or en, en) if a3 not in countries else RENAME.get(en, en)
        zh = RENAME_ZH.get(a3, zh) or en
        index[a3] = len(table)
        table.append([a3, en, zh])
    name_en = p.get("NAME_EN") or p.get("NAME") or ""
    name_zh = p.get("NAME_ZH") or name_en
    rows += [round(p["LATITUDE"] * 100), round(p["LONGITUDE"] * 100), name_en, name_zh, index[a3], p.get("ADM1NAME") or ""]

json.dump({"source": "Natural Earth 1:10m populated places + 1:110m countries (public domain)", "c": table, "p": rows},
          open(out_path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(f"{len(rows) // 6} places, {len(table)} countries -> {out_path}")
