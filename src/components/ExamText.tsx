import { Fragment } from "react";
import type { Entry } from "../lib/api";
import type { ExamQType, JlptLevel } from "../lib/examTypes";
import { furigana } from "../lib/furigana";
import type { LocalTok } from "../lib/lyrics";
import type { Core, SentenceToken } from "../lib/lookup";
import { Ruby } from "./Ruby";
import { TokenLine } from "./TokenLine";

const LEVEL_RANK: Record<string, number> = { N5: 5, N4: 4, N3: 3, N2: 2, N1: 1 };
const HAS_KANJI = /[一-鿿]/;

/** 判斷某個詞在特定考題等級與模式下是否需要顯示輔助振假名。 */
function shouldShowTokRuby(
  tok: LocalTok,
  opts: {
    level: JlptLevel;
    practice: boolean;
    showFurigana: boolean;
    inTarget: boolean;
    qtype?: ExamQType;
    wordLevels?: Record<string, string>;
  },
): boolean {
  if (!tok.r || !HAS_KANJI.test(tok.t)) return false;
  // 硬性防雷：kanji_reading 題型的 【...】 考點永遠不標振假名
  if (opts.qtype === "kanji_reading" && opts.inTarget) return false;
  if (opts.practice) return opts.showFurigana;
  // 實戰模式：N3～N1 全關；N5/N4 只給超出目標等級的非考點漢字標輔助讀音
  if (opts.level === "N3" || opts.level === "N2" || opts.level === "N1") return false;
  if (opts.inTarget) return false;
  const lv = opts.wordLevels?.[tok.l || ""] || opts.wordLevels?.[tok.t];
  if (!lv) return false;
  const curRank = LEVEL_RANK[opts.level] ?? 5;
  const tokRank = LEVEL_RANK[lv] ?? 0;
  return tokRank < curRank;
}

/** 將 LocalTok[] 轉成 TokenLine 用的 SentenceToken[]。 */
export function localToSentenceTokens(toks: LocalTok[]): SentenceToken[] {
  return toks.map((k) => ({
    text: k.t,
    reading: k.r,
    lemma: k.l,
    pos: k.p,
    form: k.f,
  }));
}

/** 把含 【考點】、[1]、＿★＿ 的純文字切分成區段。 */
type Seg = { kind: "text" | "target" | "blank" | "star"; value: string };
function splitExamMarkup(text: string): Seg[] {
  const out: Seg[] = [];
  const re = /(【[^】]+】|\[[1-9]\]|＿★＿|★)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: "text", value: text.slice(last, m.index) });
    const raw = m[0];
    if (raw.startsWith("【") && raw.endsWith("】")) out.push({ kind: "target", value: raw.slice(1, -1) });
    else if (raw.startsWith("[") && raw.endsWith("]")) out.push({ kind: "blank", value: raw });
    else out.push({ kind: "star", value: raw });
    last = m.index + raw.length;
  }
  if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
  return out;
}

/** 從一段 LocalTok[] 依原文偏移量取出對應考點範圍的顯示元件（防雷不破【】）。 */
function renderTokensWithRuby(
  text: string,
  toks: LocalTok[] | undefined,
  inTarget: boolean,
  opts: {
    level: JlptLevel;
    practice: boolean;
    showFurigana: boolean;
    qtype?: ExamQType;
    wordLevels?: Record<string, string>;
  },
) {
  // kanji_reading 的 【...】 考點絕不標振假名（無論有無 toks）
  if (opts.qtype === "kanji_reading" && inTarget) return text;
  if (!toks?.length) {
    // 沒 toks 時：實戰全純字；練習開啟振假名也不隨意亂猜無讀音詞（保持乾淨）
    return text;
  }
  // 確保 toks 內容大致涵蓋這段文字；若找不到完全子序列就退回純文字
  const joined = toks.map((t) => t.t).join("");
  if (joined === text) {
    return toks.map((k, i) => {
      const show = shouldShowTokRuby(k, { ...opts, inTarget });
      if (!show) return <Fragment key={i}>{k.t}</Fragment>;
      const parts = furigana(k.t, k.r);
      return <Ruby key={i} parts={parts} />;
    });
  }
  return text;
}

/**
 * 考中題幹／文章／選項文字：
 * - 解析 【考點】、[1]、＿★＿
 * - 嚴格執行振假名顯示規則（kanji_reading 的 【...】 在任何模式都不標）
 */
export function ExamJaText({
  text,
  toks,
  level,
  practice,
  showFurigana,
  qtype,
  wordLevels,
  className = "",
}: {
  text: string;
  toks?: LocalTok[];
  level: JlptLevel;
  practice: boolean;
  showFurigana: boolean;
  qtype?: ExamQType;
  wordLevels?: Record<string, string>;
  className?: string;
}) {
  const segs = splitExamMarkup(text);
  const opts = { level, practice, showFurigana, qtype, wordLevels };

  // 若有 toks 且包含整段文字（含 【】），依字元範圍追蹤哪些 token 落在 【...】 內
  if (toks?.length && segs.some((s) => s.kind === "target")) {
    let cursor = 0;
    const targetRanges: [number, number][] = [];
    let clean = "";
    for (const s of segs) {
      if (s.kind === "target") {
        targetRanges.push([cursor, cursor + s.value.length]);
      }
      clean += s.kind === "target" ? s.value : s.value;
      cursor += s.value.length;
    }
    const joined = toks.map((t) => t.t).join("");
    if (joined === text || joined === clean) {
      let pos = 0;
      let insideBrackets = false;
      return (
        <span className={`ex-ja jp ${className}`}>
          {toks.map((k, i) => {
            const raw = k.t;
            if (joined === text) {
              if (raw.includes("【") || raw.includes("】")) {
                const pieces = raw.split(/(【|】)/).filter(Boolean);
                return (
                  <Fragment key={i}>
                    {pieces.map((pc, pi) => {
                      if (pc === "【") {
                        insideBrackets = true;
                        return <span key={pi} className="ex-br">【</span>;
                      }
                      if (pc === "】") {
                        insideBrackets = false;
                        return <span key={pi} className="ex-br">】</span>;
                      }
                      const inT = insideBrackets;
                      const show = shouldShowTokRuby({ ...k, t: pc }, { ...opts, inTarget: inT });
                      const inner = show ? <Ruby parts={furigana(pc, k.r)} /> : pc;
                      return inT ? <u key={pi} className="ex-target">{inner}</u> : <Fragment key={pi}>{inner}</Fragment>;
                    })}
                  </Fragment>
                );
              }
              const inTarget = insideBrackets;
              const content = shouldShowTokRuby(k, { ...opts, inTarget }) ? <Ruby parts={furigana(raw, k.r)} /> : raw;
              if (inTarget) return <u key={i} className="ex-target">{content}</u>;
              if (/^\[[1-9]\]$/.test(raw)) return <span key={i} className="ex-blank-tag">{raw}</span>;
              if (raw === "★") return <span key={i} className="ex-star-glyph">★</span>;
              return <Fragment key={i}>{content}</Fragment>;
            }
            const start = pos;
            const end = pos + raw.length;
            pos = end;
            const inTarget = targetRanges.some(([a, b]) => start < b && end > a);
            const content = shouldShowTokRuby(k, { ...opts, inTarget }) ? <Ruby parts={furigana(raw, k.r)} /> : raw;
            if (inTarget) return <u key={i} className="ex-target">{content}</u>;
            if (/^\[[1-9]\]$/.test(raw)) return <span key={i} className="ex-blank-tag">{raw}</span>;
            if (raw === "★") return <span key={i} className="ex-star-glyph">★</span>;
            return <Fragment key={i}>{content}</Fragment>;
          })}
        </span>
      );
    }
  }

  // 單一純文字或無 【】 標記
  if (segs.length === 1 && segs[0].kind === "text") {
    return (
      <span className={`ex-ja jp ${className}`}>
        {renderTokensWithRuby(text, toks, false, opts)}
      </span>
    );
  }

  return (
    <span className={`ex-ja jp ${className}`}>
      {segs.map((s, i) => {
        if (s.kind === "target") {
          return (
            <u key={i} className="ex-target">
              {s.value}
            </u>
          );
        }
        if (s.kind === "blank") {
          return (
            <span key={i} className="ex-blank-tag">
              {s.value}
            </span>
          );
        }
        if (s.kind === "star") {
          return (
            <span key={i} className="ex-star-glyph">
              {s.value}
            </span>
          );
        }
        return <Fragment key={i}>{s.value}</Fragment>;
      })}
    </span>
  );
}

/** 檢討模式專用的可點單字元件（直接複用現有 TokenLine + MiniWordCard / ParticleCard）。 */
export function ReviewTokenText({
  text,
  toks,
  onOpenEntry,
  className = "",
}: {
  text: string;
  toks?: LocalTok[];
  onOpenEntry: (e: Entry<Core>) => void;
  className?: string;
}) {
  if (!toks?.length) {
    return <span className={`jp ${className}`}>{text}</span>;
  }
  const tokens = localToSentenceTokens(toks);
  return <TokenLine tokens={tokens} onOpen={onOpenEntry} className={`ex-review-tok jp ${className}`} />;
}
