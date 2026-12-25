import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, Entry } from "../lib/api";
import { Core, SentenceToken } from "../lib/lookup";
import {
  alignLine,
  canonIndex,
  highlightRange,
  isInterjectionWord,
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
  fixRomajiEntry,
  UserYomi,
  isKanaReading,
  lineKey,
  editedYomi,
  newAligns,
  alignFits,
  mergeUserYomi,
  saveUserYomi,
} from "../lib/lyrics";
import { retryJob, runJob, useJob } from "../lib/jobs";
import { claimPlayback, releasePlayback } from "../lib/tts";
import { fitSize } from "../lib/kana";
import { furigana, Term } from "../lib/furigana";
import { lineRomaji } from "../lib/lineRomaji";
export { lineRomaji };
import { lyricsVersion, NOTE_LABELS, NOTE_TYPES, NoteState, NoteType, refreshNotes, retryNote, sameVersion, startNotes, useLyricsNotes } from "../lib/lyricsNotes";
import { clean, jlptOf, Prose, Paragraphs, SpeakBtn, zh, Ja, wordOf, GenFailure, GenRetrying, Missing } from "./Detail";
import { Ruby } from "./Ruby";
import { TokenLine } from "./TokenLine";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icons";
import type { ResultActions } from "./ResultView";
import { LyricsPlayer, NO_FOLLOW, PlayerHandle } from "./LyricsPlayer";

/**
 * 逐行翻譯＋整理的串流狀態（和單字卡的詳細內容一樣：中斷時保留已翻好的行，重試接著補）。
 * 生成在背景進行：離開歌詞卡不會取消，回來時接著顯示（使用者 2026-12-15 規格 E）。
 */
function useLyricsDetail(entry: Entry) {
  const key = `lyrics:${entry.id}`;
  const start = () => {
    if (isLyricsComplete(entry)) return { text: entry.detail! };
    // 翻譯完成就算完成：不另外跳「背景生成完成」（quiet），整理（寓意、重點…）接著在背景跑，好了由整理自己通知
    runJob(
      key,
      (entry.core as LyricsCore).title,
      entry.id,
      (onText, partial, signal) =>
        streamLyrics(entry, onText, partial, signal).then((t) => {
          startNotes(entry.id).catch(() => {});
          return t;
        }),
      entry.detail ?? "",
      false,
      true,
    );
    return null;
  };
  const j = useJob(key, start);
  return { ...j, retry: () => retryJob(key) };
}

type YomiSrc = "ai" | "user";
type YomiMap = Map<string, { r: string; src: YomiSrc }>;
const kanaOnly = (r: string) => r.replace(/\s+/g, "");
/** 平假名化（比對「改過的讀音」和本機讀音是不是一樣用） */
const hira = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * 這一行要套用的特殊讀音（使用者 2026-12-20 要求標出歌唱讀音，例如 私→あたし）：
 * AI 翻譯時回報的 yomi 先套，使用者改的蓋過去（整首歌的先套，只改這一行的最後套）。
 */
function yomiMap(raw: string, line: LyricsLine | undefined, user: UserYomi[] | undefined): YomiMap {
  const m: YomiMap = new Map();
  for (const y of line?.yomi ?? []) {
    const r = kanaOnly(y.r);
    // AI 給的寫法要真的在這行裡、念法只能是假名，否則不用
    if (y.t && raw.includes(y.t) && isKanaReading(r)) m.set(y.t, { r, src: "ai" });
  }
  const key = lineKey(raw);
  for (const u of user ?? []) if (!u.ln) m.set(u.t, { r: u.r, src: "user" });
  for (const u of user ?? []) if (u.ln && u.ln === key) m.set(u.t, { r: u.r, src: "user" });
  return m;
}

/**
 * 本機詞的讀音，套用特殊念法（t 是原文寫法）：整個詞對上就整個換；
 * 合併過的詞（視えない＝視＋え＋ない）逐個形態素對，對上的換掉、其他照本機讀音。
 * src：讀音和本機（辭典）不同時標出是 AI 還是使用者改的，畫面上振假名換顏色。
 */
function localReading(k: LocalTok, yomi: YomiMap): { r: string; src?: YomiSrc } {
  const mark = (r: string, src: YomiSrc) => ({ r, src: hira(r) !== hira(k.r) ? src : undefined });
  const whole = yomi.get(k.t);
  if (whole) return mark(whole.r, whole.src);
  if (!k.m?.length || !k.m.some((p) => yomi.has(p.t))) return { r: k.r };
  const parts = k.m.map((p) => yomi.get(p.t)?.r ?? p.r);
  if (!parts.every((r) => r)) return { r: k.r };
  return mark(parts.join(""), k.m.some((p) => yomi.get(p.t)?.src === "user") ? "user" : "ai");
}

/**
 * 一行的顯示用分詞：舊條目用 AI 切的詞；新條目用本機分詞（特殊念法由 AI 回報的 yomi 與使用者改的讀音校正）。
 * 振假名、PDF、羅馬拼音都用這裡的讀音，所以改過的讀音到處一致。
 */
export function rowTokens(
  raw: string,
  line: LyricsLine | undefined,
  local: LocalTok[] | undefined,
  user?: UserYomi[],
): { tokens: SentenceToken[]; zh: (string | null)[] | null; ai: boolean } | null {
  const yomi = yomiMap(raw, line, user);
  if (line?.tokens.length) {
    // AI 切的詞串起來要等於原文，對不上就不用（避免顯示出和原文不同的歌詞）
    const joined = line.tokens.map((k) => k.t).join("");
    if (joined.replace(/\s/g, "") === raw.replace(/\s/g, ""))
      return {
        tokens: line.tokens.map((k) => {
          if (isInterjectionWord(k.t)) return { text: k.t, reading: "", lemma: null, pos: "感嘆詞" };
          const r = String(k.r ?? "").replace(/\s+/g, "");
          const u = yomi.get(k.t);
          return u
            ? { text: k.t, reading: u.r, lemma: k.l ? String(k.l) : null, yomi: hira(u.r) !== hira(r) ? u.src : undefined }
            : { text: k.t, reading: r, lemma: k.l ? String(k.l) : null };
        }),
        zh: line.tokens.map((k) => k.zh ?? null),
        ai: true,
      };
  }
  if (!local?.length) return null;
  return {
    // 英文感嘆詞（Oh、Yeah、La la la）不給小卡、不標讀音（使用者 2026-12-15 規格）
    tokens: local.map((k) => {
      if (isInterjectionWord(k.t)) return { text: k.t, reading: "", lemma: null, pos: "感嘆詞" };
      const { r, src } = localReading(k, yomi);
      return { text: k.t, reading: r, lemma: k.l, pos: k.p, form: k.f, ...(src ? { yomi: src } : {}) };
    }),
    zh: null,
    ai: false,
  };
}

/** 翻譯進度（使用者 2026-12-15 要求即時進度提示）：已翻行數、預估剩餘與經過秒數（從這次生成開始算，離開再回來不歸零）。整理不算在這裡。 */
function LyricsProgressBar({ core, text, t0, failed }: { core: LyricsCore; text: string; t0: number; failed?: boolean }) {
  const p = lyricsProgress(core, text);
  const [, tick] = useState(0);
  useEffect(() => {
    if (failed) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [failed]);
  // 中斷時停在實際翻好的行數（出錯沒翻的行不算），條改成警示色
  if (failed)
    return (
      <div className="ly-progress failed" role="status">
        <div className="ly-progress-text">
          <span>翻譯中斷：已翻 {p.done} / {p.total} 行，還有 {p.total - p.done} 行沒翻</span>
        </div>
        <div className="ly-progress-bar"><span style={{ width: `${p.total ? Math.round((p.done / p.total) * 100) : 0}%` }} /></div>
      </div>
    );
  const sec = Math.max(0, Math.floor((Date.now() - t0) / 1000));
  const pct = Math.round(p.total ? (p.done / p.total) * 100 : 100);
  // 預估剩餘：照目前的翻譯速度推算（至少翻好 3 行、超過 5 秒才估）
  const left = p.done >= 3 && p.done < p.total && sec >= 5 ? Math.ceil((sec / p.done) * (p.total - p.done)) : null;
  return (
    <div className="ly-progress" role="status" aria-live="polite">
      <div className="ly-progress-text">
        <span>
          步驟 3/3：{p.done < p.total ? `已翻 ${p.done} / ${p.total} 行` : `已翻完 ${p.total} 行`}
          {p.done < p.total && left != null ? `・預估還要約 ${left} 秒` : ""}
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

/** 第 i 個詞照 AI 標的歌唱讀音念什麼（和辭典讀音相同或沒標就 null；合併過的詞只標其中一部分也算） */
function yomiFromAi(raw: string, line: LyricsLine | undefined, local: LocalTok[] | undefined, i: number): string | null {
  const k = rowTokens(raw, line, local)?.tokens[i];
  return k?.yomi === "ai" ? k.reading : null;
}

/**
 * 改讀音（使用者 2026-12-20 要求）：點振假名或小卡的「改讀音」打開，改完存在這首歌裡。
 * 預設整首歌的同一個詞都改（私→あたし 通常整首一致），也可以只改這一行。
 */
function YomiEditor({
  raw,
  token,
  base,
  aiReading,
  user,
  onSave,
  onClose,
}: {
  raw: string;
  token: SentenceToken;
  base: string;
  aiReading: string | null;
  user: UserYomi[];
  onSave: (list: UserYomi[]) => Promise<void>;
  onClose: () => void;
}) {
  const t = token.text;
  const ln = lineKey(raw);
  const mine = user.find((u) => u.t === t && u.ln === ln) ?? user.find((u) => u.t === t && !u.ln);
  const [val, setVal] = useState(token.reading);
  const [all, setAll] = useState(mine ? !mine.ln : true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const run = async (list: UserYomi[]) => {
    setBusy(true);
    try {
      await onSave(list);
      onClose();
    } catch (e: any) {
      setErr(`沒有存起來：${String(e?.message ?? e)}`);
      setBusy(false);
    }
  };
  const origin = aiReading ?? base;
  /**
   * 拿掉改過的讀音：整首歌的與這一行的都拿掉（勾「整首歌」時）；只改這一行時只拿掉這一行的。
   * 整首歌另外改過時，這一行要明確記成原本的讀音，不然還是會套用整首歌的。
   */
  const resetList = (): UserYomi[] => {
    if (all) return [{ type: "uyomi", t, r: "", ln }, { type: "uyomi", t, r: "" }];
    const whole = user.some((u) => u.t === t && !u.ln);
    return [{ type: "uyomi", t, r: whole && isKanaReading(origin) ? origin : "", ln }];
  };
  const save = () => {
    const r = val.replace(/[\s　]+/g, "");
    if (!r) return setErr("請輸入讀音。");
    if (!isKanaReading(r)) return setErr("讀音只能用平假名或片假名（例如 あたし）。");
    // 和沒改過時的讀音（AI 標的，沒有就是辭典的）一樣：等於還原
    if (hira(r) === hira(origin)) return run(resetList());
    // 整首歌：存整首的，並拿掉這一行另外改的（不然這一行還是舊的）
    run(all ? [{ type: "uyomi", t, r: "", ln }, { type: "uyomi", t, r }] : [{ type: "uyomi", t, r, ln }]);
  };
  return (
    <div className="ly-yomi-edit" role="dialog" aria-label={`修改「${t}」的讀音`} onClick={(e) => e.stopPropagation()}>
      <div className="ly-yomi-row">
        <span className="jp ly-yomi-word">{t}</span>
        <span className="muted small">的讀音</span>
        <input
          ref={input}
          className="ly-yomi-input jp"
          value={val}
          disabled={busy}
          aria-label="讀音（平假名或片假名）"
          onChange={(e) => {
            setVal(e.target.value);
            setErr(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") save();
            if (e.key === "Escape") onClose();
          }}
        />
        <button className="btn small primary" disabled={busy} onClick={save}>儲存</button>
        {mine && <button className="btn small" disabled={busy} onClick={() => run(resetList())} title="拿掉你改的讀音，回到 AI 標的或辭典的讀音">還原</button>}
        <button className="btn small" disabled={busy} onClick={onClose}>取消</button>
      </div>
      <div className="ly-yomi-row small">
        <button type="button" role="checkbox" aria-checked={all} className={`ly-yomi-all${all ? " on" : ""}`} disabled={busy} onClick={() => setAll(!all)}>
          <span className="pick-box" aria-hidden>{all && <Icon name="check" size={11} />}</span> 整首歌的「{t}」都這樣念
        </button>
        <span className="muted">
          辭典讀音 <span className="jp">{base || "（無）"}</span>
          {aiReading && <>・AI 標的 <span className="jp yomi-ai-text">{aiReading}</span></>}
        </span>
      </div>
      {err && <div className="ja-fail small" role="alert"><Icon name="alert" size={13} /> {err}</div>}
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
  failed,
  onOpen,
  onAlign,
  user,
  onSaveYomi,
  index,
  cue,
}: {
  raw: string;
  line?: LyricsLine;
  local?: LocalTok[];
  index: number;
  /** 有影片而且這行有時間：正在唱、正在重複、單句播放與重複 */
  cue?: { now: boolean; loop: boolean; onPlay: () => void; onLoop: () => void };
  /** 使用者改的讀音（整首歌） */
  user?: UserYomi[];
  onSaveYomi?: (list: UserYomi[]) => Promise<void>;
  align?: LyricsAlign;
  pending: boolean;
  /** 翻譯中斷、這行還沒有譯文 */
  failed?: boolean;
  onOpen: (e: Entry<Core>) => void;
  onAlign?: (tokens: SentenceToken[]) => Promise<void>;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const row = useMemo(() => rowTokens(raw, line, local, user), [raw, line, local, user]);
  const [edit, setEdit] = useState<number | null>(null);
  // 這個詞沒套特殊讀音時的讀音（本機辭典；舊條目是 AI 切詞時給的）
  const baseReading = (i: number) => {
    const k = row?.ai ? line?.tokens[i] : local?.[i];
    return String(k?.r ?? "").replace(/\s+/g, "");
  };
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
    <div className={`ly-row${cue ? " cue" : ""}${cue?.now ? " now" : ""}${cue?.loop ? " loop" : ""}`} data-line={index} aria-current={cue?.now || undefined}>
      {cue && (
        <div className="ly-cue">
          <button className="icon-btn" title="從這句開始播放" aria-label="從這句開始播放" onClick={cue.onPlay}><Icon name="play" size={15} filled /></button>
          <button className={`icon-btn${cue.loop ? " on" : ""}`} title={cue.loop ? "取消重複" : "重複這句"} aria-label="重複這句" aria-pressed={cue.loop} onClick={cue.onLoop}><Icon name="repeat" size={15} /></button>
        </div>
      )}
      {row ? (
        <TokenLine
          tokens={row.tokens}
          onOpen={onOpen}
          className="ly-ja jp"
          hover={shown}
          onHover={setHover}
          onEditReading={onSaveYomi ? (i) => /[\p{Script=Han}々]/u.test(row.tokens[i]?.text ?? "") && setEdit(i) : undefined}
        />
      ) : (
        <div className="ly-ja jp"><Ja text={raw} /></div>
      )}
      {row && edit != null && row.tokens[edit] && onSaveYomi && (
        <YomiEditor
          key={edit}
          raw={raw}
          token={row.tokens[edit]}
          base={baseReading(edit)}
          aiReading={yomiFromAi(raw, line, local, edit)}
          user={user ?? []}
          onSave={onSaveYomi}
          onClose={() => setEdit(null)}
        />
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
      ) : failed ? (
        <Missing text="這行還沒翻譯（翻譯中斷）" />
      ) : pending ? (
        <div className="skeleton ly-skel" />
      ) : (
        <div className="ly-zh muted small">（沒有翻譯）</div>
      )}
      {err && <div className="ja-fail small" role="alert"><Icon name="alert" size={13} /> 逐詞對照沒有產生出來：{err}（再按一次「對照」重試）</div>}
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
  // 試聽和朗讀不同時出聲：開始試聽就停掉朗讀，之後有朗讀開始就暫停試聽
  const player = useRef<HTMLAudioElement>(null);
  const [interrupted] = useState(() => () => player.current?.pause());
  useEffect(() => () => releasePlayback(interrupted), [interrupted]);
  const [on, setOn] = useState(false);
  const [heard, setHeard] = useState(false);
  const bar = useRef<HTMLSpanElement>(null);
  const q = encodeURIComponent(`${core.title} ${core.artist}`.trim());
  return (
    <section className="ly-listen">
      {p && (
        <>
          {p.artwork && <img className="ly-art" src={p.artwork} alt="" width={52} height={52} />}
          <button
            className="ly-sample"
            title={on ? "暫停試聽" : "播放 30 秒試聽"}
            aria-label={on ? "暫停試聽" : "播放 30 秒試聽"}
            onClick={() => (on ? player.current?.pause() : player.current?.play().catch(() => setErr("試聽播不出來，請稍後再試。")))}
          >
            <Icon name={on ? "pause" : "play"} size={16} filled />
          </button>
          <audio
            ref={player}
            preload="none"
            src={p.preview_url}
            onPlay={() => {
              setErr(null);
              setOn(true);
              setHeard(true);
              claimPlayback(interrupted);
            }}
            onPause={() => {
              setOn(false);
              releasePlayback(interrupted);
            }}
            onTimeUpdate={(e) => bar.current?.style.setProperty("width", `${(e.currentTarget.currentTime / (e.currentTarget.duration || 30)) * 100}%`)}
          />
        </>
      )}
      <div className="ly-listen-main">
        <div className="ly-listen-title">{p ? "試聽 30 秒" : "聽這首歌"}</div>
        <div className="muted small">
          {p === undefined ? "正在找試聽…" : err ? (p ? err : `暫時無法取得試聽：${err}`) : p ? "由 iTunes 提供（provided courtesy of iTunes）" : "iTunes 上找不到這首歌的試聽"}
        </div>
        {heard && <div className="ly-sample-bar" aria-hidden><span ref={bar} /></div>}
      </div>
      <div className="ly-listen-links">
        {p?.store_url && <button onClick={() => openUrl(p.store_url)}>Apple Music <Icon name="external" size={13} /></button>}
        <button title="在 Spotify 搜尋" onClick={() => openUrl(`https://open.spotify.com/search/${q}`)}>Spotify <Icon name="external" size={13} /></button>
      </div>
    </section>
  );
}

/** 文法收藏：例句存這一行歌詞。 */
function GrammarList({ items, terms, done, entry, lines, local, user, onGrammar }: { items: any[]; terms: Term[]; done: boolean; entry: Entry; lines: Map<number, LyricsLine>; local: LocalTok[][] | null; user: UserYomi[]; onGrammar: (p: string) => void }) {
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
    const row = rowTokens(c.lines[i], ln, local?.[i], user);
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

/** 歌詞整理各段的內容：整理工作的最新結果優先，沒有再用存在詳細內容裡的 */
type Sections = Map<string, any>;
const itemsOf = (s: Sections, t: string): any[] => (Array.isArray(s.get(t)?.items) ? s.get(t)!.items : []);

/** 匯出 PDF 的選項（使用者 2026-12-15 規格）：記在 localStorage，下次沿用。 */
export interface PdfOpts {
  theme: "light" | "dark";
  furigana: boolean;
  romaji: boolean;
  zh: boolean;
  summary: boolean;
  points: boolean;
  vocab: boolean;
  grammar: boolean;
}
const PDF_DEFAULT: PdfOpts = { theme: "light", furigana: true, romaji: false, zh: true, summary: true, points: true, vocab: true, grammar: true };
const PDF_KEY = "lyricsPdfOpts";
function loadPdfOpts(): PdfOpts {
  try {
    const o = JSON.parse(localStorage.getItem(PDF_KEY) ?? "{}");
    return { ...PDF_DEFAULT, ...o, theme: o?.theme === "dark" ? "dark" : "light" };
  } catch {
    return { ...PDF_DEFAULT };
  }
}

/**
 * 匯出 PDF 用的版面（使用者 2026-12-15 要求）：平常不顯示，列印時只印這一塊。
 * 每組「日文＋中文」是一個不可拆開的區塊（break-inside: avoid），避免日文和翻譯被切到不同頁。
 * 選項：深淺色、振假名與羅馬拼音（只影響歌詞行）、中文翻譯、各段整理；沒勾的段落整段不印。
 */
type PrintData = { core: LyricsCore; lines: Map<number, LyricsLine>; local: LocalTok[][] | null; sections: Sections; terms: Term[]; user: UserYomi[] };

function LyricsPrint({ core: c, lines, local, sections, terms, user, opts, preview, measure }: PrintData & { opts: PdfOpts; preview?: boolean; measure?: boolean }) {
  const titleRuby = c.title_reading ? furigana(c.title, c.title_reading.replace(/\s+/g, "")) : null;
  // 依空行分段；每段內每一行是一組
  const stanzas: number[][] = [[]];
  c.lines.forEach((l, i) => {
    if (l) stanzas[stanzas.length - 1].push(i);
    else if (stanzas[stanzas.length - 1].length) stanzas.push([]);
  });
  const vocab = opts.vocab ? itemsOf(sections, "vocab") : [];
  const gItems = opts.grammar ? itemsOf(sections, "grammar") : [];
  const points = opts.points ? itemsOf(sections, "points") : [];
  const summary = opts.summary ? String(sections.get("summary")?.text ?? "") : "";
  return (
    <div className={`lyrics-print ${opts.theme}${preview ? " preview" : ""}${measure ? " preview measure" : ""}`} aria-hidden>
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
              const row = rowTokens(c.lines[i], ln, local?.[i], user);
              return (
                <div key={i} className="lp-pair">
                  <div className="lp-ja jp">
                    {!opts.furigana
                      ? c.lines[i]
                      : row
                        ? row.tokens.map((k, j) =>
                            k.yomi ? (
                              <span key={j} className={`yomi-${k.yomi}`}><Ja text={k.text} reading={k.reading} forced /></span>
                            ) : (
                              <Ja key={j} text={k.text} reading={k.reading || undefined} />
                            ),
                          )
                        : <Ja text={c.lines[i]} />}
                  </div>
                  {opts.romaji && row && lineRomaji(row.tokens) && <div className="lp-romaji">{lineRomaji(row.tokens)}</div>}
                  {opts.zh && ln?.zh && <div className="lp-zh">{zh(ln.zh)}</div>}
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
      {points.length > 0 && (
        <section className="lp-sec">
          <h2>學習重點</h2>
          <ul className="lp-points">
            {points.map((it: any, i: number) => (
              <li key={i} className="lp-item"><Prose text={it.text} terms={terms} /></li>
            ))}
          </ul>
        </section>
      )}
      {vocab.length > 0 && (
        <section className="lp-sec">
          <h2>重點單字</h2>
          {vocab.map((it: any, i: number) => (
            <div key={i} className="lp-item">
              <b className="jp">{wordOf(it).latin ? wordOf(it).word : <Ja text={wordOf(it).word} reading={String(it.reading ?? "").replace(/\s+/g, "")} />}</b>
              {jlptOf(it.jlpt) && <span className="lp-jlpt">{jlptOf(it.jlpt)}</span>}　{zh(it.meaning)}
              {it.note && <div className="lp-note"><Prose text={it.note} terms={terms} /></div>}
              {it.line && <div className="lp-quote jp">{clean(it.line)}</div>}
            </div>
          ))}
        </section>
      )}
      {gItems.length > 0 && (
        <section className="lp-sec">
          <h2>重點文法</h2>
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
  const [busy, setBusy] = useState<PdfOpts | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string; path?: string } | null>(null);
  const run = async (opts: PdfOpts) => {
    if (busy) return;
    setBusy(opts);
    setStatus(null);
    const cls = ["print-lyrics", ...(opts.theme === "dark" ? ["print-dark"] : [])];
    document.documentElement.classList.add(...cls);
    try {
      // 等版面與辭典補標的振假名畫好，再算換頁位置（版面在畫面外以 A4 寬排好，見 .lyrics-print.measure）
      await new Promise((r) => setTimeout(r, 600));
      const root = document.querySelector<HTMLElement>("body > .lyrics-print");
      // 等待中離開了這首歌：版面已經收掉，再印只會得到一張空白頁
      if (!root) return;
      root.querySelectorAll<HTMLElement>("[data-pb]").forEach((el) => {
        el.style.breakBefore = "";
        el.style.marginTop = "";
        delete el.dataset.pb;
      });
      for (const b of paginate(root).breaks) {
        // 強制換頁後上方外距會保留，整頁往下擠、超出 paginate 算好的高度：換頁的區塊外距歸零。
        // 段落標題的外距在外層的 .lp-sec 上，所以換頁加在 .lp-sec
        const el = b.matches(".lp-sec h2") ? b.closest<HTMLElement>(".lp-sec") ?? b : b;
        el.style.breakBefore = "page";
        el.style.marginTop = "0";
        el.dataset.pb = "1";
      }
      const path = await invoke<string>("lyrics_pdf_save", { name: c.artist ? `${c.title} - ${c.artist}` : c.title });
      setStatus({ ok: true, text: `已存到 ${path}`, path });
    } catch (e: any) {
      setStatus({ ok: false, text: `匯出失敗：${String(e?.message ?? e)}` });
    } finally {
      document.documentElement.classList.remove(...cls);
      setBusy(null);
    }
  };
  return { busy, status, run, clear: () => setStatus(null) };
}

/** 自製勾選列（和設定 › 清除資料同樣的樣式） */
function Pick({ on, label, sub, onClick }: { on: boolean; label: string; sub?: string; onClick: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} className={"pick-item" + (on ? " on" : "")} onClick={onClick}>
      <span className="pick-box" aria-hidden>{on && <Icon name="check" size={13} />}</span>
      <span className="pick-label">{label}</span>
      {sub && <span className="pick-meta"><span className="pick-count">{sub}</span></span>}
    </button>
  );
}

/** A4 在 96 dpi 的大小（WebView2 PrintToPdf 以 CSS px＝1/96 吋輸出）與每頁上下留白 0.5in */
const PAGE_W = 793.7;
const PAGE_H = 1122.5;
const PAD_Y = 48;

/**
 * 模擬分頁：不可拆開的區塊（每組日文＋中文、每個單字／文法、寓意每段、頁尾）放不下就整塊移到下一頁，
 * 標題（h2、歌名）不和下一塊分開。回傳每頁開始的位置（版面座標），第一頁從 0 開始。
 */
function paginate(root: HTMLElement): { starts: number[]; breaks: HTMLElement[] } {
  const top0 = root.getBoundingClientRect().top;
  const scale = root.getBoundingClientRect().height / root.offsetHeight || 1;
  const pos = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { top: (r.top - top0) / scale, bottom: (r.bottom - top0) / scale };
  };
  const blocks = [...root.querySelectorAll(".lp-head, .lp-pair, .lp-sec h2, .lp-summary p, .lp-item, .lp-foot")]
    .filter((el) => !(el.classList.contains("lp-item") && el.parentElement?.closest(".lp-item")))
    .map((el) => ({ ...pos(el), el: el as HTMLElement, keep: el.matches(".lp-head, .lp-sec h2") }));
  // 每頁上下都留 0.5in 安全空間（使用者 2026-12-16 要求）。Chromium 自己換頁時區塊會壓進下方留白，
  // 所以換頁位置由這裡算好、匯出時在那些區塊加 break-before: page，預覽與實際 PDF 一致
  const cap = PAGE_H - PAD_Y * 2;
  const starts = [0];
  const breaks: HTMLElement[] = [];
  let s = PAD_Y;
  blocks.forEach((b, k) => {
    if (b.bottom - s > cap && b.top > s) {
      // 標題不和下一塊分開：前一塊是標題就連標題一起換頁；頁尾帶著前一塊，最後一頁不會只剩一行頁尾
      let j = k;
      if (b.el.matches(".lp-foot") && blocks[j - 1]?.top > s) j--;
      if (blocks[j - 1]?.keep && blocks[j - 1].top > s) j--;
      const head = blocks[j];
      const at = head.top;
      breaks.push(head.el);
      starts.push(at - PAD_Y);
      s = at;
    }
  });
  return { starts, breaks };
}

/** 第一頁的即時預覽（縮小的 A4），下方「第 1／n 頁」（使用者 2026-12-16 要求） */
function PdfPreview({ data, opts, width = 300 }: { data: PrintData; opts: PdfOpts; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<number[]>([0]);
  const scale = width / PAGE_W;
  useEffect(() => {
    const root = ref.current?.querySelector<HTMLElement>(".lyrics-print");
    if (!root) return;
    let raf = 0;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setPages(paginate(root).starts));
    };
    measure();
    // 辭典補標振假名、字型載入後高度會變
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [opts, data]);
  // 第一頁結束的位置：之後的內容在第二頁，預覽用紙張底色蓋掉
  const cut = pages.length > 1 ? pages[1] + PAD_Y : PAGE_H;
  const paper = opts.theme === "dark" ? "#17171c" : "#fff";
  return (
    <div className="pdf-preview">
      <div className="pdf-paper" style={{ width, height: PAGE_H * scale, background: paper }} aria-label="第一頁預覽">
        <div className="pdf-scale" ref={ref} style={{ transform: `scale(${scale})` }}>
          <LyricsPrint {...data} opts={opts} preview />
        </div>
        {pages.length > 1 && <div className="pdf-mask" style={{ top: cut * scale, background: paper }} />}
      </div>
      <div className="pdf-page-no">第 1 / {pages.length} 頁</div>
    </div>
  );
}

const noteStatusText = (st: NoteState | undefined, has: boolean) =>
  st?.status === "running" ? "生成中…" : st?.status === "error" ? "失敗" : has ? "" : "尚未產生";

/**
 * 匯出 PDF 的選項視窗（使用者 2026-12-15 規格）：先選內容與外觀再產生；選擇會記住。
 * 勾選的整理段落還沒好時列出狀態，讓使用者選「等待完成後輸出」或「略過未完成的段落」。
 */
function PdfDialog({ entryId, data, notes, onExport, onClose }: { entryId: number; data: PrintData; notes: Map<NoteType, NoteState>; onExport: (o: PdfOpts) => void; onClose: () => void }) {
  const sections = data.sections;
  const [o, setO] = useState<PdfOpts>(loadPdfOpts);
  const [waiting, setWaiting] = useState(false);
  const set = (k: keyof PdfOpts, v: any) =>
    setO((x) => {
      const n = { ...x, [k]: v };
      localStorage.setItem(PDF_KEY, JSON.stringify(n));
      return n;
    });
  // 勾選但還沒好的段落：沒有內容，或正在重新產生（重新整理中的舊內容不算）
  const unfinished = NOTE_TYPES.filter((t) => o[t] && (!sections.has(t) || notes.get(t)?.status === "running"));
  const running = unfinished.filter((t) => notes.get(t)?.status === "running");
  // 選了「等待」：勾選的段落都不在生成中時自動輸出（失敗的段落就略過）
  useEffect(() => {
    if (waiting && !running.length) {
      setWaiting(false);
      // 等完還是失敗的段落就不印
      onExport({ ...o, ...Object.fromEntries(NOTE_TYPES.filter((t) => o[t] && !sections.has(t)).map((t) => [t, false])) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, running.length]);
  return createPortal(
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="pdf-title" onMouseDown={(e) => e.target === e.currentTarget && !waiting && onClose()}>
      <div className="modal pdf-modal">
        <div className="share-top">
          <h2 id="pdf-title">匯出 PDF</h2>
          <button className="icon-btn" onClick={onClose} title="關閉" aria-label="關閉"><Icon name="x" size={18} /></button>
        </div>
        <div className="pdf-body">
          <div className="pdf-opts">
            <div className="pdf-group">
              <div className="pdf-label">外觀</div>
              <Dropdown
                className="pick-dd"
                ariaLabel="外觀"
                value={o.theme}
                onChange={(t) => set("theme", t)}
                options={[
                  { value: "light", label: "亮色" },
                  { value: "dark", label: "暗色" },
                ]}
              />
            </div>
            <div className="pdf-group">
              <div className="pdf-label">歌詞</div>
              <div className="pick-list">
                <Pick on={o.furigana} label="振假名" onClick={() => set("furigana", !o.furigana)} />
                <Pick on={o.romaji} label="羅馬拼音" onClick={() => set("romaji", !o.romaji)} />
                <Pick on={o.zh} label="中文翻譯" onClick={() => set("zh", !o.zh)} />
              </div>
            </div>
            <div className="pdf-group">
              <div className="pdf-label">整理</div>
              <div className="pick-list">
                {NOTE_TYPES.map((t) => (
                  <Pick key={t} on={o[t]} label={t === "grammar" ? "重點文法" : NOTE_LABELS[t]} sub={noteStatusText(notes.get(t), sections.has(t))} onClick={() => set(t, !o[t])} />
                ))}
              </div>
            </div>
          </div>
          <PdfPreview data={data} opts={o} />
        </div>
        {unfinished.length > 0 && (
          <div className="pdf-pending" role="status">
            {waiting ? (
              <>
                <span className="spin-dot" /> 等待{running.map((t) => NOTE_LABELS[t]).join("、")}完成…
              </>
            ) : (
              <>
                {unfinished.map((t) => NOTE_LABELS[t]).join("、")}還沒好
                {unfinished.some((t) => notes.get(t)?.status === "error") && (
                  <button className="link-btn" onClick={() => unfinished.filter((t) => notes.get(t)?.status === "error").forEach((t) => retryNote(entryId, t))}>重試失敗的段落</button>
                )}
              </>
            )}
          </div>
        )}
        <div className="share-btns">
          {unfinished.length > 0 ? (
            <>
              <button className="btn primary" disabled={!running.length || waiting} onClick={() => setWaiting(true)}>等待完成後輸出</button>
              <button className="btn" onClick={() => onExport({ ...o, ...Object.fromEntries(unfinished.map((t) => [t, false])) })}>略過未完成的段落</button>
            </>
          ) : (
            <button className="btn primary" onClick={() => onExport(o)}><Icon name="download" size={16} /> 產生 PDF</button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 整理的一段：生成中、自動重試中（橘框寫上次失敗的原因與倒數）、失敗（紅框，可單獨重試）、完成。
 * 逐行翻譯還沒完成時是骨架。和詳細內容、歌詞翻譯中斷用同一套提示（GenFailure／GenRetrying）。
 */
export function NoteBlock({ type, st, has, ready, blocked, onRetry, children }: { type: NoteType; st?: NoteState; has: boolean; ready: boolean; blocked?: boolean; onRetry: () => void; children?: ReactNode }) {
  const running = st?.status === "running";
  const retrying = running && (st?.attempt ?? 1) > 1;
  const tries = (st?.attempt ?? 1) - 1;
  return (
    <section className={`d-block ly-note-block ${running ? "streaming" : has ? "done" : "pending"}`} data-note={type}>
      <div className="d-label">
        {NOTE_LABELS[type]}
        {running && !retrying && (
          <span className="ly-note-state">
            <span className="spin-dot" /> {st?.queued ? "排隊中…" : "生成中…"}
          </span>
        )}
      </div>
      {retrying && <GenRetrying attempt={st!.attempt!} max={st!.maxAttempts ?? 3} reason={st!.lastError} retryAt={st!.retryAt} queued={st!.queued} />}
      {st?.status === "error" ? (
        <GenFailure
          compact
          error={st.error ?? "未知的錯誤"}
          retry={onRetry}
          title={`「${NOTE_LABELS[type]}」沒有產生出來`}
          note={tries > 0 ? `已自動重試 ${tries} 次仍然失敗。${has ? "下面先顯示上一次的內容。" : "可以稍後再按「重試這段」，其他段落不受影響。"}` : has ? "下面先顯示上一次的內容。" : "其他段落不受影響，可以單獨重試這段。"}
          retryLabel="重試這段"
        />
      ) : null}
      {has && !running ? (
        children
      ) : st?.status === "error" ? null : blocked ? (
        <Missing text="逐行翻譯中斷，翻完才會整理這段" />
      ) : retrying ? null : (
        <div className={`skeleton${ready ? "" : " idle"}`} title={ready ? undefined : "翻譯完成後開始整理"} />
      )}
    </section>
  );
}

/**
 * 先確認存著的歌詞是日文原文：之前存下的羅馬拼音版會在這裡換成日文版（使用者 2026-12-15 規格），
 * 找不到日文版就只顯示說明，不顯示羅馬拼音（羅馬拼音沒辦法標振假名、分詞與查單字）。
 */
export function LyricsCard({ entry, ...a }: { entry: Entry } & ResultActions) {
  const [st, setSt] = useState<{ id: number; entry?: Entry; error?: string } | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setSt(null);
    fixRomajiEntry(entry)
      .then((r) => {
        if (!alive) return;
        if (r && "entry" in r) {
          a.onChanged();
          setSt({ id: entry.id, entry: r.entry });
        } else setSt({ id: entry.id, error: r && "error" in r ? r.error : undefined });
      })
      .catch(() => alive && setSt({ id: entry.id }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id, n]);
  if (!st || st.id !== entry.id) return <article className="card lyrics-card"><div className="skeleton" /></article>;
  if (st.error)
    return (
      <article className="card lyrics-card">
        <div className="tag-row">
          <span className="tag special"><Icon name="music" size={14} /> 歌詞</span>
        </div>
        <h1 className="headword jp" style={{ fontSize: fitSize((entry.core as LyricsCore).title, 44, 22, 6, 24) }}>{(entry.core as LyricsCore).title}</h1>
        <div className="error-box">{st.error}</div>
        <button className="btn" onClick={() => setN((x) => x + 1)}>重新查詢</button>
      </article>
    );
  const e = st.entry ?? entry;
  return <LyricsBody key={`${e.id}:${(e.core as LyricsCore).lrclib_id}`} entry={e} {...a} />;
}

function LyricsBody({ entry, ...a }: { entry: Entry } & ResultActions) {
  // 不經 AI 找到的歌：中文歌名與介紹在背景補齊後更新（lyrics-core-updated）
  const [c, setCore] = useState(entry.core as LyricsCore);
  useEffect(() => {
    setCore(entry.core as LyricsCore);
    const f = (e: Event) => {
      const d = (e as CustomEvent<{ id: number; core: LyricsCore }>).detail;
      if (d?.id === entry.id) setCore(d.core);
    };
    window.addEventListener("lyrics-core-updated", f);
    // 切到別頁再回來時，外面傳進來的可能是舊的（沒有剛貼的影片、剛補的中文歌名）
    let alive = true;
    api
      .get(entry.id)
      .then((e) => alive && e && (e.core as unknown as LyricsCore).lrclib_id === (entry.core as LyricsCore).lrclib_id && setCore(e.core as unknown as LyricsCore))
      .catch(() => {});
    return () => {
      alive = false;
      window.removeEventListener("lyrics-core-updated", f);
    };
  }, [entry.id, entry.core]);
  const d = useLyricsDetail(entry);
  const parsed = parseLyrics(d.text);
  const resolved = resolveLines(c, parsed);
  const lines = resolved.lines;
  // 逐行翻譯完成（不含整理）：歌詞卡就算完成，可以匯出；整理在背景各段獨立產生
  const translated = !d.streaming && !d.error && !d.text.includes("<!--partial-->") && c.lines.every((l, i) => !l || !!lines.get(i)?.zh);
  const notes = useLyricsNotes(entry.id, translated);
  const sections: Sections = useMemo(() => {
    // 存著的整理要和目前的歌詞版本一致，舊版本的不顯示（會重新產生）
    const v = lyricsVersion(c, d.text);
    const m = new Map([...parsed.sections].filter(([t, o]) => !(NOTE_TYPES as readonly string[]).includes(t) || sameVersion(o, v)));
    notes.forEach((st, t) => st.status === "done" && st.obj && m.set(t, st.obj));
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.text, c, notes, [...notes.values()].map((s) => s.status).join()]);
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
  // 這次開 App 新產生的逐詞對照優先，再用存著的；重複的行共用第一次出現那行的
  const [, setAlignVer] = useState(0);
  const canon = useMemo(() => canonIndex(c), [c]);
  const alignOf = (i: number) => {
    const t = lines.get(i)?.zh ?? "";
    return [newAligns(entry.id).get(canon[i]), resolved.aligns.get(i)].find((x) => alignFits(x, t));
  };
  const doAlign = async (i: number, tokens: SentenceToken[]) => {
    const ln = lines.get(i);
    if (!ln?.zh) return;
    await alignLine(entry, i, tokens.map((t) => ({ t: t.text })), ln.zh);
    setAlignVer((n) => n + 1);
  };
  const [fav, setFav] = useState(entry.favorite);
  // 使用者改的讀音：存著的＋這次開 App 之後改的（已完成的翻譯工作保留的是舊內容）
  const [uyVer, setUyVer] = useState(0);
  const user = useMemo(
    () => mergeUserYomi([...parsed.uyomi, ...editedYomi(entry.id)]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d.text, entry.id, uyVer],
  );
  const saveYomi = async (list: UserYomi[]) => {
    try {
      for (const u of list) await saveUserYomi(entry.id, u);
    } finally {
      setUyVer((n) => n + 1);
    }
  };
  // 說明文字裡的日文詞：重點單字與各行分詞的讀音（套用歌唱讀音與使用者改的讀音）
  const terms: Term[] = useMemo(() => {
    const out: Term[] = [];
    c.lines.forEach((raw, i) => {
      if (!raw) return;
      const row = rowTokens(raw, lines.get(i), local?.[i] ?? undefined, user);
      row?.tokens.forEach((k) => k.lemma && k.reading && /\p{Script=Han}/u.test(k.text) && out.push({ ja: k.text, reading: k.reading }));
    });
    const v = sections.get("vocab");
    if (Array.isArray(v?.items)) v!.items.forEach((it: any) => it?.word && it?.reading && out.push({ ja: clean(it.word), reading: String(it.reading).replace(/\s+/g, "") }));
    [sections.get("summary"), sections.get("points"), sections.get("grammar")].forEach((s) => {
      if (Array.isArray(s?.terms)) s!.terms.forEach((t: any) => t?.ja && t?.reading && out.push({ ja: t.ja, reading: t.reading }));
      if (Array.isArray(s?.items)) s!.items.forEach((it: any) => Array.isArray(it?.terms) && it.terms.forEach((t: any) => t?.ja && t?.reading && out.push(t)));
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, local, user, d.text]);
  const titleRuby = c.title_reading ? furigana(c.title, c.title_reading.replace(/\s+/g, "")) : null;
  // 和其他卡片同一套查詢流程：有載入中，失敗會說明並可重試
  const lookup = (w: string) => a.onLookup(w, true);
  const grammar = (p: string) => a.onLookup(p, "grammar");
  const vocab = itemsOf(sections, "vocab");
  const gItems = itemsOf(sections, "grammar");
  const points = itemsOf(sections, "points");
  const src = c.title_source;
  const srcLabel = src === "literal" ? "直譯" : !c.searched || !src ? "未經查證" : src === "official" ? "官方譯名" : "中文圈通稱";
  const pdf = usePdfExport(c);
  // 跟著 YouTube 影片：正在唱的行、單句播放與重複
  const player = useRef<PlayerHandle>(null);
  const rowsBox = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(NO_FOLLOW);
  // 本機分詞還沒回來（undefined）時先不給匯出，不然印出來的振假名與換頁會不對
  const canExport = translated && lines.size > 0 && local !== undefined;
  const [pdfDlg, setPdfDlg] = useState(false);
  const anyRunning = [...notes.values()].some((s) => s.status === "running");
  const nb = (t: NoteType) => ({ type: t, st: notes.get(t), has: sections.has(t), ready: translated, blocked: !d.streaming && !!d.error, onRetry: () => retryNote(entry.id, t) });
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
              setFav(await api.toggleFavorite(entry.id, !fav));
              a.onChanged();
            }}
          >
            <Icon name="heart" size={20} filled={fav} />
          </button>
          <button
            className="round-btn big"
            title={canExport ? "匯出 PDF（可選擇內容與深淺色）" : "翻譯完成後可匯出 PDF"}
            aria-label="匯出 PDF"
            disabled={!canExport || !!pdf.busy}
            onClick={() => setPdfDlg(true)}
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
      {pdfDlg && (
        <PdfDialog
          entryId={entry.id}
          data={{ core: c, lines, local: local ?? null, sections, terms, user }}
          notes={notes}
          onClose={() => setPdfDlg(false)}
          onExport={(o) => {
            setPdfDlg(false);
            pdf.run(o);
          }}
        />
      )}
      {pdf.busy && createPortal(<LyricsPrint core={c} lines={lines} local={local ?? null} sections={sections} terms={terms} user={user} opts={pdf.busy} measure />, document.body)}
      {c.title_zh && (
        <div className="meaning" style={{ fontSize: fitSize(c.title_zh, 26, 18, 8, 30) }}>
          {zh(c.title_zh)}
          <span className={`title-src ${src === "official" && c.searched ? "ok" : ""}`}>{srcLabel}</span>
        </div>
      )}
      {c.note && <p className="ly-note">{zh(c.note)}</p>}

      <Listen core={c} />

      <div className="ly-sing">
      <LyricsPlayer ref={player} entry={entry} core={c} rows={rowsBox} onFollow={setFollow} />
      <section className="d-block">
        <div className="d-label">歌詞與翻譯</div>
        {d.streaming && <LyricsProgressBar core={c} text={d.text} t0={d.t0} />}
        {!d.streaming && d.error && (
          <>
            <LyricsProgressBar core={c} text={d.text} t0={d.t0} failed />
            <GenFailure error={d.error} retry={d.retry} />
          </>
        )}
        <p className="hint">
          點單字看解釋；點振假名可以改讀音（存在這首歌裡）；按譯文旁的「對照」後，滑鼠停在單字上，中文會標出對應的部分。
          <span className="ly-legend">
            <span><span className="yomi-ai-text">藍色振假名</span>＝AI 標的歌唱讀音</span>
            <span><span className="yomi-user-text">綠色</span>＝你改過的</span>
          </span>
        </p>
        <div className={`ly-lines${follow.playing && follow.now >= 0 ? " singing" : ""}`} ref={rowsBox}>
          {c.lines.map((l, i) =>
            l ? (
              <LyricRow
                key={i}
                index={i}
                cue={follow.ready && c.times?.[i] ? { now: follow.now === i, loop: follow.loop === i, onPlay: () => player.current?.playLine(i), onLoop: () => player.current?.toggleLoop(i) } : undefined}
                raw={l}
                line={lines.get(i)}
                local={local?.[i]}
                align={alignOf(i)}
                pending={d.streaming}
                failed={!d.streaming && !!d.error}
                onOpen={a.onOpen}
                onAlign={(t) => doAlign(i, t)}
                user={user}
                onSaveYomi={local !== undefined ? saveYomi : undefined}
              />
            ) : (
              <div key={i} className="ly-gap" aria-hidden />
            ),
          )}
        </div>
        <p className="muted small ly-credit">歌詞來源：LRCLIB（lrclib.net）</p>
      </section>
      </div>

      <div className="ly-notes-head">
        <span className="muted small">{translated ? "整理在背景產生，好一段顯示一段；離開這首歌也會繼續。" : "翻譯完成後開始整理寓意與重點。"}</span>
        <button className="btn small" disabled={!translated || anyRunning} onClick={() => refreshNotes(entry.id).catch(() => {})} title="四段整理全部重新產生">
          <Icon name="refresh" size={14} /> 重新整理
        </button>
      </div>
      <NoteBlock {...nb("summary")}>
        <Paragraphs className="ly-summary" text={String(sections.get("summary")?.text ?? "")} terms={terms} />
      </NoteBlock>
      <NoteBlock {...nb("points")}>
        <ul className="ly-points">
          {points.map((it: any, i: number) => (
            <li key={i}><Prose text={it.text} terms={terms} /></li>
          ))}
        </ul>
      </NoteBlock>
      <NoteBlock {...nb("vocab")}>
        <div className="word-cards">
          {vocab.map((it: any, i: number) => (
            <div key={i} className="word-card" onClick={() => wordOf(it).word && lookup(wordOf(it).word)} title="查這個詞">
              <div className="wc-head">
                <span className="wc-word jp">{wordOf(it).latin ? wordOf(it).word : <Ja text={wordOf(it).word} reading={String(it.reading ?? "").replace(/\s+/g, "")} />}</span>
                {jlptOf(it.jlpt) && <span className="jlpt-mini">{jlptOf(it.jlpt)}</span>}
                <span className="spacer" />
                {it.reading && <SpeakBtn kana={it.reading} />}
              </div>
              <div className="wc-note">{zh(it.meaning)}{it.note ? <>　<span className="muted"><Prose text={it.note} terms={terms} /></span></> : null}</div>
              {it.line && <div className="ly-quote small jp">{clean(it.line)}</div>}
            </div>
          ))}
        </div>
      </NoteBlock>
      <NoteBlock {...nb("grammar")}>
        <GrammarList items={gItems} terms={terms} done={sections.has("grammar") && notes.get("grammar")?.status !== "running"} entry={entry} lines={lines} local={local ?? null} user={user} onGrammar={grammar} />
      </NoteBlock>
    </article>
  );
}
