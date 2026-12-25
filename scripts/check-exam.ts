// 模擬考出題、存檔、錯題本與聽解讀音的回歸檢查：npm run check:exam（後端指令用假的，不打 API）
import { resolveLineKana } from "../src/lib/examAudio";
import { createEmptySections, mergeExamParts, parseExamJsonl } from "../src/lib/examGen";
import { retryExamSection, startExamGeneration } from "../src/lib/examJobs";
import { buildDrillSections, mistakeKey, withMistakeKeys } from "../src/lib/examMistakes";
import { loadSettings } from "../src/lib/settings";
import type { ExamConfig, ExamQuestion } from "../src/lib/examTypes";

let fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g !== w) fail++;
  console.log(g === w ? `✓ ${name}` : `✗ ${name}\n  got:  ${g}\n  want: ${w}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- 假的 Tauri 後端 ----
const G = globalThis as any;
const exams = new Map<number, any>();
const calls: Record<string, number> = {};
const notices: any[] = [];
let reply: (label: string, n: number) => { text?: string; error?: string; truncated?: boolean; ms?: number };
let onSave: (() => void) | null = null;
{
  const cbs = new Map<number, (e: any) => void>();
  const listeners: Record<string, number[]> = {};
  let n = 0;
  const emit = (event: string, payload: any) => (listeners[event] ?? []).forEach((i) => cbs.get(i)!({ event, id: 0, payload }));
  G.window = new EventTarget();
  G.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  G.window.addEventListener("exam-job", (e: any) => notices.push(e.detail));
  const run: Record<string, (a: any) => any> = {
    "plugin:event|listen": (a) => ((listeners[a.event] ??= []).push(a.handler), 1),
    kv_get: (a) => (a.key === "settings" ? JSON.stringify({ chain: [{ provider: "gemini", model: "m" }] }) : null),
    exam_get: (a) => structuredClone(exams.get(a.id) ?? null),
    exam_save: (a) => (exams.set(a.exam.id, structuredClone(a.exam)), onSave?.(), a.exam.id),
    exam_save_sections: (a) => {
      onSave?.();
      const e = exams.get(a.id);
      if (e?.status !== "in_progress") return false;
      e.data = structuredClone(a.data);
      return true;
    },
    morph_tokenize: (a) => a.lines.map((t: string) => [{ t, r: "", l: null, p: "" }]),
    jlpt_sample: () => [],
    jlpt_levels: () => ({}),
    ai_stream: (a) => {
      const label = a.req.label;
      const r = reply(label, (calls[label] = (calls[label] ?? 0) + 1));
      setTimeout(() => {
        if (r.text) emit("ai-delta", { id: a.id, text: r.text });
        if (r.truncated) emit("ai-usage", { id: a.id, usage: { truncated: true } });
        emit("ai-done", { id: a.id, text: r.text ?? "", error: r.error ?? null });
      }, r.ms ?? 5);
    },
  };
  G.window.__TAURI_INTERNALS__ = {
    transformCallback: (f: any) => (cbs.set(++n, f), n),
    invoke: async (cmd: string, a: any) => run[cmd]?.(a) ?? null,
  };
}

// ---- 題目解析 ----
const question = (id: unknown, qtype: string, extra: object = {}) =>
  JSON.stringify({ type: "question", id, qtype, stem: `（　　）${id}`, options: ["ア", "イ", "ウ", "エ"], answer: 1, stem_zh: "題", explain: "說明", terms: [], ...extra });
const passage = (id: string, text: string) => JSON.stringify({ type: "passage", id, kind: "short", title: "", text, zh: "" });
const one = (extra: object, qtype = "context") => parseExamJsonl(question("v1", qtype, extra), "vocab", "N5").questions[0];

eq("正解漏寫、null、空字串、超出範圍、寫成文字的題目不採用", [undefined, null, "", 4, -1, "B"].map((answer) => one({ answer })?.answer ?? null), [null, null, null, null, null, null]);
eq("正解是數字字串照樣讀", one({ answer: "2" })?.answer, 2);
{
  const q = one({ options: ["A", "A", "", "B", "C", "D"], answer: 4 });
  eq("選項去掉重複與空白後正解跟著移動", [q?.options, q?.options[q.answer]], [["A", "B", "C", "D"], "C"]);
}
{
  const q = parseExamJsonl(question("l1", "listen_quick", { options: [], voice_options: [{ text: "" }, { text: "はい" }, { text: "いいえ" }, { text: "どうも" }], answer: 2 }), "listening", "N5").questions[0];
  eq("語音選項去掉空白後正解跟著移動", q?.options[q.answer], "いいえ");
}
const star = (stem: string, extra: object) => {
  const q = parseExamJsonl(question("g1", "star_order", { stem, options: ["a", "b", "c", "d"], order: [3, 1, 0, 2], ...extra }), "grammar", "N5").questions[0];
  return [q.star_pos, q.options[q.answer]];
};
eq("★ 位置以題幹為準，正解跟著走", star("私は ＿＿　＿★＿　＿＿　＿＿ です。", { star_pos: 2, answer: 0 }), [1, "b"]);
eq("★ 空格前後黏著字也看得出來", star("私は＿＿　＿＿　＿＿　＿★＿です。", { star_pos: 0, answer: 3 }), [3, "c"]);
eq("題幹看不出 ★ 位置時用 star_pos", star("私は＿＿★＿＿です。", { star_pos: 2, answer: 0 }), [2, "a"]);

const reading = [passage("rp1", "文章一"), question("r1", "reading_short", { passage_id: "rp1" }), question("r2", "reading_short", { passage_id: "rp2" })].join("\n");
eq("文章壞掉的讀解題不採用", parseExamJsonl(reading, "reading", "N5").questions.map((q) => q.id), ["r1"]);
eq("補題時可以沿用先前的文章", parseExamJsonl(reading, "reading", "N5", [{ id: "rp2", kind: "short", title: "", text: "文章二", zh: "" }]).questions.length, 2);
{
  const v = parseExamJsonl(question("q1", "context"), "vocab", "N5").questions[0].id;
  const g = parseExamJsonl(question("q1", "grammar_form"), "grammar", "N5").questions[0].id;
  const r = parseExamJsonl([passage("1", "文"), question(1, "reading_short", { passage_id: 1 })].join("\n"), "reading", "N5");
  eq("各科題目 id 不相撞，文章照樣對得到", [v, g, r.questions[0].id, r.questions[0].passage_id === r.passages[0].id], ["v-q1", "g-q1", "r-1", true]);
}
{
  const plan = { id: "vocab" as const, total: 2, items: [{ qtype: "context" as const, count: 2 }] };
  const more = parseExamJsonl([question("v1", "context"), question("v2", "context"), question("v3", "context")].join("\n"), "vocab", "N5");
  eq("AI 多出的題目不收", mergeExamParts({ passages: [], questions: [] }, more, plan).questions.length, 2);
}

// ---- 錯題本 ----
const listen = (id: string, text: string) =>
  parseExamJsonl(question(id, "listen_task", { stem: undefined, dialogue: [{ speaker: "male", text, reading: "", zh: "" }], spoken_question: { text: "何をしますか", reading: "", zh: "" } }), "listening", "N5").questions[0];
eq("問句相同、對話不同的聽解題是兩筆錯題", new Set([listen("l1", "会議です"), listen("l2", "買い物です")].map((q) => mistakeKey(q, "N5"))).size, 2);
eq("同一題的鍵固定", mistakeKey(listen("l1", "会議です"), "N5"), mistakeKey(listen("l9", "会議です"), "N5"));
{
  const word = one({ target: "飲む" })!;
  eq("有考點詞的題目沿用原本的鍵", mistakeKey(word, "N5"), word.qkey);
  const rq = (extra: object): ExamQuestion => ({ ...parseExamJsonl(reading, "reading", "N5").questions[0], ...extra });
  const p = (text: string) => ({ id: "rp1", kind: "short" as const, title: "", text, zh: "" });
  const secs = buildDrillSections([rq({ _passage: p("甲") }), rq({ _passage: p("乙") }), rq({ id: "r2", _passage: p("甲") })], [], "N5");
  const text = (q: ExamQuestion) => secs[0].passages.find((x) => x.id === q.passage_id)?.text;
  eq("重練：不同考卷的 rp1 各配自己的文章", secs[0].questions.map(text), ["甲", "乙", "甲"]);
  eq("重練：題目 id 不重複、同一篇文章共用", [new Set(secs[0].questions.map((q) => q.id)).size, secs[0].passages.length], [3, 2]);
  const key = mistakeKey(rq({}), "N5", p("甲"));
  const drill = buildDrillSections([rq({})], [p("甲")], "N5", new Map([[key, 77]]));
  eq("從成績頁重練對得回錯題本", drill[0].questions[0].mistake_id, 77);
  const again = withMistakeKeys({ sections: buildDrillSections([rq({ mistake_id: 5, qkey: "舊鍵" })], [p("甲")], "N5") }, "N5");
  eq("錯題本抽出的題目沿用原本的鍵", again.sections[0].questions[0].qkey, "舊鍵");
}

// ---- 聽解讀音（分詞結果取自 morph.rs 實際輸出） ----
const tok = (s: string) =>
  s.split("|").map((x) => {
    const [, t, r, l] = /^(.*?)\((.*?)\)(.*)$/.exec(x)!;
    return { t, r, l: l || null, p: "" };
  });
const kana = (text: string, reading: string, toks: string) => resolveLineKana(text, reading, tok(toks));
eq("分詞沒有讀音的時刻不能漏念", kana("午後2時30分から始まります。", "ごごにじさんじゅっぷんからはじまります。", "午後(ごご)午後|2時()2時|30分(さんじゅっぷん)30分|から(から)|始まります(はじまります)始まる|。()"), "ごごにじさんじゅっぷんからはじまります。");
eq("日期不能漏念，助詞は照樣念わ", kana("今日は12月25日です。", "きょうはじゅうにがつにじゅうごにちです。", "今日(きょう)今日|は(は)|12()12|月(つき)月|25日()25日|です(です)|。()"), "きょうわじゅうにがつにじゅうごにちです。");
eq("讀音以 AI 給的為準（十分）", kana("会議は十分ぐらいです。", "かいぎはじゅっぷんぐらいです。", "会議(かいぎ)会議|は(は)|十分(じゅうぶん)十分|ぐらい(ぐらい)|です(です)|。()"), "かいぎわじゅっぷんぐらいです。");
eq("詞裡的は不改，助詞は／へ才改", kana("母は彼へ手紙を書いた", "はははかれへてがみをかいた", "母(はは)母|は(は)|彼(かれ)彼|へ(へ)|手紙(てがみ)手紙|を(を)|書いた(かいた)書く"), "ははわかれえてがみをかいた");
eq("AI 沒給讀音、分詞又缺讀音：不送 VOICEVOX", kana("午後2時から", "", "午後(ごご)午後|2時()2時|から(から)"), "");
eq("AI 沒給讀音、分詞都有讀音就用分詞", kana("駅で会う", "", "駅(えき)駅|で(で)|会う(あう)会う"), "えきであう");

// ---- 背景出題與存檔 ----
await loadSettings();
const config: ExamConfig = { level: "N5", mode: "quick", practice: true, instantCheck: false, personalize: false, timeLimitSec: 900 };
const full: Record<string, string> = {
  exam_vocab: ["kanji_reading", "context", "paraphrase"].map((t, i) => question(`v${i + 1}`, t)).join("\n"),
  exam_grammar: ["grammar_form", "grammar_form", "star_order"].map((t, i) => question(`g${i + 1}`, t)).join("\n"),
  exam_reading: [passage("rp1", "文"), ...["reading_short", "reading_info", "reading_info"].map((t, i) => question(`r${i + 1}`, t, { passage_id: "rp1" }))].join("\n"),
  exam_listening: ["listen_task", "listen_point"].map((t, i) => question(`l${i + 1}`, t)).join("\n") + "\n" + question("l3", "listen_quick", { voice_options: ["a", "b", "c"] }),
};
const newExam = (id: number) => {
  const e: any = { id, seq: id, level: "N5", mode: "quick", practice: true, status: "in_progress", title: "卷", config, data: { sections: createEmptySections(config) }, answers: {}, elapsed_sec: 0 };
  exams.set(id, e);
  notices.length = 0;
  Object.keys(calls).forEach((k) => delete calls[k]);
  return e;
};
const states = (id: number) => exams.get(id).data.sections.map((s: any) => s.status);

reply = (label, n) => (label === "exam_vocab" && n === 1 ? { error: "API key 無效" } : { text: full[label], ms: 60 });
{
  const e = newExam(1);
  startExamGeneration(e);
  await sleep(40);
  retryExamSection(e, "vocab");
  await sleep(500);
  eq("其他科還在出題時按重試：排進隊伍補出來", [calls.exam_vocab, states(1)], [2, ["done", "done", "done", "done"]]);
  eq("重試成功後通知全部準備好", notices.map((n) => n.ok), [true]);
}
{
  // 存題目的同時交卷：不可以把已交卷改回進行中，也不可以蓋掉作答
  const e = newExam(2);
  onSave = () => {
    onSave = null;
    exams.set(2, { ...exams.get(2), status: "completed", answers: { v1: { choice: 3 } } });
  };
  reply = (label) => ({ text: full[label] });
  startExamGeneration(e);
  await sleep(200);
  eq("背景存檔不蓋掉交卷與作答", [exams.get(2).status, exams.get(2).answers.v1?.choice], ["completed", 3]);
}
{
  const e = newExam(3);
  reply = (label) => (label === "exam_grammar" ? { text: question("g1", "grammar_form") + "\n", truncated: true } : { text: full[label] });
  startExamGeneration(e);
  await sleep(300);
  eq("被截斷只通知一次", notices.map((n) => n.truncated), [true]);
  const g = exams.get(3).data.sections[1];
  eq("失敗的科目保留題目並補上分詞", [g.status, g.questions.length, g.questions[0]?.stemToks?.length], ["error", 1, 1]);
}

console.log(fail ? `\n${fail} 項失敗` : "\n全部通過");
process.exit(fail ? 1 : 0);
