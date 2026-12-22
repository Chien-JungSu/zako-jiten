import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toPng } from "html-to-image";
import { invoke } from "@tauri-apps/api/core";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ExamRecord } from "../lib/api";
import { formatExamLabel } from "../lib/examBlueprint";
import type { ExamReview, ExamScore } from "../lib/examTypes";
import { Icon } from "./Icons";
import { SOCIAL, ShareTheme } from "./Share";

const APP_URL = "https://github.com/Chien-JungSu/zako-jiten";
const currentTheme = (): ShareTheme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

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

function shareText(exam: ExamRecord, score: ExamScore): string {
  const label = formatExamLabel(exam);
  const headline = score.scaled
    ? `${label} 模擬換算 ${score.total}/180（${score.passed ? "模擬合格" : "再接再厲"}）`
    : `${label} 正確率 ${score.rate}%（${score.correct}/${score.totalQuestions}）`;
  return `${headline}\n#JLPT #日文學習 #ZAKO辞典 ${APP_URL}`;
}

export function ExamShareCard({
  exam,
  score,
  review,
  mode,
  logo,
  theme,
}: {
  exam: ExamRecord;
  score: ExamScore;
  review?: ExamReview | null;
  mode: "full" | "brief";
  logo: string | null;
  theme: ShareTheme;
}) {
  return (
    <div className={`share-card sc-exam ${theme}`} data-kind="exam">
      <div className="sc-tags">
        <span className="sc-tag jlpt">JLPT {exam.level}</span>
        <span className="sc-tag">{exam.practice ? "練習模式" : "實戰模式"}</span>
        <span className={`sc-tag ${score.passed ? "sc-exam-pass" : "sc-exam-fail"}`}>
          {score.scaled
            ? score.passed
              ? "模擬合格"
              : score.failedCutoffs.length
                ? "未達單科基準"
                : "未達合格線"
            : score.rate >= 60
              ? "表現不錯"
              : "繼續加油"}
        </span>
      </div>

      <h1 className="sc-exam-title">{formatExamLabel(exam)}</h1>

      <div className="sc-exam-score-box">
        <div className="sc-exam-big">
          <b>{score.scaled ? score.total : `${score.rate}%`}</b>
          <span>{score.scaled ? `/ 180` : `（${score.correct} / ${score.totalQuestions} 題）`}</span>
        </div>
        <div className="sc-exam-sub">
          {score.scaled
            ? `模擬合格線 ${score.passTotal} 分・答對 ${score.correct}/${score.totalQuestions} 題（${score.rate}%）｜非官方 IRT 計分`
            : `總題數 ${score.totalQuestions} 題・答對 ${score.correct} 題`}
        </div>
      </div>

      {mode === "full" && (
        <>
          <section className="sc-sec">
            <div className="sc-label">{score.scaled ? "各評分大項" : "各考科正確率"}</div>
            <div className="sc-exam-bars">
              {score.scaled
                ? score.categories.map((c) => (
                    <div key={c.id} className="sc-exam-bar-row">
                      <div className="sc-exam-bar-head">
                        <span>{c.label}</span>
                        <b>
                          {c.score} / {c.maxScore}
                          {!c.passed ? "（未達標）" : ""}
                        </b>
                      </div>
                      <div className="sc-exam-bar-track">
                        <i style={{ width: `${Math.min(100, (c.score / c.maxScore) * 100)}%` }} />
                      </div>
                    </div>
                  ))
                : score.sections.map((s) => (
                    <div key={s.id} className="sc-exam-bar-row">
                      <div className="sc-exam-bar-head">
                        <span>{s.label}</span>
                        <b>
                          {s.correct} / {s.total}（{s.rate}%）
                        </b>
                      </div>
                      <div className="sc-exam-bar-track">
                        <i style={{ width: `${Math.min(100, s.rate)}%` }} />
                      </div>
                    </div>
                  ))}
            </div>
          </section>

          {review?.summary && (
            <section className="sc-tip">
              <div className="sc-label">ZAKO先生總評</div>
              <p>{review.summary.slice(0, 180)}</p>
            </section>
          )}
        </>
      )}

      <footer className="sc-foot">
        {logo && <img src={logo} alt="" width={64} height={64} />}
        <div className="sc-brand">
          <b>ZAKO辞典</b>
          <span>JLPT 模擬考</span>
        </div>
        <span className="sc-url">github.com/Chien-JungSu/zako-jiten</span>
      </footer>
    </div>
  );
}

/** 成績分享圖片視窗（沿用 Share.tsx 產生與儲存流程）。 */
export function ExamShareDialog({
  exam,
  score,
  review,
  onClose,
}: {
  exam: ExamRecord;
  score: ExamScore;
  review?: ExamReview | null;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"full" | "brief">("full");
  const [logo, setLogo] = useState<string | null | undefined>(undefined);
  const [png, setPng] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string; path?: string } | null>(null);
  const [theme, setTheme] = useState(currentTheme);
  const holder = useRef<HTMLDivElement>(null);
  const canNative = typeof navigator.canShare === "function";

  useEffect(() => {
    logoData().then(setLogo);
    const ob = new MutationObserver(() => setTheme(currentTheme()));
    ob.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => {
      ob.disconnect();
      window.removeEventListener("keydown", k);
    };
  }, [onClose]);

  useEffect(() => {
    if (logo === undefined) return;
    let alive = true;
    setBusy(true);
    setStatus(null);
    (async () => {
      await new Promise((r) => setTimeout(r, 250));
      await document.fonts?.ready;
      const node = holder.current?.firstElementChild as HTMLElement | null;
      if (!node || !alive) return;
      try {
        const url = await toPng(node, { pixelRatio: 2, skipFonts: true, backgroundColor: getComputedStyle(node).backgroundColor });
        if (alive) setPng(url);
      } catch (e: any) {
        if (alive) setStatus({ kind: "err", text: `圖片產生失敗：${e?.message ?? e}` });
      } finally {
        if (alive) setBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [exam, score, review, mode, logo, theme]);

  const fileName = `ZAKO辞典-${formatExamLabel(exam)}`.slice(0, 56);
  const save = async () => {
    if (!png) return;
    try {
      const path = await invoke<string>("share_image_save", dataUrlBytes(png), { headers: { "x-name": encodeURIComponent(fileName) } });
      setStatus({ kind: "ok", text: `已存到「下載」：${path.split(/[\\/]/).pop()}`, path });
    } catch (e: any) {
      setStatus({ kind: "err", text: String(e?.message ?? e) });
    }
  };
  const copy = async (then?: string) => {
    if (!png) return false;
    try {
      const blob = new Blob([dataUrlBytes(png) as BlobPart], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setStatus({ kind: "ok", text: then ?? "圖片已複製，可以直接貼到聊天或貼文裡（Ctrl+V）。" });
      return true;
    } catch (e: any) {
      setStatus({ kind: "err", text: `複製失敗：${e?.message ?? e}。可以改用「下載圖片」。` });
      return false;
    }
  };
  const social = async (s: (typeof SOCIAL)[number]) => {
    if (await copy(`圖片已複製，在 ${s.name} 的發文框按 Ctrl+V 貼上圖片。`)) openUrl(s.url(shareText(exam, score))).catch(() => {});
  };
  const native = async () => {
    if (!png) return;
    const file = new File([dataUrlBytes(png) as BlobPart], `${fileName}.png`, { type: "image/png" });
    try {
      if (!navigator.canShare?.({ files: [file] })) throw new Error("這台電腦不支援");
      await navigator.share({ files: [file], text: shareText(exam, score) });
    } catch (e: any) {
      if (e?.name !== "AbortError") setStatus({ kind: "err", text: `無法開啟系統分享：${e?.message ?? e}` });
    }
  };

  return createPortal(
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="exam-share-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal share-modal">
        <div className="share-top">
          <h2 id="exam-share-title">分享成績圖片</h2>
          <div className="seg" role="radiogroup" aria-label="內容">
            {(["full", "brief"] as const).map((m) => (
              <button key={m} role="radio" aria-checked={mode === m} className={`seg-btn${mode === m ? " on" : ""}`} onClick={() => setMode(m)}>
                {m === "full" ? "完整" : "精簡"}
              </button>
            ))}
          </div>
          <button className="icon-btn" onClick={onClose} title="關閉" aria-label="關閉">
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className={`share-preview${busy ? " busy" : ""}`}>
          {png ? <img src={png} alt="成績分享圖片預覽" /> : <div className="share-wait">產生圖片中…</div>}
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
        {status && (
          <p className={`share-status ${status.kind}`}>
            {status.text}
            {status.path && (
              <button className="link-btn" onClick={() => revealItemInDir(status.path!).catch(() => {})}>打開資料夾</button>
            )}
          </p>
        )}
      </div>
      <div ref={holder} className="share-holder" aria-hidden="true">
        {logo !== undefined && <ExamShareCard exam={exam} score={score} review={review} mode={mode} logo={logo} theme={theme} />}
      </div>
    </div>,
    document.body,
  );
}
