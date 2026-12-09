// UI text in the system's language: Chinese for zh, English otherwise.
import { desktop } from "../../../packages/shell/index.ts";

export const zh = (desktop.info().locale || "").toLowerCase().startsWith("zh");

const EN = {
  welcomeTitle: "Your years, on the walls",
  welcomeBody: "Atrium hangs the best of your photos in a sunlit museum: one gallery for every year, chosen on this Mac. Your photos never leave it.",
  allow: "Open the museum",
  demo: "Walk through a demo",
  deniedTitle: "Atrium can't see your photos",
  deniedBody: "To hang your photos, allow Atrium in System Settings › Privacy & Security › Photos, then open Atrium again. Until then, you can walk through a demo museum.",
  settings: "Open System Settings",
  emptyTitle: "Nothing to hang yet",
  emptyBody: "Your library has no photos Atrium can show (screenshots and videos are left out). Take some pictures and come back.",
  hint: "Drag to look  ·  Scroll or W A S D to walk  ·  Click a picture to step up  ·  T  tour  ·  H  help",
  touring: "Tour  ·  Esc or any key to stop",
  earlier: "Earlier",
  live: "LIVE PHOTO",
  near: "near ",
  fetching: "Fetching from iCloud",
  helpTitle: "Getting around",
  help: "Drag\tlook around\nTwo-finger scroll, W A S D, ↑ ↓\twalk (Shift runs)\n← →, Q E\tturn\nPinch\twalk; at a picture, zoom in\nClick a picture\tstep up to it; click again to step back\nClick the floor\twalk there\n← → at a picture\tthe previous / next one\nT or Space\tthe tour, room by room\nEsc\tstep back, stop the tour\nB\thead bob on / off\nF\tfull screen\nH or ?\tthis card",
};
const ZH: typeof EN = {
  welcomeTitle: "把你的岁月挂上墙",
  welcomeBody: "光庭在一座洒满阳光的美术馆里展出你最好的照片：每一年一间展厅，全部在这台 Mac 上挑选。照片从不离开这台电脑。",
  allow: "开启美术馆",
  demo: "先看看示例",
  deniedTitle: "光庭看不到你的照片",
  deniedBody: "要展出你的照片，请在“系统设置 › 隐私与安全性 › 照片”中允许光庭，然后重新打开它。在此之前，可以先逛逛示例美术馆。",
  settings: "打开系统设置",
  emptyTitle: "还没有可以展出的照片",
  emptyBody: "你的图库里没有光庭能展出的照片（截屏和视频不在其中）。拍些照片再回来吧。",
  hint: "拖动环顾  ·  双指滑动或 W A S D 行走  ·  点按照片走近  ·  T 导览  ·  H 帮助",
  touring: "导览中  ·  按 Esc 或任意键停止",
  earlier: "更早",
  live: "实况照片",
  near: "",
  fetching: "正在从 iCloud 获取",
  helpTitle: "怎么逛",
  help: "拖动\t环顾四周\n双指滑动、W A S D、↑ ↓\t行走（按住 Shift 快走）\n← →、Q E\t转身\n双指捏合\t行走；在照片前放大细看\n点按照片\t走近；再点一下退后\n点按地面\t走到那里\n在照片前按 ← →\t上一幅 / 下一幅\nT 或空格\t导览，一间一间看\nEsc\t退后，停止导览\nB\t行走晃动 开 / 关\nF\t全屏\nH 或 ?\t这张卡片",
};

export function t(k: keyof typeof EN): string { return (zh ? ZH : EN)[k]; }

/** "12 April 2019" / "2019年4月12日" */
export function longDate(ms: number): string {
  const d = new Date(ms);
  if (zh) return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  const M = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${d.getDate()} ${M[d.getMonth()]} ${d.getFullYear()}`;
}
