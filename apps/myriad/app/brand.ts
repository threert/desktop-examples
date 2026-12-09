// Myriad · 万象: palette, type and words (the system locale picks Chinese or English).
import { desktop } from "../../../packages/shell/index.ts";

export const FONT = `system-ui, -apple-system, "PingFang SC", "Helvetica Neue", sans-serif`;
export const INK = 0x05060d;
export const TEXT = "rgba(245,238,223,0.92)";
export const TEXT_DIM = "rgba(245,238,223,0.58)";
export const TEXT_FAINT = "rgba(245,238,223,0.36)";
export const GLASS = "rgba(18,17,34,0.62)";
export const GLASS_EDGE = "rgba(255,255,255,0.10)";
export const ACCENT = "#ffc872";

const locale = (() => { try { return desktop.info().locale || "en-US"; } catch { return "en-US"; } })();
// the system language picks the words; `--scene <name>,zh` / `,en` overrides it (tests, renders)
const flags = (() => { try { return (desktop.info().scene ?? "").split(",").slice(1); } catch { return []; } })();
export const zh = flags.includes("zh") ? true : flags.includes("en") ? false : locale.toLowerCase().startsWith("zh");

const WORDS: Record<string, [string, string]> = {
  name: ["Myriad", "万象"],
  tagline: ["Every photo you have taken, as one galaxy.", "你拍过的每一张照片，汇成一片星河。"],
  galaxy: ["Galaxy", "星河"],
  calendar: ["Seasons", "四季"],
  places: ["Places", "足迹"],
  colour: ["Colour", "色彩"],
  people: ["People", "人物"],
  favourites: ["Favourites", "收藏"],
  photos: ["photos", "张照片"],
  videos: ["videos", "段视频"],
  loading: ["Gathering your photos", "正在汇集你的照片"],
  learning: ["Learning which photos look alike", "正在学习哪些照片相似"],
  colours: ["Reading colours", "正在读取色彩"],
  firstTitle: ["Your photos, as a galaxy", "把你的照片，化作星河"],
  firstBody: [
    "Myriad draws every photo in your library as a star. Nothing leaves this Mac: no account, no network.",
    "万象把图库中的每张照片画成一颗星。\n一切都在这台 Mac 上完成：无需账号，不联网。",
  ],
  allow: ["Show my photos", "显示我的照片"],
  demo: ["Try a sample galaxy", "先看示例星河"],
  deniedTitle: ["Myriad can't see your photos", "万象无法读取你的照片"],
  deniedBody: [
    "Allow it in System Settings › Privacy & Security › Photos, then open Myriad again.",
    "请在“系统设置 › 隐私与安全性 › 照片”中允许万象访问，\n然后重新打开万象。",
  ],
  openSettings: ["Open System Settings", "打开系统设置"],
  emptyTitle: ["No photos yet", "图库里还没有照片"],
  emptyBody: ["Photos you take or import into Photos will appear here as stars.", "你拍摄或导入“照片”的图片会在这里化作星星。"],
  sample: ["Sample galaxy", "示例星河"],
  icloud: ["Downloading from iCloud", "正在从 iCloud 下载"],
  offline: ["Showing the preview (the original is in iCloud)", "显示预览（原图在 iCloud 中）"],
  live: ["LIVE", "实况"],
  hintFly: ["Drag to turn · scroll to move · pinch to dive · click a photo", "拖动旋转 · 双指平移 · 捏合深入 · 点击照片"],
  hintPhoto: ["Esc or click to return · ← → for the next", "Esc 或点击返回 · ← → 切换"],
  unlocated: ["without a place", "无位置"],
  withFaces: ["with people", "有人物"],
  scenery: ["scenery", "风景"],
  tour: ["Tour", "漫游"],
};

export function T(key: keyof typeof WORDS | string): string {
  const w = WORDS[key];
  return w ? w[zh ? 1 : 0] : key;
}

export function fmtCount(n: number): string {
  return n.toLocaleString(zh ? "zh-CN" : "en-US");
}

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(ms: number, withTime = false): string {
  if (!(ms === ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0"), mm = String(d.getMinutes()).padStart(2, "0");
  if (zh) return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日${withTime ? ` ${hh}:${mm}` : ""}`;
  return `${MONTHS_EN[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}${withTime ? ` · ${hh}:${mm}` : ""}`;
}
