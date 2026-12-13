import type { Chat } from "./api";
import { splitTerms, stripJaMarks } from "../components/Markdown";
import { normalizeSearch } from "./search";
import { toTrad } from "./zh";

/** 搜尋結果：標題符合的排在內容符合的前面；內容符合時附上命中的片段。 */
export interface ChatHit {
  chat: Chat;
  inTitle: boolean;
  snippet: { pre: string; hit: string; post: string } | null;
}

/** 對話訊息去掉讀音標記、〖〗與 Markdown 記號，換行壓成空白。 */
export function plainMessage(content: string): string {
  return stripJaMarks(splitTerms(content).body)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?/g, " ")
    .replace(/[*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 比對用：繁體、小寫、片假名轉平假名，逐字轉換所以長度和原文一樣，位置可以對回原文。 */
function fold(s: string): string {
  return Array.from(s)
    .map((c) => {
      const t = toTrad(c);
      const one = Array.from(t).length === 1 ? t : c;
      return one.toLowerCase().replace(/[ァ-ヶ]/g, (k) => String.fromCharCode(k.charCodeAt(0) - 0x60));
    })
    .join("");
}

/** 在原文裡找查詢字串，找到就切出前後文。 */
export function findSnippet(text: string, query: string, before = 14, after = 46): ChatHit["snippet"] {
  const q = fold(query.trim());
  if (!q) return null;
  const chars = Array.from(text);
  const folded = Array.from(fold(text));
  const qs = Array.from(q);
  let at = -1;
  outer: for (let i = 0; i + qs.length <= folded.length; i++) {
    for (let j = 0; j < qs.length; j++) if (folded[i + j] !== qs[j]) continue outer;
    at = i;
    break;
  }
  if (at < 0) return null;
  const s = Math.max(0, at - before);
  const e = Math.min(chars.length, at + qs.length + after);
  return {
    pre: (s > 0 ? "…" : "") + chars.slice(s, at).join(""),
    hit: chars.slice(at, at + qs.length).join(""),
    post: chars.slice(at + qs.length, e).join("") + (e < chars.length ? "…" : ""),
  };
}

/**
 * 搜尋對話紀錄：標題符合優先，其次是對話內容（使用者與ZAKO先生的訊息）。
 * 同一組內維持原本的順序（最近更新的在前）。
 */
export function searchChats(chats: Chat[], query: string): ChatHit[] {
  const nq = normalizeSearch(query);
  if (!nq) return chats.map((chat) => ({ chat, inTitle: false, snippet: null }));
  const title: ChatHit[] = [];
  const body: ChatHit[] = [];
  for (const chat of chats) {
    if (normalizeSearch(chat.title).includes(nq)) {
      title.push({ chat, inTitle: true, snippet: null });
      continue;
    }
    for (const m of chat.messages ?? []) {
      const text = plainMessage(m.content ?? "");
      if (!normalizeSearch(text).includes(nq)) continue;
      body.push({ chat, inTitle: false, snippet: findSnippet(text, query) ?? { pre: "", hit: "", post: text.slice(0, 60) } });
      break;
    }
  }
  return [...title, ...body];
}
