import { clearCooling, coolDown, Route } from "./fallback";
import { isFormatError, parseJsonObject } from "./jsonfix";
import { normalizeCore } from "./coreShape";
import { SEARCH_PLAN_SYSTEM } from "./prompts";
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

export type Provider = "anthropic" | "openai" | "gemini" | "deepseek" | "claude-cli" | "codex-cli" | "gemini-cli" | "agy-cli";

/** cli：在背景執行電腦上已登入的 CLI（不需要 API key）；keyUrl 對 CLI 來說是安裝說明。 */
/** vendor：公司名，介面上以小字顯示在名稱旁（不用全形括號，避免中英混排的大間距）。 */
export const PROVIDERS: {
  id: Provider;
  name: string;
  vendor?: string;
  keyUrl: string;
  cli?: boolean;
  exe?: string;
  note?: string;
  /** 快速安裝會執行的官方指令（只用來顯示給使用者確認，實際指令在後端 cli.rs） */
  install?: string;
  /** Linux 可在終端機複製執行的跨平台套件管理員指令 */
  installLinux?: string;
  installNote?: string;
}[] = [
  { id: "anthropic", name: "Claude", vendor: "Anthropic", keyUrl: "https://console.anthropic.com/settings/keys" },
  { id: "openai", name: "OpenAI", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "gemini", name: "Gemini", vendor: "Google", keyUrl: "https://aistudio.google.com/apikey" },
  { id: "deepseek", name: "DeepSeek", vendor: "深度求索", keyUrl: "https://platform.deepseek.com/api_keys" },
  { id: "claude-cli", name: "Claude Code", keyUrl: "https://code.claude.com/docs/en/setup", cli: true, exe: "claude", install: "winget install --id Anthropic.ClaudeCode -e", installNote: "用 Windows 內建的 winget 安裝。" },
  { id: "codex-cli", name: "Codex CLI", keyUrl: "https://developers.openai.com/codex/cli", cli: true, exe: "codex", install: "npm install -g @openai/codex", installLinux: "npm install -g @openai/codex", installNote: "需要先安裝 Node.js（nodejs.org）。" },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    keyUrl: "https://github.com/google-gemini/gemini-cli",
    cli: true,
    exe: "gemini",
    install: "npm install -g @google/gemini-cli",
    installLinux: "npm install -g @google/gemini-cli",
    installNote: "需要先安裝 Node.js（nodejs.org）。",
    note: "Google 個人帳號登入自 2026-06-18 起已停止服務，需改用付費 API key 或企業方案登入。",
  },
  {
    id: "agy-cli",
    name: "Antigravity",
    vendor: "agy",
    keyUrl: "https://antigravity.google/docs/cli/install",
    cli: true,
    exe: "agy",
    note: "Google 個人帳號（免費、Pro、Ultra）可登入。較舊版本在背景執行時可能沒有輸出，請先執行「agy update」更新。",
  },
];

export const isCli = (p: Provider) => !!PROVIDERS.find((x) => x.id === p)?.cli;

export interface CliStatus {
  provider: Provider;
  name: string;
  path: string | null;
  version: string | null;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** ZAKO先生回覆的日文版（內容相同），朗讀與切換顯示用；只存在本機，不送回給 AI */
  ja?: { text: string; speech: string[]; terms: { ja: string; reading: string }[] } | null;
  /** 回覆被輸出上限截斷（顯示「繼續生成」） */
  truncated?: boolean;
}

export interface Entry<C = any> {
  id: number;
  key: string;
  kind: "word" | "sentence" | "grammar";
  title: string;
  summary: string;
  core: C;
  detail: string | null;
  favorite: boolean;
  created_at: number;
  last_viewed: number;
}

/** 收藏的文法句型（來自句子卡的文法重點）。 */
export interface Grammar {
  id: number;
  pattern: string;
  explain: string;
  terms: { ja: string; reading: string }[];
  example_ja: string;
  example_reading: string;
  example_zh: string;
  /** 例句分詞（同句子卡），用來標振假名與點單字 */
  example_tokens: { text: string; lemma: string | null; reading: string }[];
  /** 句型 JLPT 等級（N5～N1），舊資料為空字串 */
  jlpt: string;
  entry_id: number | null;
  created_at: number;
}

/** 問ZAKO先生的一段對話（存在本機 SQLite）。 */
export interface Chat {
  id: number;
  title: string;
  context: string | null;
  entry_id: number | null;
  /** 通用關聯鍵（例如模擬考題目 "exam:<id>:q:<qid>"） */
  ref_key?: string | null;
  messages: ChatMessage[];
  /** 釘選的對話排在清單最上方 */
  pinned?: boolean;
  created_at: number;
  updated_at: number;
}

export interface TtsSpeakerStyle {
  id: number;
  name: string;
}

export interface TtsSpeaker {
  name: string;
  styles: TtsSpeakerStyle[];
}

export interface ExamRecord {
  id: number;
  seq: number;
  level: string;
  mode: string;
  practice: boolean;
  instant_check: boolean;
  status: "in_progress" | "completed" | string;
  title: string;
  config: any;
  data: any;
  answers: Record<string, any>;
  elapsed_sec: number;
  score: any | null;
  review: any | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

export interface ExamSummary {
  id: number;
  seq: number;
  level: string;
  mode: string;
  practice: boolean;
  instant_check: boolean;
  status: string;
  title: string;
  elapsed_sec: number;
  score: any | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

export interface ExamMistake {
  id: number;
  qkey: string;
  exam_id: number | null;
  exam_seq: number;
  qno: number;
  level: string;
  section: string;
  qtype: string;
  question: any;
  user_choice: number | null;
  correct_choice: number;
  mastered: boolean;
  wrong_count: number;
  created_at: number;
  updated_at: number;
  exam_exists?: boolean;
  exam_title?: string | null;
}

export interface ClearOptions {
  details?: boolean;
  reco?: boolean;
  audio?: boolean;
  history?: boolean;
  favorites?: boolean;
  grammar?: boolean;
  lyrics?: boolean;
  chats?: boolean;
  exams?: boolean;
}

export interface DataSize {
  bytes: number;
  count: number;
}
export type DataSizes = Record<keyof ClearOptions, DataSize> & {
  settings: DataSize;
  /** 資料所在磁碟的可用空間（位元組） */
  free?: number | null;
};

export interface ExportSnapshotOptions {
  favorites?: boolean;
  history?: boolean;
  grammar?: boolean;
  lyrics?: boolean;
  chats?: boolean;
  exams?: boolean;
  settings?: boolean;
  include_details?: boolean;
}

export interface ExportEntry<C = any> {
  id: number;
  key: string;
  kind: "word" | "sentence" | "grammar" | "lyrics";
  title: string;
  summary: string;
  core: C;
  detail: string | null;
  favorite: boolean;
  in_history: boolean;
  created_at: number;
  last_viewed: number;
  aliases: string[];
  dict_accent?: number | null;
}

export interface ExportGrammar extends Grammar {
  key: string;
}

export interface ExportSnapshot {
  favorites: ExportEntry[];
  history: ExportEntry[];
  grammar: ExportGrammar[];
  lyrics: ExportEntry[];
  chats: Chat[];
  exams: ExamRecord[];
  exam_mistakes: ExamMistake[];
  exam_seq: number;
  settings: Record<string, any> | null;
}

export interface ExportFile {
  path: string;
  content: string;
}

export interface ExportSaveRequest {
  files: ExportFile[];
  single_name: string;
  single_ext: "json" | "csv" | "md" | "txt";
  zip_name: string;
}

export interface ExportSaved {
  path: string;
  filename: string;
  bytes: number;
  file_count: number;
}

export interface Cleared {
  details: number;
  entries: number;
  grammar: number;
  lyrics: number;
  chats: number;
  exams: number;
  mistakes: number;
  audio_files: number;
}

export interface InstallInfo {
  download_bytes: number;
  install_bytes: number;
  peak_bytes: number;
  free_bytes: number | null;
  estimated: boolean;
  owned: boolean;
  version: string | null;
}

/**
 * 單字的重音以重音辭典為準（AI 常把平板型說成頭高型等）：查得到就覆寫並標 accent_src = "dict"，
 * 查不到就保留 AI 的重音並標 "ai"（畫面上顯示「未經查證」）。舊條目打開時也會套用。
 */
async function withDictAccent<T extends Entry | null>(e: T): Promise<T> {
  if (e?.core) e.core = normalizeCore(e.core);
  const c: any = e?.core;
  if (!e || !c || c.kind !== "word" || !c.headword || !c.reading) return e;
  const a = await api.accentLookup(c.headword, c.reading, c.pos);
  if (a != null) {
    c.accent = a;
    c.accent_src = "dict";
  } else if (c.accent != null) c.accent_src = "ai";
  return e;
}

// ---------- 串流 ----------

let seq = 0;
const handlers = new Map<string, { onDelta: (t: string) => void; onSearch: (q: string) => void; resolve: (t: string) => void; reject: (e: Error) => void; label: string; json: boolean; truncated?: boolean; t0: number; first?: number }>();

/** 回覆達到輸出上限被截斷時的錯誤訊息（畫面依這個顯示「繼續生成」）。 */
export const TRUNCATED_MSG = "回覆達到輸出上限，被截斷了。";

/**
 * 回覆被輸出上限截斷（使用者 2026-12-15 要求給「繼續生成」按鈕）。只用在非 JSON 的串流：
 * 已輸出的內容照常交給 onDelta，最後以這個錯誤結束，呼叫端保留內容並提供接著寫。
 */
export class TruncatedError extends Error {
  partial: string;
  constructor(partial: string) {
    super(TRUNCATED_MSG);
    this.name = "TruncatedError";
    this.partial = partial;
  }
}

/** 供應商回報的 token 用量（本機 CLI 不回報）。 */
export interface Usage {
  input: number;
  output: number;
  thinking: number;
  truncated: boolean;
}

/** 各功能的累計用量，存在 localStorage（只有數字），設定頁顯示平均值。 */
export interface UsageStat {
  calls: number;
  input: number;
  output: number;
  thinking: number;
  maxOut: number;
  truncated: number;
  /** 有計時的次數、從送出到第一個字的毫秒合計、到完成的毫秒合計（本機 CLI 也有） */
  timed?: number;
  firstMs?: number;
  totalMs?: number;
}
const USAGE_KEY = "aiUsage";

export function usageStats(): Record<string, UsageStat> {
  try {
    return JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function resetUsageStats() {
  localStorage.removeItem(USAGE_KEY);
  window.dispatchEvent(new Event("ai-usage-changed"));
}

function recordUsage(label: string, u: Usage) {
  if (!label) return;
  const all = usageStats();
  const s = all[label] ?? emptyStat();
  s.calls++;
  s.input += u.input;
  s.output += u.output;
  s.thinking += u.thinking;
  s.maxOut = Math.max(s.maxOut, u.output + u.thinking);
  if (u.truncated) s.truncated++;
  all[label] = s;
  saveUsage(all);
  // 被輸出上限截斷：通知畫面提示到設定調高
  if (u.truncated) window.dispatchEvent(new CustomEvent("ai-truncated", { detail: { label } }));
}
const emptyStat = (): UsageStat => ({ calls: 0, input: 0, output: 0, thinking: 0, maxOut: 0, truncated: 0 });

/** 記一次等待時間（毫秒）。key 是功能名（core、detail…），或整段流程（lyrics_find 找歌、lyrics_all 整首翻譯）。 */
export function recordTiming(key: string, totalMs: number, firstMs?: number) {
  if (!key || !(totalMs >= 0)) return;
  const all = usageStats();
  const s = all[key] ?? emptyStat();
  s.timed = (s.timed ?? 0) + 1;
  s.totalMs = (s.totalMs ?? 0) + totalMs;
  s.firstMs = (s.firstMs ?? 0) + (firstMs ?? totalMs);
  all[key] = s;
  saveUsage(all);
}
/** 寫入用量統計；存不進去（空間滿）只是少了統計，不能讓正在跑的回覆跟著中斷。 */
function saveUsage(all: Record<string, UsageStat>) {
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(all));
  } catch {
    /* 略過 */
  }
  window.dispatchEvent(new Event("ai-usage-changed"));
}
let listening: Promise<UnlistenFn[]> | null = null;

function ensureListeners() {
  if (!listening) {
    listening = Promise.all([
      listen<{ id: string; text: string }>("ai-delta", (e) => {
        const h = handlers.get(e.payload.id);
        if (!h) return;
        h.first ??= performance.now();
        h.onDelta(e.payload.text);
      }),
      listen<{ id: string; text: string }>("ai-search", (e) => handlers.get(e.payload.id)?.onSearch(e.payload.text)),
      listen<{ id: string; usage: Usage }>("ai-usage", (e) => {
        const h = handlers.get(e.payload.id);
        if (h) {
          if (e.payload.usage.truncated) h.truncated = true;
          recordUsage(h.label, e.payload.usage);
        }
      }),
      listen<{ id: string; text: string; error: string | null }>("ai-done", (e) => {
        const h = handlers.get(e.payload.id);
        if (!h) return;
        handlers.delete(e.payload.id);
        if (!e.payload.error) {
          const now = performance.now();
          recordTiming(h.label, now - h.t0, (h.first ?? now) - h.t0);
        }
        if (e.payload.error) h.reject(new Error(e.payload.error));
        else if (h.truncated && !h.json) h.reject(new TruncatedError(e.payload.text));
        else h.resolve(e.payload.text);
      }),
    ]);
    // 註冊失敗時下次再試，不要一直沿用失敗的結果
    listening.catch(() => (listening = null));
  }
  return listening;
}

export interface StreamOptions {
  provider: Provider;
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  /** 哪個功能的呼叫（core、detail、chat、ja、reco），用在用量統計與截斷提示 */
  label?: string;
  json?: boolean;
  /** 開放供應商內建的網路搜尋 */
  search?: boolean;
  /** 外接搜尋：使用者的原文查詢（第一個關鍵字）與備用寫法（例如日文字形） */
  searchSeed?: string;
  searchAlts?: string[];
  /** 一定先搜尋（搜尋模式「作品・流行語」）：App 直接用原文搜尋，不經 AI 判斷 */
  forceSearch?: boolean;
  onDelta?: (text: string) => void;
  /** AI 開始網路搜尋時通知（查詢字串可能是空的） */
  onSearch?: (query: string) => void;
  signal?: AbortSignal;
}

/** 真正逐 token 的串流：後端直接轉送供應商的 SSE。 */
export async function streamChat(o: StreamOptions): Promise<string> {
  const aborted = () => new DOMException("已取消", "AbortError");
  // 已經取消的 signal 不會再觸發 abort 事件，要自己檢查，不然取消後照樣送出、照樣計費
  if (o.signal?.aborted) throw aborted();
  await ensureListeners();
  if (o.signal?.aborted) throw aborted();
  const id = `req-${Date.now()}-${seq++}`;
  let onAbort: (() => void) | undefined;
  return new Promise<string>((resolve, reject) => {
    handlers.set(id, { onDelta: o.onDelta ?? (() => {}), onSearch: o.onSearch ?? (() => {}), resolve, reject, label: o.label ?? "", json: !!o.json, t0: performance.now() });
    onAbort = () => {
      handlers.delete(id);
      invoke("ai_cancel", { id }).catch(() => {});
      reject(aborted());
    };
    o.signal?.addEventListener("abort", onAbort, { once: true });
    invoke("ai_stream", {
      id,
      req: {
        provider: o.provider,
        model: o.model,
        system: o.system,
        messages: o.messages,
        max_tokens: o.maxTokens ?? 4096,
        label: o.label ?? null,
        json: o.json ?? false,
        search: o.search ?? false,
        plan_system: o.search ? SEARCH_PLAN_SYSTEM : null,
        search_seed: o.search ? o.searchSeed ?? null : null,
        search_alts: o.search ? o.searchAlts ?? [] : [],
        force_search: !!(o.search && o.forceSearch),
      },
    }).catch((e) => {
      handlers.delete(id);
      reject(new Error(String(e)));
    });
  }).finally(() => {
    // 同一個 signal 會用在很多次呼叫（歌詞分批）：結束後拿掉，取消時才不會再處理已完成的
    if (onAbort) o.signal?.removeEventListener("abort", onAbort);
  });
}

export type AIOptions = Omit<StreamOptions, "provider" | "model"> & {
  /** 換到備援模型時通知（第幾個、供應商、模型） */
  onModel?: (m: { provider: Provider; model: string; index: number }) => void;
  /** 優先使用的模型（例如聊天輸入框旁選的），失敗時照使用順序備援 */
  prefer?: { provider: Provider; model: string } | null;
  /** 同一件工作的多次嘗試共用：再次呼叫時先用還沒試過的模型 */
  route?: Route;
};

/**
 * 依設定的備援順序呼叫 AI：目前的模型失敗（沒 key、額度不足、服務掛掉…）就換下一個，可以跨供應商。
 * 已經把一部分內容交給 onDelta 後才失敗就丟出錯誤，由呼叫端決定怎麼接著寫（見 fallback.ts 的 canResume）；
 * 沒有 onDelta 的呼叫（JSON）畫面上還沒有東西，寫到一半失敗也直接換。
 */
export async function streamAI(o: AIOptions): Promise<string> {
  const { activeModels } = await import("./settings");
  const { chain: all, search } = activeModels(o.prefer);
  const route = o.route ?? new Route();
  const chain = route.start(all);
  const errors: string[] = [];
  for (let i = 0; i < chain.length; i++) {
    const m = chain[i];
    let emitted = false;
    route.use(m);
    try {
      if (i > 0) o.onModel?.({ ...m, index: i });
      const out = await streamChat({
        ...o,
        provider: m.provider,
        model: m.model,
        // 一定要搜尋的查詢（作品・流行語、歌詞找歌名）不受設定的搜尋開關影響
        search: !!o.search && (search || !!o.forceSearch),
        onDelta: (d) => {
          if (o.onDelta && d.trim()) emitted = true;
          o.onDelta?.(d);
        },
      });
      clearCooling(m);
      return out;
    } catch (e: any) {
      if (e?.name === "AbortError") throw e;
      coolDown(m, e);
      if (emitted) throw e;
      errors.push(`${providerName(m.provider)}・${m.model}：${e?.message ?? e}`);
      if (i === chain.length - 1) throw errors.length > 1 ? new Error(`所有模型都失敗了。\n${errors.join("\n")}`) : e;
    }
  }
  throw new Error("尚未選擇模型");
}

/** 要 JSON 的呼叫：讀不出來（read 丟 FormatError）就換下一個模型再問，全部試過才丟出錯誤。 */
export async function askJson<T>(o: AIOptions, read: (text: string) => T): Promise<T> {
  const route = o.route ?? new Route();
  for (;;) {
    const text = await streamAI({ ...o, json: true, route });
    try {
      return read(text);
    } catch (e) {
      if (!isFormatError(e) || o.signal?.aborted || !route.hasNext()) throw e;
    }
  }
}

export const providerName = (p: Provider) => PROVIDERS.find((x) => x.id === p)?.name ?? p;

/** 從模型輸出取出 JSON（容忍 ```json 圍欄或前後雜訊）。 */
export function parseJson<T>(text: string): T {
  // 容錯解析（程式碼圍欄、前後說明文字、多餘逗號、字串裡直接換行）；真的不行丟 FormatError（可重試）
  return parseJsonObject<T>(text);
}

export { FormatError, isFormatError } from "./jsonfix";

// ---------- 資料清除通知 ----------

/** 清除快取或紀錄後通知各頁重新載入。 */
export function notifyDataChanged() {
  window.dispatchEvent(new Event("data-changed"));
}

/** 紀錄變動（刪除紀錄）：首頁「最近查過」與紀錄頁同步，不關掉開著的詞條。 */
export function notifyHistoryChanged() {
  window.dispatchEvent(new Event("history-changed"));
}

export function onHistoryChanged(cb: () => void): () => void {
  window.addEventListener("history-changed", cb);
  return () => window.removeEventListener("history-changed", cb);
}

/** 收藏（生字本、文法、歌詞）在任何一頁變動：其他頁開著的愛心與清單跟著更新。 */
function notifyFavoritesChanged<T>(v: T): T {
  window.dispatchEvent(new Event("favorites-changed"));
  return v;
}

export function onFavoritesChanged(cb: () => void): () => void {
  window.addEventListener("favorites-changed", cb);
  return () => window.removeEventListener("favorites-changed", cb);
}

export function onDataChanged(cb: () => void): () => void {
  window.addEventListener("data-changed", cb);
  return () => window.removeEventListener("data-changed", cb);
}

// ---------- 其他指令 ----------

export const api = {
  keyStatus: () => invoke<Record<Provider, boolean>>("api_key_status"),
  setKey: (provider: Provider, key: string) => invoke<void>("api_key_set", { provider, key }).then(() => clearCooling()),
  deleteKey: (provider: Provider) => invoke<void>("api_key_delete", { provider }),
  listModels: (provider: Provider) => invoke<string[]>("ai_list_models", { provider }),
  cliStatus: () => invoke<CliStatus[]>("ai_cli_status"),
  /** 開 PowerShell 執行該 CLI 的官方安裝指令（指令寫死在後端；非 Windows 回傳終端機指令提示） */
  cliInstall: (provider: Provider) => invoke<void>("ai_cli_install", { provider }),
  /** 原生剪貼簿複製 PNG 圖片（Linux 走 GTK Clipboard，其他平台回傳 unsupported） */
  shareImageCopy: (bytes: Uint8Array) => invoke<void>("share_image_copy", bytes),

  find: (query: string) => invoke<Entry | null>("entry_find", { query }).then(withDictAccent),
  get: (id: number) => invoke<Entry | null>("entry_get", { id }).then(withDictAccent),
  saveCore: (a: { key: string; kind: string; title: string; summary: string; core: unknown; aliases: string[] }) =>
    invoke<Entry>("entry_save_core", a).then(withDictAccent),
  /** 重音辭典（Kanjium）：查不到回傳 null */
  /** 內建辭典（Kanjium）裡有沒有這個日文詞 */
  /** 問題回報用：作業系統、架構、版本 */
  sysInfo: () => invoke<{ os: string; arch: string; os_version: string }>("sys_info"),
  /** 除錯記錄最後幾行（已遮罩 key、email、使用者資料夾名稱） */
  debugLogTail: (lines = 200) => invoke<string>("debug_log_tail", { lines }),
  /** 打開除錯記錄資料夾，回傳路徑 */
  openDebugLog: () => invoke<string>("debug_log_open"),
  dictHasWord: (word: string) => invoke<boolean>("dict_has_word", { word }),
  /** 內建辭典裡讀音唯一的詞（振假名備援）。 */
  dictReadings: (words: string[]) => invoke<Record<string, string>>("dict_readings", { words }),
  accentLookup: (word: string, reading: string, pos?: string) =>
    invoke<number | null>("accent_lookup", { word, reading, pos: pos ?? null }).catch(() => null),
  saveDetail: (id: number, detail: string) => invoke<void>("entry_save_detail", { id, detail }),
  touch: (id: number) => invoke<void>("entry_touch", { id }),
  /** 切換收藏；to 指定目標狀態（畫面上的愛心過時或連點也不會變成相反結果） */
  toggleFavorite: (id: number, to?: boolean) => invoke<boolean>("entry_toggle_favorite", { id, to: to ?? null }).then(notifyFavoritesChanged),
  remove: (id: number) => invoke<void>("entry_delete", { id }),
  /** 從紀錄刪除：收藏過的（生字本、文法）只移出紀錄並保留資料；回傳是否真的刪除 */
  removeFromHistory: (id: number) => invoke<boolean>("entry_history_remove", { id }),
  /** 清單不帶詳細內容（detail 一律 null），要用時再 get；limit 小於 0＝全部 */
  list: (favorites: boolean, limit = 200, lyrics = false) => invoke<Entry[]>("entry_list", { favorites, lyrics, limit }),

  /** 切換文法收藏；to 指定目標狀態，已收藏時再收藏不會蓋掉原本的說明與出處句子 */
  grammarToggle: (item: Omit<Grammar, "id" | "created_at">, to?: boolean) =>
    invoke<boolean>("grammar_toggle", { item, to: to ?? null }).then(notifyFavoritesChanged),
  /** 只補還沒有例句的收藏；有補到才通知各頁重新載入。 */
  grammarFillExample: (pattern: string, ex: Pick<Grammar, "example_ja" | "example_reading" | "example_zh" | "example_tokens">) =>
    invoke<boolean>("grammar_fill_example", { pattern, ja: ex.example_ja, reading: ex.example_reading, zh: ex.example_zh, tokens: ex.example_tokens }).then(
      (filled) => (filled ? notifyFavoritesChanged(filled) : filled),
    ),
  grammarSaved: (patterns: string[]) => invoke<boolean[]>("grammar_saved", { patterns }),
  grammarList: () => invoke<Grammar[]>("grammar_list"),
  grammarDelete: (id: number) => invoke<void>("grammar_delete", { id }).then(notifyFavoritesChanged),

  searchKeyStatus: () => invoke<boolean>("search_key_status"),
  setSearchKey: (key: string) => invoke<void>("search_key_set", { key }),
  deleteSearchKey: () => invoke<void>("search_key_delete"),
  clear: (options: ClearOptions) => invoke<Cleared>("data_clear", { options }),
  dataSizes: () => invoke<DataSizes>("data_sizes"),
  exportSnapshot: (options: ExportSnapshotOptions) => invoke<ExportSnapshot>("data_export_snapshot", { options }),
  exportSave: (request: ExportSaveRequest) => invoke<ExportSaved>("data_export_save", { request }),

  chatList: () => invoke<Chat[]>("chat_list"),
  chatGet: (id: number) => invoke<Chat | null>("chat_get", { id }),
  chatForEntry: (entryId: number) => invoke<Chat | null>("chat_for_entry", { entryId }),
  chatForRef: (refKey: string) => invoke<Chat | null>("chat_for_ref", { refKey }),
  chatSave: (chat: Partial<Chat> & { title: string }) => invoke<number>("chat_save", { chat }),
  chatDelete: (id: number) => invoke<void>("chat_delete", { id }),
  chatAll: () => invoke<Chat[]>("chat_all"),
  chatPin: (id: number, pinned: boolean) => invoke<void>("chat_pin", { id, pinned }),
  chatRename: (id: number, title: string) => invoke<void>("chat_rename", { id, title }),

  jlptSample: (level: string, count: number, seed: number, exclude: string[] = []) =>
    invoke<[string, string][]>("jlpt_sample", { level, count, seed, exclude }),
  jlptLevels: (words: string[]) => invoke<Record<string, string>>("jlpt_levels", { words }),

  examSave: (exam: Partial<ExamRecord> & { level: string; mode: string; title: string }) =>
    invoke<number>("exam_save", {
      exam: {
        id: 0,
        seq: 0,
        practice: false,
        instant_check: false,
        status: "in_progress",
        config: {},
        data: {},
        answers: {},
        elapsed_sec: 0,
        score: null,
        review: null,
        created_at: 0,
        updated_at: 0,
        completed_at: null,
        ...exam,
      },
    }),
  /** 背景出題存檔：只更新進行中考卷的題目，不動作答與狀態；考卷已交卷或已刪除時回傳 false */
  examSaveSections: (id: number, data: unknown) => invoke<boolean>("exam_save_sections", { id, data }),
  examGet: (id: number) => invoke<ExamRecord | null>("exam_get", { id }),
  examList: (limit = 100) => invoke<ExamSummary[]>("exam_list", { limit }),
  examRename: (id: number, title: string) => invoke<void>("exam_rename", { id, title }),
  examDelete: (id: number) => invoke<void>("exam_delete", { id }),
  examMistakeUpsert: (
    mistake: Omit<ExamMistake, "id" | "mastered" | "wrong_count" | "created_at" | "updated_at" | "exam_exists" | "exam_title">,
  ) =>
    invoke<number>("exam_mistake_upsert", {
      mistake: { id: 0, mastered: false, wrong_count: 1, created_at: 0, updated_at: 0, ...mistake },
    }),
  examMistakeList: (level?: string | null, section?: string | null, includeMastered = true) =>
    invoke<ExamMistake[]>("exam_mistake_list", {
      level: level ?? null,
      section: section ?? null,
      includeMastered,
    }),
  examMistakeSetMastered: (id: number, mastered: boolean) => invoke<void>("exam_mistake_set_mastered", { id, mastered }),
  examMistakeDelete: (id: number) => invoke<void>("exam_mistake_delete", { id }),
  examPdfSave: (name: string) => invoke<string>("exam_pdf_save", { name }),

  voicevoxInstallInfo: () => invoke<InstallInfo>("voicevox_install_info"),
  voicevoxUninstall: () => invoke<void>("voicevox_uninstall"),

  kvGet: (key: string) => invoke<string | null>("kv_get", { key }),
  kvSet: (key: string, value: string) => invoke<void>("kv_set", { key, value }),

  ttsVersion: (base: string) => invoke<string | null>("tts_version", { base }),
  ttsAccent: (base: string, speaker: number, kana: string) => invoke<number | null>("tts_accent", { base, speaker, kana }),
  ttsSpeakers: (base: string) => invoke<TtsSpeaker[]>("tts_speakers", { base }).catch(() => [] as TtsSpeaker[]),
  ttsSpeak: (base: string, speaker: number, kana: string, accent: number | null) =>
    invoke<string>("tts_speak", { base, speaker, kana, accent }),
};
