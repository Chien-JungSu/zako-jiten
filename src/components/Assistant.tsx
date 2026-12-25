import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Chat, onDataChanged } from "../lib/api";
import { findSnippet, searchChats } from "../lib/chatSearch";
import { normalizeSearch } from "../lib/search";
import { AskSamples, ChatView, notifyChatChanged, onChatChanged } from "./ChatView";
import { Icon } from "./Icons";
import { Zako } from "./Zako";

const CURRENT = "chat-current";

/** 舊版只有一段對話存在 localStorage：第一次開啟時搬進資料庫。 */
async function migrateOldChat() {
  const raw = localStorage.getItem("chat");
  if (!raw) return;
  localStorage.removeItem("chat");
  try {
    const old = JSON.parse(raw);
    if (Array.isArray(old.messages) && old.messages.length) {
      const first = old.messages.find((m: any) => m.role === "user")?.content ?? "對話";
      await api.chatSave({ title: first.slice(0, 24), context: old.context ?? null, messages: old.messages });
    }
  } catch {
    /* 舊資料壞了就略過 */
  }
}

function when(t: number) {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("zh-TW", { month: "numeric", day: "numeric" });
}

/** 標題中符合搜尋的部分加上底色。 */
function Highlight({ text, query }: { text: string; query: string }) {
  const s = findSnippet(text, query, 999, 999);
  if (!s || !s.hit) return <>{text}</>;
  return (
    <>
      {s.pre}
      <mark>{s.hit}</mark>
      {s.post}
    </>
  );
}

/** 問ZAKO先生：多段對話，全部存在本機，可單獨刪除；切換分頁不會清掉對話與打到一半的問題。 */
const HELLO_SAMPLES = ["「入る」和「入れる」差在哪？", "「〜てもいい」怎麼用？舉幾個例句", "幫我看這句日文對不對：", "「推し」是什麼意思？怎麼用？"];

export function Assistant({ goSettings }: { goSettings: () => void }) {
  const [list, setList] = useState<Chat[]>([]);
  /** n：換到另一段對話時加一（重新建立聊天區）；新對話存檔後拿到 id 時不變，錯誤提示與草稿才不會不見 */
  const [view, setView] = useState(() => ({ id: Number(localStorage.getItem(CURRENT)) || null, n: 0 }));
  const current = view.id;
  const [confirm, setConfirm] = useState<number | null>(null);
  const [showList, setShowList] = useState(false);
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);
  const [query, setQuery] = useState("");
  /** 搜尋才需要訊息內容：有輸入時才載入全部對話，清單變動時重新載入 */
  const [full, setFull] = useState<Chat[] | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; text: string } | null>(null);

  const searching = normalizeSearch(query) !== "";
  const searchingRef = useRef(searching);
  searchingRef.current = searching;
  const refresh = useCallback(() => {
    // 搜尋中先留著舊結果，新的載入好才換，清單不會閃一下空白
    if (searchingRef.current) api.chatAll().then(setFull);
    else setFull(null);
    api.chatList().then((l) => {
      setList(l);
      setView((v) => (v.id != null && !l.some((x) => x.id === v.id) ? { id: null, n: v.n + 1 } : v));
    });
  }, []);
  useEffect(() => {
    if (searching && full == null) api.chatAll().then(setFull);
  }, [searching, full]);
  const hits = useMemo(
    () => (searching ? searchChats(full ?? [], query) : list.map((chat) => ({ chat, inTitle: false, snippet: null }))),
    [searching, full, list, query],
  );

  const saveRename = async () => {
    if (!renaming) return;
    const t = renaming.text.trim();
    setRenaming(null);
    const old = list.find((c) => c.id === renaming.id)?.title;
    if (!t || t === old) return;
    await api.chatRename(renaming.id, t);
    refresh();
  };
  useEffect(() => {
    migrateOldChat().then(refresh);
  }, [refresh]);
  useEffect(() => onDataChanged(refresh), [refresh]);
  useEffect(() => onChatChanged(refresh), [refresh]);
  useEffect(() => {
    if (current) localStorage.setItem(CURRENT, String(current));
    else localStorage.removeItem(CURRENT);
  }, [current]);

  const open = (id: number | null) => {
    setView((v) => (id != null && v.id === id ? v : { id, n: v.n + 1 }));
    setShowList(false);
    setConfirm(null);
  };

  return (
    <div className="assistant-page">
      <div className="assistant-head">
        <button className="icon-btn chats-toggle" onClick={() => setShowList((v) => !v)} title="對話紀錄">
          <Icon name="history" size={18} />
        </button>
        <Zako size={40} />
        <h2>問ZAKO先生</h2>
      </div>
      <div
        className="assistant-body"
        onMouseDown={(e) => {
          // 窄視窗的對話清單蓋在聊天上面：點清單外面就收起
          if (showList && !(e.target as HTMLElement).closest(".chat-list")) setShowList(false);
        }}
      >
        <aside className={`chat-list${showList ? " open" : ""}`}>
          <button className="btn new-chat" onClick={() => open(null)}>
            <Icon name="plus" size={16} /> 新對話
          </button>
          {list.length > 0 && (
            <div className="filter-box chat-search">
              <Icon name="search" size={15} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜尋對話" aria-label="搜尋對話" />
              {query && (
                <button className="icon-btn" title="清除" onClick={() => setQuery("")}>
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
          )}
          {list.length === 0 && <p className="muted small">還沒有對話紀錄。</p>}
          {searching && full != null && hits.length === 0 && <p className="muted small">找不到符合「{query.trim()}」的對話。</p>}
          <ul>
            {hits.map(({ chat: c, inTitle, snippet }, i) => (
              <li
                key={c.id}
                className={[c.id === current ? "on" : "", c.pinned ? "pinned" : "", c.pinned && !hits[i + 1]?.chat.pinned && i < hits.length - 1 ? "pin-last" : ""].filter(Boolean).join(" ")}
              >
                {confirm === c.id ? (
                  <div className="chat-del">
                    <span>刪除「{c.title}」？</span>
                    <div className="chat-del-btns">
                    <button
                      className="btn small danger"
                      onClick={async () => {
                        await api.chatDelete(c.id);
                        localStorage.removeItem(`draft:chat-${c.id}`);
                        setConfirm(null);
                        notifyChatChanged({ id: c.id, deleted: true });
                      }}
                    >
                      刪除
                    </button>
                    <button className="btn small" onClick={() => setConfirm(null)}>取消</button>
                    </div>
                  </div>
                ) : renaming?.id === c.id ? (
                  <div className="chat-rename">
                    <input
                      autoFocus
                      value={renaming.text}
                      maxLength={80}
                      aria-label="對話名稱"
                      onChange={(e) => setRenaming({ id: c.id, text: e.target.value })}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) saveRename();
                        if (e.key === "Escape" && !e.nativeEvent.isComposing) setRenaming(null);
                      }}
                      onBlur={saveRename}
                    />
                  </div>
                ) : (
                  <>
                    <button className="chat-item" onClick={() => open(c.id)}>
                      <span className="chat-title">
                        {c.pinned && <span className="chat-pin" title="已釘選"><Icon name="pin" size={13} filled /></span>}
                        {c.entry_id != null && <Icon name="book" size={13} />}
                        <span className="chat-title-text">{inTitle ? <Highlight text={c.title} query={query} /> : c.title}</span>
                      </span>
                      {snippet ? (
                        <span className="chat-snippet">
                          {snippet.pre}
                          <mark>{snippet.hit}</mark>
                          {snippet.post}
                        </span>
                      ) : (
                        <span className="chat-time">{when(c.updated_at)}</span>
                      )}
                    </button>
                    <div className="chat-acts">
                      <button
                        className={`icon-btn${c.pinned ? " on" : ""}`}
                        title={c.pinned ? "取消釘選" : "釘選到最上方"}
                        aria-pressed={!!c.pinned}
                        onClick={async () => {
                          await api.chatPin(c.id, !c.pinned);
                          refresh();
                        }}
                      >
                        <Icon name="pin" size={14} filled={!!c.pinned} />
                      </button>
                      <button className="icon-btn" title="重新命名" onClick={() => setRenaming({ id: c.id, text: c.title })}>
                        <Icon name="pencil" size={14} />
                      </button>
                      <button className="icon-btn" title="刪除對話" onClick={() => setConfirm(c.id)}>
                        <Icon name="trash" size={15} />
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </aside>
        <ChatView
          key={view.n}
          chatId={current}
          draftId={current ? `chat-${current}` : "new"}
          onManageModels={goSettings}
          onSaved={(id) => {
            if (id !== current) {
              // 等回覆時先打好的下一題，跟著搬到這段對話
              const d = localStorage.getItem("draft:new");
              if (d) localStorage.setItem(`draft:chat-${id}`, d);
              else localStorage.removeItem(`draft:chat-${id}`);
              localStorage.removeItem("draft:new");
              setView((v) => ({ ...v, id }));
            }
          }}
          prefill={fill}
          empty={
            <div className="zako-hello">
              <Zako size={120} />
              <AskSamples
                samples={HELLO_SAMPLES}
                onPick={(q) => setFill({ text: q, n: Date.now() })}
                info="ふふん，有什麼不懂的就問ZAKO先生吧。用法差異、語感、文法、造句或改錯都可以喔。點一下範例會填進輸入框，可以改了再送出。"
              />
            </div>
          }
        />
      </div>
    </div>
  );
}
