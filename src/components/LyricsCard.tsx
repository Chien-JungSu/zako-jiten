import { useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Entry } from "../lib/api";
import { Core, lookupCore, SentenceToken } from "../lib/lookup";
import {
  highlightRange,
  isLyricsComplete,
  LyricsCore,
  LyricsLine,
  musicPreview,
  parseLyrics,
  Preview,
  streamLyrics,
} from "../lib/lyrics";
import { fitSize } from "../lib/kana";
import { furigana, Term } from "../lib/furigana";
import { Block, clean, jlptOf, Prose, Paragraphs, SpeakBtn, zh, Ja } from "./Detail";
import { Ruby } from "./Ruby";
import { TokenLine } from "./TokenLine";
import { Icon } from "./Icons";
import { Dots } from "./Markdown";
import type { ResultActions } from "./ResultView";

/** 逐行翻譯＋整理的串流狀態（和單字卡的詳細內容一樣：中斷時保留已翻好的行，重試接著補）。 */
function useLyricsDetail(entry: Entry) {
  const [text, setText] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const run = (partial: string) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setError(null);
    setStreaming(true);
    streamLyrics(entry, setText, partial, c.signal)
      .catch((e) => {
        if (e?.name !== "AbortError") setError(String(e.message ?? e));
      })
      .finally(() => {
        if (ctl.current === c) setStreaming(false);
      });
  };
  useEffect(() => {
    if (isLyricsComplete(entry)) setText(entry.detail!);
    else run(entry.detail ?? "");
    return () => ctl.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);
  return { text, streaming, error, retry: () => run(text) };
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

/** 一句歌詞：日文（振假名、可點單字）在上、中文在下。 */
function LyricRow({ raw, line, pending, onOpen }: { raw: string; line?: LyricsLine; pending: boolean; onOpen: (e: Entry<Core>) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const tokens: SentenceToken[] | null = useMemo(() => {
    if (!line?.tokens.length) return null;
    // AI 切的詞串起來要等於原文，對不上就不用（避免顯示出和原文不同的歌詞）
    const joined = line.tokens.map((k) => k.t).join("");
    if (joined.replace(/\s/g, "") !== raw.replace(/\s/g, "")) return null;
    return line.tokens.map((k) => ({ text: k.t, reading: String(k.r ?? "").replace(/\s+/g, ""), lemma: k.l ? String(k.l) : null }));
  }, [line, raw]);
  const tok = hover != null ? line?.tokens[hover] : null;
  // 有中文對應或可以點的詞才標底色（助詞、標點不標）
  const shown = tok && (tok.zh || tok.l) ? hover : null;
  return (
    <div className="ly-row">
      {tokens ? (
        <TokenLine tokens={tokens} onOpen={onOpen} className="ly-ja jp" hover={shown} onHover={setHover} />
      ) : (
        <div className="ly-ja jp">{raw}</div>
      )}
      {line?.zh ? <ZhLine text={line.zh} mark={shown != null ? tok?.zh ?? null : null} /> : pending ? <div className="skeleton ly-skel" /> : <div className="ly-zh muted small">（沒有翻譯）</div>}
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
function GrammarList({ items, terms, done, entry, lines, onGrammar }: { items: any[]; terms: Term[]; done: boolean; entry: Entry; lines: Map<number, LyricsLine>; onGrammar: (p: string) => void }) {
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
    return i >= 0 ? lines.get(i) : undefined;
  };
  const toggle = async (g: any, i: number) => {
    const ln = lineOf(g.line);
    const on = await api.grammarToggle({
      pattern: clean(g.pattern),
      explain: clean(g.explain),
      terms: terms.filter((t) => String(g.explain ?? "").includes(t.ja)),
      example_ja: clean(g.line),
      example_reading: ln ? ln.tokens.map((k) => k.r).join(" ") : "",
      example_zh: clean(g.zh || ln?.zh || ""),
      example_tokens: ln ? ln.tokens.map((k) => ({ text: k.t, lemma: k.l, reading: k.r })) : [],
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
                <span className="jp">{ln ? <Ja text={clean(g.line)} reading={ln.tokens.map((k) => k.r).join("")} /> : clean(g.line)}</span>
                {(g.zh || ln?.zh) && <span className="muted">{zh(g.zh || ln?.zh)}</span>}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function LyricsCard({ entry, ...a }: { entry: Entry } & ResultActions) {
  const c = entry.core as LyricsCore;
  const d = useLyricsDetail(entry);
  const { lines, sections, current } = parseLyrics(d.text);
  const [fav, setFav] = useState(entry.favorite);
  // 說明文字裡的日文詞：重點單字與各行分詞的讀音
  const terms: Term[] = useMemo(() => {
    const out: Term[] = [];
    lines.forEach((l) => l.tokens.forEach((k) => k.l && k.r && /\p{Script=Han}/u.test(k.t) && out.push({ ja: k.t, reading: k.r })));
    const v = sections.get("vocab");
    if (Array.isArray(v?.items)) v!.items.forEach((it: any) => it?.word && it?.reading && out.push({ ja: clean(it.word), reading: String(it.reading).replace(/\s+/g, "") }));
    [sections.get("summary"), sections.get("grammar")].forEach((s) => {
      if (Array.isArray(s?.terms)) s!.terms.forEach((t: any) => t?.ja && t?.reading && out.push({ ja: t.ja, reading: t.reading }));
      if (Array.isArray(s?.items)) s!.items.forEach((it: any) => Array.isArray(it?.terms) && it.terms.forEach((t: any) => t?.ja && t?.reading && out.push(t)));
    });
    return out;
  }, [d.text]);
  const titleRuby = c.title_reading ? furigana(c.title, c.title_reading.replace(/\s+/g, "")) : null;
  const notesState = (type: string): "pending" | "streaming" | "done" =>
    !sections.has(type) ? "pending" : d.streaming && current === type ? "streaming" : "done";
  const lookup = (w: string) => lookupCore(w, true).then(a.onOpen).catch(() => {});
  const grammar = (p: string) => lookupCore(p, "grammar").then(a.onOpen).catch(() => {});
  const vocab = Array.isArray(sections.get("vocab")?.items) ? sections.get("vocab")!.items : [];
  const gItems = Array.isArray(sections.get("grammar")?.items) ? sections.get("grammar")!.items : [];
  const src = c.title_source;
  const srcLabel = src === "literal" ? "直譯" : !c.searched || !src ? "未經查證" : src === "official" ? "官方譯名" : "中文圈通稱";
  return (
    <article className="card lyrics-card">
      <div className="word-head">
        <div className="word-main">
          <div className="tag-row">
            <span className="tag special"><Icon name="music" size={14} /> 歌詞</span>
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
            title={fav ? "取消收藏" : "收藏到生字本"}
            onClick={async () => {
              setFav(await api.toggleFavorite(entry.id));
              a.onChanged();
            }}
          >
            <Icon name="heart" size={20} filled={fav} />
          </button>
        </div>
      </div>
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
        <p className="hint">點單字看解釋；滑鼠停在單字上，下面的中文會標出對應的部分。</p>
        <div className="ly-lines">
          {c.lines.map((l, i) =>
            l ? (
              <LyricRow key={i} raw={l} line={lines.get(i)} pending={d.streaming || !!d.error} onOpen={a.onOpen} />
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
        <GrammarList items={gItems} terms={terms} done={notesState("grammar") === "done" && !d.streaming} entry={entry} lines={lines} onGrammar={grammar} />
      </Block>
      {d.error && (
        <div className="error-box">
          <span>載入中斷：{d.error}</span>
          <button className="btn" onClick={d.retry}>從中斷處重試</button>
        </div>
      )}
    </article>
  );
}
