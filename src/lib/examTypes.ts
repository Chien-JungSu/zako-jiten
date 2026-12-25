import type { Term } from "./furigana";
import type { LocalTok } from "./lyrics";

export type JlptLevel = "N5" | "N4" | "N3" | "N2" | "N1";
export type ExamMode = "full" | "section" | "quick" | "mistakes";
export type ExamSectionId = "vocab" | "grammar" | "reading" | "listening";

export type ExamQType =
  // 文字・語彙
  | "kanji_reading"
  | "orthography"
  | "context"
  | "paraphrase"
  | "usage"
  // 文法
  | "grammar_form"
  | "star_order"
  | "passage_grammar"
  // 讀解
  | "reading_short"
  | "reading_mid"
  | "reading_info"
  // 聽解
  | "listen_task"
  | "listen_point"
  | "listen_summary"
  | "listen_quick";

export type SpeakerRole = "narrator" | "male" | "female" | "male2" | "female2";

export interface DialogueTurn {
  speaker: SpeakerRole;
  text: string;
  reading: string;
  zh: string;
  /** 本機 morph 分詞快取（供檢討 TokenLine 與假名保底） */
  toks?: LocalTok[];
}

export interface VoiceOption {
  text: string;
  reading: string;
  zh: string;
  toks?: LocalTok[];
}

export interface GrammarPoint {
  pattern: string;
  jlpt: string;
  explain: string;
}

export interface ExamPassage {
  id: string;
  kind: "grammar" | "short" | "mid" | "info";
  title: string;
  text: string;
  zh: string;
  /** 按行切分後的本機分詞快取 */
  lineToks?: LocalTok[][];
}

export interface ExamQuestion {
  id: string;
  section: ExamSectionId;
  qtype: ExamQType;
  passage_id?: string | null;
  prompt: string;
  stem: string;
  target?: string;
  /** 文字選項（listen_quick 時可能為空，實際選項見 voice_options） */
  options: string[];
  /** listen_quick 專用的 3 個語音選項 */
  voice_options?: VoiceOption[];
  /** 0-based 正解索引 */
  answer: number;
  /** star_order 專用：填入四個空格的 options 索引排列 */
  order?: number[];
  /** star_order 專用：★ 所在格位（0..3） */
  star_pos?: number;
  assembled?: string | null;
  /** 聽解專用：開場情境說明 */
  situation?: string;
  situation_reading?: string;
  /** 情境說明的本機分詞（播放前補上） */
  situationToks?: LocalTok[];
  dialogue?: DialogueTurn[];
  spoken_question?: { text: string; reading: string; zh: string; toks?: LocalTok[] } | null;
  stem_zh: string;
  explain: string;
  grammar_point?: GrammarPoint | null;
  terms: Term[];
  /** 錯題去重鍵 */
  qkey: string;
  /** 題幹、選項與重組句的本機分詞快取 */
  stemToks?: LocalTok[];
  optionToks?: LocalTok[][];
  assembledToks?: LocalTok[];
  /** N5/N4 實戰輔助振假名判斷用：詞 -> JLPT 等級 */
  wordLevels?: Record<string, string>;
  /** 錯題重練來源 id */
  mistake_id?: number;
  /** 題目原始等級（錯題重練跨等級時會不同） */
  level?: JlptLevel;
}

export type SectionStatus = "pending" | "generating" | "done" | "error";

export interface ExamSectionData {
  id: ExamSectionId;
  status: SectionStatus;
  error?: string | null;
  passages: ExamPassage[];
  questions: ExamQuestion[];
  /** 實際目標題數（blueprint） */
  targetCount: number;
  /** 本科是否已跑過 tokenize */
  tokenized?: boolean;
}

export interface ExamConfig {
  level: JlptLevel;
  mode: ExamMode;
  practice: boolean;
  instantCheck: boolean;
  personalize: boolean;
  /** mode === "section" 時指定的科目 */
  singleSection?: ExamSectionId;
  /** 總時間上限（秒），實戰倒數用 */
  timeLimitSec: number;
  /** 錯題重練時帶入的題數 */
  mistakeCount?: number;
  /** 顯示給 AI 參考的個人化來源摘要 */
  personalizeHint?: { vocabCount: number; grammarCount: number; mistakeCount: number };
}

export interface ExamPaperData {
  sections: ExamSectionData[];
}

export interface ExamAnswerState {
  choice?: number;
  flagged?: boolean;
  /** 實戰模式聽解已播放次數 */
  playCount?: number;
  /** 練習模式即時對答案已鎖定揭曉 */
  revealed?: boolean;
}

export interface ScoreCategory {
  id: string;
  label: string;
  score: number;
  maxScore: number;
  cutoff: number;
  passed: boolean;
  correct: number;
  total: number;
}

export interface QTypeStat {
  section: ExamSectionId;
  qtype: ExamQType;
  label: string;
  correct: number;
  total: number;
  rate: number;
}

export interface SectionStat {
  id: ExamSectionId;
  label: string;
  correct: number;
  total: number;
  rate: number;
}

export interface ExamScore {
  mode: ExamMode;
  level: JlptLevel;
  /** 是否套用官方 180 分模擬換算制（full 模式） */
  scaled: boolean;
  total: number;
  maxTotal: number;
  passTotal: number;
  correct: number;
  totalQuestions: number;
  rate: number;
  passed: boolean;
  /** 總分過但單科未達門檻時列出未達標大項名稱 */
  failedCutoffs: string[];
  categories: ScoreCategory[];
  sections: SectionStat[];
  qtypes: QTypeStat[];
}

export interface ExamReview {
  summary: string;
  strengths: string[];
  weaknesses: string[];
  next_steps: string[];
  terms: Term[];
}
