// AI 回傳 JSON 的容錯解析與格式檢查（jsonfix.ts）的回歸檢查：npm run check:json
import { alignTokens, normalizeCore } from "../src/lib/coreShape";
import { filterQuery } from "../src/lib/inputFilter";
import { conjugable } from "../src/lib/lookup";
import { parsePartialJson } from "../src/lib/partialJson";
import { isFormatError, parseJsonLines, parseJsonObject, repairJson } from "../src/lib/jsonfix";
import { parsePartialJson } from "../src/lib/partialJson";
import { parseDetail, completedSections } from "../src/lib/lookup";
import { keepComplete, mergeUserYomi, parseLyrics } from "../src/lib/lyrics";
import { retriable, shape } from "../src/lib/lyricsNotes";
import { mergeExamParts, parseExamJsonl, remainingPlan } from "../src/lib/examGen";

let fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    fail++;
    console.log(`✗ ${name}\n  got:  ${g}\n  want: ${w}`);
  } else console.log(`✓ ${name}`);
};
const throwsFormat = (name: string, f: () => unknown) => {
  try {
    f();
    fail++;
    console.log(`✗ ${name}：沒有丟錯`);
  } catch (e) {
    if (isFormatError(e)) console.log(`✓ ${name}（${(e as Error).message}）`);
    else {
      fail++;
      console.log(`✗ ${name}：丟的不是 FormatError：${e}`);
    }
  }
};

// ---- 後端轉換後的錯誤說明：該不該自動重試 ----
eq("後端錯誤說明可重試", [
  "Gemini（Google） 的回覆寫到一半連線就中斷了：請再試一次；常發生時請檢查網路，或改用其他模型。",
  "Gemini（Google） 回報請求太頻繁（速率限制，免費方案有每分鐘上限）：請等約 35 秒再試",
  "AI 暫時沒有回覆任何內容，請再試一次；常發生時可換其他模型。",
  "Codex CLI 執行到一半就結束了，內容沒有寫完，請再試一次（串流中斷）。",
].map((m) => retriable(new Error(m))), [true, true, true, true]);
eq("安全機制擋下不重試", retriable(new Error("Gemini（Google） 的安全機制擋下了這次請求或回覆（可能是敏感內容，或和有版權的文字太像）：請換個說法，或改用其他模型。")), false);

// ---- 單一物件 ----
eq("plain", parseJsonObject('{"a":1}'), { a: 1 });
eq("fence", parseJsonObject('```json\n{"a":1}\n```'), { a: 1 });
eq("前後說明文字", parseJsonObject('好的，以下是結果：\n{"words":["猫","犬"]}\n希望有幫助'), { words: ["猫", "犬"] });
eq("多餘逗號", parseJsonObject('{"words":["猫","犬",],}'), { words: ["猫", "犬"] });
eq("字串裡直接換行", parseJsonObject('{"text":"第一段\n第二段"}'), { text: "第一段\n第二段" });
eq("字串裡的括號不影響", parseJsonObject('說明 {"text":"「}」與{"}'), { text: "「}」與{" });
eq("取最大的物件", parseJsonObject('{"x":1} 然後 {"words":["a","b"],"n":2}'), { words: ["a", "b"], n: 2 });
eq("repair 不動字串裡的逗號", repairJson('{"a":"x, }"}'), '{"a":"x, }"}');
throwsFormat("空回覆", () => parseJsonObject(""));
throwsFormat("不是 JSON", () => parseJsonObject("抱歉，我無法回答"));
throwsFormat("沒寫完", () => parseJsonObject('{"words":["a"'));

// ---- JSON Lines ----
const multi = '{"type":"explanation",\n "text":"說明"}\n- {"type":"tip","text":"小提醒"}\n```\n';
eq("多行物件與行首「- 」", parseJsonLines(multi).objects.map((o) => o.type), ["explanation", "tip"]);
eq("包成陣列", parseJsonLines('[{"type":"a","x":1},{"type":"b","x":2}]').objects.map((o) => o.type), ["a", "b"]);
eq("包成外層物件", parseJsonLines('{"sections":[{"type":"a"},{"type":"b"}]}').objects.map((o) => o.type), ["a", "b"]);
eq("串流中最後一個沒寫完", parseJsonLines('{"type":"a"}\n{"type":"b","text":"寫到一').partial?.type, "b");
eq("complete 時不取沒寫完的", parseJsonLines('{"type":"a"}\n{"type":"b","text":"寫到一', true).partial, null);

// 某一行引號沒成對：只壞那一行，後面照樣讀得到
const broken = parseJsonLines('{"type":"a","text":"他說"好}\n{"type":"b","text":"正常"}\n{"type":"c"}', true);
eq("壞掉的一行不吞掉後面", [broken.objects.map((o) => o.type), broken.bad], [["b", "c"], 1]);
eq("字串裡換行不受影響", parseJsonLines('{"type":"a","text":"第一段\n第二段"}\n{"type":"b"}').objects.map((o) => o.type), ["a", "b"]);
eq("串流中字串裡有換行", parsePartialJson<any>('{"text":"第一段\n第二'), { text: "第一段\n第二" });
eq("串流中 \\u 寫到一半", parsePartialJson<any>('{"text":"あ\\u30'), { text: "あ" });

const d = parseDetail('{"type":"breakdown","items":[]}\n{"type":"grammar","items":[{"pattern":"〜て"}]}\n{"type":"nuance","te');
eq("parseDetail current", d.current, "nuance");
eq("parseDetail sections", [...d.sections.keys()], ["breakdown", "grammar", "nuance"]);
eq(
  "completedSections 不算寫到一半的",
  completedSections('{"type":"breakdown","items":[]}\n{"type":"grammar","items":[]}\n{"type":"nuance","te', "sentence"),
  ["breakdown", "grammar"],
);
eq(
  "completedSections 多行物件也算",
  completedSections('```json\n{"type":"breakdown",\n"items":[]}\n{"type":"grammar","items":[]}\n{"type":"nuance","text":"x"}\n```', "sentence"),
  ["breakdown", "grammar", "nuance"],
);

const ly = parseLyrics('{"type":"line","i":"0","zh":"一"}\n{"type":"line","i":1,\n"zh":"二"}\n', true);
eq("歌詞行號是字串也收、多行物件也收", [...ly.lines.keys()], [0, 1]);

{
  // 多批同時翻譯：前一批停在寫到一半的行，不能讓後面批次的完整內容讀不到
  const L = (i: number) => `{"type":"line","i":${i},"zh":"譯${i}"}`;
  const cut = '{"type":"line","i":1,"zh":"寫到一';
  eq("前一批寫到一半、後一批完整", [...parseLyrics([L(0), cut, L(16), L(17)].join("\n")).lines.keys()], [0, 16, 17]);
  eq("最後一行寫到一半照樣顯示", parseLyrics([L(16), cut].join("\n")).current, "line:1");
  eq("斷掉的行丟掉、陣列與多行物件攤平", keepComplete(["[" + L(0) + ",", L(1) + "]", cut, '{"type":"line",', '"i":2,"zh":"二"}', L(3)].join("\n")).split("\n").length >= 3, true);
}

// ---- 歌詞整理的格式檢查 ----
eq("summary", shape("summary", { text: " 寓意 " }).text, "寓意");
eq("points 給字串陣列", shape("points", { items: ["重點一", "重點二"] }).items.map((x: any) => x.text), ["重點一", "重點二"]);
eq("vocab 陣列放錯名稱", shape("vocab", { vocab: [{ word: "夜", reading: "よる" }] }).items.length, 1);
eq("grammar 濾掉缺 pattern 的項目", shape("grammar", { items: [{ explain: "x" }, { pattern: "〜て" }] }).items.length, 1);
throwsFormat("summary 空的", () => shape("summary", { text: "" }));
throwsFormat("vocab 沒有項目", () => shape("vocab", { items: [] }));
throwsFormat("grammar 項目都缺欄位", () => shape("grammar", { items: [{ explain: "x" }] }));

// ---- 歌詞的歌唱讀音與使用者改的讀音（使用者 2026-12-20） ----
{
  const p = parseLyrics(
    [
      '{"type":"line","i":0,"zh":"我的容身之處","yomi":[{"t":"私","r":"あたし"}]}',
      '{"type":"uyomi","t":"私","r":"あたし"}',
      '{"type":"uyomi","t":"運命","r":"さだめ","ln":"運命の人"}',
      '{"type":"uyomi","t":"私","r":"わたくし"}',
      '{"type":"uyomi","t":"運命","r":"","ln":"運命の人"}',
      '{"type":"uyomi","t":"夢","r":"yume"}',
    ].join("\n"),
    true,
  );
  eq("AI 的 yomi 讀得到", p.lines.get(0)?.yomi?.[0]?.r, "あたし");
  eq("uyomi 不算整理段落", p.sections.has("uyomi"), false);
  eq("uyomi 同一個詞以最後一筆為準、還原的拿掉、非假名的丟掉", JSON.stringify(p.uyomi.map((u) => [u.t, u.r, u.ln ?? null])), JSON.stringify([["私", "わたくし", null]]));
  eq("整首與單行分開記", mergeUserYomi([{ type: "uyomi", t: "私", r: "あたし" }, { type: "uyomi", t: "私", r: "わたし", ln: "x" }]).length, 2);
}

// ---- 模擬考出題 ----
{
  const q = (id: string, target: string, qtype = "context") =>
    JSON.stringify({ type: "question", id, qtype, prompt: "選出答案", stem: `（　　）を${target}`, target, options: ["一", "二", "三", "四"], answer: 1, stem_zh: "題目", explain: "說明", terms: [] });
  const ids = (raw: string) => parseExamJsonl(raw, "vocab", "N5").questions.map((x) => x.id);
  eq("模擬考：一般 JSON Lines", ids([q("v1", "飲む"), q("v2", "食べる")].join("\n")), ["v1", "v2"]);
  eq("模擬考：圍欄、跨行、多餘逗號", ids("```json\n" + JSON.stringify(JSON.parse(q("v1", "飲む")), null, 2).replace(/\n}$/, ",\n}") + "\n" + q("v2", "食べる") + "\n```"), ["v1", "v2"]);
  eq("模擬考：包成陣列或外層物件", [ids(`[${q("v1", "飲む")},\n${q("v2", "食べる")}]`), ids(`{"questions":[${q("v1", "飲む")},${q("v2", "食べる")}]}`)], [["v1", "v2"], ["v1", "v2"]]);
  eq("模擬考：一題引號壞掉不影響後面的題", ids([q("v1", "飲む"), q("v2", "食べる").replace("說明", '說"明'), q("v3", "見る"), q("v4", "聞く")].join("\n")).filter((x) => x !== "v2"), ["v1", "v3", "v4"]);
  eq("模擬考：串流中還沒寫完的題目不採用", ids(q("v1", "飲む") + "\n" + q("v2", "食べる").slice(0, -30)), ["v1"]);

  const plan = { id: "vocab" as const, total: 4, items: [{ qtype: "context" as const, count: 3 }, { qtype: "usage" as const, count: 1 }] };
  const keep = parseExamJsonl([q("v1", "飲む"), q("v2", "食べる")].join("\n"), "vocab", "N5");
  eq("模擬考：重試只補還沒出的題型與題數", remainingPlan(plan, keep.questions), { id: "vocab", total: 2, items: [{ qtype: "context", count: 1 }, { qtype: "usage", count: 1 }] });
  const more = parseExamJsonl([q("v1", "見る"), q("v2", "飲む"), q("v3", "聞く", "usage")].join("\n"), "vocab", "N5");
  const all = mergeExamParts(keep, more, plan);
  eq("模擬考：補題不動已有題目的 id、去掉重複考點", all.questions.map((x) => [x.id, x.target]), [["v1", "飲む"], ["v2", "食べる"], ["v1-2", "見る"], ["v3", "聞く"]]);
  eq("模擬考：補齊後不再補", remainingPlan(plan, all.questions).total, 0);
}

// ---- 核心欄位補形狀、例句分詞對齊、輸入過濾 ----
{
  const s = normalizeCore<any>({ kind: "sentence", japanese: "水を飲む。", chinese: "喝水。", tokens: [{ text: "水", lemma: "水", reading: "みず" }, null, { text: "飲む", lemma: "null" }] });
  eq("句子核心缺欄位", [s.direction, s.tags, s.correction, s.tokens.length, s.tokens[1].lemma], ["日 → 中", [], null, 2, null]);
  const w = normalizeCore<any>({ kind: "word", headword: "水", reading: "みず", meaning: "水", accent: "0", jlpt: "JLPT N5", tags: null });
  eq("單字核心型別不對", [w.accent, w.jlpt, w.tags, w.pos], [0, "N5", [], ""]);
  eq("歌詞核心不動", normalizeCore<any>({ kind: "lyrics", title: "x" }), { kind: "lyrics", title: "x" });
  eq("分詞漏字時補回原文", alignTokens("水を飲む。", s.tokens).map((t) => t.text), ["水", "を", "飲む", "。"]);
  eq("分詞有原文沒有的詞", alignTokens("水を飲む", [{ text: "お水" }, { text: "を" }]).map((t) => t.text), ["水", "を", "飲む"]);
  eq("串流停在 null 中間", parsePartialJson('{"type":"examples","items":[{"ja":"水を","tokens":[{"text":"を","lemma":nu'), { type: "examples", items: [{ ja: "水を", tokens: [{ text: "を", lemma: null }] }] });
  eq("輸入過濾：分開的濁點與半形片假名", filterQuery("か\u3099くせい ｶﾞｸ"), { text: "がくせい ガク", blocked: [] });
  eq("輸入過濾：符號照樣攔", filterQuery("推し★"), { text: "推し", blocked: ["★"] });
  const pos = (p: string) => conjugable({ kind: "word", pos: p } as any);
  eq("感動詞不列形態變化", [pos("感動詞"), pos("一段動詞"), pos("名詞・サ變動詞（する）"), pos("名詞")], [false, true, true, false]);
}

// ---- 可以自動重試的錯誤 ----
eq("格式錯誤可重試", retriable(new Error("AI 回傳的格式不正確：回覆不是 JSON")), true);
eq("high demand 可重試", retriable(new Error("Gemini（Google）現在使用的人太多，模型暫時忙不過來（不是你的設定問題）")), true);
eq("key 無效不重試", retriable(new Error("Gemini（Google）的 API key 無效或已被撤銷：請到「設定 › AI 模型」重新貼上正確的 key。")), false);

if (fail) {
  console.log(`\n${fail} 項失敗`);
  process.exit(1);
}
console.log("\n全部通過");
