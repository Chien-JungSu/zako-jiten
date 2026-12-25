import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Entry } from "../lib/api";
import { Core, lookupCore, SentenceToken, WordCore } from "../lib/lookup";
import { fallbackRuby, furigana } from "../lib/furigana";
import { preload } from "../lib/tts";
import { Dots } from "./Markdown";
import { Ruby, useReadingsVersion } from "./Ruby";
import { Pitch } from "./Pitch";
import { useDismiss } from "./Dropdown";
import { Icon } from "./Icons";
import { Ja, SpeakBtn, zh } from "./Detail";

/** 單字振假名：優先用程式依讀音對齊；對不上時才退回條目裡存的 ruby。 */
export function headwordRuby(c: WordCore) {
  const auto = furigana(c.headword, c.reading);
  if (auto.some((p) => p.r)) return auto;
  if (c.ruby?.length) return c.ruby;
  // 夾著英文字母的詞（JR東日本、SNS疲れ）沒辦法整段對：逐詞用辭典補標
  return /[A-Za-zＡ-Ｚａ-ｚ]/.test(c.headword) ? fallbackRuby(c.headword) : auto;
}

/** 小卡靠近右邊時往左移，不超出視窗（單字小卡與助詞小卡共用）。 */
function useKeepInView() {
  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const over = r.right - (document.documentElement.clientWidth - 12);
    setShift(over > 0 ? Math.max(0, Math.min(over, r.left - 12)) : 0);
  }, []);
  return { ref, style: shift ? { left: -shift } : undefined };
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
  onEditReading,
}: {
  token: SentenceToken;
  onClose: () => void;
  onOpen: (e: Entry<Core>) => void;
  /** 歌詞：修改這個詞在這首歌裡的讀音 */
  onEditReading?: () => void;
}) {
  const [entry, setEntry] = useState<Entry<Core> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [local, setLocal] = useState<WordLocal | null>(null);
  const word = token.lemma || token.text;
  useReadingsVersion();
  // 依內容（不是物件本身）決定要不要重查：例句還在串流時，每來一個字 token 都是新物件
  useEffect(() => {
    let alive = true;
    setEntry(null);
    setErr(null);
    setLocal(null);
    // 讀音只有在辭書形和原文相同時才能直接用（活用形的讀音不是辭書形的讀音）
    wordLocal(word, word === token.text && token.reading && !token.yomi ? token.reading : null).then((l) => {
      if (alive && l && (l.reading || l.pos)) setLocal(l);
    });
    lookupCore(token.lemma || token.text, true)
      .then((e) => {
        if (!alive) return;
        setEntry(e);
        if (e.core.kind === "word") preload(e.core.reading, e.core.accent);
      })
      .catch((e) => alive && setErr(String(e.message ?? e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word, token.text, token.reading, token.yomi]);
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
  const { ref, style } = useKeepInView();
  return (
    <div ref={ref} className="mini-card" style={style} onClick={(e) => e.stopPropagation()}>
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
      {(token.yomi || onEditReading) && (
        <div className="mini-yomi small">
          {token.yomi && (
            <span className={`yomi-${token.yomi}`}>
              這首歌念「<span className="jp">{token.reading}</span>」{token.yomi === "ai" ? "（AI 標的歌唱讀音）" : "（你改的）"}
            </span>
          )}
          {onEditReading && <button className="link-btn" onClick={onEditReading}>改讀音</button>}
        </div>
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
  // 2026-12-16 補（使用者反映「くらい」點不開）：歌詞常見的副助詞、接續助詞、終助詞
  くらい: { use: "大約、左右（1時間くらい）；表示程度「到〜的地步」（泣きたいくらい＝想哭的程度）。也寫ぐらい。" },
  ぐらい: { use: "同くらい：大約、左右；表示程度「到〜的地步」。" },
  ほど: { use: "表示程度「到〜的地步」（死ぬほど）；「AほどBない」＝沒有A那麼B；「〜ほど〜」＝越〜越〜。" },
  など: { use: "〜等等、〜之類的（列舉或舉例）；也用來把話說得委婉。" },
  なんて: { use: "〜之類的（帶輕視或意外的語氣：嘘なんて）；句尾表示驚訝「竟然〜」。" },
  さえ: { use: "連〜都（名前さえ知らない）；「〜さえ〜ば」＝只要〜就〜。" },
  こそ: { use: "強調「正是〜、才是〜」（今こそ＝就是現在）。" },
  ずつ: { use: "每〜、各〜（一つずつ＝一個一個地）。" },
  ので: { use: "因為〜（說明原因，比から客氣、客觀）。" },
  のに: { use: "明明〜卻〜（結果和預期相反，常帶遺憾或不滿）；也表示目的「為了〜」。" },
  とか: { use: "〜之類的、〜啦〜啦（口語列舉）；也用來把話說得含糊。" },
  けれど: { use: "但是、雖然（けど的完整說法）。" },
  けれども: { use: "但是、雖然（比けれど更正式）。" },
  なら: { use: "如果是〜的話（接在話題或條件後）。" },
  たり: { use: "「〜たり〜たり」＝又〜又〜、有時〜有時〜（列舉幾個動作）。" },
  だり: { use: "同たり（接在ん、ぐ、ぶ、む結尾的動詞後）：又〜又〜。" },
  し: { use: "列舉理由：〜而且〜（暑いし、眠いし）。" },
  ぞ: { use: "句尾：加強語氣、提醒或給自己打氣（男性口吻，行くぞ＝走了喔）。" },
  ぜ: { use: "句尾：邀請或加強語氣（男性口吻，行こうぜ＝走吧）。" },
  わ: { use: "句尾：輕微的感嘆或主張（女性口吻較多，關西也常用）。" },
  さ: { use: "句尾或句中：口語的語氣詞，「〜啦、〜嘛」。" },
  かな: { use: "句尾：自問「〜吧？／〜嗎？」（行こうかな＝要不要去呢）。" },
  かしら: { use: "句尾：自問「〜吧？」（女性口吻，和かな相近）。" },
  もの: { use: "句尾：撒嬌或辯解的理由「因為〜嘛」（口語常說もん）。" },
  もん: { use: "句尾：撒嬌或辯解的理由「因為〜嘛」（もの的口語）。" },
  でも: { use: "即使〜也、就算〜（雨でも行く）；舉例「〜之類的」（お茶でも飲む？）。" },
  ても: { use: "即使〜也（接在動詞、形容詞的て形位置：泣いても）。" },
  ば: { use: "如果〜就〜（條件）。" },
  て: { use: "連接動作（〜然後〜）、原因，或接補助動詞（〜ている）。" },
  つつ: { use: "一邊〜一邊〜（書面語，同ながら）；「〜つつも」＝雖然〜卻〜。" },
};

/** 清單裡沒有的助詞：照樣可點，說明改指向問ZAKO先生（不呼叫 AI）。 */
const OTHER_PARTICLE = { use: "這個助詞還沒有內建說明；想知道在這句裡的意思，可以問右下角的ZAKO先生。" };

/** 本機分詞的詞性是助詞（或沒有詞性的 AI 分詞），而且在內建清單裡。 */
function particleOf(t: SentenceToken) {
  if (t.lemma) return null;
  if (t.pos !== undefined && t.pos !== "助詞") return null;
  if (PARTICLES[t.text]) return t.text;
  // 本機分詞確定是助詞（AI 分詞沒有詞性時只認清單裡的）
  return t.pos === "助詞" && /^[\u3041-\u309f]+$/.test(t.text) ? t.text : null;
}

/** 助詞小卡：助詞本身、「助詞」標籤、一行用法；完全不經 AI。 */
function ParticleCard({ text, onClose }: { text: string; onClose: () => void }) {
  const p: { read?: string; use: string } = PARTICLES[text] ?? OTHER_PARTICLE;
  const { ref, style } = useKeepInView();
  return (
    <div ref={ref} style={style} className="mini-card particle-card" onClick={(e) => e.stopPropagation()}>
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
  onEditReading,
}: {
  tokens: SentenceToken[];
  onOpen: (e: Entry<Core>) => void;
  className?: string;
  style?: CSSProperties;
  /** 歌詞卡：滑鼠停留的詞（標底色，譯文對應的部分也標） */
  hover?: number | null;
  onHover?: (i: number | null) => void;
  /** 歌詞卡：點振假名（或小卡的「改讀音」）修改這個詞的讀音 */
  onEditReading?: (i: number) => void;
}) {
  const [active, setActive] = useState<number | null>(null);
  // 小卡開著時，點其他地方或按 Esc 就收起
  const openTok = useRef<HTMLSpanElement>(null);
  useDismiss(active !== null, () => setActive(null), openTok);
  const hv = (i: number) =>
    onHover ? { onMouseEnter: () => onHover(i), onMouseLeave: () => onHover(null) } : {};
  /** 點在振假名上：改讀音，不開小卡 */
  const onRt = (e: React.MouseEvent, i: number) => {
    if (!onEditReading || !(e.target as HTMLElement).closest("rt")) return false;
    e.stopPropagation();
    setActive(null);
    onEditReading(i);
    return true;
  };
  const yc = (t: SentenceToken) => (t.yomi ? ` yomi-${t.yomi}` : "");
  const tip = (t: SentenceToken) =>
    t.yomi === "user" ? "你改過的讀音（點振假名可以再改）" : t.yomi === "ai" ? "歌唱讀音（AI 標的，和辭典讀音不同；點振假名可以改）" : undefined;
  return (
    <div className={className} style={style} onClick={() => setActive(null)}>
      {tokens.map((t, i) => {
        const particle = particleOf(t);
        return t.lemma || particle ? (
          <span key={i} ref={active === i ? openTok : undefined} className={`tok${particle ? " particle" : ""}${active === i ? " on" : ""}${hover === i ? " hl" : ""}${yc(t)}`} title={tip(t)} {...hv(i)}>
            <span
              className="tok-text"
              onClick={(e) => {
                if (onRt(e, i)) return;
                e.stopPropagation();
                setActive(active === i ? null : i);
              }}
            >
              <Ja text={t.text} reading={t.reading} forced={!!t.yomi} />
            </span>
            {active === i &&
              (particle ? (
                <ParticleCard text={particle} onClose={() => setActive(null)} />
              ) : (
                <MiniWordCard
                  token={t}
                  onClose={() => setActive(null)}
                  onOpen={onOpen}
                  onEditReading={onEditReading && /[\p{Script=Han}々]/u.test(t.text) ? () => { setActive(null); onEditReading(i); } : undefined}
                />
              ))}
          </span>
        ) : (
          <span key={i} className={`${hover === i ? "hl" : ""}${yc(t)}`.trim() || undefined} title={tip(t)} onClick={(e) => onRt(e, i)} {...hv(i)}>
            <Ja text={t.text} reading={t.reading} forced={!!t.yomi} />
          </span>
        );
      })}
    </div>
  );
}
