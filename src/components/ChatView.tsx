import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { canResume, Route } from "../lib/fallback";
import { api, askJson, Chat, ChatMessage, FormatError, parseJson, streamAI } from "../lib/api";
import { getSettings, saveSettings, tokenLimit, useSettings } from "../lib/settings";
import { providerName } from "../lib/api";
import { Dropdown } from "./Dropdown";
import { ASSISTANT_SYSTEM, JA_VERSION_SYSTEM, SEARCH_RULES, TERMS_MARK } from "../lib/prompts";
import { chatSpeechText, speakAll, stopSpeaking } from "../lib/tts";
import { Icon } from "./Icons";
import { Dots, Markdown, splitTerms, stripJaMarks } from "./Markdown";
import { Zako } from "./Zako";
import { GenFailure } from "./Detail";

/**
 * 同一段對話可能同時開在詞條的浮動視窗和問ZAKO先生頁：存檔或刪除後通知其他畫面，
 * 重新載入或清掉，不會拿舊的內容蓋回去。
 */
interface ChatChange { id: number; deleted?: boolean; from?: object }
const CHATS_CHANGED = "chats-changed";
export function notifyChatChanged(d: ChatChange) {
  window.dispatchEvent(new CustomEvent<ChatChange>(CHATS_CHANGED, { detail: d }));
}
export function onChatChanged(cb: (d: ChatChange) => void): () => void {
  const f = (e: Event) => cb((e as CustomEvent<ChatChange>).detail);
  window.addEventListener(CHATS_CHANGED, f);
  return () => window.removeEventListener(CHATS_CHANGED, f);
}

/** 對話的「讀出最新內容 → 改 → 寫回」一次只跑一個，日文版和新回覆同時存檔時不會互相蓋掉。 */
let saving: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = saving.then(fn, fn);
  saving = p.catch(() => {});
  return p;
}

/**
 * 把這一回合的變動套到資料庫裡最新的對話：known 是開始時畫面上的訊息，final 是結束後的。
 * 其他畫面在這期間加的訊息、背景補上的日文版都會保留。
 */
function mergeTurn(db: ChatMessage[], known: ChatMessage[], final: ChatMessage[]): ChatMessage[] {
  const out = [...db];
  final.forEach((m, i) => {
    if (i >= known.length) out.push(m);
    else if (m.content !== known[i].content) {
      if (out[i]?.content === known[i].content) out[i] = m;
      else out.push(m);
    }
  });
  return out;
}

/** 中斷的回覆後面加的註記 */
const INTERRUPTED = "\n\n（回覆中斷）";
/** 讀音清單已經開始輸出時正文就是完整的，不加註記（加在清單後面會讓讀音解析不了）。 */
const markInterrupted = (text: string) => (text.includes(TERMS_MARK) ? text : splitTerms(text).body.trimEnd() + INTERRUPTED);

/** 最近一個被截斷的畫面：截斷彈窗的「繼續生成」只由它接著寫 */
let lastCut: object | null = null;
/** 已經填進輸入框的詢問範例：重新打開視窗時不再填一次 */
const usedPrefill = new WeakSet<object>();

/** 日文版產生中的工作與失敗紀錄，key＝「對話 id:訊息序號」。 */
type JaDone = { chatId: number | null; index: number; content: string; ja: ChatMessage["ja"] };
const JA_JOBS = new Map<string, Promise<ChatMessage["ja"]>>();
/** 日文版產生失敗的回覆 → 失敗原因 */
const JA_FAILED = new Map<string, string>();
const JA_LISTENERS = new Set<(d: JaDone) => void>();
import { Info } from "./Info";

/** 對話空白時的詢問範例：整齊的直排清單，點了填進輸入框（不送出）；說明收在 i 圖示裡。 */
export function AskSamples({ samples, onPick, info }: { samples: string[]; onPick: (q: string) => void; info: React.ReactNode }) {
  return (
    <div className="ask-samples">
      <div className="ask-samples-head">
        試試這樣問
        <Info>{info}</Info>
      </div>
      <ul>
        {samples.map((q) => (
          <li key={q}>
            <button type="button" className="ask-sample" onClick={() => onPick(q)}>
              <Icon name="chat" size={15} />
              <span>{q}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 打到一半的問題存在 localStorage（不是對話內容，切換分頁或返回首頁都不會清掉）。 */
const draftKey = (k: string) => `draft:${k}`;

/** 輸入框：高度隨內容長高，預設和送出鈕同高、提示文字垂直置中。 */
export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  placeholder = "輸入問題，Enter 送出，Shift+Enter 換行",
  tools,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  placeholder?: string;
  /** 放在輸入框下方工具列、送出鈕左邊的工具（模型選單） */
  tools?: React.ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
  }, [value]);
  return (
    <form
      className="chat-input"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <div className="composer-box">
      <textarea
        ref={ref}
        rows={1}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSend();
          }
        }}
      />
      <div className="composer-bar">
        <div className="composer-tools">{tools}</div>
        {streaming ? (
          <button type="button" className="btn send-btn" onClick={onStop} title="停止" aria-label="停止">
            <Icon name="stop" size={16} />
          </button>
        ) : (
          <button className="btn primary send-btn" disabled={!value.trim()} title="送出（Enter）" aria-label="送出">
            <Icon name="send" size={17} />
          </button>
        )}
      </div>
      </div>
    </form>
  );
}

/**
 * 一段對話：讀取、逐 token 顯示回覆、每回合存回本機資料庫。
 * chatId 為 null 時是新對話，第一次送出後才建立並回報 id。
 */
export function ChatView({
  chatId,
  entryId = null,
  refKey = null,
  context = null,
  getContext,
  title,
  draftId,
  onSaved,
  empty,
  compact = false,
  onManageModels,
  prefill,
}: {
  chatId: number | null;
  entryId?: number | null;
  refKey?: string | null;
  context?: string | null;
  /** 每次送出前重新取得背景（詞條的詳細內容可能剛生成完） */
  getContext?: () => Promise<string | null>;
  /** 新對話的標題；沒給就用第一個問題 */
  title?: string;
  draftId: string;
  onSaved?: (id: number) => void;
  empty?: React.ReactNode;
  /** 窄的浮動視窗：輸入提示改短，避免換行撐高輸入框 */
  compact?: boolean;
  /** 模型選單底部「到設定新增模型」 */
  onManageModels?: () => void;
  /** 要填進輸入框的詢問範例（n 每次不同；只填入、不送出） */
  prefill?: { text: string; n: number } | null;
}) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState(() => localStorage.getItem(draftKey(draftId)) ?? "");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [searching, setSearching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** 停在最下面才跟著新內容捲動；往上捲看前文時不拉回去 */
  const stick = useRef(true);
  const self = useRef({}).current;
  const mounted = useRef(true);
  const busy = useRef(false);
  /** 對話已被刪除、結果要丟掉的回覆 */
  const dropped = useRef<AbortController | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const idRef = useRef<number | null>(chatId);

  /** 目前畫面上的對話；新對話存檔後拿到 id 時還是同一段，不重新載入（錯誤提示才不會消失） */
  const shown = useRef<number | null>(null);
  const load = (id: number) =>
    api.chatGet(id).then((c) => {
      if (idRef.current !== id || busy.current) return;
      if (!c) idRef.current = null; // 已經被刪除：接下來當成新對話
      setChat(c);
      setMessages(c?.messages ?? []);
    });
  const clear = () => {
    shown.current = null;
    idRef.current = null;
    setChat(null);
    setMessages([]);
    setError(null);
    setShowJa([]);
    stopMine();
  };
  useEffect(() => {
    if (chatId === shown.current) return;
    if (chatId == null) return clear();
    shown.current = chatId;
    idRef.current = chatId;
    stick.current = true;
    setError(null);
    setShowJa([]);
    stopMine();
    load(chatId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);
  useEffect(
    () =>
      onChatChanged((d) => {
        if (d.from === self || d.id !== idRef.current) return;
        if (d.deleted) {
          dropped.current = ctl.current;
          ctl.current?.abort();
          clear();
        } else if (!busy.current) load(d.id);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    setDraft(localStorage.getItem(draftKey(draftId)) ?? "");
  }, [draftId]);
  useEffect(() => {
    if (draft) localStorage.setItem(draftKey(draftId), draft);
    else localStorage.removeItem(draftKey(draftId));
  }, [draft, draftId]);
  useEffect(() => {
    const el = scroller.current;
    // 還沒有訊息時停在最上面，矮視窗才看得到完整的頭像與範例
    if (el && stick.current) el.scrollTop = messages.length || streaming !== null ? el.scrollHeight : 0;
  }, [messages.length, streaming, searching, error]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ctl.current?.abort();
    };
  }, []);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!prefill?.text || usedPrefill.has(prefill)) return;
    usedPrefill.add(prefill);
    setDraft(prefill.text);
    // 等輸入框長好高度再聚焦，游標放在最後
    requestAnimationFrame(() => {
      const t = root.current?.querySelector("textarea");
      if (t) {
        t.focus();
        t.setSelectionRange(t.value.length, t.value.length);
      }
    });
  }, [prefill?.n]);

  const baseCtx = context ?? chat?.context ?? null;

  const save = async (known: ChatMessage[], final: ChatMessage[], ctx: string | null) => {
    const old = idRef.current ? await api.chatGet(idRef.current) : null;
    if (idRef.current && !old) return; // 串流中被刪除的對話不要存回來
    const msgs = old ? mergeTurn(old.messages, known, final) : final;
    const first = msgs.find((m) => m.role === "user")?.content ?? "新對話";
    const t = chat?.title || title || (first.length > 24 ? `${first.slice(0, 24)}…` : first);
    const id = await api.chatSave({
      id: idRef.current ?? 0,
      title: t,
      context: ctx,
      entry_id: old ? old.entry_id : entryId,
      ref_key: old ? old.ref_key : refKey,
      messages: msgs,
    });
    if (!busy.current) {
      msgsRef.current = msgs;
      setMessages(msgs);
    }
    if (idRef.current !== id) {
      idRef.current = id;
      shown.current = id;
      setChat({
        id,
        title: t,
        context: ctx,
        entry_id: chat?.entry_id ?? entryId,
        ref_key: chat?.ref_key ?? refKey,
        messages: msgs,
        created_at: Date.now(),
        updated_at: Date.now(),
      });
    }
    notifyChatChanged({ id, from: self });
    // 已經離開這段對話就不通知，否則會把畫面拉回來
    if (mounted.current) onSaved?.(id);
  };

  // ---- 回覆的日文版：朗讀與「日本語／中文」切換 ----
  const msgsRef = useRef(messages);
  msgsRef.current = messages;
  // 設定 › ZAKO先生 › 日文版與朗讀：關閉時不產生、不顯示按鈕
  const jaOn = useSettings().zakoJa;
  const ctxRef = useRef<string | null>(baseCtx);
  // 日文版的產生工作放在模組層級（JA_JOBS）：新對話第一次存檔後畫面會換成新的元件，
  // 這樣新元件也看得到「準備中」並收到結果。
  const [, rerender] = useState(0);
  useEffect(() => {
    const f = (d: JaDone) => {
      if (d.chatId === idRef.current && d.ja && msgsRef.current[d.index]?.content === d.content && !msgsRef.current[d.index]?.ja) {
        const next = msgsRef.current.map((m, k) => (k === d.index ? { ...m, ja: d.ja } : m));
        msgsRef.current = next;
        setMessages(next);
      }
      rerender((n) => n + 1);
    };
    JA_LISTENERS.add(f);
    return () => void JA_LISTENERS.delete(f);
  }, []);
  const [showJa, setShowJa] = useState<number[]>([]);
  const [playing, setPlaying] = useState<number | null>(null);
  // 只停自己開始的朗讀；等日文版準備時換了對話、離開或按了別則，準備好也不要再念出來
  const speakRef = useRef(0);
  const playingRef = useRef(false);
  playingRef.current = playing !== null;
  const stopMine = () => {
    speakRef.current++;
    if (playingRef.current) stopSpeaking();
    setPlaying(null);
  };
  useEffect(() => stopMine, []); // eslint-disable-line react-hooks/exhaustive-deps
  const jaKey = (i: number) => `${idRef.current ?? "new"}:${i}`;
  const jaPending = (i: number) => JA_JOBS.has(jaKey(i));
  const jaFailed = (i: number) => JA_FAILED.has(jaKey(i));

  /** 產生（或取出已存的）第 i 則回覆的日文版，存回這段對話。 */
  const makeJa = (i: number, list?: ChatMessage[]): Promise<ChatMessage["ja"]> => {
    const src = (list ?? msgsRef.current)[i];
    if (!src || src.role !== "assistant") return Promise.resolve(null);
    if (src.ja) return Promise.resolve(src.ja);
    const owner = idRef.current;
    const key = jaKey(i);
    const running = JA_JOBS.get(key);
    if (running) return running;
    JA_FAILED.delete(key);
    const job = (async () => {
      let ja: ChatMessage["ja"] = null;
      try {
        const body = stripJaMarks(splitTerms(src.content).body);
        const v = await askJson(
          {
            prefer: getSettings().chatModel,
            system: JA_VERSION_SYSTEM,
            maxTokens: tokenLimit("ja"),
            label: "ja",
            messages: [{ role: "user", content: body }],
          },
          (t) => {
            const o = parseJson<any>(t);
            if (!String(o.ja ?? "").trim()) throw new FormatError("缺少日文版內容（ja）");
            return o;
          },
        );
        ja = {
          text: String(v.ja).trim(),
          speech: (Array.isArray(v.speech) ? v.speech : []).map((x: unknown) => String(x ?? "").trim()).filter(Boolean),
          terms: (Array.isArray(v.terms) ? v.terms : []).filter((t: any) => t && typeof t.ja === "string" && typeof t.reading === "string"),
        };
        // 從資料庫讀最新的對話再寫回，內容變了就不寫（之後按朗讀會再產生）
        if (owner) {
          await serial(async () => {
            const cur = await api.chatGet(owner);
            const msgs = (cur?.messages ?? []) as ChatMessage[];
            if (cur && msgs[i]?.content === src.content) {
              await api.chatSave({ ...cur, messages: msgs.map((m, k) => (k === i ? { ...m, ja } : m)) });
            }
          });
        }
        return ja;
      } catch (e: any) {
        JA_FAILED.set(key, String(e?.message ?? e));
        ja = null;
        return null;
      } finally {
        JA_JOBS.delete(key);
        JA_LISTENERS.forEach((f) => f({ chatId: owner, index: i, content: src.content, ja }));
      }
    })();
    JA_JOBS.set(key, job);
    rerender((n) => n + 1);
    return job;
  };

  const toggleSpeak = async (i: number) => {
    stopMine();
    if (playing === i) return;
    const my = speakRef.current;
    setPlaying(i);
    const ja = await makeJa(i);
    if (my !== speakRef.current) return;
    if (!ja?.speech.length) {
      setPlaying((p) => (p === i ? null : p));
      return;
    }
    speakAll(ja.speech.map(chatSpeechText), () => setPlaying((p) => (p === i ? null : p)));
  };

  /** 正在顯示（或準備）日文版；產生失敗時算中文，再按一次就是重試 */
  const jaShown = (i: number) => showJa.includes(i) && (!!messages[i]?.ja || jaPending(i));
  const toggleJa = (i: number) => {
    if (jaShown(i)) setShowJa((s) => s.filter((x) => x !== i));
    else {
      setShowJa((s) => [...s.filter((x) => x !== i), i]);
      makeJa(i);
    }
  };

  const bubbleBody = (m: ChatMessage, i: number) => {
    const ja = jaShown(i);
    // 日文版還在準備時，朗讀與日本語切換都先不能按
    const wait = jaPending(i);
    return (
      <>
        {jaOn && ja && m.ja ? <Markdown text={m.ja.text} jaTerms={m.ja.terms} /> : jaOn && ja && wait ? <Dots /> : <Markdown text={m.content} />}
        {jaOn && !m.truncated && <div className="msg-actions">
          <button className={`msg-act${playing === i ? " on" : ""}`} onClick={() => toggleSpeak(i)} disabled={wait} title={wait ? "日文版準備中" : "用日文朗讀這則回覆"}>
            <Icon name={playing === i ? "stop" : "volume"} size={14} /> {playing === i ? "停止" : "朗讀"}
          </button>
          <button className={`msg-act${ja ? " on" : ""}`} onClick={() => toggleJa(i)} disabled={wait} title={wait ? "日文版準備中" : ja ? "切回中文" : "切換成日文版"}>
            <Icon name="globe" size={14} /> {ja ? "中文" : "日本語"}
          </button>
          {wait && <span className="muted small ja-wait"><span className="spin-dot" aria-hidden />日文版準備中…</span>}
          {jaFailed(i) && !wait && (
            <span className="ja-fail small" title={JA_FAILED.get(jaKey(i))}>
              <Icon name="alert" size={13} /> 日文版沒有產生出來（{(JA_FAILED.get(jaKey(i)) ?? "").split("\n")[0]}），再按一次「朗讀」或「日本語」重試
            </span>
          )}
        </div>}
        {m.truncated && i === messages.length - 1 && streaming === null && (
          <div className="msg-truncated">
            <span className="muted small">回覆達到輸出上限，被截斷了。</span>
            <button className="msg-act" onClick={continueReply} title="從斷掉的地方接著寫">
              <Icon name="refresh" size={14} /> 繼續生成
            </button>
          </div>
        )}
      </>
    );
  };

  /**
   * 串流一則回覆。msgs 是畫面上的對話（最後一則是使用者的問題）；
   * prefix 是被截斷或中斷、要接著寫的那則回覆（使用者 2026-12-15 要求「繼續生成」）。
   */
  const reply = async (msgs: ChatMessage[], prefix = "") => {
    const known = messages;
    const orig = prefix ? known[msgs.length] : undefined;
    busy.current = true;
    stick.current = true;
    setMessages(msgs);
    setError(null);
    setStreaming(prefix);
    const c = new AbortController();
    ctl.current = c;
    let acc = prefix;
    let final = msgs;
    let complete = false;
    let ctx = baseCtx;
    try {
      if (getContext) ctx = (await getContext().catch(() => null)) ?? baseCtx;
      ctxRef.current = ctx;
      // 取得背景時就按了停止（或離開）：不要再送出
      if (c.signal.aborted) throw new DOMException("已取消", "AbortError");
      const search = getSettings().webSearch;
      const base = search ? `${ASSISTANT_SYSTEM}\n\n${SEARCH_RULES}` : ASSISTANT_SYSTEM;
      const system = ctx ? `${base}\n\n使用者正在看下面這個詞條，問題多半和它有關，回答時以這些內容為準：\n${ctx}` : base;
      const route = new Route();
      for (;;) {
        const apiMsgs = msgs.map((m) => ({ role: m.role, content: m.content }));
        if (acc.trim()) {
          // 接著寫：把寫到一半的回覆和一句指示送回去（新模型不支援直接續寫 assistant 訊息）
          apiMsgs.push(
            { role: "assistant", content: acc },
            { role: "user", content: "（你上一則回覆還沒寫完就中斷了。請從斷掉的地方直接接著寫下去：不要重複已經寫過的內容、不要加開場白，句子斷在一半就把它接完。）" },
          );
        }
        try {
          await streamAI({
            prefer: getSettings().chatModel,
            route,
            system,
            messages: apiMsgs,
            maxTokens: tokenLimit("chat"),
            label: "chat",
            search: search && !prefix,
            onSearch: (s) => setSearching(s || "相關資料"),
            signal: c.signal,
            onDelta: (d) => {
              acc += d;
              setSearching(null);
              setStreaming(acc);
            },
          });
          break;
        } catch (e) {
          // 寫到一半失敗、還有沒試過的模型：馬上請它從斷掉的地方接著寫
          if (!canResume(e, route, c.signal)) throw e;
        }
      }
      if (acc.trim() === prefix.trim()) throw new Error("AI 沒有回覆任何內容。可以再試一次，或換一個模型。");
      final = [...msgs, { role: "assistant", content: acc }];
      complete = true;
    } catch (e: any) {
      if (e?.name === "TruncatedError" && acc.trim()) {
        lastCut = self;
        // 被輸出上限截斷：保留內容，回覆下方顯示「繼續生成」
        final = [...msgs, { role: "assistant", content: acc, truncated: true }];
      } else {
        // 接著寫時失敗：沒有新內容就還原原本那則，被截斷的仍然可以再按「繼續生成」
        if (orig && acc === prefix) final = [...msgs, orig];
        else if (orig?.truncated) final = [...msgs, { role: "assistant", content: acc, truncated: true }];
        else if (acc.trim()) final = [...msgs, { role: "assistant", content: markInterrupted(acc) }];
        if (e?.name !== "AbortError") setError(String(e?.message ?? e));
      }
    }
    busy.current = false;
    setStreaming(null);
    setSearching(null);
    if (dropped.current === c) return setError(null); // 對話在串流中被刪除
    setMessages(final);
    msgsRef.current = final;
    // 存好之後在背景產生日文版（朗讀與切換用），失敗不影響對話
    const answer = final[final.length - 1];
    serial(() => save(known, final, ctx))
      .then(() => {
        const i = msgsRef.current.findIndex((m) => m === answer);
        if (complete && i >= 0 && getSettings().zakoJa) makeJa(i);
      })
      .catch(() => {});
  };

  const send = async () => {
    const q = draft.trim();
    if (!q || streaming !== null) return;
    setDraft("");
    await reply([...messages, { role: "user", content: q }]);
  };

  /** 被截斷的最後一則回覆：接著寫，接在同一則後面。 */
  const continueReply = () => {
    const last = messages[messages.length - 1];
    if (streaming !== null || last?.role !== "assistant" || !last.truncated) return;
    reply(messages.slice(0, -1), last.content);
  };
  /** 失敗後重試：還沒有回覆就重送問題，寫到一半的從斷掉的地方接著寫。 */
  const retry = () => {
    const last = messages[messages.length - 1];
    if (streaming !== null || !last) return;
    if (last.role === "user") reply(messages);
    else if (last.truncated) continueReply();
    else if (last.content.endsWith(INTERRUPTED)) reply(messages.slice(0, -1), last.content.slice(0, -INTERRUPTED.length));
  };
  const hasPartial = messages[messages.length - 1]?.role === "assistant";
  // 截斷彈窗的「繼續生成」（使用者 2026-12-15 規格 F）
  const contRef = useRef(continueReply);
  contRef.current = continueReply;
  useEffect(() => {
    const f = () => {
      if (lastCut === self) contRef.current();
    };
    window.addEventListener("chat-continue", f);
    return () => window.removeEventListener("chat-continue", f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="chat-view" ref={root}>
      <div
        className="chat"
        ref={scroller}
        onScroll={(e) => {
          const t = e.currentTarget;
          stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60;
        }}
      >
        {!messages.length && streaming === null && empty}
        {messages.map((m, i) =>
          m.role === "assistant" && !compact ? (
            <div key={i} className="msg-row">
              <Zako size={34} still />
              <div className="bubble assistant">{bubbleBody(m, i)}</div>
            </div>
          ) : (
            <div key={i} className={`bubble ${m.role}`}>
              {m.role === "assistant" ? bubbleBody(m, i) : m.content}
            </div>
          ),
        )}
        {streaming !== null && (
          <div className={compact ? "" : "msg-row"}>
            {!compact && <Zako size={34} />}
            <div className="bubble assistant">
              {streaming ? <Markdown text={streaming} /> : null}
              {searching && <div className="search-status"><Icon name="search" size={14} /> 正在網路搜尋：{searching}</div>}
              <Dots />
            </div>
          </div>
        )}
        {error && streaming === null && (
          <GenFailure
            error={error}
            retry={retry}
            title={hasPartial ? "回覆寫到一半中斷了" : "這則回覆沒有產生出來"}
            note={hasPartial ? "已寫好的部分都保留著，可以從斷掉的地方接著寫。" : "你的問題保留著，按重試就會再問一次。"}
            retryLabel={hasPartial ? "接著寫" : "重試"}
            compact
          />
        )}
      </div>
      <Composer
        value={draft}
        onChange={setDraft}
        onSend={send}
        onStop={() => ctl.current?.abort()}
        streaming={streaming !== null}
        placeholder={compact ? "輸入問題，Enter 送出" : undefined}
        tools={<ModelPicker compact={compact} onManage={onManageModels} />}
      />
    </div>
  );
}

/** 輸入框裡的模型選單：從「使用順序」挑這次聊天優先用的模型，其餘照順序備援。 */
function ModelPicker({ compact, onManage }: { compact?: boolean; onManage?: () => void }) {
  const s = useSettings();
  const chain = s.chain.filter((m) => m.model.trim());
  if (!chain.length) {
    return onManage ? (
      <button type="button" className="link-btn small" onClick={onManage}>設定模型</button>
    ) : null;
  }
  const key = (m: { provider: string; model: string }) => `${m.provider}|${m.model}`;
  const cur = s.chatModel && chain.some((m) => key(m) === key(s.chatModel!)) ? s.chatModel : chain[0];
  return (
    <Dropdown
      className={`model-dd${compact ? " compact" : ""}`}
      up
      title="選擇模型（失敗時照設定的使用順序改用下一個）"
      value={key(cur)}
      options={chain.map((m) => ({ value: key(m), label: m.model, hint: providerName(m.provider) }))}
      onChange={(v) => {
        const m = chain.find((x) => key(x) === v);
        if (m) saveSettings({ chatModel: m });
      }}
      footer={
        onManage && (
          <button type="button" className="btn ghost small" onClick={onManage}>
            <Icon name="settings" size={14} /> 管理模型與使用順序
          </button>
        )
      }
    />
  );
}
