/**
 * 查詢輸入框的字元過濾（使用者 2026-12-13 要求）：
 * 只接受英文字母、中文、日文，以及查句子時需要的數字、空白與常用標點；
 * 其他字元（表情符號、@#$ 等符號、韓文、西里爾字母、控制字元…）攔下並告訴使用者是哪個字。
 */
const ALLOWED =
  /[A-Za-zＡ-Ｚａ-ｚ0-9０-９\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〆〇ヶヵーｰ\s、。，．,.!?！？「」『』（）()【】〜～~・･…：:；;'"‘’“”\-－―—《》〈〉]/u;

export interface FilterResult {
  text: string;
  /** 被攔下的字元（去重，依出現順序）。 */
  blocked: string[];
}

export function filterQuery(input: string): FilterResult {
  // 分開存的濁點（か＋U+3099，從 macOS 等處貼上）與半形片假名（ｶﾞ）先合成一般寫法，不要被當成不允許的字元
  input = input.replace(/[\uFF65-\uFF9F]+/g, (s) => s.normalize("NFKC")).normalize("NFC");
  let text = "";
  const blocked: string[] = [];
  // 用 Intl.Segmenter 以字素為單位，讓 👍🏽、👨‍👩‍👧 這類組合表情符號整個算一個字
  const I = Intl as any;
  const seg = I?.Segmenter ? new I.Segmenter("ja", { granularity: "grapheme" }) : null;
  const parts: string[] = seg ? Array.from(seg.segment(input) as Iterable<{ segment: string }>, (s) => s.segment) : Array.from(input);
  for (const ch of parts) {
    // 一個字素裡所有字元都要合法（避免「あ」＋組合符號混進來）
    if (Array.from(ch).every((c) => ALLOWED.test(c))) text += ch;
    else if (!blocked.includes(ch)) blocked.push(ch);
  }
  return { text, blocked };
}

/** 顯示用：看不見的字元（控制字元、零寬字元）改成 U+XXXX。 */
export function showChar(ch: string): string {
  if (/^[\p{C}\p{Z}\p{M}]+$/u.test(ch))
    return Array.from(ch, (c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join(" ");
  return ch;
}

export function blockedMessage(blocked: string[]): string {
  const shown = blocked.slice(0, 6).map((c) => `「${showChar(c)}」`).join("");
  const more = blocked.length > 6 ? `等 ${blocked.length} 個字元` : "";
  return `已攔截${shown}${more}：查詢只能輸入英文字母、中文、日文（可含數字、空白與常用標點）。`;
}
