// 預先合成內建語音（啟動畫面「雑魚辞典」、導覽完成頁的問候），放進 public/voice/ 隨 App 發佈。
// 使用者 2026-12-13 要求：沒裝 VOICEVOX 也能播。由 .github/workflows/voice-clips.yml 在 CI 用官方 Docker 引擎執行，
// 合成方式和 App 相同（片假名送 audio_query，style 5＝ずんだもん・セクシー）。
// 音聲：VOICEVOX:ずんだもん（商用・非商用可，需標示 credit；見 README 與關於頁）。
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = process.env.VOICEVOX_URL ?? "http://127.0.0.1:50021";
const SPEAKER = 5;
// 2026-12-13 使用者反映完成頁語音不順：舊版用空格分開的片假名，每個空格都被念成約 0.5 秒的停頓。
// 改成一般日文（只有「、」停頓），並核對引擎讀出來的假名，讀錯就讓 CI 失敗，避免漢字被念錯。
const CLIPS = {
  "zako-jiten": { text: "ザコジテン", expect: "ザコジテン" },
  greeting: { text: "準備しました、よろしくお願いします！", expect: "ジュンビシマシタ、ヨロシクオネガイシマス" },
};

mkdirSync("public/voice", { recursive: true });
const version = await (await fetch(`${BASE}/version`)).json();
const notes = [];
for (const [name, { text, expect }] of Object.entries(CLIPS)) {
  const q = await (await fetch(`${BASE}/audio_query?${new URLSearchParams({ text, speaker: SPEAKER })}`, { method: "POST" })).json();
  const said = q.accent_phrases.map((p) => p.moras.map((m) => m.text).join("") + (p.pause_mora ? "、" : "")).join("").replace(/、$/, "");
  console.log(name, "讀音：", said, "／重音句：", q.accent_phrases.map((p) => `${p.moras.map((m) => m.text).join("")}(${p.accent})`).join(" "));
  if (said !== expect) throw new Error(`${name} 讀音不對：${said}（應為 ${expect}）`);
  notes.push(`${name}: ${text} → ${said}`);
  const res = await fetch(`${BASE}/synthesis?speaker=${SPEAKER}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(q) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const wav = Buffer.from(await res.arrayBuffer());
  writeFileSync(`public/voice/${name}.wav`, wav);
  console.log(name, wav.length, "bytes");
}
writeFileSync("public/voice/SOURCE.txt", `VOICEVOX ENGINE ${version} / speaker ${SPEAKER}（VOICEVOX:ずんだもん）\n由 scripts/gen-voice-clips.mjs 產生。\n${notes.join("\n")}\n`);
