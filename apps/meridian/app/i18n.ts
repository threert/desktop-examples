// UI text in the system's language: Chinese for zh, English otherwise.
import { desktop } from "../../../packages/shell/index.ts";

// `--scene ...-zh` / `...-en` forces a language (checks and renders)
const forced = /-(zh|en)\b/.exec(desktop.info().scene ?? "")?.[1];
export const zh = forced ? forced === "zh" : /^zh/i.test(desktop.info().locale || "");

const S = {
  brand: ["Meridian", "经纬"],
  tagline: ["Your photos, where you took them", "照片，回到拍下它的地方"],
  welcomeBody: [
    "Meridian places every photo on the globe where it was taken,\nand draws the journey between them. Everything stays on this Mac.",
    "经纬把每张照片放回地球上拍下它的地方，\n并画出它们之间的旅程。所有内容都只留在这台 Mac 上。",
  ],
  allow: ["Show my photos", "显示我的照片"],
  openSettings: ["Open System Settings", "打开系统设置"],
  deniedTitle: ["Meridian can't see your photos", "经纬无法读取你的照片"],
  deniedBody: [
    "Open System Settings › Privacy & Security › Photos,\nturn on Meridian, then come back here.",
    "请打开 系统设置 › 隐私与安全性 › 照片，\n允许“经纬”访问，然后回到这里。",
  ],
  unavailableTitle: ["No photo library here", "这里没有照片图库"],
  unavailableBody: ["This Mac has no Photos library Meridian can read.", "这台 Mac 上没有经纬能读取的照片图库。"],
  emptyTitle: ["No places yet", "还没有地点"],
  emptyBody: [
    "None of your photos carry a location.\nTurn on Location Services for the Camera to see them here.",
    "你的照片里还没有位置信息。\n在相机中开启定位服务后，它们就会出现在这里。",
  ],
  loading: ["Reading your library…", "正在读取图库…"],
  photos: ["photos", "张照片"],
  photo: ["photo", "张照片"],
  places: ["places", "个地点"],
  trips: ["Trips", "旅程"],
  journey: ["Journey", "足迹"],
  play: ["Play", "播放"],
  estimated: ["estimated location", "位置为推算"],
  estimatedShort: ["estimated", "推算"],
  live: ["LIVE", "实况"],
  downloading: ["Downloading from iCloud…", "正在从 iCloud 下载…"],
  failed: ["Couldn't load this photo", "无法载入这张照片"],
  day: ["Day", "第"],
  dayUnit: ["", "天"],
  days: ["days", "天"],
  km: ["km", "公里"],
  back: ["Back", "返回"],
  replay: ["Replay", "回放"],
  noTrips: ["No trips found yet", "还没有发现旅程"],
  near: ["near", "附近"],
  home: ["Home", "常驻地"],
  demo: ["Demo library", "演示图库"],
  hintGlobe: ["Drag to turn · pinch to zoom · click a place", "拖动旋转 · 捏合缩放 · 点击地点"],
  hintPlace: ["Scroll through time · click a photo · Esc to go back", "滚动浏览时间 · 点击照片 · Esc 返回"],
  hintTrip: ["Space to pause · ← → stops · Esc to stop", "空格暂停 · ← → 切换站点 · Esc 结束"],
  stop: ["Stop", "结束"],
} as const;

export type Key = keyof typeof S;
export const t = (k: Key) => S[k][zh ? 1 : 0];

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Oct 2023" / "2023年10月" */
export function monthYear(ms: number) {
  const d = new Date(ms);
  return zh ? `${d.getFullYear()}年${d.getMonth() + 1}月` : `${MONTHS_EN[d.getMonth()]} ${d.getFullYear()}`;
}
/** "12 Oct 2023" / "2023年10月12日" */
export function dayMonthYear(ms: number) {
  const d = new Date(ms);
  return zh ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日` : `${d.getDate()} ${MONTHS_EN[d.getMonth()]} ${d.getFullYear()}`;
}
export function dateTime(ms: number) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0"), mm = String(d.getMinutes()).padStart(2, "0");
  return `${dayMonthYear(ms)} ${hh}:${mm}`;
}
/** "12–18 Oct 2023" style range */
export function range(a: number, b: number) {
  const A = new Date(a), B = new Date(b);
  if (A.getFullYear() === B.getFullYear() && A.getMonth() === B.getMonth()) {
    if (A.getDate() === B.getDate()) return dayMonthYear(a);
    return zh ? `${A.getFullYear()}年${A.getMonth() + 1}月${A.getDate()}–${B.getDate()}日` : `${A.getDate()}–${B.getDate()} ${MONTHS_EN[A.getMonth()]} ${A.getFullYear()}`;
  }
  if (A.getFullYear() === B.getFullYear()) {
    return zh ? `${A.getFullYear()}年${A.getMonth() + 1}月${A.getDate()}日–${B.getMonth() + 1}月${B.getDate()}日` : `${A.getDate()} ${MONTHS_EN[A.getMonth()]} – ${B.getDate()} ${MONTHS_EN[B.getMonth()]} ${A.getFullYear()}`;
  }
  return `${dayMonthYear(a)} – ${dayMonthYear(b)}`;
}
export function count(n: number) {
  const s = n.toLocaleString ? n.toLocaleString("en-US") : String(n);
  return zh ? `${s} ${t("photos")}` : `${s} ${n === 1 ? t("photo") : t("photos")}`;
}
export function daysText(n: number) { return zh ? `${n} 天` : `${n} ${n === 1 ? "day" : "days"}`; }
export function dayN(n: number) { return zh ? `第 ${n} 天` : `Day ${n}`; }
export const FONT = `system-ui, "PingFang SC", sans-serif`;
