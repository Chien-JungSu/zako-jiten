const SMALL = new Set("ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ");

/** 把假名切成拍：拗音小字併入前一拍，促音「っ」與長音「ー」各自成拍。 */
export function morae(kana: string): string[] {
  const out: string[] = [];
  for (const c of kana.replace(/\s/g, "")) {
    if (SMALL.has(c) && out.length) out[out.length - 1] += c;
    else out.push(c);
  }
  return out;
}

/**
 * 東京式重音：accent = 下降核位置（0 = 平板型）。
 * 回傳每拍高(true)/低(false)，最後再附上一個「後接助詞」的高低。
 */
export function pitchPattern(count: number, accent: number): boolean[] {
  const p: boolean[] = [];
  for (let i = 1; i <= count + 1; i++) {
    if (accent === 0) p.push(i !== 1);
    else if (accent === 1) p.push(i === 1);
    else p.push(i !== 1 && i <= accent);
  }
  // 平板型只有一拍時第一拍為低、助詞高
  return p;
}

export function accentName(count: number, accent: number | null | undefined): string {
  if (accent == null) return "";
  if (accent === 0) return "平板型";
  if (accent === 1) return "頭高型";
  if (accent === count) return "尾高型";
  return "中高型";
}

/** 依字數在 max~min 之間線性縮放字級（px）。 */
export function fitSize(text: string, max: number, min: number, shortLen = 4, longLen = 16): number {
  const n = [...(text ?? "")].length;
  if (n <= shortLen) return max;
  if (n >= longLen) return min;
  return Math.round(max - ((n - shortLen) / (longLen - shortLen)) * (max - min));
}

export type RubyPart = { t: string; r?: string };

/** 解析 AI 內文中的振假名記法：｛漢字｜かんじ｝。 */
export function parseRubyMarkup(s: string): RubyPart[] {
  const parts: RubyPart[] = [];
  const re = /[｛{]\s*([^｜|｝}]+?)\s*[｜|]\s*([^｝}]+?)\s*[｝}]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push({ t: s.slice(last, m.index) });
    parts.push({ t: m[1], r: m[2] });
    last = m.index + m[0].length;
  }
  if (last < s.length) parts.push({ t: s.slice(last) });
  return parts;
}

export function stripRubyMarkup(s: string): string {
  return parseRubyMarkup(s).map((p) => p.t).join("");
}

/** 把振假名記法轉成純假名讀音（給朗讀用）。 */
export function rubyMarkupToKana(s: string): string {
  return parseRubyMarkup(s).map((p) => p.r ?? p.t).join("");
}

export const isJapanese = (s: string) => /[぀-ヿ]/.test(s);

const KATA_ONLY = /^[ァ-ヺー・\s]+$/;

/**
 * 外來語的一般重音規則：重音核在倒數第三拍；那拍是「ー」「ン」「ッ」等特殊拍時往前移一拍。
 * 只在 AI 沒給重音、而且是片假名詞時拿來推定。
 */
export function loanwordAccent(surface: string, reading: string): number | null {
  if (!KATA_ONLY.test(surface) && !KATA_ONLY.test(reading)) return null;
  const m = morae(reading.replace(/[・]/g, ""));
  const n = m.length;
  if (!n) return null;
  if (n <= 2) return 1;
  let pos = n - 2;
  if (/^[ーんンっッ]$/.test(m[pos - 1]) && pos > 1) pos--;
  return pos;
}
