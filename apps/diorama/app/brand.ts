// Diorama's identity: the palette, the type, the strings (Chinese for zh locales, English otherwise)
// and the mark (three stacked stage flats under a low sun) drawn with Canvas 2D for the splash and
// the access screens. The SVG master of the same mark is apps/diorama/brand/logo.svg.

export const FONT = `"SF Pro Display", system-ui, "PingFang SC", sans-serif`;
export const FONT_ZH = `"PingFang SC", system-ui, sans-serif`;

/** sRGB hex */
export const PALETTE = {
  night: "#070a12",   // the space the dioramas float in
  ink: "#0e1424",     // flats, back
  dusk: "#26304d",    // flats, middle
  mist: "#9fb0d4",    // cool text, rules
  paper: "#f3ece0",   // warm white text
  amber: "#ffb35a",   // the light (sun, lamp, accents)
  coral: "#ff7f5c",   // the light's warm edge
};

export type Lang = "zh" | "en";
const STRINGS = {
  title: { en: "Diorama", zh: "景深" },
  subtitle: { en: "Step into your portraits", zh: "走进你的人像照片" },
  loading: { en: "Opening your portraits", zh: "正在打开你的人像照片" },
  askTitle: { en: "Diorama needs your photos", zh: "景深需要访问你的照片" },
  askBody: {
    en: "It turns the Portrait photos on this Mac into small lit stages you can look into. Nothing leaves this Mac.",
    zh: "它把这台 Mac 上的人像照片变成可以探头看进去的小舞台。照片不会离开这台 Mac。",
  },
  askButton: { en: "Allow access", zh: "允许访问" },
  deniedTitle: { en: "Diorama can't see your photos", zh: "景深无法读取你的照片" },
  deniedBody: {
    en: "In System Settings › Privacy & Security › Photos, turn on Diorama, then reopen the app.",
    zh: "在“系统设置 › 隐私与安全性 › 照片”中允许“景深”，然后重新打开应用。",
  },
  demoButton: { en: "Show the demo stages", zh: "看看示例舞台" },
  settingsButton: { en: "Open Settings", zh: "打开系统设置" },
  emptyTitle: { en: "No Portrait photos yet", zh: "还没有人像照片" },
  emptyBody: {
    en: "Diorama works with photos taken in Portrait mode on iPhone: they carry depth. Here are a few made-up stages meanwhile.",
    zh: "景深使用 iPhone 人像模式拍的照片：它们带有景深信息。先看看几个虚构的舞台吧。",
  },
  demo: { en: "Demo stages: made up, not your photos", zh: "示例舞台：虚构场景，不是你的照片" },
  live: { en: "LIVE", zh: "实况" },
  downloading: { en: "From iCloud", zh: "正在从 iCloud 下载" },
  hintBrowse: { en: "browse", zh: "浏览" },
  hintLight: { en: "drag: move the light", zh: "拖动：移动光源" },
  hintZoom: { en: "pinch: step closer", zh: "捏合：走近" },
  hintPlay: { en: "play", zh: "放映" },
  keySpace: { en: "space", zh: "空格" },
  hintLive: { en: "click: play Live", zh: "点按：播放实况" },
  playing: { en: "Playing", zh: "放映中" },
  noDepthFallback: { en: "no depth: gentle tilt", zh: "无景深：轻微倾斜" },
} as const;
export type StringKey = keyof typeof STRINGS;

export function langOf(locale: string): Lang {
  return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}
export function t(lang: Lang, key: StringKey): string {
  return STRINGS[key][lang];
}

export function formatDate(ms: number, lang: Lang): string {
  if (!(ms > 0)) return "";
  const d = new Date(ms);
  if (lang === "zh") return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** The mark (apps/diorama/brand/logo.svg without the icon body): an arched window into a small stage
 *  at dusk, layered hills under a low sun and a person in front with a warm rim. Centred at (cx, cy),
 *  `s` px tall. */
export function drawMark(g: OffscreenCanvasRenderingContext2D, cx: number, cy: number, s: number, alpha = 1) {
  const k = s / 640;
  g.save();
  g.globalAlpha = alpha;
  g.translate(cx - 512 * k, cy - 500 * k);
  g.scale(k, k);
  const win = new Path2D("M222 820 V470 A290 290 0 0 1 802 470 V820 Z");
  const lin = (y0: number, y1: number, stops: [number, string][]) => {
    const gr = g.createLinearGradient(0, y0, 0, y1);
    for (const [o, c] of stops) gr.addColorStop(o, c);
    return gr;
  };
  g.save();
  g.clip(win);
  g.fillStyle = lin(160, 840, [[0, "#2c3368"], [0.42, "#8d5c8e"], [0.68, "#e07a86"], [0.86, "#ffb46c"]]);
  g.fillRect(200, 160, 624, 680);
  const sun = g.createRadialGradient(640, 566, 0, 640, 566, 160);
  sun.addColorStop(0, "#fff4d6"); sun.addColorStop(0.46, "#ffd59a"); sun.addColorStop(0.5, "rgba(255,182,110,0.55)"); sun.addColorStop(1, "rgba(255,138,92,0)");
  g.fillStyle = sun;
  g.fillRect(480, 406, 320, 320);
  g.fillStyle = lin(560, 840, [[0, "#9a74a6"], [1, "#6c5590"]]);
  g.fill(new Path2D("M200 610 C 290 560, 360 590, 430 570 S 560 520, 640 575 S 760 560, 824 585 V840 H200 Z"));
  g.fillStyle = lin(620, 840, [[0, "#5e4c88"], [1, "#3d3268"]]);
  g.fill(new Path2D("M200 670 C 280 640, 350 665, 440 650 S 600 615, 700 655 S 790 640, 824 650 V840 H200 Z"));
  g.fillStyle = lin(690, 840, [[0, "#2f2856"], [1, "#1a1636"]]);
  g.fill(new Path2D("M200 735 C 300 705, 380 730, 480 718 S 640 690, 740 722 S 800 715, 824 720 V840 H200 Z"));
  const who = new Path2D("M300 840 C 304 768, 340 726, 404 708 C 432 700, 446 690, 452 670 L 456 646 C 428 632, 412 604, 412 572 C 412 552, 418 534, 430 520 C 418 508, 414 490, 422 474 C 432 456, 456 450, 474 460 C 484 456, 496 454, 508 456 C 552 462, 580 500, 578 548 C 577 586, 562 620, 534 640 L 540 668 C 546 688, 562 698, 590 706 C 650 722, 684 764, 690 840 Z");
  const pg = g.createLinearGradient(300, 0, 690, 0);
  pg.addColorStop(0, "#0d1124"); pg.addColorStop(1, "#1b1d3c");
  g.fillStyle = pg;
  g.fill(who);
  g.save();
  g.clip(who);
  g.lineWidth = 12;
  g.strokeStyle = "rgba(255,208,138,0.95)";
  g.stroke(new Path2D("M534 640 C 562 620, 577 586, 578 548 C 580 500, 552 462, 508 456"));
  g.lineWidth = 10;
  g.strokeStyle = "rgba(255,180,108,0.7)";
  g.stroke(new Path2D("M540 668 C 546 688, 562 698, 590 706 C 650 722, 684 764, 690 840"));
  g.restore();
  g.fillStyle = lin(180, 820, [[0, "#3a3466"], [0.6, "#7a4f72"], [1, "#a8656e"]]);
  g.fill(new Path2D("M222 820 V470 A290 290 0 0 1 512 180 A262 270 0 0 0 250 470 V820 Z"));
  g.restore();
  g.lineWidth = 5;
  g.lineCap = "round";
  g.strokeStyle = lin(194, 800, [[0, "rgba(255,192,122,0)"], [0.15, "rgba(255,192,122,0.6)"], [0.75, "rgba(255,192,122,0.95)"], [1, "rgba(255,192,122,0)"]]);
  g.stroke(new Path2D("M802 800 V470 A290 290 0 0 0 600 194"));
  g.restore();
}
