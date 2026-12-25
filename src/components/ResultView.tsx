import { useEffect, useRef, useState } from "react";
import { api, Entry, Grammar, onFavoritesChanged } from "../lib/api";
import { isLinux, systemTtsName, useOs } from "../lib/platform";
import {
  completedSections,
  Core,
  GrammarCore,
  isDetailComplete,
  patternKey,
  knownTerms,
  parseDetail,
  SentenceCore,
  sectionsOf,
  streamDetail,
  usableDetail,
  WordCore,
} from "../lib/lookup";
import { fitSize } from "../lib/kana";
import { alignTokens, tokensCover } from "../lib/coreShape";
import { romaji } from "../lib/furigana";
import { patternReading, preload, speak, speechKana } from "../lib/tts";
import { fixJapaneseFields, hasJapaneseFields } from "../lib/langfix";
import { Ruby, useReadingsVersion } from "./Ruby";
import { Pitch } from "./Pitch";
import { Icon } from "./Icons";
import { clean, GenFailure, Ja, Prose, SentenceDetail, SpeakBtn, WordDetail, zh } from "./Detail";
import { headwordRuby, TokenLine } from "./TokenLine";
import { LABELS, ZakoFab } from "./ZakoFab";
import { retryJob, runJob, useJob } from "../lib/jobs";
import { ShareButton } from "./Share";
import { LyricsCard } from "./LyricsCard";

export interface ResultActions {
  onBack: () => void;
  onOpen: (e: Entry<Core>) => void;
  onAsk: (context: string) => void;
  /** 查另一個詞或句型（近義詞、相近句型）：和搜尋框同一套流程，有載入中與失敗重試 */
  onLookup: (q: string, force: true | "grammar") => void;
  onChanged: () => void;
}

/** 詳細內容的串流：在背景進行，離開詞條不取消，回來時接著顯示（使用者 2026-12-15 規格 E）。 */
function useDetail(entry: Entry<Core>) {
  const key = `detail:${entry.id}`;
  const [fixedText, setFixedText] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const start = () => {
    if (isDetailComplete(entry)) {
      // 舊條目的中文欄位若被寫成日文，打開時修正一次並存回
      if (hasJapaneseFields(entry.detail!)) {
        const c = new AbortController();
        ctl.current = c;
        fixJapaneseFields(entry.detail!, c.signal)
          .then((t) => {
            if (t !== entry.detail && ctl.current === c) {
              setFixedText(t);
              api.saveDetail(entry.id, t);
            }
          })
          .catch(() => {});
      }
      return { text: entry.detail! };
    }
    // 只有核心、詳細未完成的條目：接著補
    runJob(key, entry.title, entry.id, (onText, partial, signal) => {
      const job = streamDetail(entry, onText, partial, signal);
      // 中斷時例句可能已經寫好，所以成功或失敗都補
      return entry.kind === "grammar" ? job.finally(() => fillGrammarExample(entry).catch(() => {})) : job;
    }, usableDetail(entry.detail));
    return null;
  };
  const j = useJob(key, start);
  useEffect(() => {
    setFixedText(null);
    return () => ctl.current?.abort();
  }, [entry.id]);
  return { ...j, text: fixedText ?? j.text, retry: () => retryJob(key) };
}

/** 生成中斷時還沒產生的段落（例如「還有 3 段沒產生：例句、近義詞、學習小提醒」）。 */
function missingSections(entry: Entry<Core>, sections: Map<string, unknown>): string | undefined {
  const miss = sectionsOf(entry.kind, entry.core).filter((t) => !sections.has(t));
  return miss.length ? `還有 ${miss.length} 段沒產生（${miss.map((t) => LABELS[t] ?? t).join("、")}）` : undefined;
}

function Detail({ entry, onOpen, onLookup, onAsk }: { entry: Entry<Core>; onOpen: (e: Entry<Core>) => void; onLookup: ResultActions["onLookup"]; onAsk?: (prefill?: string) => void }) {
  const d = useDetail(entry);
  const { sections, current } = parseDetail(d.text);
  const props = {
    sections,
    current,
    streaming: d.streaming,
    order: sectionsOf(entry.kind, entry.core),
    terms: knownTerms(entry.core, sections),
    avoid: entry.core.tags?.length ? entry.core.special_note : null,
    onLookup: (w: string) => onLookup(w, true),
    onGrammar: (pattern: string) => onLookup(pattern, "grammar"),
    onOpen,
    onAsk,
    source: entry,
    failure: d.error && !d.streaming ? <GenFailure error={d.error} retry={d.retry} missing={missingSections(entry, sections)} /> : undefined,
  };
  return (
    <>
      {entry.kind === "sentence" ? <SentenceDetail {...props} /> : <WordDetail {...props} />}
    </>
  );
}

/** 人名・地名：其他可能的讀法（可朗讀）。 */
function NameReadings({ core }: { core: WordCore }) {
  const list = (core.name_readings ?? []).filter((r) => r && typeof r.reading === "string" && r.reading.trim() && r.reading.replace(/\s/g, "") !== core.reading.replace(/\s/g, ""));
  if (!list.length) return null;
  return (
    <div className="name-readings">
      <span className="muted small">其他讀法</span>
      {list.map((r) => (
        <button key={r.reading} className="name-reading" title="朗讀" onClick={() => speak(r.reading, null)}>
          <span className="jp">{r.reading}</span>
          {r.note && <span className="muted small">{zh(r.note)}</span>}
        </button>
      ))}
    </div>
  );
}

/** 外來語：語源（例如「英語 computer」）。 */
function LoanOrigin({ core }: { core: WordCore }) {
  const o = core.loan_origin;
  if (!o || typeof o.word !== "string" || !o.word.trim()) return null;
  return (
    <div className="name-readings loan-origin">
      <span className="muted small">語源</span>
      <span>{o.lang ? `${zh(o.lang)} ` : ""}<span className="loan-word" lang="en">{o.word}</span></span>
    </div>
  );
}

function Tags({ core }: { core: Core }) {
  const showDir = core.kind === "sentence" || !!core.direction && !core.direction.startsWith("日");
  return (
    <div className="tag-row">
      {core.kind !== "sentence" && core.jlpt && (
        <span className="tag jlpt"><Icon name="cap" size={15} /> JLPT {core.jlpt}</span>
      )}
      {core.kind === "grammar" && <span className="tag special">文法句型</span>}
      {showDir && core.direction && <span className="tag dir">{core.direction}</span>}
      {core.tags?.map((t) => (
        <span key={t} className="tag special">{t}</span>
      ))}
    </div>
  );
}

function FavBtn({ entry, onChanged }: { entry: Entry<Core>; onChanged: () => void }) {
  const [fav, setFav] = useState(entry.favorite);
  useEffect(() => setFav(entry.favorite), [entry]);
  // 詞條開著時，在生字本或紀錄頁改了收藏也要跟著變
  useEffect(() => onFavoritesChanged(() => void api.get(entry.id).then((e) => e && setFav(e.favorite)).catch(() => {})), [entry.id]);
  return (
    <button
      className={`round-btn big${fav ? " fav" : ""}`}
      title={fav ? "取消收藏" : "收藏到生字本"}
      onClick={async () => {
        setFav(await api.toggleFavorite(entry.id, !fav));
        onChanged();
      }}
    >
      <Icon name="heart" size={20} filled={fav} />
    </button>
  );
}

function SpecialNote({ core }: { core: Core }) {
  if (!core.special_note || !core.tags?.length) return null;
  return (
    <div className="special-note">
      <div className="special-note-title">{core.tags.join("・")}說明</div>
      <p><Prose text={core.special_note} terms={knownTerms(core)} /></p>
    </div>
  );
}

export function WordCard({ entry, ...a }: { entry: Entry<Core> } & ResultActions) {
  const c = entry.core as WordCore;
  useReadingsVersion();
  useEffect(() => {
    preload(c.reading, c.accent);
  }, [c.reading, c.accent]);
  return (
    <article className="card">
      <div className="word-head">
        <div className="word-main">
          <Tags core={c} />
          <h1 className="headword jp" style={{ fontSize: fitSize(c.headword, 52, 22, 3, 14) }}>
            <Ruby parts={headwordRuby(c)} />
          </h1>
          <Pitch reading={c.reading} accent={c.accent} pos={c.pos} surface={c.headword} source={c.accent_src} />
          <NameReadings core={c} />
          <LoanOrigin core={c} />
        </div>
        <div className="side-actions over">
          <FavBtn entry={entry} onChanged={a.onChanged} />
          <button className="round-btn big" title="朗讀" onClick={() => speak(c.reading, c.accent)}>
            <Icon name="volume" size={20} />
          </button>
          <button className="round-btn big" title="複製" onClick={() => navigator.clipboard.writeText(c.headword)}>
            <Icon name="copy" size={19} />
          </button>
          <ShareButton entry={entry} />
        </div>
      </div>
      <div className="meaning" style={{ fontSize: fitSize(c.meaning, 26, 18, 8, 30) }}>
        {zh(c.meaning)}
        <TitleSource core={c} />
      </div>
      {c.input_correction && (
        <section className="correction-box">
          <div className="d-label"><Icon name="info" size={15} /> 輸入可能有誤，已改查正確的詞</div>
          <p><Prose text={c.input_correction} terms={knownTerms(c)} /></p>
        </section>
      )}
      <SpecialNote core={c} />
      <Detail entry={entry} onOpen={a.onOpen} onLookup={a.onLookup} onAsk={(t) => a.onAsk(t ?? "")} />
    </article>
  );
}

/** 作品名稱的中文名稱從哪來：官方譯名／中文圈通稱／直譯／未經查證。 */
function TitleSource({ core }: { core: WordCore }) {
  if (!core.tags?.includes("作品名稱")) return null;
  const src = core.title_source;
  const [label, tip] =
    src === "literal"
      ? ["直譯", "查無中文譯名，這是依字面翻譯"]
      : core.searched === false || !src
        ? ["未經查證", "這次沒有上網查證，中文名稱可能不是正式譯名"]
        : src === "official"
          ? ["官方譯名", "搜尋結果中的正式中文版名稱"]
          : ["中文圈通稱", "沒有正式中文版，這是中文圈常用的名稱"];
  return (
    <span className={`title-src ${src === "official" && core.searched !== false ? "ok" : ""}`} title={tip}>
      {label}
    </span>
  );
}

export function SentenceCard({ entry, ...a }: { entry: Entry<Core> } & ResultActions) {
  const c = entry.core as SentenceCore;
  const zhToJa = c.direction?.startsWith("中");
  // 分詞漏字時朗讀改用整句讀音，才不會少念
  const kana = speechKana(c.reading, tokensCover(c.japanese, c.tokens) ? c.tokens : null);
  useEffect(() => {
    preload(kana);
  }, [kana]);
  const jaBlock = (
    <>
      <TokenLine
        tokens={c.tokens?.length ? alignTokens(c.japanese, c.tokens) : [{ text: c.japanese, lemma: null, reading: c.reading }]}
        className="ja-line jp"
        style={{ fontSize: fitSize(c.japanese, 32, 19, 8, 40) }}
        onOpen={a.onOpen}
      />
      <div className="romaji">{c.romaji || romaji(c.reading)}</div>
      <div className="hint">點單字看解釋</div>
    </>
  );
  return (
    <article className="card">
      <div className="word-head">
        <Tags core={c} />
        <div className="side-actions">
          <FavBtn entry={entry} onChanged={a.onChanged} />
          <ShareButton entry={entry} />
        </div>
      </div>
      <section className="s-block">
        <div className="d-label">原文</div>
        {zhToJa ? <div className="zh-source" style={{ fontSize: fitSize(c.chinese, 26, 18, 8, 40) }}>{c.chinese}</div> : jaBlock}
      </section>
      {!zhToJa && c.correction?.corrected && (
        <section className="correction-box">
          <div className="d-label"><Icon name="info" size={15} /> 原文可能有誤，建議改成</div>
          <div className="jp correction-ja"><Ja text={c.correction.corrected} reading={c.correction.reading?.replace(/\s+/g, "")} /></div>
          {c.correction.note && (
            <p><Prose text={c.correction.note} terms={[...(c.correction.terms ?? []), ...knownTerms(c)]} /></p>
          )}
          {c.correction.reading && (
            <button className="btn small" onClick={() => speak(c.correction!.reading!)}><Icon name="volume" size={15} /> 播放改正句</button>
          )}
        </section>
      )}
      <section className="s-block">
        <div className="d-label">譯文</div>
        {zhToJa ? jaBlock : <div className="translation" style={{ fontSize: fitSize(c.chinese, 28, 19, 8, 40) }}>{zh(c.chinese)}</div>}
      </section>
      <div className="btn-row">
        <button className="btn" onClick={() => speak(kana)}><Icon name="volume" size={16} /> 播放日文</button>
        <button className="btn" onClick={() => navigator.clipboard.writeText(zhToJa ? c.japanese : zh(c.chinese))}>
          <Icon name="copy" size={16} /> 複製譯文
        </button>
      </div>
      <SpecialNote core={c} />
      {c.alternative && (
        <section className="alt-box">
          <div className="d-label">另一種說法</div>
          <div>{zhToJa ? clean(c.alternative) : zh(c.alternative)}</div>
        </section>
      )}
      <Detail entry={entry} onOpen={a.onOpen} onLookup={a.onLookup} onAsk={(t) => a.onAsk(t ?? "")} />
    </article>
  );
}

/** 收藏或取消收藏句型條目到「文法」頁（句型卡與列表的愛心共用）；saved 是已收藏的那筆，保留出處句子。 */
export async function toggleGrammarEntry(entry: Entry<Core>, saved?: Grammar | null, to?: boolean) {
  const c = entry.core as GrammarCore;
  // 畫面上的 entry 是開卡時的內容，剛生成的例句只在資料庫裡
  const fresh = await api.get(entry.id).catch(() => null);
  const ex = firstExample(entry, fresh?.detail ?? entry.detail);
  return api.grammarToggle({
    pattern: c.pattern,
    explain: clean(c.meaning),
    terms: knownTerms(c),
    example_ja: saved?.example_ja ?? ex.example_ja,
    example_reading: saved?.example_reading ?? ex.example_reading,
    example_zh: saved?.example_zh ?? ex.example_zh,
    example_tokens: saved?.example_tokens ?? ex.example_tokens,
    jlpt: c.jlpt ?? "",
    entry_id: saved?.entry_id ?? null,
  }, to);
}

/** 詳細內容的第一個例句；例句那段還沒寫完時是空的。 */
function firstExample(entry: Entry<Core>, detail: string | null) {
  const done = completedSections(detail ?? "", entry.kind, entry.core).includes("examples");
  const ex = done ? parseDetail(detail ?? "").sections.get("examples")?.items?.[0] : null;
  return {
    example_ja: clean(ex?.ja ?? ""),
    example_reading: String(ex?.reading ?? ""),
    example_zh: clean(ex?.zh ?? ""),
    example_tokens: Array.isArray(ex?.tokens) ? ex.tokens : [],
  };
}

/** 例句還沒生成就收藏的句型：例句寫好後補進文法頁（已經有例句的不動）。 */
async function fillGrammarExample(entry: Entry<Core>) {
  const ex = firstExample(entry, (await api.get(entry.id))?.detail ?? null);
  if (ex.example_ja) await api.grammarFillExample((entry.core as GrammarCore).pattern, ex);
}

/** 句型卡：版面和單字卡一樣（標籤、句型本體、讀音與接續、核心意思、詳細內容）。 */
export function GrammarCard({ entry, ...a }: { entry: Entry<Core> } & ResultActions) {
  const c = entry.core as GrammarCore;
  const kana = c.reading.replace(/\s+/g, "");
  // 這個句型是否收藏在「文法」頁；收藏時的出處句子也一起顯示
  const [saved, setSaved] = useState<Grammar | null | undefined>(undefined);
  // 出處句子可能已經從紀錄清除：例句照樣顯示，只是不能「打開句子」
  const [hasSource, setHasSource] = useState(false);
  const load = () =>
    api.grammarList()
      .then(async (l) => {
        const g = l.find((g) => patternKey(g.pattern) === patternKey(c.pattern)) ?? null;
        setHasSource(!!g?.entry_id && !!(await api.get(g.entry_id).catch(() => null)));
        setSaved(g);
        // 以前漏存例句的收藏，打開時補上（補好會送 favorites-changed 重新載入）
        if (g && !g.example_ja) fillGrammarExample(entry).catch(() => {});
      })
      .catch(() => setSaved(null));
  useEffect(() => {
    load();
    preload(speechKana(patternReading(c.pattern, c.reading)));
    return onFavoritesChanged(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);
  const toggle = async () => {
    await toggleGrammarEntry(entry, saved, !saved);
    await load();
    a.onChanged();
  };
  const fromSentence = saved?.entry_id && saved.entry_id !== entry.id ? saved : null;
  return (
    <article className="card">
      <div className="word-head">
        <div className="word-main">
          <Tags core={c} />
          <h1 className="headword jp" style={{ fontSize: fitSize(c.pattern, 48, 22, 6, 16) }}>
            <Ja text={c.pattern} reading={kana} />
          </h1>
          {kana && <div className="g-reading jp">{kana}</div>}
          {c.connection && (
            <div className="g-conn"><b>接續</b><span><Prose text={c.connection} terms={knownTerms(c)} /></span></div>
          )}
        </div>
        <div className="side-actions over">
          <button
            className={`round-btn big${saved ? " fav" : ""}`}
            title={saved ? "取消收藏這個句型" : "收藏到文法"}
            disabled={saved === undefined}
            onClick={toggle}
          >
            <Icon name="heart" size={20} filled={!!saved} />
          </button>
          <button className="round-btn big" title="朗讀" onClick={() => speak(speechKana(patternReading(c.pattern, c.reading)))}>
            <Icon name="volume" size={20} />
          </button>
          <button className="round-btn big" title="複製" onClick={() => navigator.clipboard.writeText(c.pattern)}>
            <Icon name="copy" size={19} />
          </button>
          <ShareButton entry={entry} />
        </div>
      </div>
      <div className="meaning" style={{ fontSize: fitSize(c.meaning, 26, 18, 8, 30) }}>{zh(c.meaning)}</div>
      {c.input_correction && (
        <section className="correction-box">
          <div className="d-label"><Icon name="info" size={15} /> 輸入可能有誤，已改查正確的句型</div>
          <p><Prose text={c.input_correction} terms={knownTerms(c)} /></p>
        </section>
      )}
      <SpecialNote core={c} />
      <Detail entry={entry} onOpen={a.onOpen} onLookup={a.onLookup} onAsk={(t) => a.onAsk(t ?? "")} />
      {fromSentence?.example_ja && (
        <section className="source-box">
          <div className="gc-ex-head">
            <span className="d-label">收藏時的句子</span>
            {fromSentence.example_reading && (
              <SpeakBtn kana={fromSentence.example_reading} tokens={fromSentence.example_tokens} title="朗讀" />
            )}
            <span className="spacer" />
            {hasSource && (
              <button
                className="btn small"
                onClick={() => api.get(fromSentence.entry_id!).then((e) => e && a.onOpen(e as Entry<Core>))}
              >
                打開句子
              </button>
            )}
          </div>
          {fromSentence.example_tokens?.length ? (
            <TokenLine tokens={fromSentence.example_tokens} onOpen={a.onOpen} className="jp gc-ja" />
          ) : (
            <div className="jp gc-ja"><Ja text={fromSentence.example_ja} reading={fromSentence.example_reading} /></div>
          )}
          {fromSentence.example_zh && <div className="muted">{zh(fromSentence.example_zh)}</div>}
        </section>
      )}
    </article>
  );
}

export function ResultView({ entry, ...a }: { entry: Entry<Core> } & Omit<ResultActions, "onAsk">) {
  const os = useOs();
  const [chatOpen, setChatOpen] = useState(false);
  // 「問ZAKO先生」入口帶的詢問範例：打開浮動視窗並填進輸入框（不自動送出）
  const [prefill, setPrefill] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => setChatOpen(false), [entry.id]);
  const actions = {
    ...a,
    onAsk: (t: string) => {
      setChatOpen(true);
      if (t) setPrefill({ text: t, n: Date.now() });
    },
  };
  return (
    <div className="result">
      <button className="back-btn" onClick={a.onBack}><Icon name="home" size={16} /> 返回首頁</button>
      {(entry.kind as string) === "lyrics" ? (
        <LyricsCard entry={entry} {...actions} />
      ) : entry.kind === "word" ? (
        <WordCard entry={entry} {...actions} />
      ) : entry.kind === "grammar" ? (
        <GrammarCard entry={entry} {...actions} />
      ) : (
        <SentenceCard entry={entry} {...actions} />
      )}
      <ZakoFab entry={entry} open={chatOpen} setOpen={setChatOpen} prefill={prefill} />
      <p className="voice-credit">
        {isLinux(os)
          ? `發音：VOICEVOX:ずんだもん（未啟動 VOICEVOX 時改用${systemTtsName(os)}，建議啟動 VOICEVOX）`
          : "發音：VOICEVOX:ずんだもん（未啟動 VOICEVOX 時改用 Windows 內建語音）"}
      </p>
    </div>
  );
}
