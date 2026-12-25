// 歌詞整理（寓意、學習重點、重點單字、文法）的背景生成（使用者 2026-12-15 notes 修復規格）。
// 原本翻譯完才用主力模型一次寫完三段（送整首歌詞＋翻譯、上限 8000），整首歌要等它寫完才算完成。
// 現在：逐行翻譯一完成歌詞卡就算完成；四段各自是一個小請求，同時在背景跑、誰先好先顯示，
// 單段失敗只重試那一段。每段 60 秒逾時；逾時、速率限制或伺服器忙時等一下重試（最多 2 次，不會無限重試）。
// 同時最多 2 個請求（全 App 共用），依寓意→重點→單字→文法的順序排隊。
// 結果存進詳細內容（隨詞條快取），並記下歌詞版本 v（歌詞＋譯文的雜湊）：版本對不上的舊結果不顯示、重新產生；
// 回來的結果寫入前再讀一次詞條，版本變了（重新翻譯、清除後重查）或已被新一輪取代就丟掉，不會蓋掉新內容。
// 只有按「重新整理」才重跑。
import { useEffect, useState } from "react";
import { api, parseJson, recordTiming, streamAI } from "./api";
import { canResume, Route } from "./fallback";
import { FormatError, isFormatError } from "./jsonfix";
import { LYRICS_GRAMMAR_SYSTEM, LYRICS_POINTS_SYSTEM, LYRICS_SUMMARY_SYSTEM, LYRICS_VOCAB_SYSTEM } from "./prompts";
import { lyricsPrefer, tokenLimit } from "./settings";
import { canonIndex, isInterjectionLine, LyricsCore, parseLyrics, patchDetail, resolveLines } from "./lyrics";

export const NOTE_TYPES = ["summary", "points", "vocab", "grammar"] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

export const NOTE_LABELS: Record<NoteType, string> = {
  summary: "整首歌的寓意",
  points: "學習重點",
  vocab: "重點單字",
  grammar: "文法",
};

/** 每段的系統提示詞、輸出上限（思考型模型的思考 token 也算在內，所以比實際輸出多留一些）與項目上限 */
const SPEC: Record<NoteType, { system: string; max: number; items?: number }> = {
  summary: { system: LYRICS_SUMMARY_SYSTEM, max: 1500 },
  points: { system: LYRICS_POINTS_SYSTEM, max: 1500, items: 5 },
  vocab: { system: LYRICS_VOCAB_SYSTEM, max: 3000, items: 8 },
  grammar: { system: LYRICS_GRAMMAR_SYSTEM, max: 3000, items: 8 },
};

/** 每段逾時（毫秒） */
export const NOTE_TIMEOUT = 60_000;
const RETRIES = 2;
/** 同時最多幾個整理請求（使用者 2026-12-15 補充：最多 2 個） */
export const NOTE_PARALLEL = 2;
let running = 0;
const waiting: (() => void)[] = [];
/** 取得一個請求名額；排隊依呼叫順序（startNotes 依寓意→重點→單字→文法排入） */
function acquire(signal: AbortSignal): Promise<() => void> {
  return new Promise((res, rej) => {
    const go = () => {
      if (signal.aborted) {
        rej(new DOMException("已取消", "AbortError"));
        next();
        return;
      }
      running++;
      let done = false;
      res(() => {
        if (done) return;
        done = true;
        running--;
        next();
      });
    };
    if (running < NOTE_PARALLEL) go();
    else waiting.push(go);
  });
}
function next() {
  while (running < NOTE_PARALLEL && waiting.length) waiting.shift()!();
}

/** 歌詞版本：歌名、演唱者、每行原文與譯文的雜湊（FNV-1a）。整理結果綁這個版本。 */
export function lyricsVersion(c: LyricsCore, detail: string): string {
  const { lines } = resolveLines(c, parseLyrics(detail.replace("<!--partial-->", ""), true));
  const src = [c.title, c.artist, ...c.lines.map((l, i) => `${l}\u0001${lines.get(i)?.zh ?? ""}`)].join("\u0002");
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** 存著的一段是否屬於目前的歌詞版本（2026-12-15 以前存的沒有 v，當作同一版） */
export const sameVersion = (obj: any, v: string) => !obj?.v || obj.v === v;

export interface NoteState {
  status: "running" | "error" | "done";
  /** 存進詳細內容的那一行（{type, text|items, terms}） */
  obj?: any;
  error?: string;
  /** 第幾次嘗試（重試時顯示） */
  attempt?: number;
  /** 等待請求名額中（同時最多 NOTE_PARALLEL 個） */
  queued?: boolean;
  /** 上一次嘗試失敗的原因（自動重試中顯示，讓使用者知道為什麼在重試） */
  lastError?: string;
  /** 自動重試前的等待：幾點（Date.now()）重新送出 */
  retryAt?: number;
  /** 最多嘗試幾次（第一次＋自動重試） */
  maxAttempts?: number;
}

interface Notes {
  entryId: number;
  /** 這一輪的歌詞版本；重新整理或版本變了會換一輪（gen），舊一輪的結果不寫入 */
  v: string;
  gen: number;
  title: string;
  states: Map<NoteType, NoteState>;
  ctl: AbortController;
  t0: number;
}

const NOTES = new Map<number, Notes>();
const LISTENERS = new Map<number, Set<() => void>>();
const notify = (id: number) => LISTENERS.get(id)?.forEach((f) => f());

/** 判斷可以重試的錯誤：逾時、速率限制、伺服器忙或故障（含 Gemini 的「high demand」）、AI 回傳格式不對 */
export const retriable = (e: any) =>
  isFormatError(e) ||
  /逾時|速率限制|太頻繁|429|rate.?limit|too many|過載|overload|529|503|502|500|504|伺服器|暫時|high demand|try again|unavailable|capacity|串流中斷|連線/i.test(String(e?.message ?? e));
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      rej(new DOMException("已取消", "AbortError"));
    });
  });

/** 送給整理的輸入：只有不重複的歌詞行＋中文翻譯（副歌只送一次，狀聲詞行不送）。 */
export function notesInput(c: LyricsCore, detail: string): string {
  const parsed = parseLyrics(detail.replace("<!--partial-->", ""), true);
  const { lines } = resolveLines(c, parsed);
  const canon = canonIndex(c);
  const rows: string[] = [];
  c.lines.forEach((l, i) => {
    if (!l || canon[i] !== i || isInterjectionLine(l)) return;
    const zh = lines.get(i)?.zh;
    rows.push(zh ? `${l} → ${zh}` : l);
  });
  return `歌名：${c.title}（演唱：${c.artist}）\n\n${rows.join("\n")}`;
}

/** 每段項目的必要欄位（缺了這個欄位的項目不採用） */
const ITEM_KEY: Partial<Record<NoteType, string>> = { points: "text", vocab: "word", grammar: "pattern" };

/** 檢查 AI 回傳的格式並限制長度、項目數；格式不對丟 FormatError（自動重試） */
export function shape(type: NoteType, out: any): any {
  if (!out || typeof out !== "object") throw new FormatError("不是 JSON 物件");
  const terms = Array.isArray(out.terms) ? out.terms.filter((t: any) => t && typeof t.ja === "string" && typeof t.reading === "string") : [];
  if (type === "summary") {
    const raw = out.text ?? out.summary;
    const text = (Array.isArray(raw) ? raw.join("\n") : String(raw ?? "")).trim();
    if (!text) throw new FormatError("寓意的 text 是空的");
    return { type, text, terms };
  }
  // 模型偶爾把陣列放在別的名稱底下（vocab、grammar、points…），或直接給陣列
  const list = Array.isArray(out.items) ? out.items : Array.isArray(out[type]) ? out[type] : (Object.values(out).find(Array.isArray) as any[] | undefined) ?? [];
  const key = ITEM_KEY[type]!;
  const items = list
    .map((x: any) => (type === "points" && typeof x === "string" ? { text: x, terms: [] } : x))
    .filter((x: any) => x && typeof x === "object" && typeof x[key] === "string" && x[key].trim())
    .slice(0, SPEC[type].items);
  if (!items.length) throw new FormatError(list.length ? `項目缺少必要欄位「${key}」` : "沒有列出任何項目（items 是空的）");
  return { type, items, terms };
}

async function runOne(n: Notes, type: NoteType, input: string, gen: number) {
  const st: NoteState = { status: "running", attempt: 1, maxAttempts: RETRIES + 1 };
  n.states.set(type, st);
  notify(n.entryId);
  const stale = () => n.ctl.signal.aborted || NOTES.get(n.entryId) !== n || n.gen !== gen;
  const route = new Route();
  for (let attempt = 1; ; attempt++) {
    st.attempt = attempt;
    notify(n.entryId);
    st.queued = true;
    notify(n.entryId);
    const release = await acquire(n.ctl.signal);
    st.queued = false;
    notify(n.entryId);
    if (stale()) return release();
    // 每段自己的逾時：時間到就取消這次請求（和整個工作的取消分開）
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    n.ctl.signal.addEventListener("abort", stop);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, NOTE_TIMEOUT);
    try {
      const text = await streamAI({
        system: SPEC[type].system,
        messages: [{ role: "user", content: input }],
        json: true,
        label: `lyrics_${type}`,
        maxTokens: Math.min(tokenLimit("detail"), SPEC[type].max),
        prefer: lyricsPrefer(),
        signal: ctl.signal,
        route,
      });
      const obj = { ...shape(type, parseJson<any>(text)), v: n.v };
      if (stale()) return;
      // 存進詳細內容：同一段只留一份（重新整理時取代舊的）。寫入前確認詞條的歌詞版本沒變，變了就丟掉這次結果
      let dropped = false;
      await patchDetail(n.entryId, (raw, fresh) => {
        if (!fresh || (fresh.kind as string) !== "lyrics" || lyricsVersion(fresh.core as LyricsCore, raw) !== n.v || stale()) {
          dropped = true;
          return null;
        }
        return replaceSection(raw, type, obj);
      });
      if (dropped) {
        // 歌詞版本變了（例如重新翻譯）：這次結果作廢，照新版本重新整理（新的一輪，舊狀態不再使用）
        if (!stale()) setTimeout(() => startNotes(n.entryId).catch(() => {}), 0);
        return;
      }
      st.status = "done";
      st.obj = obj;
      st.error = undefined;
      st.lastError = undefined;
      st.retryAt = undefined;
      notify(n.entryId);
      return;
    } catch (e: any) {
      const err = timedOut ? new Error(`超過 ${NOTE_TIMEOUT / 1000} 秒沒有完成（逾時）`) : e;
      if (stale()) return;
      release();
      // 還有沒試過的模型：馬上換過去，不算一次重試
      if (canResume(err, route)) {
        attempt--;
        continue;
      }
      if (attempt <= RETRIES && retriable(err)) {
        // 逾時、速率限制、伺服器忙或格式不對：等一下再試這一段（2 秒、4 秒）；畫面顯示上次失敗的原因與倒數
        const wait = 2000 * 2 ** (attempt - 1);
        st.lastError = String(err?.message ?? err);
        st.retryAt = Date.now() + wait;
        notify(n.entryId);
        await sleep(wait, n.ctl.signal);
        st.retryAt = undefined;
        continue;
      }
      st.status = "error";
      st.error = String(err?.message ?? err);
      st.retryAt = undefined;
      notify(n.entryId);
      return;
    } finally {
      release();
      clearTimeout(timer);
      n.ctl.signal.removeEventListener("abort", stop);
    }
  }
}

/** 把某一段換成新的內容（沒有就加在最後）；保留 partial 標記 */
export function replaceSection(raw: string, type: string, obj: any): string {
  const partial = raw.includes("<!--partial-->");
  const rows = raw
    .replace("<!--partial-->", "")
    .split("\n")
    .filter((r) => {
      const t = r.trim();
      if (!t) return false;
      try {
        return JSON.parse(t)?.type !== type;
      } catch {
        return true;
      }
    });
  if (obj) rows.push(JSON.stringify(obj));
  return rows.join("\n") + "\n" + (partial ? "<!--partial-->" : "");
}

/**
 * 開始整理（逐行翻譯完成後呼叫；歌詞卡打開時也會呼叫，補還沒有的段落）。
 * only：只跑這幾段（單段重試）；refresh：丟掉已存的內容重跑。
 */
export async function startNotes(entryId: number, opts: { only?: NoteType[]; refresh?: boolean } = {}): Promise<void> {
  const e = await api.get(entryId);
  if (!e || (e.kind as string) !== "lyrics" || !e.detail || e.detail.includes("<!--partial-->")) return;
  const c = e.core as LyricsCore;
  const v = lyricsVersion(c, e.detail);
  let n = NOTES.get(entryId);
  // 歌詞版本變了（重新翻譯）或重新整理：換新的一輪，舊一輪還在跑的請求取消、結果不寫入
  if (!n || n.v !== v || opts.refresh) {
    n?.ctl.abort();
    n = { entryId, v, gen: (n?.gen ?? 0) + 1, title: c.title, states: new Map(), ctl: new AbortController(), t0: Date.now() };
    NOTES.set(entryId, n);
  }
  const { sections } = parseLyrics(e.detail, true);
  const cached = (t: NoteType) => sections.has(t) && sameVersion(sections.get(t), v);
  const want = opts.only ?? [...NOTE_TYPES];
  const todo: NoteType[] = [];
  for (const t of NOTE_TYPES) {
    const st = n.states.get(t);
    if (st?.status === "running") continue;
    if (want.includes(t) && (opts.refresh || opts.only || !cached(t))) todo.push(t);
    else if (cached(t) && st?.status !== "done") n.states.set(t, { status: "done", obj: sections.get(t) });
  }
  if (!todo.length) return notify(entryId);
  if ([...n.states.values()].every((s) => s.status !== "running")) n.t0 = Date.now();
  const input = notesInput(c, e.detail);
  const t0 = performance.now();
  // 依寓意→重點→單字→文法的順序排隊（runOne 同步排入名額佇列）
  const runs = todo.map((t) => runOne(n!, t, input, n!.gen));
  notify(entryId);
  await Promise.allSettled(runs);
  if (n.ctl.signal.aborted || NOTES.get(entryId) !== n) return;
  if ([...n.states.values()].some((s) => s.status === "running")) return;
  const errors = NOTE_TYPES.filter((t) => n!.states.get(t)?.status === "error");
  if (!errors.length && todo.length === NOTE_TYPES.length) recordTiming("lyrics_notes", performance.now() - t0);
  // 沒有人在看時用彈窗通知（完成或失敗）
  if (!(LISTENERS.get(entryId)?.size ?? 0))
    window.dispatchEvent(
      new CustomEvent("bg-job", {
        detail: {
          key: `lyrics-notes:${entryId}`,
          entryId,
          title: c.title,
          ok: !errors.length,
          error: errors.length ? `${errors.map((t) => NOTE_LABELS[t]).join("、")}沒有產生出來（${n.states.get(errors[0])?.error ?? ""}）` : null,
          truncated: false,
        },
      }),
    );
}

/** 重新整理：四段全部重跑 */
export const refreshNotes = (entryId: number) => startNotes(entryId, { refresh: true });
/** 單段重試 */
export const retryNote = (entryId: number, type: NoteType) => startNotes(entryId, { only: [type] });

/** 停掉並忘記一首歌的整理（歌詞換成日文版後重新產生） */
export function dropNotes(entryId: number) {
  NOTES.get(entryId)?.ctl.abort();
  NOTES.delete(entryId);
  LISTENERS.get(entryId)?.forEach((f) => f());
}

/** 清除資料後：停掉所有整理 */
export function clearNotes() {
  NOTES.forEach((n) => n.ctl.abort());
  NOTES.clear();
  LISTENERS.forEach((s) => s.forEach((f) => f()));
}

/** 歌詞卡用：訂閱整理的狀態；ready（逐行翻譯完成）時開始補還沒有的段落。 */
export function useLyricsNotes(entryId: number, ready: boolean): Map<NoteType, NoteState> {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((x) => x + 1);
    if (!LISTENERS.has(entryId)) LISTENERS.set(entryId, new Set());
    LISTENERS.get(entryId)!.add(f);
    return () => {
      LISTENERS.get(entryId)?.delete(f);
    };
  }, [entryId]);
  useEffect(() => {
    if (ready) startNotes(entryId).catch(() => {});
  }, [entryId, ready]);
  return NOTES.get(entryId)?.states ?? new Map();
}

/** PDF 選項彈窗用：目前各段狀態（沒開始過的算 pending） */
export const notesState = (entryId: number) => NOTES.get(entryId)?.states;
