/**
 * 解析還在串流中、尚未完整的 JSON：補上未關閉的字串與括號，
 * 讓畫面能在 AI 逐 token 輸出時就顯示已經寫出來的內容。
 */
export function parsePartialJson<T = unknown>(src: string): T | null {
  const s = src.trim();
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    /* 繼續補齊 */
  }
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (const c of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") stack.pop();
  }
  let fixed = s;
  if (inStr) fixed += esc ? '\\"' : '"';
  // 多試幾種收尾方式：去掉懸空的逗號、冒號或未完成的鍵
  const candidates = [fixed, fixed.replace(/,\s*$/, ""), fixed.replace(/,?\s*"[^"]*"\s*:?\s*$/, ""), fixed.replace(/:\s*$/, ": null")];
  // 剛好停在 null、true、false 或數字中間（"lemma":nu）
  if (!inStr) candidates.push(fixed.replace(/([:,[]\s*)(?:n|nu|nul|t|tr|tru|f|fa|fal|fals|-)$/, "$1null"));
  for (const c of candidates) {
    try {
      return JSON.parse(c + [...stack].reverse().join("")) as T;
    } catch {
      /* 下一個 */
    }
  }
  return null;
}
