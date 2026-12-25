import { api, ExamRecord, FormatError, isFormatError, parseJson, streamAI } from "./api";
import { Route } from "./fallback";
import { buildBlueprint, QTYPE_LABEL, QTYPE_PROMPT, SECTION_LABEL, SectionPlan } from "./examBlueprint";
import type {
  DialogueTurn,
  ExamConfig,
  ExamPassage,
  ExamQType,
  ExamQuestion,
  ExamReview,
  ExamScore,
  ExamSectionData,
  ExamSectionId,
  JlptLevel,
  SpeakerRole,
  VoiceOption,
} from "./examTypes";
import type { Term } from "./furigana";
import { parseJsonLines, stripFences, tryParse } from "./jsonfix";
import { looksJapanese } from "./langfix";
import { LocalTok, morphTokenize } from "./lyrics";
import {
  EXAM_GRAMMAR_SYSTEM,
  EXAM_LISTENING_SYSTEM,
  EXAM_READING_SYSTEM,
  EXAM_REVIEW_SYSTEM,
  EXAM_VOCAB_SYSTEM,
} from "./prompts";
import { examPrefer, tokenLimit } from "./settings";
import { toTrad } from "./zh";

const RUBY_MARK = /[｛{]([^｜|｝}]+)[｜|]([^｝}]+)[｝}]/g;
const stripRuby = (s: unknown): string => String(s ?? "").replace(RUBY_MARK, "$1").trim();
const cleanZh = (s: unknown, jaWords: string[] = []): string => toTrad(stripRuby(s), jaWords);

const VALID_ROLES: SpeakerRole[] = ["narrator", "male", "female", "male2", "female2"];

/** 把題幹、目標詞或選項組成錯題去重鍵。 */
export function makeQKey(level: string, qtype: string, stem: string, target?: string): string {
  const core = (target || stem).replace(/\s+/g, "").slice(0, 60);
  return `${level}|${qtype}|${core}`;
}

/** 建立空白考卷資料（依藍圖產生各科骨架）。 */
export function createEmptySections(config: ExamConfig): ExamSectionData[] {
  const plans = buildBlueprint(config.level, config.mode, config.singleSection);
  return plans.map((p) => ({
    id: p.id,
    status: "pending",
    passages: [],
    questions: [],
    targetCount: p.total,
    tokenized: false,
  }));
}

export function sectionSystemPrompt(id: ExamSectionId): string {
  if (id === "vocab") return EXAM_VOCAB_SYSTEM;
  if (id === "grammar") return EXAM_GRAMMAR_SYSTEM;
  if (id === "reading") return EXAM_READING_SYSTEM;
  return EXAM_LISTENING_SYSTEM;
}

/** 組合該科出題 user prompt（抽 JLPT 種子詞＋可選個人化素材）。 */
export async function buildSectionPrompt(
  level: JlptLevel,
  plan: SectionPlan,
  personalize: boolean,
  seedOffset = 0,
): Promise<{ prompt: string; hint?: { vocabCount: number; grammarCount: number; mistakeCount: number } }> {
  const seed = (Date.now() ^ (seedOffset * 2654435761)) >>> 0;
  const exclude: string[] = [];
  const personalVocab: string[] = [];
  const personalGrammar: string[] = [];
  const personalMistakes: string[] = [];

  if (personalize) {
    try {
      const [favs, hist, grams, mistakes] = await Promise.all([
        api.list(true, 100, false).catch(() => []),
        api.list(false, 60, false).catch(() => []),
        api.grammarList().catch(() => []),
        api.examMistakeList(level, plan.id, false).catch(() => []),
      ]);
      const pickWords = (list: typeof favs, cap: number) => {
        const out: string[] = [];
        for (const e of list) {
          if (e.kind !== "word") continue;
          const lv = e.core?.jlpt;
          if (lv && lv !== level) continue;
          const w = String(e.core?.headword ?? e.title ?? "").trim();
          if (w && !out.includes(w) && !personalVocab.includes(w)) out.push(w);
          if (out.length >= cap) break;
        }
        return out;
      };
      personalVocab.push(...pickWords(favs, 4));
      if (personalVocab.length < 4) personalVocab.push(...pickWords(hist, 4 - personalVocab.length));
      for (const g of grams) {
        if (g.jlpt && g.jlpt !== level) continue;
        const p = g.pattern?.trim();
        if (p && !personalGrammar.includes(p)) personalGrammar.push(p);
        if (personalGrammar.length >= 4) break;
      }
      for (const m of mistakes) {
        const t = String(m.question?.target ?? m.question?.stem ?? "").slice(0, 24).trim();
        if (t && !personalMistakes.includes(t)) personalMistakes.push(t);
        if (personalMistakes.length >= 3) break;
      }
      exclude.push(...personalVocab);
    } catch {
      /* 讀取個人資料失敗就退回標準詞表 */
    }
  }

  const seedCount = Math.max(12, plan.total * 2);
  const seeds = await api.jlptSample(level, seedCount, seed || 12345, exclude).catch(() => [] as [string, string][]);
  const seedLine = seeds.length
    ? `內建 JLPT ${level} 參考詞表（請優先從中挑選合適詞彙作為考點或情境詞，避免出題重複）：\n${seeds.map(([w, r]) => `${w}(${r})`).join("、")}`
    : `請依 JLPT ${level} 官方詞彙與文法範圍原創命題。`;

  const typeLines = plan.items
    .map((it) => `- ${it.qtype}（${QTYPE_LABEL[it.qtype]}）：${it.count} 題${it.note ? `（${it.note}）` : ""}`)
    .join("\n");

  const prefix = { vocab: "v", grammar: "g", reading: "r", listening: "l" }[plan.id];
  const personalParts: string[] = [];
  if (personalize && (plan.id === "vocab" || plan.id === "reading" || plan.id === "listening") && personalVocab.length) {
    personalParts.push(`生字本／近期查詞（請自然融入約 2～3 題作為考點或內容詞）：${personalVocab.join("、")}`);
  }
  if (personalize && (plan.id === "grammar" || plan.id === "reading") && personalGrammar.length) {
    personalParts.push(`文法收藏（請自然融入 1～2 題）：${personalGrammar.join("、")}`);
  }
  if (personalize && personalMistakes.length) {
    personalParts.push(`近期錯題概念（請出類似難度的新變體題幫助複習）：${personalMistakes.join("、")}`);
  }

  const prompt = [
    `等級：JLPT ${level}`,
    `考科：${SECTION_LABEL[plan.id]}（總共恰好 ${plan.total} 題，id 請依序命名 ${prefix}1, ${prefix}2, ... ${prefix}${plan.total}）`,
    `題型配比：\n${typeLines}`,
    seedLine,
    personalParts.length ? `個人化素材：\n${personalParts.map((x) => `- ${x}`).join("\n")}` : "",
    `請依系統指示的 JSON Lines 格式輸出，一共恰好 ${plan.total} 題。`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    prompt,
    hint: personalize
      ? { vocabCount: personalVocab.length, grammarCount: personalGrammar.length, mistakeCount: personalMistakes.length }
      : undefined,
  };
}

function normalizePassage(obj: any, sectionId: ExamSectionId): ExamPassage | null {
  const id = scopedId(obj?.id, sectionId);
  const text = stripRuby(obj?.text);
  if (!id || !text) return null;
  const k = String(obj?.kind ?? (sectionId === "grammar" ? "grammar" : "short"));
  const kind: ExamPassage["kind"] =
    k === "grammar" || k === "short" || k === "mid" || k === "info" ? k : sectionId === "grammar" ? "grammar" : "short";
  return {
    id,
    kind,
    title: stripRuby(obj?.title ?? ""),
    text,
    zh: cleanZh(obj?.zh ?? ""),
  };
}

/**
 * 題目與文章的 id 一律帶自己考科的字首（v／g／r／l）。作答用題目 id 對應，四科是分開請 AI 出的，
 * AI 沒照規定、每科都從 q1 或 1 開始編時，答了語彙第 1 題會連文法第 1 題也算作答。
 */
function scopedId(raw: unknown, sectionId: ExamSectionId): string {
  const id = stripRuby(raw);
  return !id || id.startsWith(sectionId[0]) ? id : `${sectionId[0]}-${id}`;
}

/** 整數（數字或數字字串）；null、空字串、文字都不算，不能當成 0。 */
function toInt(v: unknown): number | null {
  if (typeof v !== "number" && !(typeof v === "string" && /^\s*\d+\s*$/.test(v))) return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

const BLANK = /^[＿_]*★[＿_]*$|^[＿_]+$/;
/** 題幹四個空格裡 ★ 是第幾格（0..3）；題幹不是標準寫法時回傳 null。 */
function starInStem(stem: string): number | null {
  const slots = stem.split(/[\s　]+/).map((x) => x.replace(/^[^＿_★]+|[^＿_★]+$/g, "")).filter((x) => BLANK.test(x));
  const stars = slots.map((x, i) => (x.includes("★") ? i : -1)).filter((i) => i >= 0);
  return slots.length === 4 && stars.length === 1 ? stars[0] : null;
}

/** 驗證並正規化單一題目（正解讀不出來就不採用；包含 star_order 一致性修正與 kanji_reading 【】 補全）。 */
export function normalizeQuestion(
  obj: any,
  sectionId: ExamSectionId,
  level: JlptLevel,
  fallbackIndex: number,
): ExamQuestion | null {
  if (!obj || typeof obj !== "object") return null;
  const qtype = String(obj.qtype ?? "").trim() as ExamQType;
  if (!qtype || !QTYPE_LABEL[qtype]) return null;

  const id = scopedId(obj.id, sectionId) || `${sectionId[0]}${fallbackIndex + 1}`;
  let stem = stripRuby(obj.stem ?? "");
  const target = stripRuby(obj.target ?? "");
  const isQuick = qtype === "listen_quick";

  const rawOptions: string[] = Array.isArray(obj.options) ? obj.options.map((x: unknown) => stripRuby(x)) : [];
  let options = rawOptions.filter(Boolean);
  // 正解在 AI 原本的選項清單裡的位置；選項去掉空白與重複後位置會變，後面用文字對回來
  const rawAnswer = toInt(obj.answer);
  let right: string | undefined;
  let voiceOptions: VoiceOption[] | undefined;

  if (isQuick) {
    const voRaw = Array.isArray(obj.voice_options) ? obj.voice_options : [];
    const all: VoiceOption[] = voRaw.map((v: any) =>
        typeof v === "string"
          ? { text: stripRuby(v), reading: "", zh: "" }
          : {
              text: stripRuby(v?.text ?? ""),
              reading: stripRuby(v?.reading ?? ""),
              zh: cleanZh(v?.zh ?? ""),
            },
    );
    if (!all.some((v) => v.text)) all.splice(0, all.length, ...rawOptions.map((t) => ({ text: t, reading: "", zh: "" })));
    const mapped = all.filter((v) => !!v.text);
    right = rawAnswer != null ? all[rawAnswer]?.text : undefined;
    if (mapped.length < 3) return null;
    voiceOptions = mapped.slice(0, 3);
    options = voiceOptions.map((v) => v.text);
  } else {
    // 非即時應答：要求恰好 4 個不重複選項
    const uniq: string[] = [];
    for (const o of options) {
      if (!uniq.includes(o)) uniq.push(o);
    }
    if (uniq.length < 4) return null;
    options = uniq.slice(0, 4);
    right = rawAnswer != null ? rawOptions[rawAnswer] : undefined;
  }

  // kanji_reading 確保題幹有 【...】 標記考點，防雷不加振假名
  if (qtype === "kanji_reading" && !stem.includes("【") && target && stem.includes(target)) {
    stem = stem.replace(target, `【${target}】`);
  }

  let answer = right ? options.indexOf(right) : -1;

  // star_order 嚴格校驗 order 排列與 star_pos，確保 answer === order[star_pos]
  let order: number[] | undefined;
  let starPos: number | undefined;
  let assembled: string | null = null;
  if (qtype === "star_order") {
    const rawOrder = Array.isArray(obj.order) ? obj.order.map((n: unknown) => Number(n)) : [];
    const validPerm =
      rawOrder.length === 4 &&
      rawOptions.length === 4 &&
      [0, 1, 2, 3].every((k) => rawOrder.includes(k));
    if (validPerm) {
      order = rawOrder;
      // ★ 的位置以題幹畫的為準（考生看到的），star_pos 寫得不一樣時正解要跟著題幹走
      const sp = toInt(obj.star_pos);
      starPos = starInStem(stem) ?? (sp != null && sp <= 3 ? sp : 2);
      answer = rawOrder[starPos];
    } else {
      order = undefined;
      starPos = starInStem(stem) ?? Math.min(3, toInt(obj.star_pos) ?? 2);
    }
    assembled = obj.assembled ? stripRuby(obj.assembled) : null;
  }

  // 正解讀不出來（漏寫、超出範圍、寫成文字）：不能猜第一個，整題不採用，之後會自動補一題
  if (answer < 0) return null;

  let dialogue: DialogueTurn[] | undefined;
  if (Array.isArray(obj.dialogue)) {
    dialogue = obj.dialogue
      .map((t: any): DialogueTurn | null => {
        const text = stripRuby(t?.text ?? "");
        if (!text) return null;
        const sp = String(t?.speaker ?? "narrator");
        const speaker: SpeakerRole = VALID_ROLES.includes(sp as SpeakerRole) ? (sp as SpeakerRole) : "narrator";
        return {
          speaker,
          text,
          reading: stripRuby(t?.reading ?? ""),
          zh: cleanZh(t?.zh ?? ""),
        };
      })
      .filter((t: DialogueTurn | null): t is DialogueTurn => !!t);
  }

  const sq =
    obj.spoken_question && typeof obj.spoken_question === "object" && stripRuby(obj.spoken_question.text)
      ? {
          text: stripRuby(obj.spoken_question.text),
          reading: stripRuby(obj.spoken_question.reading ?? ""),
          zh: cleanZh(obj.spoken_question.zh ?? ""),
        }
      : null;

  const gp =
    obj.grammar_point && typeof obj.grammar_point === "object" && stripRuby(obj.grammar_point.pattern)
      ? {
          pattern: stripRuby(obj.grammar_point.pattern),
          jlpt: stripRuby(obj.grammar_point.jlpt ?? level),
          explain: cleanZh(obj.grammar_point.explain ?? ""),
        }
      : null;

  const terms: Term[] = Array.isArray(obj.terms)
    ? obj.terms
        .map((t: any) => ({ ja: stripRuby(t?.ja ?? ""), reading: stripRuby(t?.reading ?? "") }))
        .filter((t: Term) => !!(t.ja && t.reading))
    : [];

  const jaWords = [target, ...terms.map((t) => t.ja)].filter(Boolean);
  let explain = cleanZh(obj.explain ?? "", jaWords);
  // 若 AI 偶爾把解析整段寫成日文，保留內容並加註提醒
  if (looksJapanese(explain)) {
    explain = `（原文解析偏日文，可點下方「問ZAKO先生這題」請助理用中文講解）\n${explain}`;
  }

  return {
    id,
    section: sectionId,
    qtype,
    passage_id: scopedId(obj.passage_id ?? "", sectionId) || null,
    prompt: cleanZh(obj.prompt ?? "", jaWords) || QTYPE_PROMPT[qtype],
    stem: stem || (isQuick && dialogue?.[0]?.text ? dialogue[0].text : sq?.text ?? QTYPE_PROMPT[qtype]),
    target: target || undefined,
    options,
    voice_options: voiceOptions,
    answer,
    order,
    star_pos: starPos,
    assembled,
    situation: obj.situation ? stripRuby(obj.situation) : undefined,
    dialogue,
    spoken_question: sq,
    stem_zh: cleanZh(obj.stem_zh ?? "", jaWords),
    explain,
    grammar_point: gp,
    terms,
    qkey: makeQKey(level, qtype, stem, target),
    level,
  };
}

/**
 * 取出已寫完的 JSON 物件（忽略尚未寫完的最後一個）。平常用 parseJsonLines（容許圍欄、跨行物件、包成陣列、多餘逗號）；
 * 某一題的引號沒跳脫時，括號配對會連後面的題目一起吃掉，所以也逐行解析，取得到比較多物件的那一種。
 */
function examObjects(raw: string): any[] {
  const scanned = parseJsonLines(raw, true).objects;
  const byLine = stripFences(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((t) => t.startsWith("{") && /\},?$/.test(t))
    .map((t) => tryParse<any>(t.replace(/,$/, "")))
    .filter((v) => v && typeof v === "object" && !Array.isArray(v) && (v.type || v.qtype));
  return byLine.length > scanned.length ? byLine : scanned;
}

const NEEDS_PASSAGE: ReadonlySet<ExamQType> = new Set(["passage_grammar", "reading_short", "reading_mid", "reading_info"]);

/**
 * 串流期間寬鬆解析已完成的文章與題目。known 是先前已經出好的文章（補題時題目可能沿用）。
 * 文章那一行壞掉（長文最容易漏跳脫引號）時，靠它的題目沒辦法作答，不採用，之後會連文章一起補。
 */
export function parseExamJsonl(
  raw: string,
  sectionId: ExamSectionId,
  level: JlptLevel,
  known: ExamPassage[] = [],
): { passages: ExamPassage[]; questions: ExamQuestion[] } {
  const passages: ExamPassage[] = [];
  const pIds = new Set<string>();
  const questions: ExamQuestion[] = [];
  const qIds = new Set<string>();

  for (const obj of examObjects(raw)) {
    if (obj?.type === "passage") {
      const p = normalizePassage(obj, sectionId);
      if (p && !pIds.has(p.id)) {
        pIds.add(p.id);
        passages.push(p);
      }
    } else if (obj?.type === "question" || obj?.qtype) {
      const q = normalizeQuestion(obj, sectionId, level, questions.length);
      if (q && !qIds.has(q.id)) {
        qIds.add(q.id);
        questions.push(q);
      }
    }
  }
  const has = (id?: string | null) => !!id && (pIds.has(id) || known.some((p) => p.id === id));
  return { passages, questions: questions.filter((q) => !NEEDS_PASSAGE.has(q.qtype) || has(q.passage_id)) };
}

/** 批次對該科所有文章、題幹、選項與聽力稿執行本機形態素解析（morph_tokenize），並為 N5/N4 查 JLPT 等級。 */
export async function tokenizeSection(section: ExamSectionData, level: JlptLevel): Promise<ExamSectionData> {
  const texts: string[] = [];
  const slots: ((toks: LocalTok[]) => void)[] = [];

  const push = (text: string | null | undefined, assign: (t: LocalTok[]) => void) => {
    const s = String(text ?? "");
    if (!s.trim()) return;
    texts.push(s);
    slots.push(assign);
  };

  const passages = section.passages.map((p) => ({ ...p, lineToks: [] as LocalTok[][] }));
  for (const p of passages) {
    const pLines = p.text.split(/\r?\n/);
    p.lineToks = pLines.map(() => []);
    pLines.forEach((ln, idx) => push(ln, (t) => (p.lineToks![idx] = t)));
  }

  const questions = section.questions.map((q) => ({
    ...q,
    dialogue: q.dialogue?.map((d) => ({ ...d })),
    spoken_question: q.spoken_question ? { ...q.spoken_question } : null,
    voice_options: q.voice_options?.map((v) => ({ ...v })),
    optionToks: q.options.map(() => [] as LocalTok[]),
  }));

  for (const q of questions) {
    // 題幹先拿掉 【】 符號保持分詞準確（顯示層會依位置還原考點底線）
    push(q.stem, (t) => (q.stemToks = t));
    q.options.forEach((opt, idx) => push(opt, (t) => (q.optionToks![idx] = t)));
    if (q.assembled) push(q.assembled, (t) => (q.assembledToks = t));
    q.dialogue?.forEach((d) => push(d.text, (t) => (d.toks = t)));
    if (q.spoken_question) push(q.spoken_question.text, (t) => (q.spoken_question!.toks = t));
    q.voice_options?.forEach((v) => push(v.text, (t) => (v.toks = t)));
  }

  if (texts.length > 0) {
    // 分批呼叫避免單次陣列過大
    const CHUNK = 60;
    for (let i = 0; i < texts.length; i += CHUNK) {
      const slice = texts.slice(i, i + CHUNK);
      const res = await morphTokenize(slice).catch(() => null);
      if (res) {
        res.forEach((toks, j) => slots[i + j](toks));
      }
    }
  }

  // N5/N4 實戰模式要隱藏等級內漢字的振假名，只對超出等級的非考點漢字標讀音
  if (level === "N5" || level === "N4") {
    const words = new Set<string>();
    const collect = (toks?: LocalTok[]) => {
      toks?.forEach((k) => {
        if (/[一-鿿]/.test(k.t)) {
          words.add(k.l || k.t);
          words.add(k.t);
        }
      });
    };
    passages.forEach((p) => p.lineToks?.forEach(collect));
    questions.forEach((q) => {
      collect(q.stemToks);
      q.optionToks?.forEach(collect);
      collect(q.assembledToks);
    });
    const list = [...words].slice(0, 600);
    if (list.length) {
      const map = await api.jlptLevels(list).catch(() => ({} as Record<string, string>));
      questions.forEach((q) => {
        q.wordLevels = map;
      });
    }
  }

  return { ...section, passages, questions, tokenized: true };
}

export interface ExamPart {
  passages: ExamPassage[];
  questions: ExamQuestion[];
}

/** 還沒出的題數（依題型扣掉已經有的題目）。 */
export function remainingPlan(plan: SectionPlan, questions: ExamQuestion[]): SectionPlan {
  const items = plan.items
    .map((it) => {
      const count = Math.max(0, it.count - questions.filter((q) => q.qtype === it.qtype).length);
      // note 寫的是整份的篇數與題數（「共 3 題」），只補一部分時會互相矛盾，拿掉
      return count === it.count ? it : { qtype: it.qtype, count };
    })
    .filter((it) => it.count > 0);
  // 題型對不上、但總題數已經夠時不再補
  const missing = Math.max(0, plan.total - questions.length);
  return { ...plan, items: missing ? items : [], total: missing ? items.reduce((n, it) => n + it.count, 0) : 0 };
}

/**
 * 把補出的題目接在已有的題目後面。已有題目的 id 不變（作答記錄靠 id 對應，考生可能已經答過），
 * 新題目與新文章的 id 和已有的重複時換新的。同樣的輸入一定得到同樣的 id，串流中反覆呼叫也不會跳動。
 */
export function mergeExamParts(keep: ExamPart, more: ExamPart, plan: SectionPlan): ExamPart {
  // AI 偶爾會多出幾題，只取需要的題數
  if (!keep.questions.length) return { ...more, questions: more.questions.slice(0, plan.total) };
  const pUsed = new Set(keep.passages.map((p) => p.id));
  const pMap = new Map<string, string>();
  const rename = (id: string, used: Set<string>) => {
    let out = id;
    for (let n = 2; used.has(out); n++) out = `${id}-${n}`;
    used.add(out);
    return out;
  };
  const passages = more.passages.map((p) => {
    const id = rename(p.id, pUsed);
    pMap.set(p.id, id);
    return { ...p, id };
  });
  const qUsed = new Set(keep.questions.map((q) => q.id));
  // 只比有考點詞的題目：讀解、聽解常有一樣的問句（「何をしますか」），不算重複
  const seen = new Set(keep.questions.filter((q) => q.target).map((q) => q.qkey));
  const questions = more.questions
    .filter((q) => !q.target || !seen.has(q.qkey))
    .slice(0, Math.max(0, plan.total - keep.questions.length))
    .map((q) => ({
      ...q,
      id: rename(q.id, qUsed),
      passage_id: q.passage_id ? pMap.get(q.passage_id) ?? q.passage_id : q.passage_id,
    }));
  return { passages: [...keep.passages, ...passages], questions: [...keep.questions, ...questions] };
}

/** 接著出題時告訴 AI 已經有哪些題目，並附上還有題目沒出的文章文法短文。 */
function continuePrompt(keep: ExamPart, rest: SectionPlan): string {
  const done = keep.questions.map((q) => `- ${q.qtype}：${(q.target || q.stem).slice(0, 40)}`).join("\n");
  const open = rest.items.some((it) => it.qtype === "passage_grammar") ? keep.passages.filter((p) => p.kind === "grammar") : [];
  return [
    `這一科前面已經出好 ${keep.questions.length} 題，這次只補上面列出的題數，考點不要和下面重複：\n${done}`,
    ...open.map((p) => `文章「${p.id}」已經輸出過，passage_grammar 請沿用 "passage_id":"${p.id}"、只出還沒出過的標記，不要再輸出這篇文章：\n${p.text}`),
  ].join("\n\n");
}

/**
 * 串流生成單一考科。keep 是先前中斷時已經出好的題目：保留不動，只補還沒出的。
 * 正常結束但題數不足（AI 少出，或有幾題格式壞掉）時，自動只補缺的題目一次。
 */
export async function streamExamSection(
  level: JlptLevel,
  plan: SectionPlan,
  personalize: boolean,
  onProgress: (partial: ExamPart) => void,
  signal?: AbortSignal,
  seedOffset = 0,
  keep: ExamPart = { passages: [], questions: [] },
  route = new Route(),
): Promise<ExamSectionData> {
  let part = keep;
  if (remainingPlan(plan, part.questions).total) {
    part = await streamPart(level, plan, personalize, onProgress, signal, seedOffset, part, route);
    if (!part.questions.length) throw new FormatError("沒有讀到任何完整的題目");
  }
  if (remainingPlan(plan, part.questions).total) {
    let latest = part;
    const track = (p: ExamPart) => onProgress((latest = p));
    try {
      part = await streamPart(level, plan, personalize, track, signal, seedOffset + 101, part, route);
    } catch (e) {
      if (signal?.aborted) throw e;
      // 補題失敗：已經出好的題目（含補到一半的）照常可以考
      part = latest;
    }
  }
  const base: ExamSectionData = {
    id: plan.id,
    status: "done",
    error: null,
    passages: part.passages,
    questions: part.questions,
    targetCount: plan.total,
  };
  return tokenizeSection(base, level);
}

/** 送出一次出題請求，回傳「已有的＋這次出的」。 */
async function streamPart(
  level: JlptLevel,
  plan: SectionPlan,
  personalize: boolean,
  onProgress: (partial: ExamPart) => void,
  signal: AbortSignal | undefined,
  seedOffset: number,
  keep: ExamPart,
  route: Route,
): Promise<ExamPart> {
  const rest = remainingPlan(plan, keep.questions);
  const { prompt } = await buildSectionPrompt(level, rest, personalize, seedOffset);
  const content = keep.questions.length ? `${prompt}\n\n${continuePrompt(keep, rest)}` : prompt;
  const merged = (raw: string) => mergeExamParts(keep, parseExamJsonl(raw, plan.id, level, keep.passages), plan);
  let buf = "";
  let lastCount = -1;
  let lastPCount = -1;

  const full = await streamAI({
    system: sectionSystemPrompt(plan.id),
    messages: [{ role: "user", content }],
    maxTokens: tokenLimit("exam"),
    label: `exam_${plan.id}`,
    prefer: examPrefer(),
    route,
    signal,
    onDelta: (d) => {
      buf += d;
      if (d.includes("\n") || d.includes("}")) {
        const parsed = merged(buf);
        if (parsed.questions.length !== lastCount || parsed.passages.length !== lastPCount) {
          lastCount = parsed.questions.length;
          lastPCount = parsed.passages.length;
          onProgress(parsed);
        }
      }
    },
  });

  return merged(full);
}

const REVIEWS = new Map<number, Promise<ExamReview>>();

/**
 * 產生總評並存進這份考卷。離開成績頁不會中斷，存檔也不靠畫面；
 * 還沒寫完就回到同一份成績時接著等同一次，不重複呼叫 AI。
 */
export function runExamReview(exam: ExamRecord, score: ExamScore): Promise<ExamReview> {
  let p = REVIEWS.get(exam.id);
  if (!p) {
    p = generateExamReview(exam, score)
      .then(async (review) => {
        await api.examSave({ ...exam, review, score });
        return review;
      })
      .finally(() => REVIEWS.delete(exam.id));
    REVIEWS.set(exam.id, p);
  }
  return p;
}

/** 交卷後由 AI 生成 ZAKO先生總評與補強建議（單一 JSON）。格式不對時自動重問一次。 */
export async function generateExamReview(exam: ExamRecord, score: ExamScore): Promise<ExamReview> {
  const wrongs = (exam.data?.sections ?? [])
    .flatMap((s: ExamSectionData) => s.questions)
    .filter((q: ExamQuestion) => exam.answers?.[q.id]?.choice !== q.answer)
    .slice(0, 12)
    .map((q: ExamQuestion) => ({
      section: SECTION_LABEL[q.section],
      type: QTYPE_LABEL[q.qtype],
      target: q.target || q.stem.slice(0, 40),
      userChoice: exam.answers?.[q.id]?.choice != null ? q.options[exam.answers[q.id].choice] ?? "未作答" : "未作答",
      correct: q.options[q.answer],
    }));

  const payload = {
    level: exam.level,
    mode: exam.mode,
    practice: exam.practice,
    scaledScore: score.scaled ? `${score.total}/${score.maxTotal}（合格線 ${score.passTotal}）` : undefined,
    passed: score.passed,
    failedCutoffs: score.failedCutoffs,
    correctRate: `${score.correct}/${score.totalQuestions}（${score.rate}%）`,
    sections: score.sections.map((s) => `${s.label}: ${s.correct}/${s.total} (${s.rate}%)`),
    weakestTypes: score.qtypes.slice(0, 4).map((t) => `${t.label}: ${t.correct}/${t.total} (${t.rate}%)`),
    sampleMistakes: wrongs,
  };

  // 重問時先換下一個模型
  const route = new Route();
  const ask = async () => {
    const out = await streamAI({
      system: EXAM_REVIEW_SYSTEM,
      messages: [{ role: "user", content: JSON.stringify(payload) }],
      maxTokens: Math.min(tokenLimit("exam"), 4000),
      label: "exam_review",
      json: true,
      prefer: examPrefer(),
      route,
    });
    const o = parseJson<any>(out);
    if (typeof o.summary !== "string" || !o.summary.trim()) throw new FormatError("少了 summary（整體講評）");
    return o;
  };
  const obj = await ask().catch((e) => {
    if (!isFormatError(e)) throw e;
    return ask();
  });
  const terms = Array.isArray(obj.terms)
    ? obj.terms
        .map((t: any) => ({ ja: stripRuby(t?.ja ?? ""), reading: stripRuby(t?.reading ?? "") }))
        .filter((t: { ja: string; reading: string }) => t.ja && t.reading)
    : [];
  const jaWords = terms.map((t: { ja: string }) => t.ja);
  const toArr = (v: unknown) => (Array.isArray(v) ? v.map((x) => cleanZh(x, jaWords)).filter(Boolean) : []);

  return {
    summary: cleanZh(obj.summary ?? "", jaWords),
    strengths: toArr(obj.strengths).slice(0, 4),
    weaknesses: toArr(obj.weaknesses).slice(0, 4),
    next_steps: toArr(obj.next_steps).slice(0, 4),
    terms,
  };
}
