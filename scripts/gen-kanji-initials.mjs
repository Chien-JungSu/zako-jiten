// 由 KANJIDIC2（EDRDG，CC BY-SA 4.0）產生「每個漢字讀音可能的第一個假名」，
// 給 furigana.ts 檢查讀音分配是否合理（例如「世界観」不能分到「はせかいかん」）。
// 用法：node scripts/gen-kanji-initials.mjs
import { readFileSync, writeFileSync } from "node:fs";
const KANJIS = JSON.parse(readFileSync(new URL("../node_modules/kanjidic2-json/KANJIS.json", import.meta.url), "utf8"));

const hira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
// 連濁、半濁音：第一個假名可能變濁音
const VOICE = { か: "が", き: "ぎ", く: "ぐ", け: "げ", こ: "ご", さ: "ざ", し: "じ", す: "ず", せ: "ぜ", そ: "ぞ", た: "だ", ち: "ぢじ", つ: "づず", て: "で", と: "ど", は: "ばぱ", ひ: "びぴ", ふ: "ぶぷ", へ: "べぺ", ほ: "ぼぽ" };
const out = {};
for (const k of KANJIS) {
  if (!k.grade && !k.jlpt && !k.freq) continue; // 常用、人名用與常見字
  const rs = [...(k.readings?.ja_on ?? []), ...(k.readings?.ja_kun ?? [])]; // 不含人名讀法（太寬鬆）
  const set = new Set();
  for (const r of rs) {
    const c = hira(r.replace(/^[-.]/, ""))[0];
    if (!c) continue;
    set.add(c);
    for (const v of VOICE[c] ?? "") set.add(v);
  }
  if (set.size) out[k.literal] = [...set].sort().join("");
}
writeFileSync(new URL("../src/data/kanjiInitials.json", import.meta.url), JSON.stringify(out));
console.log(Object.keys(out).length, "kanji");
