// AI 有時會照抄簡體中文的搜尋結果（例如作品譯名），顯示前一律轉成繁體（台灣用字）。
// 只轉中文：含假名的片段一定是日文，原樣保留；已知的日文詞（條目、近反義詞等）也保留，
// 避免把日文漢字（例如「国」）誤轉。
import * as OpenCC from "opencc-js";

const conv = OpenCC.Converter({ from: "cn", to: "tw" });
const toJp = OpenCC.Converter({ from: "cn", to: "jp" });

/** 中文字形轉日文字形（例如「晚餐歌」→「晩餐歌」「發」→「発」），搜尋時當備用寫法。 */
export function toJaGlyphs(s: string): string {
  return toJp(s);
}
const hasKana = (s: string) => /[぀-ヿ]/.test(s);

const bigrams = (s: string) => {
  const t = s.replace(/[\s，。、；：！？「」『』（）()・,.:;!?"']/g, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
};

/**
 * 去掉與參考文字（例如作品名稱說明框）重複的句子：句子的字組有六成以上出現在參考文字裡就視為重複。
 * 用在說明文字，避免同樣的背景介紹出現兩次。
 */
export function dropRepeated(text: string, reference: string | null | undefined): string {
  if (!reference) return text;
  const ref = bigrams(toTrad(reference));
  if (!ref.size) return text;
  return text
    .split("\n")
    .map((para) =>
      (para.match(/[^。！？!?]+[。！？!?]?/g) ?? [])
        .filter((sentence) => {
          const b = bigrams(toTrad(sentence));
          if (b.size < 6) return true;
          let hit = 0;
          b.forEach((x) => ref.has(x) && hit++);
          return hit / b.size < 0.6;
        })
        .join(""),
    )
    .filter((p) => p.trim())
    .join("\n");
}

export function toTrad(text: unknown, protect: string[] = []): string {
  const s = String(text ?? "");
  if (!s) return s;
  return s.replace(/[぀-ヿ㐀-鿿々〆]+/g, (run) => {
    if (hasKana(run)) return run;
    if (protect.some((p) => p && run.includes(p))) return run;
    return conv(run);
  });
}
