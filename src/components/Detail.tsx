import { ReactNode, useEffect, useState } from "react";
import { api, Entry, TRUNCATED_MSG } from "../lib/api";
import { isFormatError } from "../lib/jsonfix";
import { annotate, fallbackRuby, furigana, romaji, Term } from "../lib/furigana";
import { Core, SentenceCore, Section } from "../lib/lookup";
import { alignTokens, tokensCover } from "../lib/coreShape";
import { TokenLine } from "./TokenLine";
import { speak, speechKana } from "../lib/tts";
import { Dots } from "./Markdown";
import { rowKeys } from "../lib/modal";
import { Icon } from "./Icons";
import { Ruby, useReadingsVersion } from "./Ruby";
import { dropRepeated, toTrad } from "../lib/zh";

/** 日文片段：振假名由程式依讀音對齊，不吃 AI 手寫的標記。 */
export function Ja({ text, reading, forced }: { text: string; reading?: string; forced?: boolean }) {
  useReadingsVersion();
  // 分詞裡的空白（英文歌詞「La la la」、「Ohh, I love you」的詞間空格）原樣保留，不被 clean() 去掉
  if (typeof text === "string" && text && !text.trim()) return <>{" "}</>;
  const t = clean(text);
  const parts = furigana(t, reading);
  if (parts.some((p) => p.r)) return <Ruby parts={parts} />;
  // 指定的讀音（歌詞的歌唱讀音、使用者改的）對不上逐字：整個詞標這個讀音，不退回辭典讀音
  if (forced && reading && /[\p{Script=Han}々]/u.test(t)) return <Ruby parts={[{ t, r: reading }]} />;
  // 沒有讀音或讀音對不上（整段不標）時，改用辭典與訓讀逐詞補標
  return <Ruby parts={fallbackRuby(t)} />;
}

/** 移除 AI 偶爾仍會混進來的 Markdown 或振假名記法。 */
export function clean(s: unknown): string {
  return String(s ?? "")
    .replace(/[｛{]([^｜|｝}]+)[｜|]([^｝}]+)[｝}]/g, "$1")
    .replace(/\*\*|`|^#+\s*/gm, "")
    .trim();
}

export function SpeakBtn({
  kana,
  accent = null,
  title = "朗讀",
  tokens,
}: {
  kana: string;
  accent?: number | null;
  title?: string;
  /** 例句的分詞：用來判斷助詞は／へ要念わ／え */
  tokens?: { text?: string; lemma?: string | null; reading?: string }[] | null;
}) {
  return (
    <button
      className="round-btn"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        speak(speechKana(kana, tokens), accent);
      }}
    >
      <Icon name="volume" size={17} />
    </button>
  );
}

/**
 * AI 生成中斷的提示（使用者 2026-12-16 要求更明顯）：紅色警示框、標題寫清楚還有多少沒完成，
 * 放在內容停下來的地方（第一個沒產生的段落前），不是卡片最底下。
 */
export function GenFailure({
  error,
  retry,
  missing,
  title,
  note,
  retryLabel,
  compact,
}: {
  error: string;
  retry: () => void;
  missing?: string;
  /** 自訂標題（例如歌詞整理的「重點單字沒有產生出來」） */
  title?: string;
  /** 錯誤訊息下面的說明（預設：已產生的內容都保留著…） */
  note?: string;
  retryLabel?: string;
  /** 段落裡用的小一號版本 */
  compact?: boolean;
}) {
  const cut = error === TRUNCATED_MSG;
  const fmt = isFormatError(error);
  return (
    <div className={`gen-fail${compact ? " compact" : ""}`} role="alert">
      <Icon name="alert" size={compact ? 18 : 22} />
      <div className="gen-fail-body">
        <div className="gen-fail-title">
          {title ?? (cut ? "內容達到輸出上限，被截斷了" : fmt ? "AI 回傳的格式不正確，內容還沒完成" : "生成中斷，內容還沒完成")}
          {missing ? `：${missing}` : ""}
        </div>
        <div className="gen-fail-msg">
          {cut
            ? "已產生的內容都保留著。可以接著寫下去，或到「設定 › AI 用量」調高上限。"
            : `${error}\n${note ?? (fmt ? "這通常是模型偶爾沒照格式輸出，重試一次多半就好；一直發生可以在「設定 › AI 模型」換別的模型。已產生的內容都保留著。" : "已產生的內容都保留著，重試只補還沒完成的部分。")}`}
        </div>
      </div>
      <button className={`btn primary${compact ? " small" : ""}`} onClick={retry}>
        <Icon name="refresh" size={compact ? 14 : 16} /> {retryLabel ?? (cut ? "繼續生成" : "從中斷處重試")}
      </button>
    </div>
  );
}

/** 每秒重繪一次，用來顯示倒數（until 之前） */
function useCountdown(until?: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

/**
 * 自動重試中（使用者 2026-12-20 要求）：上一次失敗了、App 正在自動再試。
 * 橘色框，寫清楚第幾次、上次為什麼失敗、幾秒後重送，不再只顯示一個轉圈和空白骨架。
 */
export function GenRetrying({ attempt, max, reason, retryAt, queued }: { attempt: number; max: number; reason?: string; retryAt?: number; queued?: boolean }) {
  const left = useCountdown(retryAt);
  const fmt = reason ? isFormatError(reason) : false;
  return (
    <div className="gen-retry" role="status">
      <Icon name="refresh" size={18} />
      <div className="gen-fail-body">
        <div className="gen-fail-title">
          第 {attempt - 1} 次{fmt ? "回傳的格式不正確" : "沒有成功"}，
          {left > 0 ? `${left} 秒後自動重試（第 ${attempt} / ${max} 次）` : queued ? `排隊等待重試（第 ${attempt} / ${max} 次）` : `正在自動重試（第 ${attempt} / ${max} 次）`}
          {left <= 0 && <span className="spin-dot" />}
        </div>
        {reason && <div className="gen-fail-msg">上次的原因：{reason}</div>}
      </div>
    </div>
  );
}

/** 因為生成中斷而沒有產生的段落：不再顯示「載入中」的骨架，免得看起來像還在跑。 */
export function Missing({ text = "這段還沒產生（生成中斷）" }: { text?: string }) {
  return (
    <div className="gen-missing">
      <Icon name="alert" size={15} /> {text}
    </div>
  );
}

export function Block({
  label,
  state,
  children,
}: {
  label?: string;
  state: "pending" | "streaming" | "done" | "failed";
  children?: ReactNode;
}) {
  return (
    <section className={`d-block ${state}`}>
      {label && <div className="d-label">{label}</div>}
      {state === "pending" ? <div className="skeleton" /> : state === "failed" ? <Missing /> : children}
      {state === "streaming" && <Dots />}
    </section>
  );
}

const arr = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x != null) : []);

const pick = (o: any, keys: string[]): string => {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
};

/**
 * 常見搭配：AI 偶爾把日文放在別的欄位名稱（japanese、phrase…）或漏掉。
 * 先從常見的欄位名稱找日文；只有讀音就用讀音顯示；連讀音都沒有的項目不顯示，不留下只有中文的膠囊。
 */
export function normalizeCollocations(items: unknown): { ja: string; reading: string; zh: string }[] {
  return arr(items)
    .map((c) => {
      if (typeof c === "string") return { ja: c, reading: "", zh: "" };
      const reading = pick(c, ["reading", "kana", "yomi", "furigana"]);
      const ja = pick(c, ["ja", "japanese", "jp", "phrase", "word", "text", "collocation", "expression"]) || reading;
      return { ja, reading, zh: pick(c, ["zh", "chinese", "meaning", "translation"]) };
    })
    .filter((c) => hasJapaneseKana(c.ja, c.reading));
}

/** 日文欄位不能是純中文：要含假名，或至少有假名讀音可對。 */
function hasJapaneseKana(ja: string, reading: string): boolean {
  return /[ぁ-ゖァ-ヺ]/.test(ja) || /^[ぁ-ゖァ-ヺー\s]+$/.test(reading);
}

/** 中文說明裡的日文詞自動標振假名。 */
export function Prose({ text, terms }: { text: unknown; terms: Term[] }) {
  useReadingsVersion();
  return <Ruby parts={annotate(toTrad(clean(text), terms.map((t) => t.ja)), terms)} />;
}

/** 中文欄位：簡體一律轉繁體。 */
export const zh = (s: unknown) => toTrad(clean(s));

export function Paragraphs({ text, className, terms }: { text: string; className?: string; terms: Term[] }) {
  return (
    <div className={className}>
      {clean(text)
        .split(/\n+/)
        .filter(Boolean)
        .map((p, i) => (
          <p key={i}><Prose text={p} terms={terms} /></p>
        ))}
    </div>
  );
}

/** 詞卡要顯示的詞：AI 偶爾把詞放在別的欄位或只給讀音；英文名稱（supercell、nagi）照原文顯示、不標振假名與羅馬拼音。 */
export function wordOf(it: any): { word: string; latin: boolean } {
  const pick = [it?.word, it?.ja, it?.term, it?.headword, it?.text, it?.name].map(clean).find((v) => v);
  const word = pick || clean(it?.reading);
  return { word, latin: !!word && !/[\u3040-\u30ff\u3400-\u9fff々〆]/.test(word) };
}

function WordCards({ items, onLookup, terms }: { items: any[]; onLookup: (w: string) => void; terms: Term[] }) {
  return (
    <div className="word-cards">
      {items.map((it, i) => {
        const { word, latin } = wordOf(it);
        if (!word) return null;
        const kana = /^[\u3040-\u30ffー\s]+$/.test(String(it.reading ?? "")) ? String(it.reading) : "";
        return (
          <div key={i} className="word-card" onClick={() => onLookup(word)} {...rowKeys(() => onLookup(word))} title="查這個詞">
            <div className="wc-head">
              <span className="wc-word jp">{latin ? word : <Ja text={word} reading={it.reading} />}</span>
              {!latin && kana && <span className="romaji">{romaji(kana)}</span>}
              <span className="spacer" />
              {kana && <SpeakBtn kana={kana} />}
            </div>
            {it.note && <div className="wc-note"><Prose text={it.note} terms={terms} /></div>}
          </div>
        );
      })}
    </div>
  );
}

interface DetailProps {
  sections: Map<string, Section>;
  order: readonly string[];
  current: string | null;
  streaming: boolean;
  onLookup: (w: string) => void;
  terms: Term[];
  /** 上方說明框的內容：說明文字裡重複的句子不再顯示 */
  avoid?: string | null;
  /** 開啟另一個條目（例句中點單字的小卡「查看完整解釋」） */
  onOpen: (e: Entry<Core>) => void;
  /** 目前的條目（收藏文法時記下例句出處） */
  source: Entry<Core>;
  /** 開啟句型卡（文法重點、相近句型） */
  onGrammar: (pattern: string) => void;
  /** 生成中斷時的提示（GenFailure），放在第一個沒產生的段落前 */
  failure?: ReactNode;
  /** 打開右下角的問ZAKO先生；prefill 是要先填進輸入框的詢問範例 */
  onAsk?: (prefill?: string) => void;
}

const hira = (v: unknown) =>
  String(v ?? "")
    .replace(/\s+/g, "")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** 詞的比對用字頭：結尾是假名（活用語尾）就去掉最後一個字，讓「入れて」「食べた」也算用到。 */
const stemOf = (w: string) => {
  // 〜する、〜てくる 的「す」「く」也會變（勉強します、持ってきた）：只留前面不變的部分
  const m = /^(.{2,}|.*[\u3400-\u9fff])(?:する|(?<=[\u3400-\u9fff])ずる|(?<=[てで])(?:くる|来る))$/.exec(w);
  if (m) return m[1];
  return w.length >= 2 && /[ぁ-ゖァ-ヺー]$/.test(w) ? w.slice(0, -1) : w;
};

/**
 * 例句、常見搭配一定要用到詞條本身：AI 偶爾把作品名稱拆開、只拿其中幾個字另外造句或湊搭配，
 * 這種項目不顯示（全部被濾掉時整段不顯示）。只檢查單字卡。
 */
export function usesHeadword(core: Core, item: { ja?: unknown; reading?: unknown; tokens?: unknown }): boolean {
  if (core.kind !== "word" || !core.headword) return true;
  const bare = (v: unknown) => clean(v).replace(/[「」『』！!？?・\s]/g, "");
  const hw = bare(core.headword);
  const ja = bare(item.ja);
  if (ja.includes(stemOf(hw))) return true;
  const rd = hira(core.reading);
  if (rd.length >= 2 && hira(item.reading).includes(stemOf(rd))) return true;
  return Array.isArray(item.tokens) && item.tokens.some((t: any) => clean(t?.lemma) === hw);
}

/** 段落要顯示的項目（例句、搭配已過濾）。 */
function itemsOf(p: DetailProps, type: string): any[] {
  const s = p.sections.get(type);
  if (type === "examples") return arr(s?.items).filter((ex) => usesHeadword(p.source.core, ex));
  if (type === "collocations") return normalizeCollocations(s?.items).filter((c) => usesHeadword(p.source.core, c));
  return arr(s?.items);
}

function stateOf(p: DetailProps, type: string): "pending" | "streaming" | "done" | "failed" | "hidden" {
  const s = p.sections.get(type);
  if (!s) {
    // 尚未開始的段落：串流中顯示骨架；生成中斷後標「還沒產生」
    return p.failure ? "failed" : "pending";
  }
  if (p.streaming && p.current === type) return "streaming";
  const text = type === "explanation" ? dropRepeated(clean(s.text), p.avoid) : clean(s.text);
  const empty = "items" in s ? itemsOf(p, type).length === 0 : !text;
  return empty ? "hidden" : "done";
}

export function WordDetail(p: DetailProps) {
  const render = (type: string) => {
    const st = stateOf(p, type);
    if (st === "hidden") return null;
    const s = p.sections.get(type);
    switch (type) {
      case "explanation":
        return (
          <Block key={type} state={st}>
            {s && <Paragraphs className="explanation" text={dropRepeated(clean(s.text), p.avoid)} terms={p.terms} />}
          </Block>
        );
      case "kanji":
        return (
          <Block key={type} label="漢字拆解・音讀與訓讀" state={st}>
            {arr(s?.items).map((k, i) => {
              const on = arr(k.on).map(clean);
              const kun = arr(k.kun).map(clean);
              return (
                <div key={i} className="kanji-card">
                  <span className="kanji-char jp">{clean(k.char)}</span>
                  <div className="kanji-body">
                    <div className="kanji-readings">
                      {on.length > 0 && (
                        <span><b className="on">音讀</b> {on.join("、")}</span>
                      )}
                      {kun.length > 0 && (
                        <span><b className="kun">訓讀</b> {kun.join("、")}</span>
                      )}
                    </div>
                    {k.meaning && <div className="kanji-meaning"><Prose text={k.meaning} terms={p.terms} /></div>}
                  </div>
                  {on.length + kun.length > 0 && <SpeakBtn kana={[...on, ...kun].join("、")} title="朗讀音讀與訓讀" />}
                </div>
              );
            })}
          </Block>
        );
      case "examples":
        return (
          <Block key={type} label="例句" state={st}>
            {itemsOf(p, type).map((ex, i) => (
              <div key={i} className="example-card">
                <div className="ex-main">
                  {Array.isArray(ex.tokens) && ex.tokens.length ? (
                    <TokenLine tokens={alignTokens(ex.ja, ex.tokens)} onOpen={p.onOpen} className="ex-ja jp" />
                  ) : (
                    <div className="ex-ja jp"><Ja text={ex.ja} reading={ex.reading} /></div>
                  )}
                  {ex.reading && <div className="romaji">{romaji(ex.reading)}</div>}
                  {ex.zh && <div className="ex-zh">{zh(ex.zh)}</div>}
                </div>
                {ex.reading && <SpeakBtn kana={ex.reading} tokens={tokensCover(ex.ja, ex.tokens) ? ex.tokens : null} title="朗讀例句" />}
              </div>
            ))}
          </Block>
        );
      case "forms":
        return (
          <Block key={type} label="形態變化" state={st}>
            <table className="forms-table">
              <tbody>
                {arr(s?.items).map((f, i) => (
                  <tr key={i}>
                    <th>{clean(f.form)}</th>
                    <td className="jp fm-ja"><Ja text={f.ja} reading={String(f.reading ?? "").replace(/\s+/g, "")} /></td>
                    <td className="fm-zh">{zh(f.zh)}</td>
                    <td className="fm-say">{f.reading && <SpeakBtn kana={f.reading} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {st === "done" && (
              <div className="forms-more">
                想看其他形態（被動、使役、條件…）？
                {p.onAsk ? (
                  <button
                    className="link-btn"
                    onClick={() => {
                      const w = p.source.core.kind === "word" ? p.source.core.headword : p.source.title;
                      p.onAsk!(`「${w}」的被動形、使役形和條件形怎麼變化？`);
                    }}
                  >
                    問ZAKO先生
                  </button>
                ) : "問ZAKO先生"}
              </div>
            )}
          </Block>
        );
      case "formation":
        return (
          <Block key={type} label="接續與變化" state={st}>
            <div className="formation">
              {arr(s?.items).map((f, i) => (
                <div key={i} className="fm-row">
                  <span className="fm-form"><Prose text={f.form} terms={p.terms} /></span>
                  <span className="fm-ex jp"><Ja text={f.example} reading={String(f.reading ?? "").replace(/\s+/g, "")} /></span>
                  <span className="fm-zh">{zh(f.zh)}</span>
                  {f.reading && <SpeakBtn kana={f.reading} />}
                </div>
              ))}
            </div>
          </Block>
        );
      case "similar":
        return (
          <Block key={type} label="相近與相反的句型" state={st}>
            <div className="word-cards">
              {arr(s?.items).map((it, i) => (
                <div key={i} className="word-card" onClick={() => it.pattern && p.onGrammar(clean(it.pattern))} {...rowKeys(() => it.pattern && p.onGrammar(clean(it.pattern)))} title="查這個句型">
                  <div className="wc-head">
                    <span className="wc-word jp"><Ja text={it.pattern} reading={String(it.reading ?? "").replace(/\s+/g, "")} /></span>
                    <span className="spacer" />
                    {it.reading && <SpeakBtn kana={it.reading} />}
                  </div>
                  {it.note && <div className="wc-note"><Prose text={it.note} terms={p.terms} /></div>}
                </div>
              ))}
            </div>
          </Block>
        );
      case "synonyms":
      case "antonyms":
      case "related":
        return (
          <Block key={type} label={type === "synonyms" ? "近義詞" : type === "antonyms" ? "反義詞" : "延伸詞彙"} state={st}>
            <WordCards items={arr(s?.items)} onLookup={p.onLookup} terms={p.terms} />
          </Block>
        );
      case "collocations":
        return (
          <Block key={type} label="常見搭配" state={st}>
            <div className="colloc-list">
              {itemsOf(p, type).map((c, i) => (
                <button key={i} className="colloc" onClick={() => c.reading && speak(c.reading)} title="點一下朗讀">
                  <span className="jp colloc-ja"><Ja text={c.ja} reading={c.reading} /></span>
                  <span className="colloc-zh">{zh(c.zh)}</span>
                </button>
              ))}
            </div>
          </Block>
        );
      case "tip":
        return (
          <Block key={type} state={st}>
            {s && (
              <div className="tip-box">
                <div className="tip-title"><Icon name="sparkles" size={17} /> 學習小提醒</div>
                <Paragraphs text={s.text} terms={p.terms} />
              </div>
            )}
          </Block>
        );
      default:
        return null;
    }
  };
  return <div className="detail">{withFailure(p, render)}</div>;
}

/** 依序排出各段；生成中斷時把提示放在第一個沒產生的段落前（都產生了就放最後）。 */
function withFailure(p: DetailProps, render: (type: string) => ReactNode): ReactNode[] {
  const out = p.order.map(render);
  if (!p.failure) return out;
  const at = p.order.findIndex((t) => !p.sections.has(t));
  out.splice(at < 0 ? out.length : at, 0, <div key="__failure">{p.failure}</div>);
  return out;
}

/** 「N5」這類 JLPT 簡稱；沒有就空字串。 */
export function jlptOf(v: unknown): string {
  const m = typeof v === "string" ? v.match(/N[1-5]/i) : null;
  return m ? m[0].toUpperCase() : "";
}

/** 文法重點：每列可按愛心收藏到「文法」頁。 */
function GrammarRows({ items, done, p }: { items: any[]; done: boolean; p: DetailProps }) {
  const patterns = items.map((g) => clean(g.pattern));
  const key = patterns.join("\n");
  const [saved, setSaved] = useState<boolean[]>([]);
  useEffect(() => {
    if (done && patterns.length) api.grammarSaved(patterns).then(setSaved).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, done]);
  const c = p.source.core as SentenceCore;
  const fixed = c.correction?.corrected ? c.correction : null;
  const toggle = async (g: any, i: number) => {
    const on = await api.grammarToggle({
      pattern: clean(g.pattern),
      explain: clean(g.explain),
      terms: p.terms.filter((t) => String(g.explain ?? "").includes(t.ja)),
      // 原文有錯時，例句改存改正後的句子（分詞是原文的，不能沿用）
      ...(fixed
        ? { example_ja: fixed.corrected, example_reading: fixed.reading ?? "", example_zh: c.chinese ?? "", example_tokens: [] }
        : {
            example_ja: c.japanese ?? "",
            example_reading: c.reading ?? "",
            example_zh: c.chinese ?? "",
            example_tokens: Array.isArray(c.tokens) ? c.tokens.map(({ text, lemma, reading }) => ({ text, lemma, reading })) : [],
          }),
      jlpt: jlptOf(g.jlpt),
      entry_id: p.source.id,
    });
    setSaved((s) => {
      const n = [...s];
      n[i] = on;
      return n;
    });
  };
  return (
    <>
      {items.map((g, i) => (
        <div key={i} className="grammar-row">
          <button className="grammar-tag jp" title="打開句型解說" onClick={() => g.pattern && p.onGrammar(clean(g.pattern))}>
            {clean(g.pattern)}
          </button>
          {jlptOf(g.jlpt) && <span className="jlpt-mini">{jlptOf(g.jlpt)}</span>}
          <span className="grammar-explain"><Prose text={g.explain} terms={p.terms} /></span>
          {done && g.pattern && (
            <button
              className={`icon-btn grammar-fav${saved[i] ? " fav" : ""}`}
              title={saved[i] ? "取消收藏這個文法" : "收藏到文法"}
              onClick={() => toggle(g, i)}
            >
              <Icon name="heart" size={17} filled={!!saved[i]} />
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function SentenceDetail(p: DetailProps) {
  const render = (type: string) => {
    const st = stateOf(p, type);
    if (st === "hidden") return null;
    const s = p.sections.get(type);
    switch (type) {
      case "breakdown":
        return (
          <Block key={type} label="逐段拆解" state={st}>
            <div className="breakdown">
              {arr(s?.items).map((b, i) => (
                <div key={i} className="bd-row">
                  <span className="bd-ja jp"><Ja text={b.ja} reading={b.reading} /></span>
                  <span className="bd-zh">{zh(b.zh)}</span>
                  <span className="bd-note"><Prose text={b.note} terms={p.terms} /></span>
                </div>
              ))}
            </div>
          </Block>
        );
      case "grammar":
        return (
          <Block key={type} label="文法重點" state={st}>
            <GrammarRows items={arr(s?.items)} done={st === "done"} p={p} />
          </Block>
        );
      case "nuance":
        return (
          <Block key={type} state={st}>
            {s && (
              <div className="tip-box">
                <div className="tip-title"><Icon name="sparkles" size={17} /> 語感提醒</div>
                <Paragraphs text={s.text} terms={p.terms} />
              </div>
            )}
          </Block>
        );
      default:
        return null;
    }
  };
  return <div className="detail">{withFailure(p, render)}</div>;
}
