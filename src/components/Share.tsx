import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toPng } from "html-to-image";
import { invoke } from "@tauri-apps/api/core";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, Entry } from "../lib/api";
import { isLinux } from "../lib/platform";
import { Core, GrammarCore, knownTerms, parseDetail, SentenceCore, WordCore } from "../lib/lookup";
import { fitSize } from "../lib/kana";
import { furigana, romaji } from "../lib/furigana";
import { Ruby } from "./Ruby";
import { Pitch } from "./Pitch";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icons";
import { clean, Ja, Prose, usesHeadword, zh } from "./Detail";
import { headwordRuby } from "./TokenLine";

const APP_URL = "https://github.com/Chien-JungSu/zako-jiten";

type Mode = "full" | "brief";

/** 取前 n 個字；以字元為單位，不把「𠮷」這類擴充漢字切成一半（切壞的字會讓網址編碼失敗）。 */
const cut = (s: string, n: number, tail = "") => {
  const a = Array.from(s);
  return a.length > n ? a.slice(0, n).join("") + tail : s;
};

/** 條目的標題文字（檔名與貼文文字用）。 */
function titleOf(c: Core): string {
  if (c.kind === "sentence") return (c as SentenceCore).direction?.startsWith("中") ? zh((c as SentenceCore).chinese) : clean((c as SentenceCore).japanese);
  if (c.kind === "grammar") return clean((c as GrammarCore).pattern);
  return clean((c as WordCore).headword);
}

/** 貼到社群的文字：詞條、意思與 App 名稱。 */
export function shareText(c: Core): string {
  const short = cut(titleOf(c), 40, "…");
  const meaning = c.kind === "sentence" ? (c as SentenceCore).direction?.startsWith("中") ? clean((c as SentenceCore).japanese) : zh((c as SentenceCore).chinese) : zh((c as WordCore).meaning);
  const m = cut(meaning, 60, "…");
  return `「${short}」${m ? `：${m}` : ""}\n#日文學習 #ZAKO辞典 ${APP_URL}`;
}

/** 社群網站的發文頁。網頁不能替使用者附上圖片，所以先把圖片複製起來，再打開發文頁讓使用者貼上。 */
export const SOCIAL = [
  { id: "x", name: "X", url: (t: string) => `https://x.com/intent/post?text=${encodeURIComponent(t)}` },
  { id: "threads", name: "Threads", url: (t: string) => `https://www.threads.net/intent/post?text=${encodeURIComponent(t)}` },
  { id: "facebook", name: "Facebook", url: () => "https://www.facebook.com/" },
] as const;

function Tags({ core }: { core: Core }) {
  return (
    <div className="sc-tags">
      {core.kind !== "sentence" && core.jlpt && <span className="sc-tag jlpt">JLPT {core.jlpt}</span>}
      {core.kind === "grammar" && <span className="sc-tag">文法句型</span>}
      {core.kind === "sentence" && core.direction && <span className="sc-tag">{core.direction}</span>}
      {core.tags?.map((t) => (
        <span key={t} className="sc-tag special">{t}</span>
      ))}
    </div>
  );
}

function Examples({ items, terms }: { items: any[]; terms: ReturnType<typeof knownTerms> }) {
  if (!items.length) return null;
  return (
    <section className="sc-sec">
      <div className="sc-label">例句</div>
      {items.map((ex, i) => (
        <div key={i} className="sc-ex">
          <div className="sc-ex-ja jp"><Ja text={String(ex.ja ?? "")} reading={String(ex.reading ?? "").replace(/\s+/g, "")} /></div>
          {ex.zh && <div className="sc-ex-zh"><Prose text={ex.zh} terms={terms} /></div>}
        </div>
      ))}
    </section>
  );
}

function Tip({ text, terms, label = "學習小提醒" }: { text: unknown; terms: ReturnType<typeof knownTerms>; label?: string }) {
  if (!text) return null;
  return (
    <section className="sc-tip">
      <div className="sc-label">{label}</div>
      <p><Prose text={text} terms={terms} /></p>
    </section>
  );
}

/** 分享圖片的版面（固定 1080px 寬、亮色）。 */
export type ShareTheme = "light" | "dark";
const currentTheme = (): ShareTheme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

export function ShareCard({ entry, mode, logo, theme = "light" }: { entry: Entry<Core>; mode: Mode; logo: string | null; theme?: ShareTheme }) {
  const c = entry.core;
  const sections = parseDetail(entry.detail ?? "").sections;
  const terms = knownTerms(c, sections);
  const full = mode === "full";
  const examples = (sections.get("examples")?.items ?? []).filter((ex: any) => ex && ex.ja && usesHeadword(c, ex)).slice(0, 2);
  const tip = sections.get("tip")?.text;
  let body: React.ReactNode;
  if (c.kind === "sentence") {
    const s = c as SentenceCore;
    const zhToJa = s.direction?.startsWith("中");
    const ja = (
      <>
        <div className="sc-sent-ja jp" style={{ fontSize: fitSize(s.japanese, 52, 30, 10, 40) }}>
          {s.tokens?.length ? (
            <Ruby parts={s.tokens.flatMap((t: any) => furigana(String(t.text ?? ""), String(t.reading ?? "")))} />
          ) : (
            <Ja text={s.japanese} reading={s.reading?.replace(/\s+/g, "")} />
          )}
        </div>
        <div className="sc-romaji">{s.romaji || romaji(s.reading)}</div>
      </>
    );
    const zhText = <div className="sc-sent-zh" style={{ fontSize: fitSize(s.chinese, 44, 28, 10, 40) }}>{zh(s.chinese)}</div>;
    const grammar = ((sections.get("grammar")?.items ?? []) as any[]).filter((g) => g?.pattern).slice(0, 3);
    body = (
      <>
        <div className="sc-label">原文</div>
        {zhToJa ? zhText : ja}
        <div className="sc-label">譯文</div>
        {zhToJa ? ja : zhText}
        {full && grammar.length > 0 && (
          <section className="sc-sec">
            <div className="sc-label">文法重點</div>
            {grammar.map((g, i) => (
              <div key={i} className="sc-gram">
                <span className="sc-pill jp"><Ja text={clean(g.pattern)} /></span>
                <span><Prose text={g.explain} terms={terms} /></span>
              </div>
            ))}
          </section>
        )}
        {full && <Tip text={sections.get("nuance")?.text} terms={terms} label="語感提醒" />}
      </>
    );
  } else if (c.kind === "grammar") {
    const g = c as GrammarCore;
    const kana = g.reading.replace(/\s+/g, "");
    body = (
      <>
        <h1 className="sc-head jp" style={{ fontSize: fitSize(g.pattern, 96, 48, 6, 16) }}>
          <Ja text={g.pattern} reading={kana} />
        </h1>
        {kana && <div className="sc-reading jp">{kana}</div>}
        {g.connection && <div className="sc-conn"><b>接續</b><span><Prose text={g.connection} terms={terms} /></span></div>}
        <div className="sc-meaning" style={{ fontSize: fitSize(g.meaning, 46, 30, 10, 40) }}>{zh(g.meaning)}</div>
        {full && <Examples items={examples} terms={terms} />}
        {full && <Tip text={tip} terms={terms} />}
      </>
    );
  } else {
    const w = c as WordCore;
    body = (
      <>
        <h1 className="sc-head jp" style={{ fontSize: fitSize(w.headword, 104, 48, 3, 14) }}>
          <Ruby parts={headwordRuby(w)} />
        </h1>
        <div className="sc-pitch">
          <Pitch reading={w.reading} accent={w.accent} pos={w.pos} surface={w.headword} source={w.accent_src} />
        </div>
        <div className="sc-meaning" style={{ fontSize: fitSize(w.meaning, 48, 30, 8, 30) }}>{zh(w.meaning)}</div>
        {full && w.special_note && !!w.tags?.length && (
          <section className="sc-note">
            <div className="sc-label">{w.tags.join("・")}說明</div>
            <p><Prose text={w.special_note} terms={terms} /></p>
          </section>
        )}
        {full && <Examples items={examples} terms={terms} />}
        {full && <Tip text={tip} terms={terms} />}
      </>
    );
  }
  return (
    <div className={`share-card ${theme}`} data-kind={c.kind}>
      <Tags core={c} />
      {body}
      <footer className="sc-foot">
        {logo && <img src={logo} alt="" width={64} height={64} />}
        <div className="sc-brand">
          <b>ZAKO辞典</b>
          <span>日文智慧詞典</span>
        </div>
        <span className="sc-url">github.com/Chien-JungSu/zako-jiten</span>
      </footer>
    </div>
  );
}

/** 把側欄的 LOGO 轉成 data URL：產生圖片時不能再去讀檔。 */
let logoCache: Promise<string | null> | null = null;
function logoData(): Promise<string | null> {
  logoCache ??= new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement("canvas");
        cv.width = cv.height = 128;
        cv.getContext("2d")!.drawImage(img, 0, 0, 128, 128);
        resolve(cv.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = "/zako/logo.png";
  });
  return logoCache;
}

function dataUrlBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 複製 PNG 到剪貼簿（Linux 走後端 GTK 剪貼簿）。單字卡分享與模擬考成績分享共用。 */
export async function copyImage(bytes: Uint8Array) {
  const webCopy = async () => {
    const blob = new Blob([bytes as BlobPart], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  };
  if (isLinux()) {
    try {
      await api.shareImageCopy(bytes);
      return;
    } catch {
      await webCopy();
      return;
    }
  }
  try {
    await webCopy();
  } catch (e) {
    try {
      await api.shareImageCopy(bytes);
    } catch {
      throw e;
    }
  }
}

type Status = { kind: "ok" | "err"; text: string; path?: string } | null;

/** 分享視窗：預覽圖片，可存到「下載」、複製、或打開社群網站的發文頁。 */
export function ShareDialog({ entry: initial, onClose }: { entry: Entry<Core>; onClose: () => void }) {
  const [entry, setEntry] = useState(initial);
  const [mode, setMode] = useState<Mode>("full");
  const [logo, setLogo] = useState<string | null | undefined>(undefined);
  const [png, setPng] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState<Status>(null);
  const holder = useRef<HTMLDivElement>(null);
  const canNative = typeof navigator.canShare === "function";

  useEffect(() => {
    // 詳細內容可能剛串流完，讀資料庫裡最新的
    api.get(initial.id).then((e) => e && setEntry(e as Entry<Core>)).catch(() => {});
    logoData().then(setLogo);
  }, [initial.id]);

  // 圖片配色跟 App 目前的外觀（跟隨系統時是當下實際的深淺色），切換時重新產生
  const [theme, setTheme] = useState(currentTheme);
  useEffect(() => {
    const ob = new MutationObserver(() => setTheme(currentTheme()));
    ob.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => ob.disconnect();
  }, []);

  useEffect(() => {
    if (logo === undefined) return;
    let alive = true;
    setBusy(true);
    setStatus(null);
    (async () => {
      // 等振假名的辞典補標與重音推定畫完
      await wait(450);
      await document.fonts?.ready;
      const node = holder.current?.firstElementChild as HTMLElement | null;
      if (!node || !alive) return;
      try {
        const url = await toPng(node, { pixelRatio: 2, skipFonts: true, backgroundColor: getComputedStyle(node).backgroundColor });
        if (alive) setPng(url);
      } catch (e: any) {
        if (!alive) return;
        // 舊的圖片（例如切換前的「完整」）不能留著當成這次的結果下載
        setPng(null);
        setStatus({ kind: "err", text: `圖片產生失敗：${e?.message ?? e}` });
      } finally {
        if (alive) setBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [entry, mode, logo, theme]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const name = `ZAKO辞典-${cut(titleOf(entry.core), 40)}`;
  const save = async () => {
    if (!png) return;
    try {
      const path = await invoke<string>("share_image_save", dataUrlBytes(png), { headers: { "x-name": encodeURIComponent(name) } });
      setStatus({ kind: "ok", text: `已存到「下載」：${path.split(/[\\/]/).pop()}`, path });
    } catch (e: any) {
      setStatus({ kind: "err", text: String(e?.message ?? e) });
    }
  };
  const copy = async (then?: string) => {
    if (!png) return false;
    try {
      await copyImage(dataUrlBytes(png));
      setStatus({ kind: "ok", text: then ?? "圖片已複製，可以直接貼到聊天或貼文裡（Ctrl+V）。" });
      return true;
    } catch (e: any) {
      setStatus({ kind: "err", text: `複製失敗：${e?.message ?? e}。可以改用「下載圖片」。` });
      return false;
    }
  };
  const social = async (s: (typeof SOCIAL)[number]) => {
    if (await copy(`圖片已複製，在 ${s.name} 的發文框按 Ctrl+V 貼上圖片。`)) openUrl(s.url(shareText(entry.core))).catch(() => {});
  };
  const native = async () => {
    if (!png) return;
    const file = new File([dataUrlBytes(png) as BlobPart], `${name}.png`, { type: "image/png" });
    try {
      if (!navigator.canShare?.({ files: [file] })) throw new Error("這台電腦不支援");
      await navigator.share({ files: [file], text: shareText(entry.core) });
    } catch (e: any) {
      if (e?.name !== "AbortError") setStatus({ kind: "err", text: `無法開啟系統分享：${e?.message ?? e}` });
    }
  };

  return createPortal(
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="share-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal share-modal">
        <div className="share-top">
          <h2 id="share-title">分享圖片</h2>
          <Dropdown
            className="share-dd"
            ariaLabel="內容"
            value={mode}
            onChange={setMode}
            options={[
              { value: "full", label: "完整" },
              { value: "brief", label: "精簡" },
            ]}
          />
          <button className="icon-btn" onClick={onClose} title="關閉" aria-label="關閉">
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className={`share-preview${busy ? " busy" : ""}`}>
          {png ? <img src={png} alt="分享圖片預覽" /> : <div className="share-wait">{busy ? "產生圖片中…" : "沒有產生圖片"}</div>}
        </div>
        <div className="share-btns">
          <button className="btn primary" disabled={!png || busy} onClick={save}>
            <Icon name="download" size={16} /> 下載圖片
          </button>
          <button className="btn" disabled={!png || busy} onClick={() => copy()}>
            <Icon name="copy" size={16} /> 複製圖片
          </button>
          {canNative && (
            <button className="btn" disabled={!png || busy} onClick={native}>
              <Icon name="share" size={16} /> 系統分享…
            </button>
          )}
        </div>
        <div className="share-social">
          <span className="muted small">分享到</span>
          {SOCIAL.map((s) => (
            <button key={s.id} className="chip-btn" disabled={!png || busy} onClick={() => social(s)}>
              {s.name}
            </button>
          ))}
        </div>
        {status ? (
          <p className={`share-status ${status.kind}`}>
            {status.text}
            {status.path && (
              <button className="link-btn" onClick={() => revealItemInDir(status.path!).catch(() => {})}>打開資料夾</button>
            )}
          </p>
        ) : (
          <p className="muted small share-status">社群網站不能由其他程式直接附上圖片：按「分享到」會先複製圖片並打開發文頁，貼上（Ctrl+V）即可。LINE、Discord 等聊天軟體用「複製圖片」再貼上。</p>
        )}
      </div>
      {/* 產生圖片用的版面，放在畫面外 */}
      <div ref={holder} className="share-holder" aria-hidden="true">
        {logo !== undefined && <ShareCard entry={entry} mode={mode} logo={logo} theme={theme} />}
      </div>
    </div>,
    document.body,
  );
}

/** 卡片右上角的分享按鈕。 */
export function ShareButton({ entry }: { entry: Entry<Core> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="round-btn big" title="分享圖片" aria-label="分享圖片" onClick={() => setOpen(true)}>
        <Icon name="share" size={19} />
      </button>
      {open && <ShareDialog entry={entry} onClose={() => setOpen(false)} />}
    </>
  );
}
