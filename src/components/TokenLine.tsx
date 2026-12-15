import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Entry } from "../lib/api";
import { Core, lookupCore, SentenceToken, WordCore } from "../lib/lookup";
import { furigana } from "../lib/furigana";
import { preload } from "../lib/tts";
import { Dots } from "./Markdown";
import { Ruby } from "./Ruby";
import { Pitch } from "./Pitch";
import { Icon } from "./Icons";
import { Ja, SpeakBtn, zh } from "./Detail";

/** 單字振假名：優先用程式依讀音對齊；對不上時才退回條目裡存的 ruby。 */
export function headwordRuby(c: WordCore) {
  const auto = furigana(c.headword, c.reading);
  if (auto.some((p) => p.r)) return auto;
  return c.ruby?.length ? c.ruby : auto;
}

/** 本機辭典的骨架（後端 word_local）：讀音、重音、詞性、JLPT；查不到的欄位是 null。 */
interface WordLocal {
  reading: string | null;
  accent: number | null;
  pos: string | null;
  jlpt: string | null;
}
const localCache = new Map<string, Promise<WordLocal | null>>();
function wordLocal(word: string, reading: string | null): Promise<WordLocal | null> {
  const k = `${word}|${reading ?? ""}`;
  if (!localCache.has(k)) localCache.set(k, invoke<WordLocal>("word_local", { word, reading }).catch(() => null));
  return localCache.get(k)!;
}

/**
 * 句中單字的小卡：單字、振假名、重音、詞性、簡短意思、朗讀，附「查看完整解釋」。
 * 點開先用本機辭典顯示讀音、重音、詞性、JLPT（使用者 2026-12-15 規格 D），中文意思等 AI 查好再補；
 * 本機查不到的詞照原本的 AI 查詢流程。
 */
function MiniWordCard({
  token,
  onClose,
  onOpen,
}: {
  token: SentenceToken;
  onClose: () => void;
  onOpen: (e: Entry<Core>) => void;
}) {
  const [entry, setEntry] = useState<Entry<Core> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [local, setLocal] = useState<WordLocal | null>(null);
  const word = token.lemma || token.text;
  useEffect(() => {
    // 讀音只有在辭書形和原文相同時才能直接用（活用形的讀音不是辭書形的讀音）
    wordLocal(word, word === token.text && token.reading ? token.reading : null).then((l) => {
      if (l && (l.reading || l.pos)) setLocal(l);
    });
    lookupCore(token.lemma || token.text, true)
      .then((e) => {
        setEntry(e);
        if (e.core.kind === "word") preload(e.core.reading, e.core.accent);
      })
      .catch((e) => setErr(String(e.message ?? e)));
  }, [token]);
  const c = entry?.core.kind === "word" ? entry.core : null;
  // 靠右的單字：小卡往左移，不超出視窗
  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const over = r.right - shift - (document.documentElement.clientWidth - 12);
    setShift(over > 0 ? Math.min(over, r.left - shift - 12) : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={ref} className="mini-card" style={shift ? { left: -shift } : undefined} onClick={(e) => e.stopPropagation()}>
      <button className="mini-close" onClick={onClose} title="關閉"><Icon name="x" size={16} /></button>
      {err && <div className="error-text">{err}</div>}
      {!entry && local && (
        <>
          <div className="mini-head">
            <span className="mini-word jp">{local.reading ? <Ruby parts={furigana(word, local.reading)} /> : word}</span>
            {local.jlpt && <span className="tag jlpt small">JLPT {local.jlpt}</span>}
            {local.reading && <SpeakBtn kana={local.reading} accent={local.accent} />}
          </div>
          {local.reading && <Pitch reading={local.reading} accent={local.accent} pos={local.pos ?? ""} surface={word} source={local.accent != null ? "dict" : undefined} />}
          {local.pos && <div className="muted small">{local.pos}</div>}
        </>
      )}
      {!entry && !err && (local ? <div className="mini-meaning muted small">正在查中文意思<Dots /></div> : <Dots />)}
      {entry && !c && (
        <>
          <div className="mini-meaning">{entry.title}</div>
          <button className="btn small" onClick={() => onOpen(entry)}>查看完整解釋</button>
        </>
      )}
      {c && (
        <>
          <div className="mini-head">
            <span className="mini-word jp"><Ruby parts={headwordRuby(c)} /></span>
            {c.jlpt && <span className="tag jlpt small">JLPT {c.jlpt}</span>}
            <SpeakBtn kana={c.reading} accent={c.accent} />
          </div>
          <Pitch reading={c.reading} accent={c.accent} pos={c.pos} surface={c.headword} source={c.accent_src} />
          <div className="mini-meaning">{zh(c.meaning)}</div>
          <button className="btn small" onClick={() => entry && onOpen(entry)}>查看完整解釋</button>
        </>
      )}
    </div>
  );
}

/** 一行日文：有 lemma 的片段可點，點了在下方開小單字卡。句子卡原文與單字卡例句共用。 */
export function TokenLine({
  tokens,
  onOpen,
  className,
  style,
  hover,
  onHover,
}: {
  tokens: SentenceToken[];
  onOpen: (e: Entry<Core>) => void;
  className?: string;
  style?: CSSProperties;
  /** 歌詞卡：滑鼠停留的詞（標底色，譯文對應的部分也標） */
  hover?: number | null;
  onHover?: (i: number | null) => void;
}) {
  const [active, setActive] = useState<number | null>(null);
  const hv = (i: number) =>
    onHover ? { onMouseEnter: () => onHover(i), onMouseLeave: () => onHover(null) } : {};
  return (
    <div className={className} style={style} onClick={() => setActive(null)}>
      {tokens.map((t, i) =>
        t.lemma ? (
          <span key={i} className={`tok${active === i ? " on" : ""}${hover === i ? " hl" : ""}`} {...hv(i)}>
            <span
              className="tok-text"
              onClick={(e) => {
                e.stopPropagation();
                setActive(active === i ? null : i);
              }}
            >
              <Ja text={t.text} reading={t.reading} />
            </span>
            {active === i && <MiniWordCard token={t} onClose={() => setActive(null)} onOpen={onOpen} />}
          </span>
        ) : (
          <span key={i} className={hover === i ? "hl" : undefined} {...hv(i)}><Ja text={t.text} reading={t.reading} /></span>
        ),
      )}
    </div>
  );
}
