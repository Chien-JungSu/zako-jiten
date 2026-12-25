import { lyricsContext } from "../lib/lyrics";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, Entry } from "../lib/api";
import { Core, parseDetail } from "../lib/lookup";
import { toTrad } from "../lib/zh";
import { AskSamples, ChatView } from "./ChatView";
import { Icon } from "./Icons";
import { Zako } from "./Zako";
import { useEscape } from "../lib/modal";
import { getSettings } from "../lib/settings";

export const LABELS: Record<string, string> = {
  explanation: "說明",
  kanji: "漢字",
  examples: "例句",
  synonyms: "近義詞",
  antonyms: "反義詞",
  related: "延伸詞彙",
  forms: "形態變化",
  collocations: "常見搭配",
  tip: "學習小提醒",
  breakdown: "逐段拆解",
  grammar: "文法重點",
  nuance: "語感提醒",
  formation: "接續與變化",
  similar: "相近與相反的句型",
};

/** 把目前詞條的內容整理成給 AI 的背景（核心欄位＋已生成的詳細內容）。 */
export function entryContext(entry: Entry<Core>): string {
  if ((entry.kind as string) === "lyrics") return lyricsContext(entry);
  const c = entry.core;
  const lines: string[] = [];
  if (c.kind === "word") {
    lines.push(`單字：${c.headword}（讀音 ${c.reading}，${c.pos}${c.jlpt ? `，JLPT ${c.jlpt}` : ""}）`);
    lines.push(`核心意思：${toTrad(c.meaning)}`);
  } else if (c.kind === "grammar") {
    lines.push(`文法句型：${c.pattern}（讀音 ${c.reading.replace(/\s+/g, "")}${c.jlpt ? `，JLPT ${c.jlpt}` : ""}）`);
    lines.push(`核心意思：${toTrad(c.meaning)}`);
    if (c.connection) lines.push(`接續：${c.connection}`);
  } else {
    lines.push(`句子：${c.japanese}`);
    lines.push(`中文：${toTrad(c.chinese)}`);
    if (c.alternative) lines.push(`另一種說法：${c.alternative}`);
  }
  if (c.special_note) lines.push(`${c.tags?.join("・") || "特殊"}說明：${toTrad(c.special_note)}`);
  if (entry.detail) {
    const { sections } = parseDetail(entry.detail.replace("<!--partial-->", ""));
    sections.forEach((s, type) => {
      const body = "items" in s && Array.isArray(s.items)
        ? JSON.stringify(s.items, (k, v) => (k === "tokens" || k === "terms" ? undefined : v))
        : String(s.text ?? "");
      if (body && body !== "[]") lines.push(`${LABELS[type] ?? type}：${body}`);
    });
  }
  const text = lines.join("\n");
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

/**
 * 詞條右下角的圓形按鈕：展開即時詢問視窗，不離開詞條。
 * 同一個詞條的對話存成一段，問ZAKO先生頁的對話紀錄也看得到。
 */
/**
 * 浮動按鈕的水平位置：放在詞條卡右邊界與捲軸左邊界的中點；空間不夠（窄視窗）時回到 CSS 預設位置。
 * 同時回報捲動容器是否已往下捲（顯示「回到頂端」）。
 */
function useFabPlacement(btn: React.RefObject<HTMLElement | null>) {
  const [right, setRight] = useState<number | null>(null);
  const [scrolled, setScrolled] = useState(false);
  useLayoutEffect(() => {
    const el = btn.current;
    const result = el?.closest<HTMLElement>(".result");
    const scroller = el?.closest<HTMLElement>(".content");
    if (!el || !result) return;
    // 詞條卡會被換掉（歌詞卡由骨架換成內容、重查後換成新版本），所以每次都重新找，
    // 不能沿用掛載時的那張：舊卡脫離畫面後量到的右邊界是 0，按鈕會跑到頁面中間
    let card: HTMLElement | null = null;
    const ro = new ResizeObserver(() => place());
    const place = () => {
      const now = result.querySelector<HTMLElement>(".card");
      if (now !== card) {
        if (card) ro.unobserve(card);
        card = now;
        if (card) ro.observe(card);
      }
      if (!card || !card.isConnected) return setRight(null);
      // 右邊界：捲動容器內側（不含捲軸）；沒有捲動容器時用視窗
      const edge = scroller ? scroller.getBoundingClientRect().left + scroller.clientWidth : window.innerWidth;
      const rect = card.getBoundingClientRect();
      if (!rect.width) return setRight(null);
      const gap = edge - rect.right;
      const size = el.offsetWidth;
      // 中點要放得下整顆按鈕（兩邊各留 12px），否則用預設
      setRight(gap >= size + 24 ? Math.round(window.innerWidth - (rect.right + gap / 2) - size / 2) : null);
    };
    const onScroll = () => setScrolled((scroller?.scrollTop ?? 0) > 480);
    place();
    onScroll();
    // 串流中 DOM 變動很頻繁：一個畫格只量一次
    let raf = 0;
    const mo = new MutationObserver(() => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), place()));
    });
    mo.observe(result, { childList: true, subtree: true });
    window.addEventListener("resize", place);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", place);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [btn]);
  const toTop = () => btn.current?.closest<HTMLElement>(".content")?.scrollTo({ top: 0, behavior: "smooth" });
  return { right, scrolled, toTop };
}

/** 浮動視窗空白時的詢問範例（點了填進輸入框）。 */
function askSamples(e: Entry<Core>): string[] {
  if ((e.kind as string) === "lyrics") return ["這首歌裡哪一句最難？幫我拆解", "副歌的文法再講詳細一點", "這首歌適合什麼程度的人學？"];
  const c = e.core;
  if (c.kind === "grammar") return [`「${c.pattern}」和相近的句型差在哪？`, `用「${c.pattern}」幫我造三個句子`, `我造的句子對嗎：`];
  if (c.kind === "sentence") return ["這句話換成口語要怎麼說？", "這句話裡的文法再講詳細一點", "可以換成更禮貌的說法嗎？"];
  const w = c.headword;
  if (c.tags?.includes("作品名稱")) return [`「${w}」的名字是什麼意思？`, `「${w}」相關的常見用語有哪些？`];
  return [`「${w}」和近義詞差在哪？`, `用「${w}」幫我造三個句子`, `我造的句子對嗎：`];
}

/** 打開詞條時的隨機問候（銀髮小惡魔ZAKO先生的口吻）；{w} 換成詞條。 */
const GREETINGS = [
  "ふふん，又來查「{w}」了？看不懂的地方就問我吧。",
  "「{w}」嗎……哼，這種程度ZAKO先生閉著眼都會教喔。",
  "欸欸，盯著「{w}」發呆的話，不如點我一下？",
  "要我陪你把「{w}」講到懂嗎？才、才不是因為閒喔。",
  "ほらね，又遇到不會的了吧？ZAKO先生在這裡喔～",
  "今天也很認真嘛……えらいえらい。有問題就叫我。",
  "例句看完了嗎？想自己造句的話，我幫你改♡",
  "「{w}」的近義詞分不清？ふふん，問我就對了。",
  "偷偷告訴你，多問幾次記得比較牢喔。",
  "別一個人煩惱啦～點我，ZAKO先生大發慈悲教你。",
  "哼，查完就走？至少問我一題再走嘛。",
  "這個詞的用法有陷阱喔……想知道的話就點我♡",
  "累了的話休息一下也沒關係，ZAKO先生會等你。",
  "ふふん，讓我看看你今天學了什麼～",
];
const GREET_COOLDOWN = 60_000;
const GREET_SHOW_MS = 5_000;
let lastGreetAt = 0;
let lastGreetIdx = -1;

function pickGreeting(word: string): string {
  let i = Math.floor(Math.random() * GREETINGS.length);
  if (i === lastGreetIdx) i = (i + 1) % GREETINGS.length;
  lastGreetIdx = i;
  const w = word.length > 12 ? `${word.slice(0, 12)}…` : word;
  return GREETINGS[i].replace("{w}", w);
}

/**
 * 打開詞條時，浮動按鈕上方跳出一句問候，約 5 秒後淡出；滑鼠移上去暫停計時，點了打開對話。
 * 有冷卻時間（連續換詞條不會一直跳），設定可關。
 */
function useGreeting(entryId: number, word: string, open: boolean) {
  const [text, setText] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const left = useRef(GREET_SHOW_MS);
  const started = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const clear = () => window.clearTimeout(timer.current);
  const hide = () => {
    clear();
    setLeaving(true);
    timer.current = window.setTimeout(() => {
      setText(null);
      setLeaving(false);
    }, 300);
  };
  const run = (ms: number) => {
    clear();
    left.current = ms;
    started.current = Date.now();
    timer.current = window.setTimeout(hide, ms);
  };
  useEffect(() => {
    setText(null);
    setLeaving(false);
    if (!getSettings().zakoGreeting || Date.now() - lastGreetAt < GREET_COOLDOWN) return;
    const t = window.setTimeout(() => {
      lastGreetAt = Date.now();
      setText(pickGreeting(word));
      run(GREET_SHOW_MS);
    }, 700);
    return () => {
      window.clearTimeout(t);
      clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryId]);
  useEffect(() => {
    if (open && text) {
      clear();
      setText(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return {
    text,
    leaving,
    pause: () => {
      clear();
      setLeaving(false); // 正在淡出時移上去：恢復顯示，不要留著看不見的泡泡擋住點擊
      left.current = Math.max(800, left.current - (Date.now() - started.current));
    },
    resume: () => run(left.current),
    dismiss: () => {
      clear();
      setText(null);
    },
  };
}

export function ZakoFab({
  entry,
  open,
  setOpen,
  prefill,
}: {
  entry: Entry<Core>;
  open: boolean;
  setOpen: (v: boolean) => void;
  /** 從「問ZAKO先生」入口帶進來、要填進輸入框的詢問範例 */
  prefill?: { text: string; n: number } | null;
}) {
  useEscape(open, () => setOpen(false));
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => {
    if (prefill) setFill(prefill);
  }, [prefill]);
  const fab = useRef<HTMLButtonElement>(null);
  const { right, scrolled, toTop } = useFabPlacement(fab);
  const pos = right === null ? undefined : { right };
  const [chatId, setChatId] = useState<number | null | undefined>(undefined);
  // 每次打開都重新找：對話可能已在問ZAKO先生頁刪除（id 會被新的對話沿用）
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setChatId(undefined);
    api
      .chatForEntry(entry.id)
      .then((c) => alive && setChatId(c?.id ?? null))
      .catch(() => alive && setChatId(null));
    return () => {
      alive = false;
    };
  }, [entry.id, open]);
  const title = entry.title;
  const greet = useGreeting(entry.id, title, open);
  // 問候泡泡貼在浮動按鈕正上方、右緣對齊
  // 泡泡盡量往右靠（少蓋到詞條），尾巴指向按鈕中心
  const [bubblePos, setBubblePos] = useState<React.CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!greet.text || !fab.current) return;
    const r = fab.current.getBoundingClientRect();
    const fromRight = Math.min(window.innerWidth - r.right, 14);
    const tail = window.innerWidth - (r.left + r.width / 2) - fromRight - 5;
    setBubblePos({ right: fromRight, bottom: window.innerHeight - r.top + 12, ["--tail" as string]: `${Math.max(14, tail)}px` });
  }, [greet.text, right]);
  return (
    <>
      {greet.text && !open && (
        <div
          className={`zako-greet${greet.leaving ? " leaving" : ""}`}
          style={bubblePos ?? { visibility: "hidden" }}
          role="status"
          onMouseEnter={greet.pause}
          onMouseLeave={greet.resume}
        >
          <button
            className="zako-greet-body"
            onClick={() => {
              greet.dismiss();
              setOpen(true);
            }}
            title="點一下問ZAKO先生"
          >
            {greet.text}
          </button>
          <button className="zako-greet-x" onClick={greet.dismiss} title="關閉" aria-label="關閉問候">
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {open && (
        <div className="zako-panel" role="dialog" aria-label="問ZAKO先生" style={pos && window.innerWidth > 640 ? { right: Math.max(12, right!) } : undefined}>
          <div className="zako-head">
            <Zako size={40} />
            <div className="zako-title">
              <b>問ZAKO先生</b>
              <span className="muted">關於「{title}」</span>
            </div>
            <button className="icon-btn" onClick={() => setOpen(false)} title="收起">
              <Icon name="x" size={17} />
            </button>
          </div>
          {chatId !== undefined && (
            <ChatView
              chatId={chatId}
              entryId={entry.id}
              getContext={async () => entryContext(((await api.get(entry.id)) as Entry<Core> | null) ?? entry)}
              title={title}
              draftId={`entry-${entry.id}`}
              onSaved={(id) => setChatId(id)}
              compact
              prefill={fill}
              empty={
                <div className="zako-empty">
                  <AskSamples
                    samples={askSamples(entry)}
                    onPick={(q) => setFill({ text: q, n: Date.now() })}
                    info={<>想知道「{title}」的什麼都可以問：用法差異、造句、改錯…點一下範例會填進輸入框，可以改了再送出。</>}
                  />
                </div>
              }
            />
          )}
        </div>
      )}
      {scrolled && !open && (
        <button className="to-top" style={pos} onClick={toTop} title="回到最上面" aria-label="回到最上面">
          <Icon name="arrowUp" size={20} />
        </button>
      )}
      <button
        ref={fab}
        style={pos}
        className={`zako-fab${open ? " on" : ""}`}
        onClick={() => setOpen(!open)}
        title={open ? "收起" : "問ZAKO先生這個詞"}
        aria-label="問ZAKO先生"
      >
        <Zako size={60} />
        {open && <span className="zako-fab-x"><Icon name="x" size={13} /></span>}
      </button>
    </>
  );
}
