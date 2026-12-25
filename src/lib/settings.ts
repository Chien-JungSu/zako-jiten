import { useEffect, useState } from "react";
import { api, Provider } from "./api";
import { clearCooling } from "./fallback";
import type { ThemePref } from "./theme";

export interface ModelRef {
  provider: Provider;
  model: string;
}

/** 各功能每次呼叫的輸出 token 上限（max_tokens）。 */
export type TokenFeature = "core" | "detail" | "chat" | "ja" | "reco" | "lyrics" | "exam";
export type TokenLimits = Record<TokenFeature, number>;

/**
 * 預設上限：依 README「AI 用量」量到的輸出量（查詞核心約 100～400、詳細內容約 500～1,500、
 * 聊天回覆約 400～1,500、日文版約 700～2,000、推薦約 40 tokens）再留好幾倍空間；
 * 思考型模型（Gemini 2.5、OpenAI o 系列／GPT-5）的思考 token 也算在這個上限裡，太低時正文會被擠掉。
 */
export const DEFAULT_TOKEN_LIMITS: TokenLimits = { core: 6000, detail: 8000, chat: 8000, ja: 8000, reco: 2000, lyrics: 16000, exam: 16000 };
export const TOKEN_FEATURES: { id: TokenFeature; label: string; info: string }[] = [
  { id: "core", label: "查詞核心", info: "查詢時第一段：詞條、讀音、核心意思（句子卡含譯文與分詞）。實際輸出約 100～400 tokens。" },
  { id: "detail", label: "詳細內容", info: "說明、形態變化、例句、近反義詞等。單字約 1,000～2,000、句子與句型約 500～1,000 tokens。" },
  { id: "chat", label: "問ZAKO先生", info: "每則回覆。一般問題約 400～1,500 tokens，要求長篇比較或表格時更多。" },
  { id: "ja", label: "日文版", info: "每則回覆在背景產生的日文版與口語朗讀稿，約是中文回覆的 1.5～2 倍。" },
  { id: "lyrics", label: "歌詞翻譯", info: "歌詞模式每 16 行翻一次（只翻中文，振假名在本機產生），每批的實際上限依行數計算（每行約 120 tokens，最多到這裡設定的值）；思考型模型的思考 tokens 也算在內，所以預設 16,000。寓意總結、重點單字與文法用「詳細內容」的上限。" },
  { id: "exam", label: "JLPT 模擬考", info: "模擬考分科出題（語彙、文法、讀解、聽解，每科約 1,500～4,500 tokens）與ZAKO先生總評（約 400～800 tokens）。思考型模型的思考 tokens 也算在內，所以預設 16,000。" },
  { id: "reco", label: "推薦單字", info: "首頁的推薦清單，約 40～100 tokens。" },
];
export const TOKEN_MIN = 500;
export const TOKEN_MAX = 64000;

export interface Settings {
  /** 設定頁目前展開的供應商（填 key、挑模型用） */
  provider: Provider;
  /** 各供應商目前挑選中的模型（按「新增模型」才加進備援順序） */
  models: Record<Provider, string>;
  /** 使用的模型與備援順序：第一個失敗（還沒輸出前）就換下一個，可跨供應商 */
  chain: ModelRef[];
  voicevoxUrl: string;
  voicevoxStyle: number;
  /** 是否安裝 VOICEVOX：尚未詢問／同意／不要（不要就不再詢問，可到設定安裝） */
  voicevoxConsent: "unasked" | "accepted" | "declined";
  /** 讓 AI 在沒把握時用供應商內建的網路搜尋查證 */
  webSearch: boolean;
  /** 問ZAKO先生輸入框旁選的模型（排在使用順序最前面，其餘照順序備援）；null＝用使用順序的第一個 */
  chatModel: ModelRef | null;
  /** 打開詞條時ZAKO先生在浮動按鈕上方打招呼 */
  zakoGreeting: boolean;
  /** ZAKO先生每則回覆在背景產生日文版與朗讀稿（每則多一次 AI 呼叫）；關閉時隱藏「朗讀」「日本語」按鈕 */
  zakoJa: boolean;
  /** 外觀：跟隨系統／亮色／暗色 */
  theme: ThemePref;
  /** 正式版開 App 時自動檢查更新（一天最多一次） */
  autoUpdate: boolean;
  /** 首次啟動導覽已完成或略過 */
  onboarded: boolean;
  /** 各功能的輸出 token 上限 */
  tokenLimits: TokenLimits;
  /** 歌詞逐行翻譯用的模型（使用者 2026-12-15 規格 B6）：fast＝使用順序裡的速度型模型優先、chain＝照使用順序、或指定「供應商|模型」 */
  lyricsModel: string;
  /** JLPT 模擬考出題與總評用的模型：chain＝照使用順序（預設主力模型）、fast＝速度型優先、或指定「供應商|模型」 */
  examModel: string;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: "anthropic",
  // 預設值只是起點；設定頁可從供應商即時取得模型清單再挑
  models: { anthropic: "", openai: "", gemini: "", deepseek: "", "claude-cli": "default", "codex-cli": "default", "gemini-cli": "default", "agy-cli": "default" },
  chain: [],
  voicevoxUrl: "http://127.0.0.1:50021",
  // ずんだもん（セクシー）
  voicevoxStyle: 5,
  voicevoxConsent: "unasked",
  zakoGreeting: true,
  zakoJa: false,
  autoUpdate: true,
  webSearch: true,
  chatModel: null,
  theme: "system",
  onboarded: false,
  tokenLimits: DEFAULT_TOKEN_LIMITS,
  lyricsModel: "fast",
  examModel: "chain",
};

/** 速度型模型的名稱特徵（各家的 flash、mini、haiku、lite…）。 */
export const FAST_MODEL = /flash|mini|haiku|lite|nano|fast|small|instant/i;

/** 歌詞逐行翻譯優先用的模型（失敗時照使用順序備援）；null＝照使用順序。 */
export function lyricsPrefer(): ModelRef | null {
  const chain = current.chain.filter((m) => m.model.trim());
  const v = current.lyricsModel || "fast";
  if (v === "chain") return null;
  // 指定的模型已從使用順序移除時，照預設用速度型模型（設定頁也顯示「自動」）
  return chain.find((m) => `${m.provider}|${m.model}` === v) ?? chain.find((m) => FAST_MODEL.test(m.model)) ?? null;
}

/** JLPT 模擬考優先用的模型（預設照使用順序主力模型）；null＝照使用順序。 */
export function examPrefer(): ModelRef | null {
  const chain = current.chain.filter((m) => m.model.trim());
  const v = current.examModel || "chain";
  if (v === "chain") return null;
  if (v === "fast") return chain.find((m) => FAST_MODEL.test(m.model)) ?? null;
  const [provider, ...rest] = v.split("|");
  const model = rest.join("|");
  return chain.find((m) => m.provider === provider && m.model === model) ?? null;
}

/** 某功能目前的輸出上限（設定值超出範圍時夾回）。 */
export function tokenLimit(f: TokenFeature): number {
  const v = Number(current.tokenLimits?.[f]);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_TOKEN_LIMITS[f];
  return Math.min(TOKEN_MAX, Math.max(TOKEN_MIN, Math.round(v)));
}

let current: Settings = DEFAULT_SETTINGS;
const subs = new Set<(s: Settings) => void>();
let loaded: Promise<Settings> | null = null;

export function loadSettings(): Promise<Settings> {
  if (!loaded) {
    loaded = api.kvGet("settings").then((raw) => {
      if (raw) {
        try {
          const s = JSON.parse(raw);
          current = { ...DEFAULT_SETTINGS, ...s, models: { ...DEFAULT_SETTINGS.models, ...s.models }, tokenLimits: { ...DEFAULT_TOKEN_LIMITS, ...s.tokenLimits } };
          // 歌詞翻譯的預設上限從 8000 改成 16000：沿用舊預設的就跟著改，自己調過的不動
          if (s.tokenLimits?.lyrics === 8000) current.tokenLimits.lyrics = DEFAULT_TOKEN_LIMITS.lyrics;
          // 舊版設定：只有「目前供應商＋模型」，轉成只有一個模型的備援順序
          if (!Array.isArray(s.chain)) {
            const m = current.models[current.provider];
            current.chain = m ? [{ provider: current.provider, model: m }] : [];
          }
          // 導覽上線前就在用的人（已有設定）不自動跳出導覽，可在設定重新開啟
          if (s.onboarded === undefined) current.onboarded = true;
          // 舊版的自動下載設定：已關掉的視同不要安裝
          if (!s.voicevoxConsent && s.voicevoxAuto === false) current.voicevoxConsent = "declined";
        } catch {
          /* 用預設值 */
        }
      }
      subs.forEach((f) => f(current));
      return current;
    });
  }
  return loaded;
}

export function getSettings() {
  return current;
}

export async function saveSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch, models: { ...current.models, ...(patch.models ?? {}) }, tokenLimits: { ...current.tokenLimits, ...(patch.tokenLimits ?? {}) } };
  // 改了使用順序或選了模型：先前失敗過的也重新試
  if (patch.chain || patch.chatModel || patch.lyricsModel || patch.examModel) clearCooling();
  subs.forEach((f) => f(current));
  await api.kvSet("settings", JSON.stringify(current));
}

/** 設定變更時通知（不經 React，例如套用外觀）。 */
export function onSettings(cb: (s: Settings) => void) {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

export function useSettings(): Settings {
  const [s, set] = useState(current);
  useEffect(() => {
    subs.add(set);
    loadSettings();
    return () => {
      subs.delete(set);
    };
  }, []);
  return s;
}

/** 目前的模型備援順序；還沒加入任何模型時丟出可讀的錯誤。 */
export function activeModels(prefer?: ModelRef | null): { chain: ModelRef[]; search: boolean } {
  const s = current;
  const chain = s.chain.filter((m) => m.model.trim());
  if (prefer) {
    const i = chain.findIndex((m) => m.provider === prefer.provider && m.model === prefer.model);
    if (i > 0) chain.unshift(...chain.splice(i, 1));
  }
  if (!chain.length) throw new Error("尚未選擇模型，請到「設定」挑選模型並按「新增模型」。");
  return { chain, search: s.webSearch };
}
