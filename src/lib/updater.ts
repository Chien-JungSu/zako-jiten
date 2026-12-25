/**
 * App 內更新（使用者 2026-12-13 選「一鍵下載安裝」）。後端 `updater.rs` 用 Tauri 更新外掛
 * 檢查公開 repo 最新正式 Release 的 latest.json，簽章驗證後以 passive 模式執行安裝檔並自動重開。
 * 開發版（或沒有更新金鑰的版本）enabled=false，只顯示原因。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

export interface UpdateInfo {
  enabled: boolean;
  reason: string | null;
  current: string;
  available: boolean;
  version: string | null;
  notes: string | null;
  date: string | null;
}

export type UpdatePhase = "idle" | "checking" | "ready" | "latest" | "downloading" | "installing" | "error";

export interface UpdateState {
  phase: UpdatePhase;
  info: UpdateInfo | null;
  error: string | null;
  done: number;
  total: number;
  /** 上次檢查時間（毫秒） */
  checkedAt: number | null;
  /** 「有新版本」提示已經按掉 */
  dismissed: boolean;
  /** 第幾次安裝失敗：同樣的錯誤再發生一次也要再提示 */
  failures: number;
}

const CHECKED_KEY = "updateCheckedAt";
/** 按過「稍後再說」的版本：自動檢查不再提示（手動檢查照樣提示） */
const SKIPPED_KEY = "updateSkipped";
const AUTO_INTERVAL = 20 * 60 * 60 * 1000;

let state: UpdateState = {
  phase: "idle",
  info: null,
  error: null,
  done: 0,
  total: 0,
  checkedAt: Number(localStorage.getItem(CHECKED_KEY)) || null,
  dismissed: false,
  failures: 0,
};
const subs = new Set<() => void>();
function set(p: Partial<UpdateState>) {
  state = { ...state, ...p };
  subs.forEach((f) => f());
}

export function useUpdate(): UpdateState {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
  );
}

let listening = false;
function listenProgress() {
  if (listening) return;
  listening = true;
  listen<{ done: number; total: number | null }>("update-progress", (e) =>
    set({ done: e.payload.done, total: e.payload.total ?? 0 }),
  ).catch(() => {});
  listen("update-downloaded", () => set({ phase: "installing" })).catch(() => {});
}

/** 檢查更新。manual=false 時（開 App 自動檢查）失敗不顯示錯誤。 */
export async function checkUpdate(manual: boolean): Promise<UpdateInfo | null> {
  if (state.phase === "checking" || state.phase === "downloading" || state.phase === "installing") return state.info;
  set({ phase: "checking", error: null, dismissed: manual ? false : state.dismissed });
  try {
    const info = await invoke<UpdateInfo>("update_check");
    const now = Date.now();
    if (info.enabled) localStorage.setItem(CHECKED_KEY, String(now));
    const skipped = !manual && !!info.version && localStorage.getItem(SKIPPED_KEY) === info.version;
    set({ dismissed: state.dismissed || skipped, info, phase: !info.enabled ? "idle" : info.available ? "ready" : "latest", checkedAt: info.enabled ? now : state.checkedAt });
    return info;
  } catch (e) {
    set({ phase: manual ? "error" : "idle", error: manual ? String(e) : null });
    return null;
  }
}

/** 開 App 後自動檢查：設定開著、距上次檢查超過 20 小時才查。 */
export async function autoCheckUpdate(enabled: boolean) {
  if (!enabled) return;
  if (state.checkedAt && Date.now() - state.checkedAt < AUTO_INTERVAL) return;
  await checkUpdate(false);
}

/** 下載並安裝。成功時安裝程式接手、App 會自動關閉並在裝好後重開。 */
export async function installUpdate() {
  if (state.phase === "downloading" || state.phase === "installing") return;
  listenProgress();
  set({ phase: "downloading", done: 0, total: 0, error: null, dismissed: false });
  try {
    await invoke("update_install");
    set({ phase: "installing" });
  } catch (e) {
    set({ phase: "error", error: String(e), failures: state.failures + 1 });
  }
}

/** 收起提示；skip＝按了「稍後再說」，這一版之後自動檢查也不再提示。 */
export function dismissUpdate(skip = false) {
  if (skip && state.info?.version) localStorage.setItem(SKIPPED_KEY, state.info.version);
  set({ dismissed: true });
}

export function updatePercent(s: UpdateState): number | null {
  return s.total > 0 ? Math.min(100, Math.round((s.done / s.total) * 100)) : null;
}

export function fmtMB(n: number): string {
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
