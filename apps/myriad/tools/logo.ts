// The Myriad logo: writes the SVG masters (brand/mark.svg: the mark alone; brand/icon.svg: the macOS
// app icon, a dark rounded square with the mark) from the same tiles the app draws (app/mark.ts).
//   node apps/myriad/tools/logo.ts            → apps/myriad/brand/{mark,icon}.svg
// Then the 1024 px PNG: apps/myriad/tools/icon.sh (renders icon.svg with WebKit through qlmanage).
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { markTiles, RAMP } from "../app/mark.ts";

const dir = join(import.meta.dirname, "..", "brand");
mkdirSync(dir, { recursive: true });
const f = (n: number) => +n.toFixed(2);

function tilesSvg(cx: number, cy: number, R: number): string {
  return markTiles().map((t) => {
    const s = t.s * R;
    const deg = (t.rot * 180) / Math.PI;
    return `<rect x="${f(-s / 2)}" y="${f(-s / 2)}" width="${f(s)}" height="${f(s)}" rx="${f(s * 0.22)}" fill="${t.color}"${t.alpha < 1 ? ` fill-opacity="${t.alpha}"` : ""} transform="translate(${f(cx + t.x * R)} ${f(cy + t.y * R)}) rotate(${f(deg)})"/>`;
  }).join("\n    ");
}

function glowDefs(id: string): string {
  return `<radialGradient id="${id}" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffd696" stop-opacity="0.6"/>
      <stop offset="0.33" stop-color="#ff7a6b" stop-opacity="0.18"/>
      <stop offset="0.8" stop-color="#7c6bff" stop-opacity="0.07"/>
      <stop offset="1" stop-color="#7c6bff" stop-opacity="0"/>
    </radialGradient>`;
}

// the mark alone, on transparent
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    ${glowDefs("glow")}
  </defs>
  <circle cx="256" cy="256" r="192" fill="url(#glow)"/>
  <g>
    ${tilesSvg(256, 256, 236)}
  </g>
</svg>
`;
writeFileSync(join(dir, "mark.svg"), mark);

// the app icon: macOS conventions (an 824 px rounded square centred in 1024, soft shadow)
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#191632"/>
      <stop offset="0.55" stop-color="#0b0a1c"/>
      <stop offset="1" stop-color="#05060d"/>
    </linearGradient>
    <radialGradient id="nebula" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#3a2a6e" stop-opacity="0.55"/>
      <stop offset="0.6" stop-color="#1c1640" stop-opacity="0.25"/>
      <stop offset="1" stop-color="#0b0a1c" stop-opacity="0"/>
    </radialGradient>
    ${glowDefs("glow")}
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0.04"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0.08"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="14"/>
      <feOffset dy="12"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.45"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <clipPath id="clip"><rect x="100" y="100" width="824" height="824" rx="185" ry="185"/></clipPath>
  </defs>
  <g filter="url(#shadow)">
    <rect x="100" y="100" width="824" height="824" rx="185" ry="185" fill="url(#plate)"/>
  </g>
  <g clip-path="url(#clip)">
    <circle cx="512" cy="512" r="420" fill="url(#nebula)"/>
    <circle cx="512" cy="512" r="300" fill="url(#glow)"/>
    <g>
    ${tilesSvg(512, 512, 345)}
    </g>
  </g>
  <rect x="101.5" y="101.5" width="821" height="821" rx="184" ry="184" fill="none" stroke="url(#rim)" stroke-width="3"/>
</svg>
`;
writeFileSync(join(dir, "icon.svg"), icon);
console.log(`wrote ${join(dir, "mark.svg")} and icon.svg (${markTiles().length} tiles, ramp ${RAMP.join(" ")})`);
