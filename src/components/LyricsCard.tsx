import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, TRUNCATED_MSG, Entry } from "../lib/api";
import { Core, lookupCore, SentenceToken } from "../lib/lookup";
import {
  alignLine,
  highlightRange,
  isLyricsComplete,
  LocalTok,
  LyricsAlign,
  lyricsProgress,
  LyricsCore,
  LyricsLine,
  morphTokenize,
  musicPreview,
  parseLyrics,
  Preview,
  resolveLines,
  streamLyrics,
} from "../lib/lyrics";
import { retryJob, runJob, useJob } from "../lib/jobs";
import { fitSize } from "../lib/kana";
import { furigana, Term } from "../lib/furigana";
import { Block, clean, jlptOf, Prose, Paragraphs, SpeakBtn, zh, Ja } from "./Detail";
import { Ruby } from "./Ruby";
import { TokenLine } from "./TokenLine";
import { Icon } from "./Icons";
import { Dots } from "./Markdown";
import type { ResultActions } from "./ResultView";

/**
 * 逐行翻譯＋整理的串流狀態（和單字卡的詳細內容一樣：中斷時保留已翻好的行，重試接著補）。
 * 生成在背景進行：離開歌詞卡不會取消，回來時接著顯示（使用者 2026-12-15 規格 E）。
 */
function useLyricsDetail(entry: Entry) {
  const key = `lyrics:${entry.id}`;
  const start = () => {
    if (isLyricsComplete(entry)) return { text: entry.detail! };
    runJob(key, (entry.core as LyricsCore).title, entry.id, (onText, partial, signal) => streamLyrics(entry, onText, partial, signal), entry.detail ?? "");
    return null;
  };
  const j = useJob(key, start);
  return { ...j, retry: () => retryJob(key) };
}

/** 一行的顯示用分詞：舊條目用 AI 切的詞；新條目用本機分詞（特殊念法由 AI 回報的 yomi 校正）。 */
export function rowTokens(raw: string, line: LyricsLine | undefined, local: LocalTok[] | undefined): { tokens: SentenceToken[]; zh: (string | null)[] | null; ai: boolean } | null {
  if (line?.tokens.length) {
    // AI 切的詞串起來要等於原文，對不上就不用（避免顯示出和原文不同的歌詞）
    const joined = line.tokens.map((k) => k.t).join("");
    if (joined.replace(/\s/g, "") === raw.replace(/\s/g, ""))
      return {
        tokens: line.tokens.map((k) => ({ text: k.t, reading: String(k.r ?? "").replace(/\s+/g, ""), lemma: k.l ? String(k.l) : null })),
        zh: line.tokens.map((k) => k.zh ?? null),
        ai: true,
      };
  }
  if (!local?.length) return null;
  const yomi = new Map((line?.yomi ?? []).map((y) => [y.t, y.r.replace(/\s+/g, "")]));
  return {
    tokens: local.map((k) => ({ text: k.t, reading: yomi.get(k.t) ?? k.r, lemma: k.l })),
    zh: null,
    ai: false,
  };
}

/** 翻譯進度（使用者 2026-12-15 要求即時進度提示）：已翻行數、預估剩餘、整理進度與經過秒數（從這次生成開始算，離開再回來不歸零）。 */
function LyricsProgressBar({ core, text, t0 }: { core: LyricsCore; text: string; t0: number }) {
  const p = lyricsProgress(core, text);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = Math.max(0, Math.floor((Date.now() - t0) / 1000));
  // 整理算兩成，翻譯算八成
  const pct = Math.round((p.total ? (p.done / p.total) * 80 : 80) + (p.notes ? 20 : 0));
  // 預估剩餘：照目前的翻譯速度推算（至少翻好 3 行、超過 5 秒才估）
  const left = p.done >= 3 && p.done < p.total && sec >= 5 ? Math.ceil((sec / p.done) * (p.total - p.done)) : null;
  return (
    <div className="ly-progress" role="status" aria-live="polite">
      <div className="ly-progress-text">
        <span>
          步驟 3/3：{p.done < p.total ? `已翻 ${p.done} / ${p.total} 行` : `已翻完 ${p.total} 行`}
          {p.done < p.total ? (left != null ? `・預估還要約 ${left} 秒` : "") : p.notes ? "・寓意與重點已整理好" : "・正在整理寓意與重點"}
        </span>
        <span className="muted">{sec} 秒</span>
      </div>
      <div className="ly-progress-bar"><span style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/** 中文譯文：滑鼠停在日文詞上時，對應的那段標底色。 */
function ZhLine({ text, mark }: { text: string; mark: string | null }) {
  const t = zh(text);
  const r = highlightRange(t, mark);
  if (!r) return <div className="ly-zh">{t}</div>;
  return (
    <div className="ly-zh">
      {t.slice(0, r[0])}
      <mark className="ly-mark">{t.slice(r[0], r[1])}</mark>
      {t.slice(r[1])}
    </div>
  );
}

/** 一句歌詞：日文（振假名、可點單字）在上、中文在下。逐詞對照（滑鼠停留標底色）按「對照」才產生。 */
function LyricRow({
  raw,
  line,
  local,
  align,
  pending,
  onOpen,
  onAlign,
}: {
  raw: string;
  line?: LyricsLine;
  local?: LocalTok[];
  align?: LyricsAlign;
  pending: boolean;
  onOpen: (e: Entry<Core>) => void;
  onAlign?: (tokens: SentenceToken[]) => Promise<void>;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const row = useMemo(() => rowTokens(raw, line, local), [raw, line, local]);
  // 每個詞的對應片段：舊條目在 tokens 裡；新條目在 align（依詞的文字順序對上）
  const zhOf: (string | null)[] | null = useMemo(() => {
    if (!row) return null;
    if (row.zh) return row.zh;
    if (!align) return null;
    const out: (string | null)[] = [];
    let k = 0;
    for (const t of row.tokens) {
      while (k < align.map.length && align.map[k].t !== t.text) k++;
      out.push(k < align.map.length ? align.map[k++].zh : null);
    }
    return out;
  }, [row, align]);
  const part = hover != null ? zhOf?.[hover] ?? null : null;
  // 有中文對應或可以點的詞才標底色（助詞、標點不標）
  const shown = hover != null && (part || row?.tokens[hover]?.lemma) ? hover : null;
  const canAlign = !!(onAlign && row && !row.ai && line?.zh && !zhOf);
  return (
    <div className="ly-row">
      {row ? (
        <TokenLine tokens={row.tokens} onOpen={onOpen} className="ly-ja jp" hover={shown} onHover={setHover} />
      ) : (
        <div className="ly-ja jp"><Ja text={raw} /></div>
      )}
      {line?.zh ? (
        <div className="ly-zh-row">
          <ZhLine text={line.zh} mark={shown != null ? part : null} />
          {canAlign && (
            <button
              className="ly-align-btn"
              disabled={busy}
              title="逐詞對照：產生後，滑鼠停在日文詞上會標出對應的中文"
              onClick={async () => {
                setBusy(true);
                setErr(null);
                try {
                  await onAlign!(row!.tokens);
                } catch (e: any) {
                  setErr(String(e?.message ?? e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <span className="spin-dot" /> : "對照"}
            </button>
          )}
        </div>
      ) : pending ? (
        <div className="skeleton ly-skel" />
      ) : (
        <div className="ly-zh muted small">（沒有翻譯）</div>
      )}
      {err && <div className="error-text small">逐詞對照失敗：{err}</div>}
    </div>
  );
}

/** 試聽：iTunes 的 30 秒試聽（只串流，不存檔）＋到 Apple Music、YouTube、Spotify 聽完整版。 */
function Listen({ core }: { core: LyricsCore }) {
  const [p, setP] = useState<Preview | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setP(undefined);
    musicPreview(core.title, core.artist)
      .then(setP)
      .catch((e) => {
        setErr(String(e?.message ?? e));
        setP(null);
      });
  }, [core.title, core.artist]);
  const q = encodeURIComponent(`${core.title} ${core.artist}`.trim());
  return (
    <section className="ly-listen">
      <div className="d-label"><Icon name="volume" size={15} /> 聽這首歌</div>
      {p === undefined ? (
        <Dots />
      ) : p ? (
        <div className="ly-player">
          {p.artwork && <img className="ly-art" src={p.artwork} alt="" width={64} height={64} />}
          <div className="ly-player-main">
            <div className="ly-player-title">{p.track}<span className="muted">　{p.artist}</span></div>
            <audio controls preload="none" src={p.preview_url} className="ly-audio" />
            <div className="muted small">30 秒試聽由 iTunes 提供（provided courtesy of iTunes）</div>
          </div>
        </div>
      ) : (
        <p className="muted small">{err ? `暫時無法取得試聽：${err}` : "iTunes 上找不到這首歌的試聽。"}</p>
      )}
      <div className="ly-links">
        {p?.store_url && (
          <button className="btn small" onClick={() => openUrl(p.store_url)}><Icon name="external" size={14} /> 在 Apple Music 聽完整版</button>
        )}
        <button className="btn small" onClick={() => openUrl(`https://www.youtube.com/results?search_query=${q}`)}><Icon name="external" size={14} /> 在 YouTube 搜尋</button>
        <button className="btn small" onClick={() => openUrl(`https://open.spotify.com/search/${q}`)}><Icon name="external" size={14} /> 在 Spotify 搜尋</button>
      </div>
    </section>
  );
}

/** 文法收藏：例句存這一行歌詞。 */
function GrammarList({ items, terms, done, entry, lines, local, onGrammar }: { items: any[]; terms: Term[]; done: boolean; entry: Entry; lines: Map<number, LyricsLine>; local: LocalTok[][] | null; onGrammar: (p: string) => void }) {
  const c = entry.core as LyricsCore;
  const patterns = items.map((g) => clean(g.pattern));
  const key = patterns.join("\n");
  const [saved, setSaved] = useState<boolean[]>([]);
  useEffect(() => {
    if (done && patterns.length) api.grammarSaved(patterns).then(setSaved).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, done]);
  const lineOf = (ja: string) => {
    const i = c.lines.findIndex((l) => l && l.replace(/\s/g, "") === clean(ja).replace(/\s/g, ""));
    if (i < 0) return undefined;
    const ln = lines.get(i);
    const row = rowTokens(c.lines[i], ln, local?.[i]);
    return { zh: ln?.zh ?? "", tokens: row?.tokens ?? [] };
  };
  const toggle = async (g: any, i: number) => {
    const ln = lineOf(g.line);
    const on = await api.grammarToggle({
      pattern: clean(g.pattern),
      explain: clean(g.explain),
      terms: terms.filter((t) => String(g.explain ?? "").includes(t.ja)),
      example_ja: clean(g.line),
      example_reading: ln ? ln.tokens.map((k) => k.reading).join(" ") : "",
      example_zh: clean(g.zh || ln?.zh || ""),
      example_tokens: ln ? ln.tokens.map((k) => ({ text: k.text, lemma: k.lemma, reading: k.reading })) : [],
      jlpt: jlptOf(g.jlpt),
      entry_id: entry.id,
    });
    setSaved((s) => {
      const n = [...s];
      n[i] = on;
      return n;
    });
  };
  return (
    <>
      {items.map((g, i) => {
        const ln = g.line ? lineOf(g.line) : undefined;
        return (
          <div key={i} className="ly-grammar">
            <div className="grammar-row">
              <button className="grammar-tag jp" title="打開句型解說" onClick={() => g.pattern && onGrammar(clean(g.pattern))}>{clean(g.pattern)}</button>
              {jlptOf(g.jlpt) && <span className="jlpt-mini">{jlptOf(g.jlpt)}</span>}
              <span className="grammar-explain"><Prose text={g.explain} terms={terms} /></span>
              {done && g.pattern && (
                <button className={`icon-btn grammar-fav${saved[i] ? " fav" : ""}`} title={saved[i] ? "取消收藏這個文法" : "收藏到文法"} onClick={() => toggle(g, i)}>
                  <Icon name="heart" size={17} filled={!!saved[i]} />
                </button>
              )}
            </div>
            {g.line && (
              <div className="ly-quote">
                <span className="jp">{ln?.tokens.length ? <Ja text={clean(g.line)} reading={ln.tokens.map((k) => k.reading).join("")} /> : <Ja text={clean(g.line)} />}</span>
                {(g.zh || ln?.zh) && <span className="muted">{zh(g.zh || ln?.zh)}</span>}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/**
 * 匯出 PDF 用的版面（使用者 2026-12-15 要求）：平常不顯示，列印時只印這一塊。
 * 每組「日文＋中文」是一個不可拆開的區塊（break-inside: avoid），避免日文和翻譯被切到不同頁。
 */
function LyricsPrint({ core: c, lines, local, sections, terms }: { core: LyricsCore; lines: Map<number, LyricsLine>; local: LocalTok[][] | null; sections: Map<string, any>; terms: Term[] }) {
  const titleRuby = c.title_reading ? furigana(c.title, c.title_reading.replace(/\s+/g, "")) : null;
  // 依空行分段；每段內每一行是一組
  const stanzas: number[][] = [[]];
  c.lines.forEach((l, i) => {
    if (l) stanzas[stanzas.length - 1].push(i);
    else if (stanzas[stanzas.length - 1].length) stanzas.push([]);
  });
  const vocab = Array.isArray(sections.get("vocab")?.items) ? sections.get("vocab")!.items : [];
  const gItems = Array.isArray(sections.get("grammar")?.items) ? sections.get("grammar")!.items : [];
  const summary = String(sections.get("summary")?.text ?? "");
  return (
    <div className="lyrics-print" aria-hidden>
      <header className="lp-head">
        <h1 className="jp">{titleRuby?.some((p) => p.r) ? <Ruby parts={titleRuby} /> : c.title}</h1>
        <div className="lp-meta">
          演唱　{c.artist}
          {c.album && c.album !== c.title ? `　｜　收錄　${c.album}` : ""}
        </div>
        {c.title_zh && <div className="lp-zhtitle">{zh(c.title_zh)}</div>}
      </header>
      <section className="lp-lines">
        {stanzas.filter((s) => s.length).map((s, si) => (
          <div key={si} className="lp-stanza">
            {s.map((i) => {
              const ln = lines.get(i);
              const row = rowTokens(c.lines[i], ln, local?.[i]);
              return (
                <div key={i} className="lp-pair">
                  <div className="lp-ja jp">{row ? row.tokens.map((k, j) => <Ja key={j} text={k.text} reading={k.reading || undefined} />) : <Ja text={c.lines[i]} />}</div>
                  {ln?.zh && <div className="lp-zh">{zh(ln.zh)}</div>}
                </div>
              );
            })}
          </div>
        ))}
      </section>
      {summary && (
        <section className="lp-sec">
          <h2>整首歌的寓意</h2>
          <Paragraphs className="lp-summary" text={summary} terms={terms} />
        </section>
      )}
      {vocab.length > 0 && (
        <section className="lp-sec">
          <h2>重點單字</h2>
          {vocab.map((it: any, i: number) => (
            <div key={i} className="lp-item">
              <b className="jp"><Ja text={it.word} reading={String(it.reading ?? "").replace(/\s+/g, "")} /></b>
              {jlptOf(it.jlpt) && <span className="lp-jlpt">{jlptOf(it.jlpt)}</span>}　{zh(it.meaning)}
              {it.note && <div className="lp-note"><Prose text={it.note} terms={terms} /></div>}
              {it.line && <div className="lp-quote jp">{clean(it.line)}</div>}
            </div>
          ))}
        </section>
      )}
      {gItems.length > 0 && (
        <section className="lp-sec">
          <h2>文法</h2>
          {gItems.map((g: any, i: number) => (
            <div key={i} className="lp-item">
              <b className="jp">{clean(g.pattern)}</b>
              {jlptOf(g.jlpt) && <span className="lp-jlpt">{jlptOf(g.jlpt)}</span>}
              <div className="lp-note"><Prose text={g.explain} terms={terms} /></div>
              {g.line && <div className="lp-quote jp">{clean(g.line)}{g.zh ? <span>　{zh(g.zh)}</span> : null}</div>}
            </div>
          ))}
        </section>
      )}
      <footer className="lp-foot">ZAKO辞典　｜　歌詞來源：LRCLIB（lrclib.net）　｜　github.com/Chien-JungSu/zako-jiten</footer>
    </div>
  );
}

/** 匯出 PDF：把列印版面放進 body，請後端用 WebView2 的 PrintToPdf 存到「下載」。 */
function usePdfExport(c: LyricsCore) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string; path?: string } | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    document.documentElement.classList.add("print-lyrics");
    try {
      // 等版面與辭典補標的振假名畫好
      await new Promise((r) => setTimeout(r, 600));
      const path = await invoke<string>("lyrics_pdf_save", { name: c.artist ? `${c.title} - ${c.artist}` : c.title });
      setStatus({ ok: true, text: `已存到 ${path}`, path });
    } catch (e: any) {
      setStatus({ ok: false, text: `匯出失敗：${String(e?.message ?? e)}` });
    } finally {
      document.documentElement.classList.remove("print-lyrics");
      setBusy(false);
    }
  };
  return { busy, status, run, clear: () => setStatus(null) };
}

export function LyricsCard({ entry, ...a }: { entry: Entry } & ResultActions) {
  // 不經 AI 找到的歌：中文歌名與介紹在背景補齊後更新（lyrics-core-updated）
  const [c, setCore] = useState(entry.core as LyricsCore);
  useEffect(() => {
    setCore(entry.core as LyricsCore);
    const f = (e: Event) => {
      const d = (e as CustomEvent<{ id: number; core: LyricsCore }>).detail;
      if (d?.id === entry.id) setCore(d.core);
    };
    window.addEventListener("lyrics-core-updated", f);
    return () => window.removeEventListener("lyrics-core-updated", f);
  }, [entry.id, entry.core]);
  const d = useLyricsDetail(entry);
  const parsed = parseLyrics(d.text);
  const { sections, current } = parsed;
  const resolved = resolveLines(c, parsed);
  const lines = resolved.lines;
  // 本機分詞與讀音：歌詞一到就標振假名，不等翻譯（undefined＝分詞中，null＝本機辭典不能用，改逐詞補標）
  const [local, setLocal] = useState<LocalTok[][] | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    setLocal(undefined);
    morphTokenize(c.lines).then((t) => alive && setLocal(t));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);
  // 這次開著時新產生的逐詞對照（存檔在背景進行）
  const [aligned, setAligned] = useState<Map<number, LyricsAlign>>(new Map());
  useEffect(() => setAligned(new Map()), [entry.id]);
  const alignOf = (i: number) => aligned.get(i) ?? resolved.aligns.get(i);
  const doAlign = async (i: number, tokens: SentenceToken[]) => {
    const ln = lines.get(i);
    if (!ln?.zh) return;
    const al = await alignLine(entry, i, tokens.map((t) => ({ t: t.text })), ln.zh);
    setAligned((m) => {
      const n = new Map(m);
      // 重複的行共用
      c.lines.forEach((l, k) => l && l === c.lines[i] && n.set(k, al));
      return n;
    });
  };
  const [fav, setFav] = useState(entry.favorite);
  // 說明文字裡的日文詞：重點單字與各行分詞的讀音
  const terms: Term[] = useMemo(() => {
    const out: Term[] = [];
    lines.forEach((l) => l.tokens.forEach((k) => k.l && k.r && /\p{Script=Han}/u.test(k.t) && out.push({ ja: k.t, reading: k.r })));
    local?.forEach((row) => row.forEach((k) => k.l && k.r && /\p{Script=Han}/u.test(k.t) && out.push({ ja: k.t, reading: k.r })));
    const v = sections.get("vocab");
    if (Array.isArray(v?.items)) v!.items.forEach((it: any) => it?.word && it?.reading && out.push({ ja: clean(it.word), reading: String(it.reading).replace(/\s+/g, "") }));
    [sections.get("summary"), sections.get("grammar")].forEach((s) => {
      if (Array.isArray(s?.terms)) s!.terms.forEach((t: any) => t?.ja && t?.reading && out.push({ ja: t.ja, reading: t.reading }));
      if (Array.isArray(s?.items)) s!.items.forEach((it: any) => Array.isArray(it?.terms) && it.terms.forEach((t: any) => t?.ja && t?.reading && out.push(t)));
    });
    return out;
  }, [d.text, local]);
  const titleRuby = c.title_reading ? furigana(c.title, c.title_reading.replace(/\s+/g, "")) : null;
  const notesState = (type: string): "pending" | "streaming" | "done" =>
    !sections.has(type) ? "pending" : d.streaming && current === type ? "streaming" : "done";
  const lookup = (w: string) => lookupCore(w, true).then(a.onOpen).catch(() => {});
  const grammar = (p: string) => lookupCore(p, "grammar").then(a.onOpen).catch(() => {});
  const vocab = Array.isArray(sections.get("vocab")?.items) ? sections.get("vocab")!.items : [];
  const gItems = Array.isArray(sections.get("grammar")?.items) ? sections.get("grammar")!.items : [];
  const src = c.title_source;
  const srcLabel = src === "literal" ? "直譯" : !c.searched || !src ? "未經查證" : src === "official" ? "官方譯名" : "中文圈通稱";
  const pdf = usePdfExport(c);
  const canExport = !d.streaming && !d.error && sections.has("grammar") && lines.size > 0;
  return (
    <article className="card lyrics-card">
      <div className="word-head">
        <div className="word-main">
          <div className="tag-row">
            <span className="tag special"><Icon name="music" size={14} /> 歌詞</span>
            <span className="tag beta" title="歌詞功能還在測試中，翻譯與對應可能不夠準確">Beta</span>
            <span className="tag dir">{c.direction}</span>
          </div>
          <h1 className="headword jp" style={{ fontSize: fitSize(c.title, 44, 22, 6, 24) }}>
            {titleRuby?.some((p) => p.r) ? <Ruby parts={titleRuby} /> : c.title}
          </h1>
          <div className="ly-meta">
            <span>演唱　{c.artist}</span>
            {c.album && c.album !== c.title && <span className="muted">收錄　{c.album}</span>}
          </div>
        </div>
        <div className="side-actions over">
          <button
            className={`round-btn big${fav ? " fav" : ""}`}
            title={fav ? "取消收藏" : "收藏到「歌詞」"}
            onClick={async () => {
              setFav(await api.toggleFavorite(entry.id));
              a.onChanged();
            }}
          >
            <Icon name="heart" size={20} filled={fav} />
          </button>
          <button
            className="round-btn big"
            title={canExport ? "匯出 PDF（歌詞＋翻譯＋整理）" : "翻譯完成後可匯出 PDF"}
            aria-label="匯出 PDF"
            disabled={!canExport || pdf.busy}
            onClick={pdf.run}
          >
            {pdf.busy ? <span className="spin-dot" style={{ width: 18, height: 18 }} /> : <Icon name="download" size={20} />}
          </button>
        </div>
      </div>
      {pdf.status && (
        <div className={`ly-pdf-status ${pdf.status.ok ? "ok" : "err"}`}>
          <span>{pdf.status.text}</span>
          {pdf.status.path && <button className="link-btn" onClick={() => revealItemInDir(pdf.status!.path!).catch(() => {})}>打開資料夾</button>}
          <button className="icon-btn" aria-label="關閉" onClick={pdf.clear}><Icon name="x" size={14} /></button>
        </div>
      )}
      {pdf.busy && createPortal(<LyricsPrint core={c} lines={lines} local={local ?? null} sections={sections} terms={terms} />, document.body)}
      {c.title_zh && (
        <div className="meaning" style={{ fontSize: fitSize(c.title_zh, 26, 18, 8, 30) }}>
          {zh(c.title_zh)}
          <span className={`title-src ${src === "official" && c.searched ? "ok" : ""}`}>{srcLabel}</span>
        </div>
      )}
      {c.note && <p className="ly-note">{zh(c.note)}</p>}

      <Listen core={c} />

      <section className="d-block">
        <div className="d-label">歌詞與翻譯</div>
        {d.streaming && <LyricsProgressBar core={c} text={d.text} t0={d.t0} />}
        <p className="hint">點單字看解釋；按譯文旁的「對照」後，滑鼠停在單字上，中文會標出對應的部分。</p>
        <div className="ly-lines">
          {c.lines.map((l, i) =>
            l ? (
              <LyricRow
                key={i}
                raw={l}
                line={lines.get(i)}
                local={local?.[i]}
                align={alignOf(i)}
                pending={d.streaming || !!d.error}
                onOpen={a.onOpen}
                onAlign={(t) => doAlign(i, t)}
              />
            ) : (
              <div key={i} className="ly-gap" aria-hidden />
            ),
          )}
        </div>
        <p className="muted small ly-credit">歌詞來源：LRCLIB（lrclib.net）</p>
      </section>

      <Block label="整首歌的寓意" state={notesState("summary")}>
        {sections.get("summary") && <Paragraphs className="ly-summary" text={String(sections.get("summary")!.text ?? "")} terms={terms} />}
      </Block>
      <Block label="重點單字" state={notesState("vocab")}>
        <div className="word-cards">
          {vocab.map((it: any, i: number) => (
            <div key={i} className="word-card" onClick={() => it.word && lookup(clean(it.word))} title="查這個詞">
              <div className="wc-head">
                <span className="wc-word jp"><Ja text={it.word} reading={String(it.reading ?? "").replace(/\s+/g, "")} /></span>
                {jlptOf(it.jlpt) && <span className="jlpt-mini">{jlptOf(it.jlpt)}</span>}
                <span className="spacer" />
                {it.reading && <SpeakBtn kana={it.reading} />}
              </div>
              <div className="wc-note">{zh(it.meaning)}{it.note ? <>　<span className="muted"><Prose text={it.note} terms={terms} /></span></> : null}</div>
              {it.line && <div className="ly-quote small jp">{clean(it.line)}</div>}
            </div>
          ))}
        </div>
      </Block>
      <Block label="文法" state={notesState("grammar")}>
        <GrammarList items={gItems} terms={terms} done={notesState("grammar") === "done" && !d.streaming} entry={entry} lines={lines} local={local ?? null} onGrammar={grammar} />
      </Block>
      {d.error && (
        <div className="error-box">
          <span>{d.error === TRUNCATED_MSG ? "內容達到輸出上限，被截斷了。可以接著寫下去，或到「設定 › AI 用量」調高上限。" : `載入中斷：${d.error}`}</span>
          <button className="btn" onClick={d.retry}>{d.error === TRUNCATED_MSG ? "繼續生成" : "從中斷處重試"}</button>
        </div>
      )}
    </article>
  );
}
