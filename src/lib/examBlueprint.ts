import type { ExamMode, ExamPaperData, ExamQType, ExamSectionId, JlptLevel } from "./examTypes";

export const JLPT_LEVELS: JlptLevel[] = ["N5", "N4", "N3", "N2", "N1"];

export const SECTION_ORDER: ExamSectionId[] = ["vocab", "grammar", "reading", "listening"];

export const SECTION_LABEL: Record<ExamSectionId, string> = {
  vocab: "文字・語彙",
  grammar: "文法",
  reading: "讀解",
  listening: "聽解",
};

export const SECTION_SHORT: Record<ExamSectionId, string> = {
  vocab: "語彙",
  grammar: "文法",
  reading: "讀解",
  listening: "聽解",
};

export const QTYPE_LABEL: Record<ExamQType, string> = {
  kanji_reading: "漢字讀音",
  orthography: "表記（寫法）",
  context: "文脈規定",
  paraphrase: "近義替換",
  usage: "用法判斷",
  grammar_form: "句子文法",
  star_order: "句子重組 ★",
  passage_grammar: "文章文法",
  reading_short: "短文讀解",
  reading_mid: "中文讀解",
  reading_info: "情報檢索",
  listen_task: "課題理解",
  listen_point: "重點理解",
  listen_summary: "概要理解",
  listen_quick: "即時應答",
};

export const QTYPE_PROMPT: Record<ExamQType, string> = {
  kanji_reading: "請選出【　】裡漢字的正確平假名讀音。",
  orthography: "請選出【　】裡假名對應的正確寫法。",
  context: "請選出最適合填入（　　）的詞語。",
  paraphrase: "請選出與【　】意思最接近的說法。",
  usage: "請選出【　】的用法最正確的句子。",
  grammar_form: "請選出最適合填入（　　）的文法形式。",
  star_order: "重組四個選項填入空格，選出落在「★」位置的選項。",
  passage_grammar: "閱讀短文後，選出最適合填入空格的表達。",
  reading_short: "閱讀短文後，回答下面的問題。",
  reading_mid: "閱讀文章後，回答下面的問題。",
  reading_info: "參考右側資訊，找出符合條件的答案。",
  listen_task: "聽完對話與提問後，選出正確答案。",
  listen_point: "聽完對話後，選出符合重點的答案。",
  listen_summary: "聽完內容後，選出最貼近主旨的答案。",
  listen_quick: "聽完一句話後，從 3 段語音中選出最自然的回應。",
};

export interface QTypePlan {
  qtype: ExamQType;
  count: number;
  note?: string;
}

export interface SectionPlan {
  id: ExamSectionId;
  items: QTypePlan[];
  total: number;
}

/** 依模式與等級產生各科與題型配比（full 共 38 題、quick 共 12 題、section 8～12 題）。 */
export function buildBlueprint(level: JlptLevel, mode: ExamMode, single?: ExamSectionId): SectionPlan[] {
  const high = level === "N1" || level === "N2";
  const vocabFull: QTypePlan[] = high
    ? [
        { qtype: "kanji_reading", count: 3 },
        { qtype: "orthography", count: 2 },
        { qtype: "context", count: 3 },
        { qtype: "paraphrase", count: 2 },
        { qtype: "usage", count: 2 },
      ]
    : level === "N3"
      ? [
          { qtype: "kanji_reading", count: 3 },
          { qtype: "orthography", count: 2 },
          { qtype: "context", count: 3 },
          { qtype: "paraphrase", count: 2 },
          { qtype: "usage", count: 2 },
        ]
      : [
          { qtype: "kanji_reading", count: 4 },
          { qtype: "orthography", count: 3 },
          { qtype: "context", count: 3 },
          { qtype: "paraphrase", count: 2 },
        ];

  const grammarFull: QTypePlan[] = [
    { qtype: "grammar_form", count: 4 },
    { qtype: "star_order", count: 3 },
    { qtype: "passage_grammar", count: 3, note: "同一篇短文（gp1）搭配 [1][2][3] 共 3 題" },
  ];

  const readingFull: QTypePlan[] = [
    { qtype: "reading_short", count: 3, note: "3 篇短文（rp1～rp3），每篇 1 題" },
    { qtype: "reading_mid", count: 3, note: "1～2 篇文章（rp4），共 3 題" },
    { qtype: "reading_info", count: 2, note: "1 篇公告／時刻表／簡章（rp5），共 2 題" },
  ];

  const listeningFull: QTypePlan[] = [
    { qtype: "listen_task", count: 2 },
    { qtype: "listen_point", count: 2 },
    { qtype: "listen_summary", count: 1 },
    { qtype: "listen_quick", count: 3, note: "只有 1 句對話＋3 個語音選項 voice_options" },
  ];

  const vocabSingle: QTypePlan[] = [
    { qtype: "kanji_reading", count: 3 },
    { qtype: "orthography", count: 2 },
    { qtype: "context", count: 3 },
    { qtype: "paraphrase", count: 2 },
    { qtype: "usage", count: 2 },
  ];

  const grammarSingle: QTypePlan[] = [
    { qtype: "grammar_form", count: 5 },
    { qtype: "star_order", count: 4 },
    { qtype: "passage_grammar", count: 3, note: "同一篇短文（gp1）搭配 [1][2][3] 共 3 題" },
  ];

  const fullMap: Record<ExamSectionId, QTypePlan[]> = {
    vocab: vocabFull,
    grammar: grammarFull,
    reading: readingFull,
    listening: listeningFull,
  };

  const singleMap: Record<ExamSectionId, QTypePlan[]> = {
    vocab: vocabSingle,
    grammar: grammarSingle,
    reading: readingFull,
    listening: listeningFull,
  };

  const quickMap: Record<ExamSectionId, QTypePlan[]> = {
    vocab: [
      { qtype: "kanji_reading", count: 1 },
      { qtype: "context", count: 1 },
      { qtype: "paraphrase", count: 1 },
    ],
    grammar: [
      { qtype: "grammar_form", count: 2 },
      { qtype: "star_order", count: 1 },
    ],
    reading: [
      { qtype: "reading_short", count: 1, note: "1 篇短文（rp1）1 題" },
      { qtype: "reading_info", count: 2, note: "1 篇資訊公告（rp2）2 題" },
    ],
    listening: [
      { qtype: "listen_task", count: 1 },
      { qtype: "listen_point", count: 1 },
      { qtype: "listen_quick", count: 1, note: "1 句對話＋3 個語音選項 voice_options" },
    ],
  };

  const toPlan = (id: ExamSectionId, items: QTypePlan[]): SectionPlan => ({
    id,
    items,
    total: items.reduce((s, x) => s + x.count, 0),
  });

  if (mode === "section") {
    const id = single ?? "vocab";
    return [toPlan(id, singleMap[id])];
  }
  if (mode === "quick") {
    return SECTION_ORDER.map((id) => toPlan(id, quickMap[id]));
  }
  return SECTION_ORDER.map((id) => toPlan(id, fullMap[id]));
}

export function defaultTimeLimitSec(level: JlptLevel, mode: ExamMode, single?: ExamSectionId): number {
  if (mode === "quick") return 15 * 60;
  if (mode === "mistakes") return 15 * 60;
  if (mode === "section") {
    return single === "reading" || single === "listening" ? 15 * 60 : 12 * 60;
  }
  if (level === "N5" || level === "N4") return 45 * 60;
  if (level === "N3") return 50 * 60;
  return 55 * 60;
}

export function modeLabel(mode: ExamMode, single?: ExamSectionId): string {
  if (mode === "full") return "完整模擬考";
  if (mode === "quick") return "快速測驗";
  if (mode === "mistakes") return "錯題重練";
  return `單科練習・${SECTION_LABEL[single ?? "vocab"]}`;
}

export function makeExamTitle(level: JlptLevel, mode: ExamMode, single?: ExamSectionId): string {
  if (mode === "mistakes") return `JLPT ${level} 錯題重練`;
  return `JLPT ${level} ${modeLabel(mode, single)}`;
}

/** 模擬考流水號格式化為 #001（超過 999 自動延伸）。 */
export function formatExamCode(seq?: number | null): string {
  if (!seq || seq <= 0) return "";
  return `#${String(seq).padStart(3, "0")}`;
}

/** 模擬考完整顯示名稱（如「#001 JLPT N3 完整模擬考」）。 */
export function formatExamLabel(exam: { seq?: number | null; title: string }): string {
  const code = formatExamCode(exam.seq);
  return code ? `${code} ${exam.title}` : exam.title;
}

/** 錯題本出處標籤（如「#001 - Q14」）。 */
export function formatMistakeRef(examSeq?: number | null, qno?: number | null): string {
  const code = formatExamCode(examSeq);
  const q = qno && qno > 0 ? `Q${qno}` : "";
  if (code && q) return `${code} - ${q}`;
  return code || q;
}

/** 依考科順序計算整份考卷的 1-based 全卷連續題號。 */
export function buildQuestionNumbers(data?: ExamPaperData | null): {
  byId: Map<string, number>;
  offsets: number[];
  total: number;
} {
  const byId = new Map<string, number>();
  const offsets: number[] = [];
  let total = 0;
  for (const sec of data?.sections ?? []) {
    offsets.push(total);
    for (const q of sec.questions ?? []) {
      total += 1;
      byId.set(q.id, total);
    }
  }
  return { byId, offsets, total };
}
