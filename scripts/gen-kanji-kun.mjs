// 由 KANJIDIC2（EDRDG，CC BY-SA 4.0）產生「漢字＋送り仮名」的訓讀（例：験 → ため.す），
// 給 furigana.ts 在 AI 沒給讀音時補標「験す」「試した」這類詞的振假名。
// 用法：node scripts/gen-kanji-kun.mjs
import { readFileSync, writeFileSync } from "node:fs";
const KANJIS = JSON.parse(readFileSync(new URL("../node_modules/kanjidic2-json/KANJIS.json", import.meta.url), "utf8"));
const out = {};
for (const k of KANJIS) {
  if (!k.grade && !k.jlpt && !k.freq) continue;
  const set = new Set();
  for (const r of k.readings?.ja_kun ?? []) {
    if (r.startsWith("-") || r.endsWith("-")) continue; // 接頭／接尾用法不拿來猜
    if (!r.includes(".")) continue;
    set.add(r);
  }
  if (set.size) out[k.literal] = [...set].join("|");
}
writeFileSync(new URL("../src/data/kanjiKun.json", import.meta.url), JSON.stringify(out));
console.log(Object.keys(out).length, "kanji");
