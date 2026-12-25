import { romaji } from "./furigana";
import type { SentenceToken } from "./lookup";

/**
 * 一行歌詞的羅馬拼音（使用者 2026-12-15 補充）：只用已有的假名讀音在本機轉換，不呼叫 AI；
 * 英文與數字照原文、標點略過；整行沒有日文就不給。有日文詞沒有可靠讀音（讀音空白或不是全假名、
 * 原文有促音而讀音沒有）時整行不給，不猜。
 *
 * 分詞常把促音和前後的字切開（寒かっ|た、回っ|て、だっ|た、だ|っけ），逐 token 各自轉再用空格接，
 * 促音在詞尾會被吃掉、在詞頭會和前一個詞分家（使用者 2026-12-15〈だって僕は〉實例）。
 * 所以先把整行組成「詞」的假名串，促音跨詞界時取消那個詞界，最後才逐詞轉換：
 * - 讀音以っ結尾：和下一個日文詞合成一個詞（samukatta、mawatte、datta）；中間只有空白時照樣接，
 *   遇到標點、英文、行尾就不接，那個促音當喉塞音寫成撇號（romajiRaw 的規則，あっ、→ a'）。
 *   下一個詞是助詞は／へ／を（念 wa／e／o，接起來會拼錯）時也不接。
 * - 讀音以っ開頭（っけ、って）：接回前一個日文詞（dakke）。
 * - 單獨的助動詞「う」（話そ|う）接回前一個詞（hanasou）。
 */
const KANA_RE = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
const JA_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SOKUON_END = /[っッ]$/;
const SOKUON_START = /^[っッ]/;
const LONE_PARTICLE = /^[はへをハヘヲ]$/;
export function lineRomaji(tokens: SentenceToken[]): string | null {
  const words: ({ en: string } | { kana: string })[] = [];
  let hasJa = false;
  let pending = false; // 上一個日文詞以っ結尾、還在等下一個日文詞
  let gap = false; // 上一個日文詞之後只隔了空白（還可以接）
  for (const k of tokens) {
    if (JA_RE.test(k.text)) {
      const r = k.reading ?? "";
      if (!r || !KANA_RE.test(r)) return null;
      // 原文有促音、讀音卻沒有：讀音不可靠，寧缺勿錯
      if (/[っッ]/.test(k.text) && !/[っッ]/.test(r)) return null;
      hasJa = true;
      const prev = words[words.length - 1];
      const prevJa = prev && "kana" in prev ? prev : null;
      const attach =
        prevJa &&
        ((pending && !LONE_PARTICLE.test(r)) || (SOKUON_START.test(r) && !gap) || (!gap && k.pos === "助動詞" && /^[うウ]$/.test(r)));
      if (attach) prevJa.kana += r;
      else words.push({ kana: r });
      pending = SOKUON_END.test(r);
      gap = false;
    } else if (/^\s+$/.test(k.text)) {
      gap = true; // 空白不中斷促音接續
    } else {
      pending = false;
      gap = false;
      if (/[\p{L}\p{N}]/u.test(k.text)) words.push({ en: k.text.trim() });
      else if (words.length) words.push({ en: "" }); // 標點：切開前後，不讓下一個っ開頭的詞接回去
    }
  }
  const out = words.map((w) => ("en" in w ? w.en : romaji(w.kana).toLowerCase())).filter(Boolean);
  // 沒有日文的行（英文、感嘆詞）羅馬拼音和原文一樣，不重複
  return hasJa && out.length ? out.join(" ") : null;
}
