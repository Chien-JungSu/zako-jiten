import { useCallback, useEffect, useState } from "react";
import { api, Chat, onDataChanged } from "../lib/api";
import { AskSamples, ChatView } from "./ChatView";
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

/** 問ZAKO先生：多段對話，全部存在本機，可單獨刪除；切換分頁不會清掉對話與打到一半的問題。 */
const HELLO_SAMPLES = ["「入る」和「入れる」差在哪？", "「〜てもいい」怎麼用？舉幾個例句", "幫我看這句日文對不對：", "「推し」是什麼意思？怎麼用？"];

export function Assistant({ goSettings }: { goSettings: () => void }) {
  const [list, setList] = useState<Chat[]>([]);
  const [current, setCurrent] = useState<number | null>(() => Number(localStorage.getItem(CURRENT)) || null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [showList, setShowList] = useState(false);
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);

  const refresh = useCallback(() => {
    api.chatList().then((l) => {
      setList(l);
      setCurrent((c) => (c != null && !l.some((x) => x.id === c) ? null : c));
    });
  }, []);
  useEffect(() => {
    migrateOldChat().then(refresh);
  }, [refresh]);
  useEffect(() => onDataChanged(refresh), [refresh]);
  useEffect(() => {
    if (current) localStorage.setItem(CURRENT, String(current));
    else localStorage.removeItem(CURRENT);
  }, [current]);

  const open = (id: number | null) => {
    setCurrent(id);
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
      <div className="assistant-body">
        <aside className={`chat-list${showList ? " open" : ""}`}>
          <button className="btn new-chat" onClick={() => open(null)}>
            <Icon name="plus" size={16} /> 新對話
          </button>
          {list.length === 0 && <p className="muted small">還沒有對話紀錄。</p>}
          <ul>
            {list.map((c) => (
              <li key={c.id} className={c.id === current ? "on" : ""}>
                {confirm === c.id ? (
                  <div className="chat-del">
                    <span>刪除「{c.title}」？</span>
                    <div className="chat-del-btns">
                    <button
                      className="btn small danger"
                      onClick={async () => {
                        await api.chatDelete(c.id);
                        if (current === c.id) setCurrent(null);
                        setConfirm(null);
                        refresh();
                      }}
                    >
                      刪除
                    </button>
                    <button className="btn small" onClick={() => setConfirm(null)}>取消</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button className="chat-item" onClick={() => open(c.id)}>
                      <span className="chat-title">
                        {c.entry_id != null && <Icon name="book" size={13} />} {c.title}
                      </span>
                      <span className="chat-time">{when(c.updated_at)}</span>
                    </button>
                    <button className="icon-btn" title="刪除對話" onClick={() => setConfirm(c.id)}>
                      <Icon name="trash" size={15} />
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </aside>
        <ChatView
          key={current ?? "new"}
          chatId={current}
          draftId={current ? `chat-${current}` : "new"}
          onManageModels={goSettings}
          onSaved={(id) => {
            if (id !== current) {
              localStorage.removeItem("draft:new");
              setCurrent(id);
            }
            refresh();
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
