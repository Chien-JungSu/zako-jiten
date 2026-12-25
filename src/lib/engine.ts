import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { resetVoicevoxCheck } from "./tts";

export type EngineStatus =
  | { state: "running"; version: string; managed: boolean }
  | { state: "installed"; path: string }
  | { state: "not_installed" }
  | { state: "unsupported" };

export interface EngineView {
  status: EngineStatus | null;
  busy: boolean;
  phase: string | null;
  done: number;
  total: number;
  error: string | null;
  /** 這次執行期間背景下載安裝完成（用來顯示「安裝完成」通知列） */
  justInstalled: boolean;
}

let view: EngineView = { status: null, busy: false, phase: null, done: 0, total: 0, error: null, justInstalled: false };
let downloading = false;
const subs = new Set<(v: EngineView) => void>();
const set = (p: Partial<EngineView>) => {
  // 引擎剛啟動或剛移除：朗讀不要再沿用一分鐘內的舊連線結果
  if (p.status && p.status.state !== view.status?.state) resetVoicevoxCheck();
  view = { ...view, ...p };
  subs.forEach((f) => f(view));
};

let listening = false;
function ensureListener() {
  if (listening) return;
  listening = true;
  listen<{ phase: string; done: number; total: number }>("voicevox-progress", (e) =>
    {
      if (e.payload.phase === "下載中" || e.payload.phase === "解壓縮中") downloading = true;
      set({ phase: e.payload.phase, done: e.payload.done, total: e.payload.total });
    },
  );
}

export async function refreshEngine() {
  const status = await invoke<EngineStatus>("voicevox_status").catch(() => null);
  set({ status });
  return status;
}

/** 開 App 時呼叫：已安裝就啟動；沒裝且允許自動下載就下載後啟動。 */
export async function ensureEngine(autoDownload: boolean) {
  if (view.busy) return;
  ensureListener();
  set({ busy: true, error: null, phase: null });
  try {
    downloading = false;
    const status = await invoke<EngineStatus>("voicevox_ensure", { autoDownload });
    set({ status });
    // 背景下載裝好了：視窗內顯示通知列，視窗不在前景時另外送系統通知
    if (downloading && status?.state === "running") {
      set({ justInstalled: true });
      notifyInstalled();
    }
  } catch (e) {
    set({ error: String(e) });
    await refreshEngine();
  } finally {
    set({ busy: false, phase: null });
  }
}

/** 解除安裝後：之前的啟動錯誤不再有意義，收掉提示。 */
export function clearEngineError() {
  set({ error: null });
}

export function dismissInstalled() {
  set({ justInstalled: false });
}

async function notifyInstalled() {
  if (document.hasFocus()) return;
  try {
    const n = await import("@tauri-apps/plugin-notification");
    let ok = await n.isPermissionGranted();
    if (!ok) ok = (await n.requestPermission()) === "granted";
    if (ok) n.sendNotification({ title: "ZAKO辞典", body: "VOICEVOX 安裝完成，朗讀已改用 VOICEVOX:ずんだもん。" });
  } catch {
    /* 系統通知失敗不影響使用，視窗內仍有通知列 */
  }
}

export function useEngine(): EngineView {
  const [v, setV] = useState(view);
  useEffect(() => {
    subs.add(setV);
    return () => {
      subs.delete(setV);
    };
  }, []);
  return v;
}

export function progressText(v: EngineView): string {
  if (!v.phase) return "準備中…";
  if (v.total > 0 && v.phase !== "啟動中") {
    const pct = Math.floor((v.done / v.total) * 100);
    const size = v.phase === "下載中" ? `（${(v.done / 1e9).toFixed(2)} / ${(v.total / 1e9).toFixed(2)} GB）` : "";
    return `${v.phase} ${pct}%${size}`;
  }
  return v.phase === "啟動中" ? "啟動朗讀引擎中…" : v.phase;
}
