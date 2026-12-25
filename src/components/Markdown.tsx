import { createContext, ReactNode, useContext } from "react";
import { Ruby, RubyText, useReadingsVersion } from "./Ruby";
import { annotate, Term } from "../lib/furigana";
import { TERMS_MARK } from "../lib/prompts";
import { parsePartialJson } from "../lib/partialJson";

/** 回覆裡的日文片段用〖〗標出（AI 輸出），App 只在〖〗裡標振假名並把〖〗藏起來。 */
export const JA_OPEN = "〖";
export const JA_CLOSE = "〗";
/** 拿掉日文標記（複製、朗讀、顯示純文字時用）。 */
export const stripJaMarks = (s: string) => s.replace(/[〖〗]/g, "");

const TermsCtx = createContext<{ terms: Term[]; marked: boolean; allJa?: boolean }>({ terms: [], marked: false });

/**
 * 回覆文字的振假名：
 * - 有〖〗標記的回覆：只替〖〗裡的日文標振假名（純漢字詞也標），〖〗外面的中文一律不標。
 * - 舊回覆（沒有標記）：只標含假名的詞與「」裡的日文詞，不猜整段是不是日文。
 */
function Furi({ text }: { text: string }) {
  const { terms, marked, allJa } = useContext(TermsCtx);
  useReadingsVersion();
  if (text.includes("｛")) return <RubyText text={stripJaMarks(text)} />;
  // 日文版回覆：整則都是日文
  if (allJa) return <Ruby parts={annotate(stripJaMarks(text), terms, { all: true })} />;
  if (!marked) return <Ruby parts={annotate(text, terms, { wholeQuote: true })} />;
  // 標記可能被粗體、連結切開：片段裡第一個出現的是〗，表示開頭已經在日文裡
  const o = text.indexOf(JA_OPEN);
  const c = text.indexOf(JA_CLOSE);
  let inJa = c >= 0 && (o < 0 || c < o);
  const out: ReactNode[] = [];
  text.split(/([〖〗])/).forEach((seg, i) => {
    if (seg === JA_OPEN) inJa = true;
    else if (seg === JA_CLOSE) inJa = false;
    else if (seg) out.push(inJa ? <Ruby key={i} parts={annotate(seg, terms, { all: true })} /> : <span key={i}>{seg}</span>);
  });
  return <>{out}</>;
}

/** 把回覆最後的讀音清單拆出來（串流中標記只出現一半時也先藏起來）。 */
export function splitTerms(text: string): { body: string; terms: Term[] } {
  const i = text.indexOf(TERMS_MARK);
  if (i < 0) {
    for (let k = TERMS_MARK.length - 1; k > 0; k--) {
      if (text.endsWith(TERMS_MARK.slice(0, k))) return { body: text.slice(0, text.length - k), terms: [] };
    }
    return { body: text, terms: [] };
  }
  let terms: Term[] = [];
  try {
    const v = parsePartialJson(text.slice(i + TERMS_MARK.length).trim());
    if (Array.isArray(v)) terms = v.filter((t: any) => t && typeof t.ja === "string" && typeof t.reading === "string");
  } catch {
    /* 讀音清單壞掉就不標 */
  }
  return { body: text.slice(0, i).trimEnd(), terms };
}
import { Icon } from "./Icons";
import { speak } from "../lib/tts";
import { rubyMarkupToKana } from "../lib/kana";
import { openUrl } from "@tauri-apps/plugin-opener";

/** 連結用系統瀏覽器開啟（只接受 http/https）。 */
function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="md-link"
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openUrl(href).catch(() => window.open(href, "_blank", "noopener"));
      }}
    >
      {children}
    </a>
  );
}

/** 顯示用：把 %E6… 解回文字，比較好讀。 */
function readableUrl(u: string) {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
}

// **粗體**、`程式碼`、[文字](網址)、裸網址
const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]\n]+\]\(https?:\/\/(?:[^()\s]|\([^()\s]*\))+\)|https?:\/\/[^\s<>「」『』（）〖〗、。，；：！？]+)/g;

function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  text.split(INLINE_RE).forEach((seg, i) => {
    if (!seg) return;
    if (seg.startsWith("**") && seg.endsWith("**")) out.push(<strong key={i}><Inline text={seg.slice(2, -2)} /></strong>);
    else if (seg.startsWith("`") && seg.endsWith("`")) out.push(<Furi key={i} text={seg.slice(1, -1)} />);
    else if (seg.startsWith("[")) {
      const m = seg.match(/^\[([^\]]+)\]\((https?:\/\/\S+)\)$/);
      if (m) out.push(<Link key={i} href={m[2]}><Furi text={m[1]} /></Link>);
      else out.push(<Furi key={i} text={seg} />);
    } else if (/^https?:\/\//.test(seg)) {
      let url = seg.replace(/[.,;:!?]+$/, "");
      // 網址後面多出的「)」（例如寫在括號裡）不算網址
      while (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) url = url.slice(0, -1);
      out.push(<Link key={i} href={url}>{readableUrl(url)}</Link>);
      if (url.length < seg.length) out.push(<Furi key={`${i}t`} text={seg.slice(url.length)} />);
    } else out.push(<Furi key={i} text={seg} />);
  });
  return <>{out}</>;
}

/** Markdown 表格的一列：「| a | b |」→ ["a","b"]。 */
const cells = (line: string) =>
  line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

const isSeparator = (line: string) => /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/.test(line);

function Table({ rows }: { rows: string[] }) {
  const [head, ...rest] = rows;
  const hasHead = rows.length > 1 && isSeparator(rows[1]);
  // 只有第二列是分隔線；其他列只放「-」是「沒有」的意思，照樣顯示
  const body = rest.slice(1);
  const n = Math.max(...rows.map((r) => cells(r).length));
  const pad = (r: string[]) => [...r, ...Array(Math.max(0, n - r.length)).fill("")];
  return (
    <div className="md-table-wrap">
      <table className="md-table">
        {hasHead && (
          <thead>
            <tr>{pad(cells(head)).map((c, j) => <th key={j}><Inline text={c} /></th>)}</tr>
          </thead>
        )}
        <tbody>
          {(hasHead ? body : rows).map((r, i) => (
            <tr key={i}>{pad(cells(r)).map((c, j) => <td key={j}><Inline text={c} /></td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Lines({ body }: { body: string }) {
  const blocks: ReactNode[] = [];
  let bullets: ReactNode[] = [];
  let table: string[] = [];
  const flush = () => {
    if (bullets.length) blocks.push(<ul key={`u${blocks.length}`}>{bullets}</ul>);
    bullets = [];
    if (table.length) blocks.push(<Table key={`t${blocks.length}`} rows={table} />);
    table = [];
  };
  body.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return flush();
    if (line.startsWith("|")) {
      if (bullets.length) {
        blocks.push(<ul key={`u${blocks.length}`}>{bullets}</ul>);
        bullets = [];
      }
      table.push(line);
      return;
    }
    if (table.length) flush();
    // 程式碼圍欄不顯示（裡面的文字照常顯示）；「---」是分隔線
    if (/^```\w*$/.test(line)) return flush();
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush();
      blocks.push(<hr key={i} className="md-hr" />);
      return;
    }
    // 一般引用（沒有「‖」讀音）：不放朗讀鈕，否則會把漢字或中文直接念出來
    if (line.startsWith(">") && !line.includes("‖")) {
      flush();
      const q = line.replace(/^(>\s*)+/, "");
      if (q) blocks.push(<p key={i} className="md-quote"><Inline text={q} /></p>);
      return;
    }
    if (line.startsWith(">")) {
      flush();
      const [ja = "", kana = "", zh = ""] = line.replace(/^>\s*/, "").split("‖").map((s) => s.trim());
      blocks.push(
        <div className="example" key={i}>
          <div className="example-ja">
            <Inline text={ja} />
            <button className="round-btn" title="朗讀例句" onClick={() => speak(kana || rubyMarkupToKana(ja))}>
              <Icon name="volume" size={16} />
            </button>
          </div>
          {zh && <div className="example-zh">{zh}</div>}
        </div>,
      );
      return;
    }
    const bullet = line.match(/^[-*・]\s+(.*)$/);
    if (bullet && bullet[1].includes("‖")) {
      flush();
      const [a = "", b = "", c = ""] = bullet[1].split("‖").map((s) => s.trim());
      blocks.push(
        <div className="breakdown-row" key={i}>
          <span className="bd-ja"><Inline text={a} /></span>
          <span className="bd-zh">{b}</span>
          <span className="bd-note"><Inline text={c} /></span>
        </div>,
      );
      return;
    }
    if (bullet) {
      const nested = /^\s{2,}/.test(raw);
      bullets.push(<li key={i} className={nested ? "nested" : undefined}><Inline text={bullet[1]} /></li>);
      return;
    }
    flush();
    // 整行只有粗體（例如「**中文譯名**」）當小標題
    const boldOnly = line.match(/^\*\*([^*]+)\*\*[:：]?$/);
    if (boldOnly) {
      blocks.push(<h4 key={i}><Inline text={boldOnly[1]} /></h4>);
      return;
    }
    const h3 = line.match(/^(?:#|#{3,})\s+(.*)$/);
    if (h3) blocks.push(<h4 key={i}><Inline text={h3[1]} /></h4>);
    else blocks.push(<p key={i}><Inline text={line} /></p>);
  });
  flush();
  return <>{blocks}</>;
}

/** 一般 Markdown（問ZAKO先生回覆用）。 */
export function Markdown({ text, jaTerms }: { text: string; /** 日文版回覆：整則是日文，用這份讀音標振假名 */ jaTerms?: Term[] }) {
  const split = splitTerms(text);
  // 〖**食べる**〗：粗體會把標記切開，移到粗體裡面才標得到振假名
  const body = split.body.replace(/〖\*\*([^*〖〗\n]+)\*\*〗/g, "**〖$1〗**");
  const terms = jaTerms ?? split.terms;
  const marked = body.includes(JA_OPEN);
  return (
    <TermsCtx.Provider value={{ terms, marked, allJa: !!jaTerms }}>
    <div className="md">
      {body.split(/^##\s+/m).map((chunk, i) => {
        if (i === 0) return <Lines key={i} body={chunk} />;
        const nl = chunk.indexOf("\n");
        const title = nl < 0 ? chunk : chunk.slice(0, nl);
        return (
          <section key={i}>
            <h3><Inline text={title.trim()} /></h3>
            <Lines body={nl < 0 ? "" : chunk.slice(nl + 1)} />
          </section>
        );
      })}
    </div>
    </TermsCtx.Provider>
  );
}

export function Dots() {
  return (
    <span className="dots" aria-label="生成中">
      <i />
      <i />
      <i />
    </span>
  );
}
