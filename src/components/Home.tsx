import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, Entry, FormatError, isFormatError, notifyHistoryChanged, onDataChanged, onFavoritesChanged, onHistoryChanged, parseJson, streamAI } from "../lib/api";
import { Route } from "../lib/fallback";
import { GenFailure } from "./Detail";
import { Core, GrammarCore, lookupCore, patternKey, SEARCH_MODES, SearchMode } from "../lib/lookup";
import { Dropdown } from "./Dropdown";
import { RECOMMEND_SYSTEM } from "../lib/prompts";
import { Dots } from "./Markdown";
import { ResultView, toggleGrammarEntry } from "./ResultView";
import { rowKeys } from "../lib/modal";
import { Icon } from "./Icons";
import { toTrad } from "../lib/zh";
import { tokenLimit } from "../lib/settings";
import { blockedMessage, filterQuery } from "../lib/inputFilter";
import { lookupLyrics } from "../lib/lyrics";

interface Reco {
  sig: string;
  words: string[];
}

const today = () => new Date().toLocaleDateString("sv");

/** 這次開 App 是否已經檢查過推薦（開 App 時才依紀錄更新一次）。 */
let checkedThisLaunch = false;

/**
 * 推薦依查詢紀錄與生字本產生。已有推薦時直接顯示，不主動更新；
 * 只有按「換一批」或重新開啟程式（紀錄有變動時）才重新產生。
 */
function useRecommendations(history: Entry[], version: number) {
  const [reco, setReco] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sig = `${today()}|${history.slice(0, 20).map((h) => `${h.id}${h.favorite ? "f" : ""}`).join(",")}`;

  const generate = useCallback(
    async (force: boolean) => {
      if (!history.length) return setReco(null);
      if (!force) {
        const raw = await api.kvGet("reco");
        if (raw) {
          const r: Reco | null = await Promise.resolve(raw).then(JSON.parse).catch(() => null);
          if (r?.words?.length) setReco(r.words); // 先顯示舊的，避免閃爍
          if (r?.words?.length && (r.sig === sig || checkedThisLaunch)) {
            checkedThisLaunch = true;
            return;
          }
        }
      }
      checkedThisLaunch = true;
      setLoading(true);
      setError(null);
      try {
        const seen = history.map((h) => h.title);
        const favs = history.filter((h) => h.favorite).map((h) => h.title);
        // 重問時先換下一個模型
        const route = new Route();
        const ask = (extra = "") =>
          streamAI({
            route,
            system: RECOMMEND_SYSTEM,
            json: true,
            maxTokens: tokenLimit("reco"),
            label: "reco",
            messages: [
              {
                role: "user",
                content: `查詢紀錄（新到舊）：${seen.slice(0, 40).join("、")}\n生字本：${favs.join("、") || "（空）"}${
                  force ? `\n上次推薦過：${(reco ?? []).join("、")}，請換一批不同的。` : ""
                }${extra}`,
              },
            ],
          });
        // 格式不對（不是 JSON、沒有 words 陣列）自動再問一次
        const read = (t: string) => {
          const v = parseJson<{ words?: unknown }>(t);
          const list = Array.isArray(v.words) ? v.words.filter((w): w is string => typeof w === "string" && !!w.trim()).map((w) => w.trim()) : [];
          if (!list.length) throw new FormatError("沒有 words 陣列");
          return list;
        };
        let list: string[];
        try {
          list = read(await ask());
        } catch (e) {
          if (!isFormatError(e)) throw e;
          list = read(await ask(`\n（上一次的回覆格式不正確。這次只輸出 {"words":["…"]} 這個 JSON 物件，不要其他文字。）`));
        }
        const seenSet = new Set(seen);
        const words = [...new Set(list)].filter((w) => !seenSet.has(w)).slice(0, 8);
        if (!words.length) throw new Error("AI 這次推薦的都是已經查過的詞，請再試一次。");
        setReco(words);
        await api.kvSet("reco", JSON.stringify({ sig, words }));
      } catch (e: any) {
        // 推薦失敗不影響查詢，但要讓人知道為什麼沒有推薦、可以再試（舊的推薦照樣留著）
        setError(String(e?.message ?? e));
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sig, version],
  );

  useEffect(() => {
    generate(false);
  }, [generate]);

  return { reco, loading, error, refresh: () => generate(true) };
}

/** 從其他頁（例如文法頁）要求查一個詞或句型；n 每次遞增。 */
export interface LookupRequest {
  q: string;
  force: boolean | "grammar";
  hint?: string;
  n: number;
}

/** 等待時顯示已經過的秒數（超過 3 秒才出現），讓使用者知道還在進行。 */
function Elapsed() {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setSec(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return sec >= 3 ? <div className="muted small elapsed">已等待 {sec} 秒</div> : null;
}

export function Home({
  entry,
  setEntry,
  resetSignal,
  request,
}: {
  entry: Entry<Core> | null;
  setEntry: (e: Entry<Core> | null) => void;
  resetSignal: number;
  request?: LookupRequest | null;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 輸入了不允許的字元時的提示（幾秒後自動消失）
  const [blockedHint, setBlockedHint] = useState<string | null>(null);
  useEffect(() => {
    if (!blockedHint) return;
    const t = setTimeout(() => setBlockedHint(null), 6000);
    return () => clearTimeout(t);
  }, [blockedHint]);
  // 送出（Enter 或查詢鈕）時才過濾：打字時不動輸入框，注音等輸入法組字中的符號才看得到（使用者 2026-12-15 要求）
  const submitInput = () => {
    const { text, blocked } = filterQuery(input);
    if (blocked.length) {
      setInput(text);
      setBlockedHint(blockedMessage(blocked));
    } else setBlockedHint(null);
    search(text, false, undefined, mode);
  };
  const [history, setHistory] = useState<Entry[]>([]);
  const [version, setVersion] = useState(0);
  const refreshHistory = useCallback(() => {
    api.list(false, 100).then(setHistory);
    setVersion((v) => v + 1);
  }, []);
  const { reco, loading, error: recoError, refresh } = useRecommendations(history, version);

  useEffect(refreshHistory, [refreshHistory]);
  useEffect(() => onDataChanged(refreshHistory), [refreshHistory]);
  useEffect(() => onHistoryChanged(refreshHistory), [refreshHistory]);
  // 在生字本、文法、歌詞或模擬考頁改了收藏：「最近查過」的愛心同步更新
  useEffect(() => onFavoritesChanged(refreshHistory), [refreshHistory]);
  useEffect(() => {
    setInput("");
    setError(null);
    setBlockedHint(null);
    // 查詢中按「查辭典」：回首頁，不等這次查詢（查好的仍會存進紀錄）
    searchSeq.current++;
    setBusy(false);
  }, [resetSignal]);

  // 每次查詢一個編號：回首頁、改查別的詞，或已經打開其他詞條時，舊查詢的結果不再跳出來蓋掉畫面
  const searchSeq = useRef(0);
  const entryRef = useRef(entry);
  entryRef.current = entry;
  // 打開了詞條就收起上一次的「查詢失敗」
  useEffect(() => {
    if (entry) setError(null);
  }, [entry]);
  // 換到另一個詞條時從頭看起（從例句小卡、最近查過打開時，原本會停在前一頁捲到的位置）
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (entry) root.current?.closest(".content")?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.id]);

  const [searching, setSearching] = useState<string | null>(null);
  // 搜尋模式（自動／日→中／中→日／人名・地名），記住上次的選擇
  const [mode, setModeState] = useState<SearchMode>(() => {
    const v = localStorage.getItem("searchMode");
    return SEARCH_MODES.some((m) => m.value === v) ? (v as SearchMode) : "auto";
  });
  const setMode = (m: SearchMode) => {
    setModeState(m);
    localStorage.setItem("searchMode", m);
  };
  const search = async (q: string, force: boolean | "grammar" = false, hint?: string, m: SearchMode = "auto") => {
    q = q.trim();
    if (!q) return;
    const seq = ++searchSeq.current;
    const current = () => seq === searchSeq.current;
    const status = (s: string) => current() && setSearching(s);
    // 正在看詞條時搜尋：先關掉原詞條、顯示載入中，不要停在舊詞條上等（使用者 2026-12-15 反映）
    setEntry(null);
    entryRef.current = null;
    setBusy(true);
    setError(null);
    try {
      setSearching(null);
      const e = m === "lyrics" && !force
        ? ((await lookupLyrics(q, (s) => status(s || q), status)) as Entry<Core>)
        : await lookupCore(q, force, (s) => status(s || q), hint, m);
      if (current() && !entryRef.current) setEntry(e);
      refreshHistory();
    } catch (e: any) {
      if (!current() || entryRef.current) return;
      setError(String(e?.message ?? e));
      lastSearch.current = () => search(q, force, hint, m);
    } finally {
      if (current()) setBusy(false);
    }
  };
  const lastSearch = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!request) return;
    setEntry(null);
    setInput(request.q);
    search(request.q, request.force, request.hint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n]);

  const open = async (e: Entry) => {
    await api.touch(e.id);
    const fresh = await api.get(e.id);
    if (fresh) setEntry(fresh as Entry<Core>);
    refreshHistory();
  };

  // 詞條裡點近義詞、相近句型：走搜尋框同一套流程（載入中、失敗可重試），輸入框也換成這個詞
  const lookup = (q: string, force: true | "grammar") => {
    setInput(q);
    search(q, force);
  };

  const back = () => {
    setError(null);
    setEntry(null);
    setInput("");
    refreshHistory();
  };

  return (
    <div className="home" ref={root}>
      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault();
          submitInput();
        }}
      >
        <div className="search-box">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 輸入法組字中的 Enter 是確認選字，不送出
              if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
            }}
            aria-describedby={blockedHint ? "blocked-hint" : undefined}
            placeholder={PLACEHOLDER[mode]}
            autoFocus
          />
          {input && (
            <button type="button" className="clear" onClick={() => { setInput(""); setBlockedHint(null); }} title="清除"><Icon name="x" size={17} /></button>
          )}
        </div>
        <Dropdown
          className={`mode-dd${mode !== "auto" ? " picked" : ""}`}
          title="搜尋模式"
          value={mode}
          options={SEARCH_MODES.map((m) => ({ value: m.value, label: m.label, badge: m.badge }))}
          onChange={(v) => setMode(v as SearchMode)}
        />
        <button className={`btn primary search-btn${busy ? " busy" : ""}`} disabled={busy} title={busy ? "查詢中…" : "查詢（Enter）"} aria-label={busy ? "查詢中" : "查詢"}>
          <Icon name="search" size={18} />
          <span className="sr-only">{busy ? "查詢中…" : "查詢"}</span>
        </button>
      </form>

      {blockedHint && (
        <div className="blocked-hint" id="blocked-hint" role="status">
          <Icon name="info" size={15} />
          <span>{blockedHint}</span>
          <button type="button" className="x" onClick={() => setBlockedHint(null)} title="關閉" aria-label="關閉"><Icon name="x" size={14} /></button>
        </div>
      )}
      {error && (
        <GenFailure
          error={error}
          retry={() => lastSearch.current?.()}
          title="查詢失敗"
          note="輸入的內容還在，可以直接再試一次，或換個說法、換個搜尋模式。"
          retryLabel="再試一次"
        />
      )}

      {busy && !entry && (
        <div className="card loading-card">
          <div className="skeleton tall" />
          <div className="skeleton" />
          {searching && <div className="search-status"><Icon name="search" size={14} /> {/^(正在|步驟)/.test(searching) ? searching : `正在網路搜尋：${searching}`}</div>}
          <Elapsed />
          <Dots />
        </div>
      )}

      {entry ? (
        <ResultView
          key={entry.id}
          entry={entry}
          onBack={back}
          onOpen={(e) => setEntry(e)}
          onLookup={lookup}
          onChanged={refreshHistory}
        />
      ) : (
        !busy && (
          <>
            <p className="intro">
              單字、句型或整句都丟進來就好，AI 會自己判斷怎麼展示：單字會拆音讀、訓讀、近義詞與反義詞，句型（例如「〜てもいい」）會講接續與例句，整句會給譯文、逐段拆解與文法重點。
            </p>
            <section className="panel">
              <div className="panel-head">
                <h2>依你的查詢紀錄推薦</h2>
                {history.length > 0 && (
                  <button className="link-btn" onClick={refresh} disabled={loading}><Icon name="refresh" size={14} /> 換一批</button>
                )}
              </div>
              {!history.length ? (
                <p className="muted">查過幾個詞之後，這裡會依你的紀錄推薦新單字。</p>
              ) : reco?.length ? (
                <div className="pills">
                  {reco.map((w) => (
                    <button key={w} className="pill" onClick={() => search(w, true)}>{w}</button>
                  ))}
                </div>
              ) : loading ? (
                <Dots />
              ) : recoError ? null : (
                <p className="muted">暫時無法產生推薦，請確認 AI 設定。</p>
              )}
              {recoError && !loading && history.length > 0 && (
                <GenFailure compact error={recoError} retry={refresh} title="推薦單字沒有產生出來" note={reco?.length ? "上面先顯示上一批推薦。查詢不受影響。" : "查詢不受影響，可以稍後再試。"} retryLabel="再試一次" />
              )}
            </section>
            <section className="panel">
              <h2>最近查過</h2>
              <EntryList entries={history.slice(0, 12)} onOpen={open} onChanged={refreshHistory} />
            </section>
          </>
        )
      )}
    </div>
  );
}

const PLACEHOLDER: Record<SearchMode, string> = {
  auto: "輸入單字、句型或整句，中日都可以",
  ja: "輸入日文單字、句型或整句",
  zh: "輸入中文，查對應的日文",
  work: "輸入作品名、歌名、遊戲或流行語",
  lyrics: "輸入歌名，可加演唱者，例如「晚餐歌 tuki.」",
  loan: "輸入英文單字，例如 computer",
  name: "輸入日本的人名或地名",
};

const KIND_LABEL: Record<string, string> = { word: "單字", sentence: "句子", grammar: "句型", lyrics: "歌詞" };

/** 列表用的 JLPT 簡稱，例如「N5」。 */
function jlptOf(e: Entry): string | null {
  const j = e.kind !== "sentence" ? (e.core as any)?.jlpt : null;
  const m = typeof j === "string" ? j.match(/N[1-5]/i) : null;
  return m ? m[0].toUpperCase() : null;
}

export function EntryList({
  entries,
  onOpen,
  onChanged,
  allowDelete,
  empty = "還沒有紀錄。",
}: {
  entries: Entry[];
  onOpen: (e: Entry) => void;
  onChanged: () => void;
  allowDelete?: boolean;
  empty?: string;
}) {
  const [confirmId, setConfirmId] = useState<number | null>(null);
  // 句型列的愛心＝是否收藏在「文法」頁（grammar 表），不是生字本
  const [gSaved, setGSaved] = useState<Record<string, boolean>>({});
  const gPatterns = entries.filter((e) => e.kind === "grammar").map((e) => (e.core as GrammarCore).pattern ?? e.title);
  const gSig = gPatterns.join("\u0001");
  const loadG = useCallback(() => {
    if (!gPatterns.length) return;
    api.grammarSaved(gPatterns)
      .then((r) => setGSaved(Object.fromEntries(gPatterns.map((p, i) => [patternKey(p), !!r[i]]))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gSig]);
  useEffect(() => {
    loadG();
    const off = [onDataChanged(loadG), onFavoritesChanged(loadG)];
    return () => off.forEach((f) => f());
  }, [loadG]);
  if (!entries.length) return <p className="muted">{empty}</p>;
  return (
    <ul className="entry-list">
      {entries.map((e) => (
        <li key={e.id} onClick={() => onOpen(e)} {...rowKeys(() => onOpen(e))}>
          {/* JLPT 等級固定在最左側、同寬，沒有等級也留空位，各列才對齊 */}
          <span className="jlpt-slot">{jlptOf(e) && <span className="jlpt-mini">{jlptOf(e)}</span>}</span>
          <div className="entry-main">
            <span className="entry-title-row">
              <span className="entry-title">{e.title}</span>
            </span>
            <span className="entry-sub">{toTrad(e.summary)}</span>
          </div>
          <span className={`tag kind ${e.kind}`}>{KIND_LABEL[e.kind] ?? "單字"}</span>
          {e.kind === "grammar" ? (() => {
            // 句型收藏在「文法」頁（同句型卡上的愛心），不進生字本
            const k = patternKey((e.core as GrammarCore).pattern ?? e.title);
            const on = !!gSaved[k];
            return (
              <button
                className={`icon-btn${on ? " fav" : ""}`}
                title={on ? "從文法取消收藏" : "收藏到文法"}
                onClick={async (ev) => {
                  ev.stopPropagation();
                  // 清單不帶詳細內容，收藏時的例句要從完整的詞條拿
                  const full = on ? null : await api.get(e.id);
                  const now = await toggleGrammarEntry((full ?? e) as Entry<Core>, null, !on);
                  setGSaved((m) => ({ ...m, [k]: now }));
                  onChanged();
                }}
              >
                <Icon name="heart" size={18} filled={on} />
              </button>
            );
          })() : (
          <button
            className={`icon-btn${e.favorite ? " fav" : ""}`}
            title={e.favorite ? "取消收藏" : "收藏"}
            onClick={async (ev) => {
              ev.stopPropagation();
              await api.toggleFavorite(e.id, !e.favorite);
              onChanged();
            }}
          >
            <Icon name="heart" size={18} filled={e.favorite} />
          </button>
          )}
          {allowDelete && confirmId !== e.id && (
            <button
              className="icon-btn"
              title="刪除紀錄"
              onClick={(ev) => {
                ev.stopPropagation();
                setConfirmId(e.id);
              }}
            >
              <Icon name="x" size={17} />
            </button>
          )}
          {allowDelete && confirmId === e.id && (
            <span className="row-confirm" onClick={(ev) => ev.stopPropagation()}>
              <span className="muted small">{(e.kind === "grammar" ? gSaved[patternKey((e.core as GrammarCore).pattern ?? e.title)] : e.favorite) ? "收藏會保留，只從紀錄移除" : "從紀錄刪除？"}</span>
              <button className="btn small" onClick={() => setConfirmId(null)}>取消</button>
              <button
                className="btn small danger"
                onClick={async () => {
                  setConfirmId(null);
                  await api.removeFromHistory(e.id);
                  onChanged();
                  notifyHistoryChanged();
                }}
              >
                刪除
              </button>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
