// AI 回傳 JSON 的容錯解析與格式檢查（jsonfix.ts）的回歸檢查：npm run check:json
import { isFormatError, parseJsonLines, parseJsonObject, repairJson } from "../src/lib/jsonfix";
import { parseDetail, completedSections } from "../src/lib/lookup";
import { mergeUserYomi, parseLyrics } from "../src/lib/lyrics";
import { retriable, shape } from "../src/lib/lyricsNotes";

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

// ---- 可以自動重試的錯誤 ----
eq("格式錯誤可重試", retriable(new Error("AI 回傳的格式不正確：回覆不是 JSON")), true);
eq("high demand 可重試", retriable(new Error("Gemini（Google）現在使用的人太多，模型暫時忙不過來（不是你的設定問題）")), true);
eq("key 無效不重試", retriable(new Error("Gemini（Google）的 API key 無效或已被撤銷：請到「設定 › AI 模型」重新貼上正確的 key。")), false);

if (fail) {
  console.log(`\n${fail} 項失敗`);
  process.exit(1);
}
console.log("\n全部通過");
