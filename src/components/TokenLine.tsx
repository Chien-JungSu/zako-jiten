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
  // 活用形：標出原形與變化（寒かった → 原形 寒い・過去），小卡本身顯示原形
  const formLine =
    token.lemma && token.lemma !== token.text ? (
      <div className="mini-form small">
        <span className="jp">{token.text}</span>
        <span className="muted">原形</span>
        <span className="jp">{token.lemma}</span>
        {token.form && <span className="muted">・{token.form}</span>}
      </div>
    ) : null;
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
          {formLine}
        </>
      )}
      {!entry && !err && (local ? <div className="mini-meaning muted small">正在查中文意思<Dots /></div> : <Dots />)}
      {entry && !c && (
        <>
          {formLine}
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
          {formLine}
          <div className="mini-meaning">{zh(c.meaning)}</div>
          <button className="btn small" onClick={() => entry && onOpen(entry)}>查看完整解釋</button>
        </>
      )}
    </div>
  );
}

/**
 * 基礎助詞的內建說明（使用者 2026-12-15 規格：點了立即跳出精簡小卡，不等 AI）。
 * 只放最常見的用法，一行講完；更細的差別到句子卡文法重點或問ZAKO先生。
 */
export const PARTICLES: Record<string, { read?: string; use: string }> = {
  は: { read: "わ", use: "提示主題：「〜は」＝說到〜的話；也用來對比。" },
  が: { use: "標示主語（誰／什麼）；也用在喜好、能力的對象（好きだ、できる）。句尾的が＝但是。" },
  を: { read: "お", use: "標示動作的對象（吃什麼、看什麼）；也表示經過的地方（道を歩く）。" },
  に: { use: "時間點、目的地、存在的地方；也表示對象（友達に会う）或變化的結果（〜になる）。" },
  へ: { read: "え", use: "朝某個方向、往某處；比に更強調「往那邊去」。" },
  で: { use: "動作發生的地點；也表示手段、工具（バスで）、原因，或範圍（世界で一番）。" },
  と: { use: "和、跟（AとB／友達と）；引用內容（〜と言う）；接在句子後＝一〜就〜。" },
  も: { use: "也、都（私も）；接在數量後表示「多達」。" },
  の: { use: "的（私の本）；也可代替名詞（赤いの＝紅色的那個）；句尾表示說明或疑問的語氣。" },
  から: { use: "從〜（起點，時間或地點）；接在句子後＝因為〜。" },
  まで: { use: "到〜為止（終點，時間或地點）。" },
  より: { use: "比〜（比較的基準：AよりB）；書面語也有「從〜」的意思。" },
  か: { use: "句尾表示疑問；也表示「或」（AかB）。" },
  ね: { use: "句尾：徵求對方同意或確認，「〜對吧／〜呢」。" },
  よ: { use: "句尾：告訴對方不知道的事、加強語氣，「〜喔／〜啦」。" },
  な: { use: "句尾：自言自語的感嘆「〜啊」；接在動詞原形後是禁止「不准〜」。" },
  や: { use: "列舉（AやBなど＝A、B之類的）；句尾是感嘆的語氣。" },
  だけ: { use: "只、僅僅（これだけ）。" },
  しか: { use: "只有〜（後面一定接否定：一つしかない）。" },
  ばかり: { use: "光是、淨是（〜ばかり）；接在た形後＝剛剛才〜。" },
  って: { use: "口語的引用「〜と」，或提起話題「〜は」：〜って何？" },
  けど: { use: "但是、雖然（口語）；也用來把話說得委婉。" },
  ながら: { use: "一邊〜一邊〜（食べながら）；也有「雖然〜卻」的意思。" },
};

/** 本機分詞的詞性是助詞（或沒有詞性的 AI 分詞），而且在內建清單裡。 */
function particleOf(t: SentenceToken) {
  if (t.lemma) return null;
  if (t.pos !== undefined && t.pos !== "助詞") return null;
  return PARTICLES[t.text] ? t.text : null;
}

/** 助詞小卡：助詞本身、「助詞」標籤、一行用法；完全不經 AI。 */
function ParticleCard({ text, onClose }: { text: string; onClose: () => void }) {
  const p = PARTICLES[text];
  return (
    <div className="mini-card particle-card" onClick={(e) => e.stopPropagation()}>
      <button className="mini-close" onClick={onClose} title="關閉"><Icon name="x" size={16} /></button>
      <div className="mini-head">
        <span className="mini-word jp">{text}</span>
        <span className="tag small">助詞</span>
        {p.read && <span className="muted small">念「{p.read}」</span>}
        <SpeakBtn kana={p.read ?? text} accent={null} />
      </div>
      <div className="mini-meaning">{p.use}</div>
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
      {tokens.map((t, i) => {
        const particle = particleOf(t);
        return t.lemma || particle ? (
          <span key={i} className={`tok${particle ? " particle" : ""}${active === i ? " on" : ""}${hover === i ? " hl" : ""}`} {...hv(i)}>
            <span
              className="tok-text"
              onClick={(e) => {
                e.stopPropagation();
                setActive(active === i ? null : i);
              }}
            >
              <Ja text={t.text} reading={t.reading} />
            </span>
            {active === i &&
              (particle ? (
                <ParticleCard text={particle} onClose={() => setActive(null)} />
              ) : (
                <MiniWordCard token={t} onClose={() => setActive(null)} onOpen={onOpen} />
              ))}
          </span>
        ) : (
          <span key={i} className={hover === i ? "hl" : undefined} {...hv(i)}><Ja text={t.text} reading={t.reading} /></span>
        );
      })}
    </div>
  );
}
