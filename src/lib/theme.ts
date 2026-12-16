import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** 外觀：跟隨系統／亮色／暗色（使用者 2026-12-12 要求）。只換配色，不改排版。 */
export type ThemePref = "system" | "light" | "dark";

export const THEME_OPTIONS: { id: ThemePref; label: string }[] = [
  { id: "system", label: "跟隨系統" },
  { id: "light", label: "亮色" },
  { id: "dark", label: "暗色" },
];

const mq = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let pref: ThemePref = "system";

const resolve = (p: ThemePref) => (p === "system" ? (mq?.matches ? "dark" : "light") : p);

/** 自訂標題列：視窗底色與 DWM 邊框顏色跟著實際的深淺色（後端 frame.rs）。 */
function syncFrame() {
  invoke("window_frame", { dark: resolve(pref) === "dark" }).catch(() => {});
}

/** 套用外觀：<html data-theme="light|dark">；記在 localStorage 讓下次開啟時第一個畫面就用對的顏色（public/theme-init.js）。 */
export function applyTheme(p: ThemePref) {
  pref = p;
  document.documentElement.dataset.theme = resolve(p);
  try {
    localStorage.setItem("theme", p);
  } catch {
    /* ignore */
  }
  // 視窗標題列也跟著換（跟隨系統時交回系統決定）
  getCurrentWindow()
    .setTheme(p === "system" ? null : p)
    .catch(() => {});
  syncFrame();
}

// 跟隨系統時，Windows 切換深淺色立即跟著變
mq?.addEventListener("change", () => {
  if (pref !== "system") return;
  document.documentElement.dataset.theme = resolve("system");
  syncFrame();
});
