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
console.log(JSON.stringify(rows, null, 1));
