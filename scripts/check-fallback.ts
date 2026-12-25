// 使用順序備援的回歸檢查：npm run check:fallback
// 用假的後端（__TAURI_INTERNALS__）讓指定模型以各種方式失敗，檢查各功能有沒有改用下一個模型、從哪裡接著做。
type Reply = { text?: string; error?: string; hang?: boolean; truncated?: boolean };
type Req = { model: string; label: string; messages: { role: string; content: string }[] };

let script: (r: Req, n: number) => Reply = () => ({ error: "沒有設定" });
let calls: Req[] = [];
let cancelled = 0;
const entries = new Map<number, any>();
const cbs = new Map<number, (e: any) => void>();
const events = new Map<string, number>();
let cb = 0;
const store = new Map<string, string>();
const g = globalThis as any;
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.window = Object.assign(new EventTarget(), { localStorage: g.localStorage });
const fire = (name: string, payload: unknown) => cbs.get(events.get(name)!)?.({ event: name, id: 0, payload });
g.window.__TAURI_INTERNALS__ = {
  transformCallback: (f: (e: any) => void) => (cbs.set(++cb, f), cb),
  invoke: async (cmd: string, a: any) => {
    if (cmd === "plugin:event|listen") return events.set(a.event, a.handler), a.handler;
    if (cmd === "ai_cancel") return void cancelled++;
    if (cmd === "entry_get") return structuredClone(entries.get(a.id) ?? null);
    if (cmd === "entry_save_detail") return void (entries.get(a.id).detail = a.detail);
    if (cmd === "exam_save_sections") return entries.set(a.id, structuredClone(a.data)), true;
    if (cmd === "jlpt_sample") return [];
    if (cmd === "jlpt_levels") return {};
    if (cmd === "morph_tokenize") return a.lines.map((t: string) => [{ t, r: "", l: null, p: "" }]);
    if (cmd !== "ai_stream") return null;
    calls.push(a.req);
    const r = script(a.req, calls.length);
    if (r.hang) return;
    setTimeout(() => {
      if (r.text) fire("ai-delta", { id: a.id, text: r.text });
      if (r.truncated) fire("ai-usage", { id: a.id, usage: { input: 1, output: 1, thinking: 0, truncated: true } });
      fire("ai-done", { id: a.id, text: r.text ?? "", error: r.error ?? null });
    }, 1);
  },
};

const { streamAI, askJson, parseJson } = await import("../src/lib/api");
const { clearCooling, Route } = await import("../src/lib/fallback");
const { getSettings } = await import("../src/lib/settings");
const { streamDetail, sectionsOf } = await import("../src/lib/lookup");
const { streamLyrics, parseLyrics } = await import("../src/lib/lyrics");
const { createEmptySections } = await import("../src/lib/examGen");
const { startExamGeneration } = await import("../src/lib/examJobs");
const { notesState, startNotes } = await import("../src/lib/lyricsNotes");

let fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) fail++;
  console.log(a === b ? `✓ ${name}` : `✗ ${name}\n  got:  ${a}\n  want: ${b}`);
};
const CUT = "Gemini 的回覆寫到一半連線就中斷了：請再試一次";
const BUSY = "Gemini 回報請求太頻繁（速率限制）：請等一分鐘左右再試。";
const reset = (f: typeof script, models = ["A", "B"]) => {
  calls = [];
  script = f;
  clearCooling();
  getSettings().chain = models.map((model) => ({ provider: "gemini" as const, model }));
};
const used = () => calls.map((c) => c.model).join("");
const msg = { system: "", messages: [{ role: "user" as const, content: "q" }] };
const run = (p: Promise<unknown>) => p.then((v) => v, (e) => `!${e.name}`);

// ---- 共用呼叫 ----
for (const [name, error] of [["額度", "帳戶的餘額或額度不足"], ["流量", BUSY], ["逾時", "回應逾時"], ["空白", "AI 暫時沒有回覆任何內容"], ["CLI", "找不到 Claude Code（claude）"], ["安全機制", "安全機制擋下了"]]) {
  reset((r) => (r.model === "A" ? { error } : { text: "ok" }));
  eq(`還沒輸出就失敗（${name}）`, [await run(streamAI({ ...msg, onDelta: () => {} })), used()], ["ok", "AB"]);
}
reset((r) => (r.model === "A" ? { text: '{"a":', error: CUT } : { text: '{"a":1}' }));
eq("JSON 寫到一半失敗", [await run(streamAI({ ...msg, json: true })), used()], ['{"a":1}', "AB"]);
reset((r) => ({ text: r.model === "A" ? "抱歉，我不能" : '{"a":1}' }));
eq("JSON 格式不對", [await run(askJson(msg, (t) => parseJson(t))), used()], [{ a: 1 }, "AB"]);
reset(() => ({ text: "不是 JSON" }));
eq("全部格式不對：各試一次就停", [await run(askJson(msg, (t) => parseJson(t))), used()], ["!FormatError", "AB"]);
reset((r) => (r.model === "A" ? { error: BUSY } : { text: "ok" }));
await streamAI(msg);
await streamAI(msg);
eq("剛失敗的模型先排後面", used(), "ABB");
clearCooling();
await streamAI(msg);
eq("設定改了就從第一個開始", used(), "ABBAB");
reset((r) => (r.model === "A" ? { error: "安全機制擋下了" } : { text: "ok" }));
await streamAI(msg);
await streamAI(msg);
eq("只和那次內容有關的錯誤不影響下一次的順序", used(), "ABAB");
reset(() => ({ error: BUSY }));
eq("全部失敗", [await run(streamAI(msg)), used()], ["!Error", "AB"]);
{
  reset(() => ({ hang: true }));
  const c = new AbortController();
  const p = run(streamAI({ ...msg, signal: c.signal }));
  setTimeout(() => c.abort(), 20);
  eq("使用者取消不換模型", [await p, used(), cancelled], ["!AbortError", "A", 1]);
}
reset(() => ({ text: "寫到上限", truncated: true }));
eq("達到輸出上限不換模型", [await run(streamAI({ ...msg, onDelta: () => {} })), used()], ["!TruncatedError", "A"]);
{
  const r = new Route();
  const ch = ["A", "B"].map((model) => ({ provider: "gemini", model }));
  r.use(r.start(ch)[0]);
  const second = r.start(ch).map((m) => m.model).join("");
  r.use(ch[1]);
  eq("Route：先換沒試過的，全部試過就停", [second, r.hasNext(), r.start(ch).map((m) => m.model).join("")], ["BA", false, "AB"]);
}

// ---- 詳細內容 ----
const core: any = { kind: "word", direction: "日 → 中", headword: "約束", reading: "やくそく", pos: "名詞", jlpt: "N4", meaning: "約定", accent: 0, tags: [], special_note: null };
const secs = sectionsOf("word", core);
const row = (t: string) => JSON.stringify({ type: t, text: "說明", items: [{ ja: "約束", word: "約束", reading: "やくそく", zh: "約定" }] });
const entry = () => (entries.set(1, { id: 1, kind: "word", core, detail: null }), entries.get(1));
reset((r) => (r.model === "A" ? { text: `${row(secs[0])}\n{"type":"${secs[1]}","te`, error: CUT } : { text: secs.slice(1).map(row).join("\n") }));
{
  const out = String(await run(streamDetail(entry(), () => {})));
  eq("詳細內容寫到一半失敗：從中斷的段落接著寫", [used(), out.split("\n").map((l) => JSON.parse(l).type), calls[1].messages[0].content.includes(`只輸出這些 type：${secs.slice(1).join("、")}`)], ["AB", secs, true]);
}
reset((r) => ({ text: (r.model === "A" ? secs.slice(0, 2) : secs.slice(2)).map(row).join("\n") }));
eq("詳細內容漏段：由下一個模型補", [String(await run(streamDetail(entry(), () => {}))).split("\n").length, used()], [secs.length, "AB"]);
reset(() => ({ text: `${row(secs[0])}\n`, error: CUT }));
eq("詳細內容全部中斷：保留內容並停下來", [await run(streamDetail(entry(), () => {})), used(), entries.get(1).detail.includes("<!--partial-->")], ["!Error", "AB", true]);

// ---- 歌詞 ----
const song: any = { kind: "lyrics", title: "歌", artist: "人", lines: ["空が青い", "風が吹く", "君を待つ"], lrclib_id: 1 };
const line = (i: number) => JSON.stringify({ type: "line", i, zh: `第${i}句` });
const lyr = () => (entries.set(2, { id: 2, kind: "lyrics", core: song, detail: null }), entries.get(2));
const zhs = (t: unknown) => [...parseLyrics(String(t), true).lines.values()].map((l: any) => l.zh);
reset((r) => (r.model === "A" ? { text: `${line(0)}\n{"type":"li`, error: CUT } : { text: `${line(1)}\n${line(2)}` }));
{
  const t0 = Date.now();
  const out = await run(streamLyrics(lyr(), () => {}));
  eq("歌詞寫到一半失敗：馬上由下一個模型補沒翻的行", [zhs(out), used(), calls[1].messages[0].content.includes("第 1、2 行"), Date.now() - t0 < 1500], [["第0句", "第1句", "第2句"], "AB", true, true]);
}
reset((r) => ({ text: r.model === "A" ? line(0) : `${line(1)}\n${line(2)}` }));
eq("歌詞漏翻：由下一個模型補", [zhs(await run(streamLyrics(lyr(), () => {}))).length, used()], [3, "AB"]);

// ---- 歌詞整理 ----
{
  const good: Record<string, unknown> = { summary: { text: "寓意" }, points: { items: [{ text: "重點" }] }, vocab: { items: [{ word: "空" }] }, grammar: { items: [{ pattern: "〜が" }] } };
  const of = (r: Req) => good[r.label.replace("lyrics_", "")];
  // 四種失敗各一段：格式不對、額度、寫到一半中斷、缺必要欄位
  const bad: Record<string, Reply> = { lyrics_summary: { text: "沒辦法" }, lyrics_points: { error: "帳戶的餘額或額度不足" }, lyrics_vocab: { text: '{"items":[', error: CUT }, lyrics_grammar: { text: '{"items":[]}' } };
  reset((r) => (r.model === "A" ? bad[r.label] : { text: JSON.stringify(of(r)) }));
  entries.set(3, { id: 3, kind: "lyrics", core: song, detail: song.lines.map((_: string, i: number) => line(i)).join("\n") });
  const t0 = Date.now();
  await startNotes(3);
  while ([...(notesState(3)?.values() ?? [])].some((x) => x.status === "running") && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 20));
  const st = [...notesState(3)!.values()];
  eq("歌詞整理：失敗的段落馬上由下一個模型寫", [st.map((x) => x.status), st.map((x) => x.attempt), Date.now() - t0 < 1500], [["done", "done", "done", "done"], [1, 1, 1, 1], true]);
}

// ---- 模擬考出題 ----
{
  const config: any = { level: "N5", mode: "section", singleSection: "vocab", personalize: false, practice: true };
  const make = (id: number): any => ({ id, seq: id, title: "考卷", level: "N5", mode: "section", practice: true, status: "in_progress", config, data: { config, sections: createEmptySections("N5", "section", "vocab") }, answers: {} });
  let serial = 0;
  // 依提示詞裡還缺的題型出題：每題題幹不同
  const q = (qtype: string) => JSON.stringify({ type: "question", id: `x${++serial}`, qtype, stem: `【約束${serial}】を守る（　　）`, target: `約束${serial}`, options: ["ア", "イ", "ウ", "エ"], answer: 1, stem_zh: "題", explain: "說明", terms: [] });
  const all = () => ["kanji_reading", "orthography", "context", "paraphrase", "usage"].flatMap((t) => Array.from({ length: 6 }, () => q(t))).join("\n");
  const wait = async (e: any) => {
    const t0 = Date.now();
    const status = () => entries.get(e.id)?.sections[0].status;
    while (status() !== "done" && status() !== "error" && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 20));
    return [status(), used(), Date.now() - t0 < 1500];
  };
  const cases: [string, Reply][] = [
    ["讀不到題目", { text: "抱歉，我不能出題" }],
    ["額度用完", { error: "帳戶的餘額或額度不足" }],
    ["出了一題後被安全機制擋下", { text: `${q("kanji_reading")}\n`, error: "安全機制擋下了" }],
  ];
  for (const [i, [name, bad]] of cases.entries()) {
    reset((r) => (r.model === "A" ? bad : { text: all() }));
    const e = make(10 + i);
    startExamGeneration(e);
    eq(`模擬考${name}：馬上由下一個模型出`, await wait(e), ["done", "AB", true]);
  }
}

console.log(fail ? `\n${fail} 項失敗` : "\n全部通過");
process.exit(fail ? 1 : 0);
