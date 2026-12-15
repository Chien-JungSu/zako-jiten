// 量測歌詞模式的外部服務回應時間（README「AI 呼叫次數與 token 用量」的歌詞段落）。
// 照 App 的順序（src-tauri/src/music.rs）向 LRCLIB 取歌詞、向 iTunes 取試聽，每首歌量一次，輸出 JSON。
// CI 在公開 repo 執行；本機執行：node scripts/measure-lyrics.mjs
const UA = "zako-jiten/measure (https://github.com/Chien-JungSu/zako-jiten)";
const SONGS = [
  ["夜に駆ける", "YOASOBI"],
  ["アイドル", "YOASOBI"],
  ["うっせぇわ", "Ado"],
  ["晩餐歌", "tuki."],
  ["Lemon", "米津玄師"],
  ["怪獣の花唄", "Vaundy"],
  ["マリーゴールド", "あいみょん"],
  ["ドライフラワー", "優里"],
];
async function timed(url) {
  const t0 = performance.now();
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    const body = await r.text();
    return { ms: Math.round(performance.now() - t0), status: r.status, bytes: body.length, body };
  } catch (e) {
    return { ms: Math.round(performance.now() - t0), status: 0, error: String(e) };
  }
}
const q = (o) => new URLSearchParams(o).toString();
const stat = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  return { n: v.length, avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length), median: v[Math.floor(v.length / 2)], max: v[v.length - 1] };
};
const rows = [];
for (const [track, artist] of SONGS) {
  const get = await timed(`https://lrclib.net/api/get?${q({ track_name: track, artist_name: artist })}`);
  const search = await timed(`https://lrclib.net/api/search?${q({ track_name: track, artist_name: artist })}`);
  const title = await timed(`https://lrclib.net/api/search?${q({ track_name: track })}`);
  const itunes = await timed(`https://itunes.apple.com/search?${q({ term: `${track} ${artist}`, country: "JP", media: "music", entity: "song", limit: "10" })}`);
  let lines = null;
  try {
    const j = JSON.parse(get.body);
    lines = (j.plainLyrics ?? "").split("\n").filter((l) => l.trim()).length || null;
  } catch {}
  rows.push({ track, artist, get: [get.status, get.ms], search: [search.status, search.ms], search_title: [title.status, title.ms], itunes: [itunes.status, itunes.ms], lines });
}
const ok = (k) => rows.map((r) => (r[k][0] === 200 ? r[k][1] : null));
const out = {
  measured_at: new Date().toISOString(),
  runner: process.env.RUNNER_OS ? `GitHub Actions ${process.env.RUNNER_OS}` : "local",
  lrclib_get_ms: stat(ok("get")),
  lrclib_search_ms: stat(ok("search")),
  lrclib_search_title_ms: stat(ok("search_title")),
  itunes_ms: stat(ok("itunes")),
  lyric_lines: stat(rows.map((r) => r.lines)),
  songs: rows,
};
console.log(JSON.stringify(out, null, 1));
if (process.env.GITHUB_STEP_SUMMARY) {
  const fs = await import("node:fs");
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 歌詞來源回應時間\n\`\`\`json\n${JSON.stringify(out, null, 1)}\n\`\`\`\n`);
}
