// 估算各功能每次呼叫的 token 數（README「AI 呼叫次數與 token 用量」）：輸入用目前的提示詞實算，輸出用 token-samples.mjs 的範例輸出估計。
// 分詞器是 OpenAI o200k，Claude／Gemini／DeepSeek 會有出入。執行：npm run measure:tokens
import * as P from "../src/lib/prompts";
// @ts-ignore
import { encode } from "gpt-tokenizer";
// @ts-ignore
import * as S from "./token-samples.mjs";
const t = (s: string) => encode(s).length;
const core = t(P.CORE_SYSTEM), search = t(P.SEARCH_RULES);
const rows: any = {
  core_word: { in: core + search + t("查詢：入れる（若需要搜尋：第一個查詢只用原文「入れる」…）") + 60, out: t(S.wordCore) },
  core_sentence: { in: core + search + t("查詢：明日は雨が降るかもしれないので、傘を持って行きます。") + 60, out: t(S.sentenceCore) },
  core_grammar: { in: core + search + t("查詢：〜てもいい") + 60, out: t(S.grammarCore) },
  detail_word: { in: t(P.WORD_DETAIL_SYSTEM) + t("單字：入れる（讀音 いれる，一段動詞（他動詞），意思：放進；裝入；加入；打開（電源））"), out: t(S.wordDetail) },
  detail_sentence: { in: t(P.SENTENCE_DETAIL_SYSTEM) + t("句子：明日は雨が降るかもしれないので、傘を持って行きます。\n中文：明天可能會下雨，所以我會帶傘去。"), out: t(S.sentenceDetail) },
  detail_grammar: { in: t(P.GRAMMAR_DETAIL_SYSTEM) + t("文法句型：〜てもいい（讀音 て も いい，N5，意思：可以～；～也沒關係，接續：動詞て形＋もいい）"), out: t(S.grammarDetail) },
  reco: { in: t(P.RECOMMEND_SYSTEM) + t("查詢紀錄（新到舊）：" + Array(40).fill("入れる").join("、") + "\n生字本：入れる、約束、推し"), out: t(S.reco) },
  chat: { in: t(P.ASSISTANT_SYSTEM) + search + t(S.chatQ), out: t(S.chatReply) },
  chat_ctx: { ctx: t(S.wordCore + S.wordDetail) },
  ja: { in: t(P.JA_VERSION_SYSTEM) + t(S.chatReply), out: t(S.jaVersion) },
  plan: { in: t(P.SEARCH_PLAN_SYSTEM) + 20, out: t(S.plan) },
};
// 歌詞模式（lyrics.ts，2026-12-15 提速後）：查歌名 1 次（LRCLIB 直接對上時改成背景補中文歌名，次數相同）、
// 逐行翻譯只翻不重複的行、每 16 行 1 次（只附前後 2 行上下文，只輸出中文）、整理 4 個小請求（翻譯完成後在背景同時跑，只附不重複的行＋譯文）
const L: string[] = S.lyricLines;
const head = "歌名：夜に駆ける（演唱：YOASOBI）";
const unique = L.map((_, i) => i).filter((i) => L.indexOf(L[i]) === i);
const BATCH = 16, CONTEXT = 2;
const batchText = (batch: number[]) => {
  const want = new Set(batch), show = new Set<number>();
  for (const i of batch) for (let d = -CONTEXT; d <= CONTEXT; d++) if (L[i + d]) show.add(i + d);
  const rows: string[] = [];
  let last = -2;
  for (const i of [...show].sort((a, b) => a - b)) {
    if (i !== last + 1 && rows.length) rows.push("…");
    rows.push(`${want.has(i) ? "*" : " "}${i}: ${L[i]}`);
    last = i;
  }
  return `${head}\n\n${rows.join("\n")}\n\n這次只翻標 * 的第 ${batch.join("、")} 行，依行號順序輸出 ${batch.length} 行 JSON。`;
};
const batches: number[][] = [];
for (let k = 0; k < unique.length; k += BATCH) batches.push(unique.slice(k, k + BATCH));
const perChar = S.lyricLineOut.reduce((a: number, x: string) => a + t(x), 0) / S.lyricLineOut.reduce((a: number, x: string) => a + JSON.parse(x).zh.length, 0);
rows.lyrics_id = { in: t(P.LYRICS_ID_SYSTEM) + search + t("夜に駆ける"), out: t(S.lyricId) };
const lineIn = batches.map((b) => t(P.LYRICS_LINES_SYSTEM) + t(batchText(b)));
const lineOut = batches.map((b) => Math.round(b.reduce((a, i) => a + perChar * Math.max(4, L[i].length * 0.8), 0)));
rows.lyrics_lines = {
  lines: L.length,
  unique: unique.length,
  calls: batches.length,
  in_each: lineIn,
  in_total: lineIn.reduce((a, b) => a + b, 0),
  out_each: lineOut,
  out_total: lineOut.reduce((a, b) => a + b, 0),
};
// 整理的輸入：不重複的行「原文 → 中文」（notesInput）；四段各自一次
const pairs = unique.map((i) => `${L[i]} → ${"譯".repeat(Math.round(L[i].length * 0.8))}`).join("\n");
const notesIn = t(`${head}\n\n${pairs}`);
const NOTES: [string, string, string][] = [
  ["summary", P.LYRICS_SUMMARY_SYSTEM, S.lyricSummary],
  ["points", P.LYRICS_POINTS_SYSTEM, S.lyricPoints],
  ["vocab", P.LYRICS_VOCAB_SYSTEM, S.lyricVocab],
  ["grammar", P.LYRICS_GRAMMAR_SYSTEM, S.lyricGrammar],
];
for (const [k, sys, out] of NOTES) rows[`lyrics_${k}`] = { in: t(sys) + notesIn, out: t(out) };
rows.lyrics_notes = {
  calls: NOTES.length,
  in: NOTES.reduce((a, [k]) => a + rows[`lyrics_${k}`].in, 0),
  out: NOTES.reduce((a, [k]) => a + rows[`lyrics_${k}`].out, 0),
  max_out_each: Math.max(...NOTES.map(([k]) => rows[`lyrics_${k}`].out)),
};
// 逐詞對照（按「對照」才產生，每行 1 次）
rows.lyrics_align = { in: t(P.LYRICS_ALIGN_SYSTEM) + t(`歌詞：${L[0]}\n翻譯：黎明前獨自走在街上\n詞（編號: 詞）：\n${["夜明け", "前", "の", "街", "を", "一人", "で", "歩い", "て", "い", "た"].map((w, n) => `${n}: ${w}`).join("\n")}`), out: t(S.lyricAlignOut) };
const ly = rows.lyrics_lines;
rows.lyrics_total = {
  calls: 1 + ly.calls + rows.lyrics_notes.calls,
  in: rows.lyrics_id.in + ly.in_total + rows.lyrics_notes.in,
  out: rows.lyrics_id.out + ly.out_total + rows.lyrics_notes.out,
};
// JLPT 模擬考（full 共 38 題：語彙 12、文法 10、讀解 8（約 5 篇文章）、聽解 8；加上 1 次總評）
rows.exam_vocab = { in: t(P.EXAM_VOCAB_SYSTEM) + 260, out: t(S.examVocabOne) * 12 };
rows.exam_grammar = { in: t(P.EXAM_GRAMMAR_SYSTEM) + 240, out: t(S.examReadingPassage) + t(S.examGrammarOne) * 10 };
rows.exam_reading = { in: t(P.EXAM_READING_SYSTEM) + 240, out: t(S.examReadingPassage) * 5 + t(S.examReadingOne) * 8 };
rows.exam_listening = { in: t(P.EXAM_LISTENING_SYSTEM) + 240, out: t(S.examListeningOne) * 8 };
rows.exam_review = { in: t(P.EXAM_REVIEW_SYSTEM) + 380, out: t(S.examReview) };
rows.exam_full_total = {
  calls: 5,
  in: rows.exam_vocab.in + rows.exam_grammar.in + rows.exam_reading.in + rows.exam_listening.in + rows.exam_review.in,
  out: rows.exam_vocab.out + rows.exam_grammar.out + rows.exam_reading.out + rows.exam_listening.out + rows.exam_review.out,
};
console.log(JSON.stringify(rows, null, 1));
