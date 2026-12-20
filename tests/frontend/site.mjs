// 測試共用：受測網站根目錄與頁面清單。
// SITE_ROOT 可指定其他 checkout，例如修正前的版本，以確認測試能偵測錯誤。
import path from "node:path";

export const SITE_ROOT = path.resolve(
  process.env.SITE_ROOT || path.join(import.meta.dirname, "..", "..")
);

export const DCCS_PAGE = "DCCS_single/index.html";

// 010 範圍：學生單人登入打得開的 11 個頁面，共用登入驗證。
export const GUARDED_PAGES = [
  "Select/index.html",
  "Tutorial/DCCS_tutorial.html",
  "Tutorial/DAT_tutorial.html",
  "EFT/tutorial.html",
  "Tutorial/TGame_tutorial.html",
  "Tutorial/InstructionGame_tutorial.html",
  DCCS_PAGE,
  "DAT_single/DAT_single.html",
  "EFT/single.html",
  "TGame_single/index.html",
  "IM_single/index.html",
];

// 兩種模式共用的說明頁（<代號>/tutorial.html）：列在 GUARDED_PAGES、用單人登入測；
// 雙人登入也打得開，所以不在 DOUBLE_PAGES，也不測「進錯模式回選單」。
export const SHARED_TUTORIALS = ["EFT/tutorial.html"];

// 只有雙人登入打得開的頁面。
export const DOUBLE_PAGES = [
  'Tutorial/DCCS_double_tutorial.html', 'Tutorial/DAT_double_tutorial.html', 'Tutorial/TGame_double_tutorial.html',
  'DCCS_double/index.html', 'DAT_double/DAT_double.html', 'EFT/double.html', 'TGame_double/index.html',
];
