import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, ExamRecord } from "../lib/api";
import { ROLE_LABEL } from "../lib/examAudio";
import { buildQuestionNumbers, formatExamLabel, QTYPE_LABEL, SECTION_LABEL } from "../lib/examBlueprint";
import type { ExamAnswerState, ExamPaperData, ExamPassage, ExamQuestion, ExamReview, ExamScore } from "../lib/examTypes";
import { furigana } from "../lib/furigana";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icons";
import { Ruby } from "./Ruby";
import { zh } from "./Detail";

export interface ExamPdfOpts {
  theme: "light" | "dark";
  sheet: "review" | "blank";
  furigana: boolean;
  transcript: boolean;
  explain: boolean;
  review: boolean;
  onlyWrong: boolean;
}

const PDF_KEY = "examPdfOpts";
const PDF_DEFAULT: ExamPdfOpts = {
  theme: "light",
  sheet: "review",
  furigana: false,
  transcript: true,
  explain: true,
  review: true,
  onlyWrong: false,
};

function loadOpts(): ExamPdfOpts {
  try {
    const o = JSON.parse(localStorage.getItem(PDF_KEY) ?? "{}");
    return {
      ...PDF_DEFAULT,
      ...o,
      theme: o?.theme === "dark" ? "dark" : "light",
      sheet: o?.sheet === "blank" ? "blank" : "review",
    };
  } catch {
    return { ...PDF_DEFAULT };
  }
}

const PAGE_W = 793.7;
const PAGE_H = 1122.5;
const PAD_Y = 48;

/** 超過一頁的區塊（很長的讀解文章）由瀏覽器在行與行之間切開，每頁最多會空下約一行 */
const LINE_SLACK = 32;

/** 模擬分頁。tall：比一頁還高、只能拆開的區塊。 */
function paginateExam(root: HTMLElement): { starts: number[]; breaks: HTMLElement[]; tall: HTMLElement[] } {
  const top0 = root.getBoundingClientRect().top;
  const scale = root.getBoundingClientRect().height / root.offsetHeight || 1;
  const pos = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { top: (r.top - top0) / scale, bottom: (r.bottom - top0) / scale };
  };
  const blocks = [...root.querySelectorAll(".ep-head, .ep-sec-title, .ep-review, .ep-passage, .ep-q, .ep-foot")].map(
    (el) => ({ ...pos(el), el: el as HTMLElement, keep: el.matches(".ep-head, .ep-sec-title") }),
  );
  const cap = PAGE_H - PAD_Y * 2;
  const starts = [0];
  const breaks: HTMLElement[] = [];
  const tall: HTMLElement[] = [];
  let s = PAD_Y;
  blocks.forEach((b, k) => {
    const isTall = b.bottom - b.top > cap;
    const titleOnTop = blocks[k - 1]?.keep && blocks[k - 1].top <= s;
    if (b.bottom - s > cap && b.top > s && !(isTall && titleOnTop)) {
      // 標題不和下一塊分開；頁尾帶著前一塊，最後一頁不會只剩一行頁尾
      let j = k;
      if (b.el.matches(".ep-foot") && blocks[j - 1]?.top > s) j--;
      if (blocks[j - 1]?.keep && blocks[j - 1].top > s) j--;
      const head = blocks[j];
      breaks.push(head.el);
      starts.push(head.top - PAD_Y);
      s = head.top;
    }
    if (isTall) tall.push(b.el);
    while (b.bottom - s > cap) {
      s += cap - LINE_SLACK;
      starts.push(s - PAD_Y);
    }
  });
  return { starts, breaks, tall };
}

function PrintJa({ text, toks, withRuby, qtype }: { text: string; toks?: ExamQuestion["stemToks"]; withRuby: boolean; qtype?: ExamQuestion["qtype"] }) {
  if (!withRuby || !toks?.length) return <>{text}</>;
  let inside = false;
  return (
    <>
      {toks.map((k, i) => {
        if (k.t === "【") {
          inside = true;
          return <span key={i}>【</span>;
        }
        if (k.t === "】") {
          inside = false;
          return <span key={i}>】</span>;
        }
        if (qtype === "kanji_reading" && inside) return <span key={i}>{k.t}</span>;
        if (!k.r || !/[一-鿿]/.test(k.t)) return <span key={i}>{k.t}</span>;
        return <Ruby key={i} parts={furigana(k.t, k.r)} />;
      })}
    </>
  );
}

function ExamPrint({
  exam,
  data,
  answers,
  score,
  review,
  opts,
  preview,
  measure,
}: {
  exam: ExamRecord;
  data: ExamPaperData;
  answers: Record<string, ExamAnswerState>;
  score: ExamScore | null;
  review?: ExamReview | null;
  opts: ExamPdfOpts;
  preview?: boolean;
  measure?: boolean;
}) {
  const isReview = opts.sheet === "review";
  const examLabel = formatExamLabel(exam);
  const qNums = buildQuestionNumbers(data);
  return (
    <div className={`exam-print ${opts.theme}${preview ? " preview" : ""}${measure ? " preview measure" : ""}`} aria-hidden>
      <header className="ep-head">
        <h1>{examLabel}{opts.sheet === "blank" ? "（試題卷）" : "（試題與詳解）"}</h1>
        <div className="ep-meta">
          JLPT {exam.level}　｜　{exam.practice ? "練習模式" : "實戰模式"}
          {isReview && score
            ? score.scaled
              ? `　｜　模擬換算 ${score.total}/180（${score.passed ? "合格" : "未合格"}）`
              : `　｜　正確率 ${score.rate}%（${score.correct}/${score.totalQuestions}）`
            : ""}
        </div>
      </header>

      {isReview && opts.review && review?.summary && (
        <section className="ep-review">
          <h2>ZAKO先生總評</h2>
          <p>{zh(review.summary)}</p>
          {review.weaknesses.length > 0 && <div className="ep-meta">待加強：{review.weaknesses.join("、")}</div>}
        </section>
      )}

      {data.sections.map((sec) => {
        const qs = opts.onlyWrong
          ? sec.questions.filter((q) => answers[q.id]?.choice !== q.answer)
          : sec.questions;
        if (!qs.length) return null;
        const pMap = new Map<string, ExamPassage>(sec.passages.map((p) => [p.id, p]));
        const shownP = new Set<string>();
        return (
          <section key={sec.id} className="ep-sec">
            <h2 className="ep-sec-title">{SECTION_LABEL[sec.id]}（{qs.length} 題）</h2>
            {qs.map((q, qi) => {
              const p = q.passage_id ? pMap.get(q.passage_id) : undefined;
              const showP = p && !shownP.has(p.id);
              if (showP && p) shownP.add(p.id);
              const picked = answers[q.id]?.choice;
              const ok = picked === q.answer;
              const qno = qNums.byId.get(q.id);
              return (
                <div key={q.id}>
                  {showP && p && (
                    <div className="ep-passage">
                      {p.title && <div className="ep-p-title">{p.title}</div>}
                      <div className="ep-p-body jp">{p.text}</div>
                      {isReview && opts.explain && p.zh && <div className="ep-p-zh">{zh(p.zh)}</div>}
                    </div>
                  )}
                  <div className="ep-q">
                    <div className="ep-q-head">
                      <b>{qno ? `Q${qno}.` : `${qi + 1}.`} [{QTYPE_LABEL[q.qtype]}]</b>
                      {isReview && (
                        <span className={`ep-mark ${ok ? "ok" : "bad"}`}>
                          {ok ? "答對" : picked == null ? "未作答" : "答錯"}
                        </span>
                      )}
                    </div>
                    {q.prompt && <div className="ep-prompt">{q.prompt}</div>}
                    <div className="ep-stem jp">
                      <PrintJa text={q.stem} toks={q.stemToks} withRuby={opts.furigana} qtype={q.qtype} />
                    </div>
                    {isReview && opts.transcript && q.dialogue?.length && (
                      <div className="ep-transcript">
                        {q.dialogue.map((d, di) => (
                          <div key={di}>
                            <b>{ROLE_LABEL[d.speaker]}：</b>
                            <span className="jp">{d.text}</span>
                            {opts.explain && d.zh && <span className="ep-zh">（{zh(d.zh)}）</span>}
                          </div>
                        ))}
                        {q.spoken_question?.text && (
                          <div>
                            <b>提問：</b>
                            <span className="jp">{q.spoken_question.text}</span>
                            {opts.explain && q.spoken_question.zh && <span className="ep-zh">（{zh(q.spoken_question.zh)}）</span>}
                          </div>
                        )}
                      </div>
                    )}
                    <ol className="ep-opts">
                      {q.options.map((o, oi) => {
                        const isAns = isReview && oi === q.answer;
                        const isMine = isReview && oi === picked;
                        return (
                          <li key={oi} className={isAns ? "ans" : isMine && !ok ? "wrong" : ""}>
                            <span className="jp">
                              <PrintJa text={o} toks={q.optionToks?.[oi]} withRuby={opts.furigana && q.qtype !== "kanji_reading"} />
                            </span>
                            {isAns && " ✓ 正解"}
                            {isMine && !ok && "（你的作答）"}
                          </li>
                        );
                      })}
                    </ol>
                    {isReview && opts.explain && (
                      <div className="ep-explain">
                        {q.stem_zh && <div><b>中譯：</b>{zh(q.stem_zh)}</div>}
                        {q.assembled && <div><b>正確句：</b><span className="jp">{q.assembled}</span></div>}
                        {q.explain && <div><b>解析：</b>{zh(q.explain)}</div>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}

      <footer className="ep-foot">ZAKO辞典　｜　JLPT 模擬考　｜　github.com/Chien-JungSu/zako-jiten</footer>
    </div>
  );
}

function PickRow({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} className={`pick-item${on ? " on" : ""}`} onClick={onClick}>
      <span className="pick-box" aria-hidden>{on && <Icon name="check" size={13} />}</span>
      <span className="pick-label">{label}</span>
    </button>
  );
}

/** 模擬考匯出 PDF 視窗：左勾選、右第一頁即時預覽與總頁數（復用 LyricsCard 的 paginate 模式）。 */
export function ExamPdfDialog({
  exam,
  data,
  answers,
  score,
  review,
  onClose,
}: {
  exam: ExamRecord;
  data: ExamPaperData;
  answers: Record<string, ExamAnswerState>;
  score: ExamScore | null;
  review?: ExamReview | null;
  onClose: () => void;
}) {
  const [opts, setOpts] = useState<ExamPdfOpts>(loadOpts);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string; path?: string } | null>(null);
  const [pages, setPages] = useState<number[]>([0]);
  const previewRef = useRef<HTMLDivElement>(null);
  const width = 300;
  const scale = width / PAGE_W;

  const set = <K extends keyof ExamPdfOpts>(k: K, v: ExamPdfOpts[K]) => {
    setOpts((prev) => {
      const next = { ...prev, [k]: v };
      localStorage.setItem(PDF_KEY, JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [busy, onClose]);

  useEffect(() => {
    const root = previewRef.current?.querySelector<HTMLElement>(".exam-print");
    if (!root) return;
    let raf = 0;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setPages(paginateExam(root).starts));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [opts, exam, data, answers, score, review]);

  const cut = pages.length > 1 ? pages[1] + PAD_Y : PAGE_H;
  const paper = opts.theme === "dark" ? "#17171c" : "#fff";
  // 「只匯出錯題」會記住：全對的考卷沒有題目可印，不要存出只有標題的 PDF
  const empty = opts.onlyWrong && data.sections.every((s) => s.questions.every((q) => answers[q.id]?.choice === q.answer));

  const exportPdf = async () => {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    const cls = ["print-exam", ...(opts.theme === "dark" ? ["print-dark"] : [])];
    document.documentElement.classList.add(...cls);
    try {
      await new Promise((r) => setTimeout(r, 400));
      const root = document.querySelector<HTMLElement>("body > .exam-print");
      // 等待中離開了檢討頁：版面已經收掉，再印只會得到一張空白頁
      if (!root) return;
      // 版面每次匯出都是新的，不必清掉上次的換頁
      const { breaks, tall } = paginateExam(root);
      for (const el of breaks) {
        // 強制換頁後上方外距會保留，整頁往下擠、超出算好的高度：換頁的區塊外距歸零
        el.style.breakBefore = "page";
        el.style.marginTop = "0";
      }
      for (const el of tall) el.style.breakInside = "auto";
      const suffix = opts.sheet === "blank" ? "試題卷" : opts.onlyWrong ? "錯題詳解" : "詳解卷";
      const path = await api.examPdfSave(`${formatExamLabel(exam)} - ${suffix}`);
      setStatus({ ok: true, text: `已存到 ${path}`, path });
    } catch (e: any) {
      setStatus({ ok: false, text: `匯出失敗：${String(e?.message ?? e)}` });
    } finally {
      document.documentElement.classList.remove(...cls);
      setBusy(false);
    }
  };

  return (
    <>
      {createPortal(
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="exam-pdf-title" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
          <div className="modal pdf-modal">
            <div className="share-top">
              <h2 id="exam-pdf-title">匯出考卷 / 解析 PDF</h2>
              <button className="icon-btn" onClick={onClose} disabled={busy} title="關閉" aria-label="關閉"><Icon name="x" size={18} /></button>
            </div>
            <div className="pdf-body">
              <div className="pdf-opts">
                <div className="pdf-group">
                  <div className="pdf-label">外觀</div>
                  <Dropdown
                    className="pick-dd"
                    ariaLabel="外觀"
                    value={opts.theme}
                    onChange={(t) => set("theme", t)}
                    options={[
                      { value: "light", label: "亮色" },
                      { value: "dark", label: "暗色" },
                    ]}
                  />
                </div>
                <div className="pdf-group">
                  <div className="pdf-label">考卷類型</div>
                  <Dropdown
                    className="pick-dd"
                    ariaLabel="考卷類型"
                    value={opts.sheet}
                    onChange={(v) => set("sheet", v)}
                    options={[
                      { value: "review", label: "試題＋詳解卷" },
                      { value: "blank", label: "純試題卷" },
                    ]}
                  />
                </div>
                <div className="pdf-group">
                  <div className="pdf-label">內容選項</div>
                  <div className="pick-list">
                    <PickRow on={opts.furigana} label="輔助振假名" onClick={() => set("furigana", !opts.furigana)} />
                    <PickRow on={opts.onlyWrong} label="只匯出錯題" onClick={() => set("onlyWrong", !opts.onlyWrong)} />
                    {opts.sheet === "review" && (
                      <>
                        <PickRow on={opts.transcript} label="聽解逐字稿" onClick={() => set("transcript", !opts.transcript)} />
                        <PickRow on={opts.explain} label="中譯與解析" onClick={() => set("explain", !opts.explain)} />
                        <PickRow on={opts.review} label="ZAKO先生總評" onClick={() => set("review", !opts.review)} />
                      </>
                    )}
                  </div>
                </div>
                <div className="set-line" style={{ marginTop: 6 }}>
                  <button className="btn primary" disabled={busy || empty} onClick={exportPdf}>
                    <Icon name="download" size={16} /> {busy ? "產生 PDF 中…" : "匯出 PDF"}
                  </button>
                  <button className="btn" disabled={busy} onClick={onClose}>取消</button>
                </div>
                {empty && <p className="ly-pdf-status"><span>這份考卷沒有錯題。取消勾選「只匯出錯題」就能匯出整份。</span></p>}
                {status && (
                  <p className={`ly-pdf-status ${status.ok ? "ok" : "err"}`}>
                    <span>{status.text}</span>
                    {status.path && (
                      <button className="link-btn" onClick={() => revealItemInDir(status.path!).catch(() => {})}>打開資料夾</button>
                    )}
                  </p>
                )}
              </div>

              <div className="pdf-preview">
                <div className="pdf-paper" style={{ width, height: PAGE_H * scale, background: paper }} aria-label="PDF 第一頁預覽">
                  <div className="pdf-scale" ref={previewRef} style={{ transform: `scale(${scale})` }}>
                    <ExamPrint exam={exam} data={data} answers={answers} score={score} review={review} opts={opts} preview />
                  </div>
                  {pages.length > 1 && <div className="pdf-mask" style={{ top: cut * scale, background: paper }} />}
                </div>
                <div className="pdf-page-no">第 1 / {pages.length} 頁</div>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
      {busy &&
        createPortal(
          <ExamPrint exam={exam} data={data} answers={answers} score={score} review={review} opts={opts} measure />,
          document.body,
        )}
    </>
  );
}
