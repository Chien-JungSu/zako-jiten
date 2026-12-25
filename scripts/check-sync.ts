// 歌詞跟唱的回歸檢查：npm run check:sync
import assert from "node:assert/strict";
import { alignTimes, clampOffset, fitTimelines, lineAt, offsetText, stepLine, youTubeId, type Timeline } from "../src/lib/lyricsSync";

const V = "M7lc1UVf-VE";
for (const u of [
  V,
  `https://www.youtube.com/watch?v=${V}`,
  `https://www.youtube.com/watch?list=RD1&v=${V}&t=42s`,
  `youtube.com/watch?v=${V}`,
  `https://m.youtube.com/watch?v=${V}`,
  `https://music.youtube.com/watch?v=${V}&si=x`,
  `https://youtu.be/${V}?si=abc`,
  `https://www.youtube.com/shorts/${V}`,
  `https://www.youtube.com/embed/${V}?rel=0`,
  `https://www.youtube-nocookie.com/embed/${V}`,
  `  這首 https://youtu.be/${V} 很好聽`,
])
  assert.equal(youTubeId(u), V, u);
for (const u of ["", "晩餐歌", "https://www.youtube.com/playlist?list=PL123", "https://www.youtube.com/@channel", "https://evil.com/watch?v=" + V, "https://notyoutube.com/watch?v=" + V, "https://www.youtube.com/watch?v=short", "https://youtu.be.evil.com/" + V])
  assert.equal(youTubeId(u), null, u);

const lines = ["朝の光が差す", "君と歩く道", "", "らららと歌おう", "手をつないで", "", "夜の風が吹く", "らららと歌おう", "手をつないで"];
const tl = (texts: [number, string][], duration = 100): Timeline => ({ id: 1, duration, cues: texts.map(([t, text]) => ({ t, text })) });
const full = tl([
  [10, "朝の光が差す"],
  [15, "君と歩く道"],
  [20, ""],
  [30, "らららと歌おう"],
  [35, "手をつないで"],
  [50, "夜の風が吹く"],
  [55, "らららと 歌おう！"],
  [60, "手をつないで"],
]);
const t = alignTimes(lines, full)!;
assert.deepEqual(t, [[10, 15], [15, 20], null, [30, 35], [35, 50], null, [50, 55], [55, 60], [60, 100]]);
// 時間軸少一句：那一行不標，其他照對；重複的副歌不會搶到別次的時間
const miss = alignTimes(lines, { ...full, cues: full.cues.filter((c) => c.t !== 30) })!;
assert.equal(miss[3], null);
assert.deepEqual(miss[7], [55, 60]);
// 對不上七成：不用
assert.equal(alignTimes(lines, tl([[1, "まったく違う歌詞です"], [2, "朝の光が差す"]])), null);
// 挑對得上最多的
assert.deepEqual(fitTimelines(lines, [{ ...full, cues: full.cues.slice(0, 7) }, full]), t);
assert.equal(fitTimelines(lines, []), null);

assert.deepEqual(lineAt(t, 5), { now: -1, last: -1 });
assert.deepEqual(lineAt(t, 16), { now: 1, last: 1 });
assert.deepEqual(lineAt(t, 25), { now: -1, last: 1 }, "間奏不標，但記得上一句");
assert.deepEqual(lineAt(t, 56), { now: 7, last: 7 });
assert.equal(stepLine(t, 1, 1), 3);
assert.equal(stepLine(t, 3, -1), 1);
assert.equal(stepLine(t, -1, 1), 0);
assert.equal(stepLine(t, 8, 1), -1);
assert.equal(clampOffset(0.1 + 0.2), 0.3);
assert.equal(clampOffset(9999), 600);
assert.equal(offsetText(1.5), "延後 1.5 秒");
assert.equal(offsetText(-2), "提早 2.0 秒");
console.log("check:sync 全部通過");
