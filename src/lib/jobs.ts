// 詞條內容的背景生成（使用者 2026-12-15 規格 E）：
// 生成中離開詞條不取消，回到詞條時接著顯示目前進度；等待秒數以這次生成開始的時間為準。
// 沒有人在看的時候完成或失敗，送出 bg-job 事件，由 App 用彈窗通知（不強制跳轉）。
import { useEffect, useState } from "react";
import { TRUNCATED_MSG } from "./api";

export type Runner = (onText: (t: string) => void, partial: string, signal: AbortSignal) => Promise<string>;

export interface JobState {
  text: string;
  streaming: boolean;
  error: string | null;
  /** 這次生成開始的時間（Date.now()） */
  t0: number;
}

interface Job extends JobState {
  key: string;
  title: string;
  entryId: number;
  runner: Runner;
  ctl: AbortController;
  /** 完成時不通知（歌詞：翻譯完接著在背景整理，由整理完成時通知） */
  quiet: boolean;
}

const JOBS = new Map<string, Job>();
/** 每個 key 正在看的畫面（訂閱者），和工作本身分開存，工作重開時不會掉訂閱 */
const LISTENERS = new Map<string, Set<() => void>>();
const viewers = (key: string) => LISTENERS.get(key)?.size ?? 0;

export interface JobNotice {
  key: string;
  entryId: number;
  title: string;
  ok: boolean;
  error: string | null;
  truncated: boolean;
}

const notify = (j: Job) => LISTENERS.get(j.key)?.forEach((f) => f());

/** 開始（或從 partial 接著）生成。同一個 key 正在跑時不重開。 */
export function runJob(key: string, title: string, entryId: number, runner: Runner, partial: string, restart = false, quiet = false): void {
  const old = JOBS.get(key);
  if (old?.streaming && !restart) return;
  old?.ctl.abort();
  const ctl = new AbortController();
  const j: Job = {
    key,
    title,
    entryId,
    runner,
    ctl,
    quiet,
    text: partial,
    streaming: true,
    error: null,
    t0: Date.now(),
  };
  JOBS.set(key, j);
  notify(j);
  runner(
    (t) => {
      if (JOBS.get(key) !== j) return;
      j.text = t;
      notify(j);
    },
    partial,
    ctl.signal,
  )
    .then((t) => {
      if (JOBS.get(key) !== j) return;
      j.text = t;
      j.streaming = false;
      notify(j);
      if (!viewers(key) && !j.quiet) fire(j, true);
    })
    .catch((e) => {
      if (JOBS.get(key) !== j || e?.name === "AbortError") return;
      j.error = String(e?.message ?? e);
      j.streaming = false;
      notify(j);
      // 被輸出上限截斷：不管有沒有人在看都彈窗詢問（前往設定或繼續生成）
      if (j.error === TRUNCATED_MSG || !viewers(key)) fire(j, false);
    });
}

function fire(j: Job, ok: boolean) {
  const d: JobNotice = { key: j.key, entryId: j.entryId, title: j.title, ok, error: j.error, truncated: j.error === TRUNCATED_MSG };
  window.dispatchEvent(new CustomEvent<JobNotice>("bg-job", { detail: d }));
}

/** 從目前內容接著生成（彈窗的「繼續生成」、錯誤框的重試）。 */
export function retryJob(key: string) {
  const j = JOBS.get(key);
  if (j && !j.streaming) runJob(key, j.title, j.entryId, j.runner, j.text, true, j.quiet);
}

export const jobState = (key: string): JobState | undefined => JOBS.get(key);

/** 停掉並忘記一個工作（歌詞換成日文版後，舊的翻譯工作作廢）。 */
export function dropJob(key: string) {
  JOBS.get(key)?.ctl.abort();
  JOBS.delete(key);
}

/** 清除資料後：停掉所有背景生成。 */
export function clearJobs() {
  JOBS.forEach((j) => j.ctl.abort());
  JOBS.clear();
}

/**
 * 元件用：訂閱某個詞條的生成。沒有在跑的工作時呼叫 start()（完整的條目由呼叫端直接給內容，不開工作）。
 * 離開（卸載）時不取消。
 */
export function useJob(key: string, start: () => { text: string } | null) {
  const [, tick] = useState(0);
  const [fixed, setFixed] = useState<string | null>(null);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    if (!LISTENERS.has(key)) LISTENERS.set(key, new Set());
    LISTENERS.get(key)!.add(f);
    setFixed(null);
    const j = JOBS.get(key);
    // 上次的工作已經完成：直接用它的內容；沒有工作：照條目現況決定要不要開始
    if (j && !j.streaming && !j.error) setFixed(j.text);
    else if (!j) {
      const done = start();
      setFixed(done ? done.text : null);
    }
    tick((n) => n + 1);
    return () => {
      LISTENERS.get(key)?.delete(f);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const j = JOBS.get(key);
  if (j && (j.streaming || j.error || fixed === null)) return { text: j.text, streaming: j.streaming, error: j.error, t0: j.t0 };
  return { text: fixed ?? "", streaming: false, error: null, t0: Date.now() };
}
