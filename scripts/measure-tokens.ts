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
// 歌詞模式（lyrics.ts）：查歌名 1 次、逐行翻譯每 12 行 1 次（每次都附整首歌詞）、整理 1 次
const L: string[] = S.lyricLines;
const head = "歌名：夜に駆ける（演唱：YOASOBI）";
const numbered = L.map((l, i) => `${i}: ${l}`).join("\n");
const batches = Math.ceil(L.length / 12);
const perLine = S.lyricLineOut.reduce((a: number, x: string) => a + t(x), 0) / S.lyricLineOut.length;
const lineCost = (l: string) => perLine * (l.length / 10); // 範例三行平均 10 字，依字數比例估
rows.lyrics_id = { in: t(P.LYRICS_ID_SYSTEM) + search + t("夜に駆ける"), out: t(S.lyricId) };
rows.lyrics_lines = {
  calls: batches,
  in_each: t(P.LYRICS_LINES_SYSTEM) + t(`${head}\n\n完整歌詞（行號: 歌詞）：\n${numbered}\n\n這次只翻第 0、1、2、3、4、5、6、7、8、9、10、11 行，依行號順序輸出 12 行 JSON。`),
  out_total: Math.round(L.reduce((a, l) => a + lineCost(l), 0)),
  lines: L.length,
};
rows.lyrics_notes = { in: t(P.LYRICS_NOTES_SYSTEM) + t(`${head}\n\n歌詞：\n${L.join("\n")}`), out: t(S.lyricNotes) };
const ly = rows.lyrics_lines;
rows.lyrics_total = {
  calls: 2 + ly.calls,
  in: rows.lyrics_id.in + ly.in_each * ly.calls + rows.lyrics_notes.in,
  out: rows.lyrics_id.out + ly.out_total + rows.lyrics_notes.out,
};
console.log(JSON.stringify(rows, null, 1));
