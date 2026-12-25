import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, Entry, ExamRecord } from "../lib/api";
import { buildQuestionNumbers, formatExamCode, QTYPE_LABEL, SECTION_LABEL, SECTION_SHORT } from "../lib/examBlueprint";
import { retryExamSection, useExamJob } from "../lib/examJobs";
import type {
  ExamAnswerState,
  ExamConfig,
  ExamPaperData,
  ExamPassage,
  ExamQuestion,
  ExamSectionId,
  JlptLevel,
} from "../lib/examTypes";
import type { Core } from "../lib/lookup";
import { GenFailure, GenRetrying, Prose } from "./Detail";
import { ExamAudioPlayer } from "./ExamAudioPlayer";
import { ExamJaText, ReviewTokenText } from "./ExamText";
import { ExamZakoPanel } from "./ExamZakoPanel";
import { Icon } from "./Icons";
import { Dots } from "./Markdown";

const fmtTime = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
};

export function ExamRunner({
  exam,
  onExit,
  onSubmit,
  onOpenEntry,
  onOpenGrammar,
}: {
  exam: ExamRecord;
  onExit: (latest: ExamRecord) => void;
  onSubmit: (latest: ExamRecord, data: ExamPaperData, answers: Record<string, ExamAnswerState>, elapsed: number) => void;
  onOpenEntry: (e: Entry<Core>) => void;
  onOpenGrammar: (pattern: string, explain?: string) => void;
}) {
  const config = exam.config as ExamConfig;
  const level = (exam.level as JlptLevel) || config.level || "N5";
  const job = useExamJob(exam.id);
  const data: ExamPaperData = useMemo(
    () => (job?.data?.sections?.length ? job.data : (exam.data as ExamPaperData)),
    [job?.data, exam.data],
  );
  const sections = data?.sections ?? [];
  // job.data 會在串流中直接更新 sec.questions（同一物件參照），不可只依 [data] memo
  const qNums = buildQuestionNumbers(data);

  const [answers, setAnswers] = useState<Record<string, ExamAnswerState>>(() => (exam.answers ?? {}) as Record<string, ExamAnswerState>);
  const [secIdx, setSecIdx] = useState(0);
  const [qIdx, setQIdx] = useState(0);
  const [elapsed, setElapsed] = useState(exam.elapsed_sec ?? 0);
  const [paused, setPaused] = useState(false);
  const [showFurigana, setShowFurigana] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [zakoQ, setZakoQ] = useState<ExamQuestion | null>(null);
  const [savedGrammars, setSavedGrammars] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [, setWaitTick] = useState(0);

  const answersRef = useRef(answers);
  answersRef.current = answers;
  const elapsedRef = useRef(elapsed);
  elapsedRef.current = elapsed;
  const dataRef = useRef(data);
  dataRef.current = data;
  const submittedRef = useRef(false);

  const currentSec = sections[secIdx] ?? sections[0];
  const currentQ = currentSec?.questions[qIdx];
  const passage: ExamPassage | undefined = useMemo(
    () => (currentQ?.passage_id ? currentSec?.passages.find((p) => p.id === currentQ.passage_id) : undefined),
    [currentSec, currentQ],
  );

  const totalQs = sections.reduce((s, x) => s + x.questions.length, 0);

  // 進度保存（交卷後不再覆寫 status 回 in_progress）
  const saveProgress = (nextAns?: Record<string, ExamAnswerState>, nextElapsed?: number) => {
    if (submittedRef.current) return;
    const a = nextAns ?? answersRef.current;
    const el = nextElapsed ?? elapsedRef.current;
    api
      .examSave({
        ...exam,
        data: dataRef.current,
        answers: a,
        elapsed_sec: el,
        status: "in_progress",
      })
      .catch(() => {});
  };

  // 等待題目生成時每秒更新「已等待 N 秒」
  useEffect(() => {
    if (currentQ || !currentSec || currentSec.status === "error") return;
    const t = window.setInterval(() => setWaitTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [currentQ, currentSec]);

  // 計時器（第一題產生前不扣時間；實戰倒數歸零自動交卷；練習正數可暫停）
  useEffect(() => {
    if (paused || submitting || totalQs === 0) return;
    const t = window.setInterval(() => {
      setElapsed((prev) => {
        const next = prev + 1;
        if (next % 15 === 0) saveProgress(answersRef.current, next);
        if (!exam.practice && config.timeLimitSec > 0 && next >= config.timeLimitSec) {
          window.clearInterval(t);
          submittedRef.current = true;
          setSubmitting(true);
          onSubmit(exam, dataRef.current, answersRef.current, next);
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, submitting, totalQs === 0, exam.practice, config.timeLimitSec]);

  // 離開前存檔
  useEffect(() => {
    return () => {
      saveProgress();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const answeredQs = sections.reduce(
    (s, x) => s + x.questions.filter((q) => answers[q.id]?.choice != null).length,
    0,
  );
  const unanswered = Math.max(0, totalQs - answeredQs);

  const curAns = currentQ ? answers[currentQ.id] ?? {} : {};
  const isRevealed = !!(exam.practice && exam.instant_check && curAns.revealed && curAns.choice != null);

  // 檢查文法收藏狀態（即時對答案展開時）
  useEffect(() => {
    const pat = currentQ?.grammar_point?.pattern;
    if (!isRevealed || !pat || savedGrammars[pat] !== undefined) return;
    api
      .grammarSaved([pat])
      .then((res) => setSavedGrammars((m) => ({ ...m, [pat]: !!res[0] })))
      .catch(() => {});
  }, [isRevealed, currentQ?.grammar_point?.pattern, savedGrammars]);

  const setChoice = (q: ExamQuestion, choice: number) => {
    if (exam.practice && exam.instant_check && answers[q.id]?.revealed) return;
    const next: Record<string, ExamAnswerState> = {
      ...answers,
      [q.id]: {
        ...(answers[q.id] ?? {}),
        choice,
        revealed: exam.practice && exam.instant_check ? true : answers[q.id]?.revealed,
      },
    };
    setAnswers(next);
    saveProgress(next);
  };

  const toggleFlag = (q: ExamQuestion) => {
    const next: Record<string, ExamAnswerState> = {
      ...answers,
      [q.id]: { ...(answers[q.id] ?? {}), flagged: !answers[q.id]?.flagged },
    };
    setAnswers(next);
    saveProgress(next);
  };

  const bumpPlayCount = (q: ExamQuestion) => {
    const next: Record<string, ExamAnswerState> = {
      ...answers,
      [q.id]: { ...(answers[q.id] ?? {}), playCount: (answers[q.id]?.playCount ?? 0) + 1 },
    };
    setAnswers(next);
    saveProgress(next);
  };

  const jumpTo = (sIdx: number, qIndex: number) => {
    setSecIdx(sIdx);
    setQIdx(qIndex);
    setSheetOpen(false);
    setZakoQ(null);
  };

  const goPrev = () => {
    if (qIdx > 0) return setQIdx(qIdx - 1);
    for (let i = secIdx - 1; i >= 0; i--) {
      if (sections[i].questions.length > 0) {
        setSecIdx(i);
        setQIdx(sections[i].questions.length - 1);
        setZakoQ(null);
        return;
      }
    }
  };

  // 「下一題」要去哪裡：同科還有題目＝question；這科還在出題、下一題還沒好＝wait；
  // 後面還有考科（含排隊中、出題中、失敗的）＝section；都沒有了＝submit（整份考卷的最後一題，按鈕改成「交卷」）
  const nextSecIdx = sections.findIndex((s, i) => i > secIdx && (s.questions.length > 0 || s.status !== "done"));
  const nextStep: "question" | "wait" | "section" | "submit" =
    currentSec && qIdx < currentSec.questions.length - 1
      ? "question"
      : currentSec?.status === "generating" || currentSec?.status === "pending"
        ? "wait"
        : nextSecIdx >= 0
          ? "section"
          : "submit";

  const goNext = () => {
    if (nextStep === "question") return setQIdx(qIdx + 1);
    if (nextStep === "section") {
      setSecIdx(nextSecIdx);
      setQIdx(0);
      setZakoQ(null);
    }
  };

  // 鍵盤快捷鍵：1-4 選答、左右箭頭切題、F 標記
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || confirmSubmit || sheetOpen) return;
      if (!currentQ) return;
      const optCount = currentQ.qtype === "listen_quick" ? 3 : 4;
      if (["1", "2", "3", "4"].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx < optCount) {
          e.preventDefault();
          setChoice(currentQ, idx);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFlag(currentQ);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentQ, qIdx, secIdx, answers, confirmSubmit, sheetOpen]);

  const handleSubmit = () => {
    if (submitting) return;
    submittedRef.current = true;
    setConfirmSubmit(false);
    setSubmitting(true);
    onSubmit(exam, data, answers, elapsed);
  };

  const toggleGrammarFav = async (q: ExamQuestion) => {
    const gp = q.grammar_point;
    if (!gp) return;
    const on = await api.grammarToggle({
      pattern: gp.pattern,
      explain: gp.explain,
      terms: q.terms ?? [],
      example_ja: q.assembled || q.stem,
      example_reading: "",
      example_zh: q.stem_zh ?? "",
      example_tokens: [],
      jlpt: gp.jlpt || level,
      entry_id: null,
    });
    setSavedGrammars((m) => ({ ...m, [gp.pattern]: on }));
  };

  const remaining = Math.max(0, (config.timeLimitSec || 0) - elapsed);
  const timeWarn = !exam.practice && remaining <= 300;
  const anyGenerating = sections.some((s) => s.status === "generating" || s.status === "pending");

  const secElapsed = job?.t0 ? Math.max(0, Math.floor((Date.now() - job.t0) / 1000)) : 0;

  return (
    <div className="exam-runner">
      {/* 頂部狀態列 */}
      <header className="ex-top">
        <button
          className="btn ghost ex-back"
          onClick={() => {
            saveProgress();
            onExit({ ...exam, data, answers, elapsed_sec: elapsed });
          }}
        >
          <Icon name="left" size={16} /> 暫離回大廳
        </button>

        <div className="ex-top-meta">
          {exam.seq > 0 && (
            <span className="ex-code" title={exam.title}>
              {formatExamCode(exam.seq)}
            </span>
          )}
          <span className="tag jlpt small">JLPT {level}</span>
          <span className="ex-mode-chip">{exam.practice ? "練習" : "實戰"}</span>
        </div>

        <div className={`ex-timer${timeWarn ? " warn" : ""}`}>
          <Icon name="clock" size={15} />
          <span>{exam.practice ? fmtTime(elapsed) : fmtTime(remaining)}</span>
          {exam.practice && (
            <button className="icon-btn" title={paused ? "繼續計時" : "暫停"} aria-label={paused ? "繼續計時" : "暫停"} onClick={() => setPaused((p) => !p)}>
              <Icon name={paused ? "play" : "pause"} size={14} />
            </button>
          )}
        </div>

        <div className="ex-top-actions">
          {exam.practice && (
            <button
              className={`btn small${showFurigana ? " primary" : " ghost"}`}
              onClick={() => setShowFurigana((v) => !v)}
              title="切換非考點漢字的輔助振假名"
            >
              振假名 {showFurigana ? "開" : "關"}
            </button>
          )}
          <button className="btn small" onClick={() => setSheetOpen(true)}>
            <Icon name="list" size={15} /> 答題卡（{answeredQs}/{totalQs}）
          </button>
          <button className="btn primary small" disabled={totalQs === 0 || submitting} onClick={() => (unanswered > 0 || anyGenerating ? setConfirmSubmit(true) : handleSubmit())}>
            交卷
          </button>
        </div>
      </header>

      {/* 分科分頁列 */}
      <nav className="ex-sec-tabs" aria-label="考科">
        {sections.map((s, i) => {
          const doneCount = s.questions.filter((q) => answers[q.id]?.choice != null).length;
          return (
            <button
              key={s.id}
              className={`ex-sec-tab${i === secIdx ? " on" : ""}${s.status === "error" ? " err" : ""}`}
              onClick={() => {
                setSecIdx(i);
                setQIdx(0);
                setZakoQ(null);
              }}
            >
              <span>{SECTION_SHORT[s.id]}</span>
              <span className="ex-sec-sub">
                {s.status === "generating" ? (
                  <>
                    <span className="spin-dot" /> {s.questions.length}/{s.targetCount}
                  </>
                ) : s.status === "error" ? (
                  "失敗"
                ) : s.status === "pending" ? (
                  "排隊中"
                ) : (
                  `${doneCount}/${s.questions.length}`
                )}
              </span>
            </button>
          );
        })}
      </nav>

      {/* 科目生成錯誤 */}
      {currentSec?.status === "error" && (
        <GenFailure
          error={currentSec.error || "這科出題時發生錯誤"}
          missing={`${SECTION_LABEL[currentSec.id]}（已保留 ${currentSec.questions.length} 題）`}
          retry={() => retryExamSection({ ...exam, data }, currentSec.id as ExamSectionId)}
        />
      )}

      {/* 自動重試中 */}
      {currentSec?.status === "generating" && job?.retry && job.currentSection === currentSec.id && <GenRetrying {...job.retry} />}

      {/* 尚無題目（串流準備中） */}
      {!currentQ && currentSec && currentSec.status !== "error" && (
        <div className="panel ex-loading">
          <Dots />
          <h3>
            正在產生「{SECTION_LABEL[currentSec.id]}」題目（{currentSec.questions.length} / {currentSec.targetCount}）
          </h3>
          <p className="muted small">
            {currentSec.status === "pending"
              ? "前面的科目完成後會自動輪到這一科，可以先切換到其他已就緒的科目作答。"
              : `第一題準備好就會立刻顯示，已等待約 ${secElapsed} 秒…`}
          </p>
        </div>
      )}

      {/* 題目主體 */}
      {currentQ && (
        <div className={`ex-workspace${passage ? " with-passage" : ""}`}>
          {passage && (
            <aside className={`panel ex-passage${passage.kind === "info" ? " info-box" : ""}`}>
              <div className="ex-p-head">
                <span className="badge">{passage.kind === "info" ? "資訊公告" : passage.kind === "grammar" ? "短文填空" : "閱讀文章"}</span>
                {passage.title && <b>{passage.title}</b>}
              </div>
              <div className="ex-p-text jp">
                {passage.text.split(/\r?\n/).map((line, li) => (
                  <p key={li}>
                    <ExamJaText
                      text={line}
                      toks={passage.lineToks?.[li]}
                      level={level}
                      practice={exam.practice}
                      showFurigana={showFurigana}
                      wordLevels={currentQ.wordLevels}
                    />
                  </p>
                ))}
              </div>
            </aside>
          )}

          <section className="panel ex-q-card">
            <div className="ex-q-top">
              <div className="ex-q-badges">
                <span className="ex-q-no">Q{(qNums.offsets[secIdx] ?? 0) + qIdx + 1}</span>
                <span className="muted small">{SECTION_SHORT[currentSec.id]} {qIdx + 1}/{currentSec.questions.length}</span>
                <span className="badge">{QTYPE_LABEL[currentQ.qtype]}</span>
                {currentQ.level && exam.mode === "mistakes" && <span className="tag jlpt small">{currentQ.level}</span>}
              </div>
              <button
                className={`btn ghost small ex-flag-btn${curAns.flagged ? " on" : ""}`}
                onClick={() => toggleFlag(currentQ)}
                title="標記待確認（快捷鍵 F）"
              >
                <Icon name="flag" size={14} filled={!!curAns.flagged} />
                {curAns.flagged ? "已標記" : "標記"}
              </button>
            </div>

            {currentQ.prompt && <div className="ex-prompt muted">{currentQ.prompt}</div>}

            {/* 聽解播放器 */}
            {currentQ.section === "listening" && (
              <ExamAudioPlayer
                question={currentQ}
                practice={exam.practice}
                playCount={curAns.playCount ?? 0}
                onPlayed={() => bumpPlayCount(currentQ)}
              />
            )}

            {/* 題幹 */}
            {!(currentQ.qtype === "listen_quick" && !isRevealed) && (
              <div className="ex-stem jp">
                <ExamJaText
                  text={currentQ.stem}
                  toks={currentQ.stemToks}
                  level={level}
                  practice={exam.practice}
                  showFurigana={showFurigana}
                  qtype={currentQ.qtype}
                  wordLevels={currentQ.wordLevels}
                />
              </div>
            )}

            {/* star_order 四格視覺提示 */}
            {currentQ.qtype === "star_order" && (
              <div className="ex-star-slots" aria-label="句子重組格位">
                {[0, 1, 2, 3].map((slot) => {
                  const isStar = slot === (currentQ.star_pos ?? 2);
                  return (
                    <div key={slot} className={`ex-star-slot${isStar ? " star" : ""}`}>
                      {isStar ? (
                        curAns.choice != null ? (
                          <span className="jp">{currentQ.options[curAns.choice]}</span>
                        ) : (
                          <span>★</span>
                        )
                      ) : (
                        <span>＿</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 選項 */}
            <div className="ex-options" role="radiogroup" aria-label="作答選項">
              {currentQ.options.map((opt, oi) => {
                const selected = curAns.choice === oi;
                const isAns = oi === currentQ.answer;
                const cls = [
                  "ex-opt",
                  selected ? "sel" : "",
                  isRevealed && isAns ? "correct" : "",
                  isRevealed && selected && !isAns ? "wrong" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                const label = currentQ.qtype === "listen_quick" && !isRevealed ? `語音選項 ${oi + 1}` : opt;
                return (
                  <button
                    key={oi}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={cls}
                    onClick={() => setChoice(currentQ, oi)}
                  >
                    <span className="ex-opt-idx">{oi + 1}</span>
                    <span className="ex-opt-text jp">
                      {currentQ.qtype === "listen_quick" && !isRevealed ? (
                        <span className="muted">{label}</span>
                      ) : (
                        <ExamJaText
                          text={opt}
                          toks={currentQ.optionToks?.[oi]}
                          level={level}
                          practice={exam.practice}
                          showFurigana={showFurigana && currentQ.qtype !== "kanji_reading" && currentQ.qtype !== "orthography"}
                          wordLevels={currentQ.wordLevels}
                        />
                      )}
                    </span>
                    {isRevealed && isAns && <span className="ex-opt-mark ok">正解</span>}
                    {isRevealed && selected && !isAns && <span className="ex-opt-mark bad">答錯</span>}
                  </button>
                );
              })}
            </div>

            {/* 練習模式即時對答案展開 */}
            {isRevealed && (
              <div className={`ex-instant${curAns.choice === currentQ.answer ? " ok" : " bad"}`}>
                <div className="ex-instant-head">
                  <b>{curAns.choice === currentQ.answer ? "答對了！" : `答錯了，正解是第 ${currentQ.answer + 1} 項`}</b>
                  <div className="set-line">
                    {currentQ.grammar_point?.pattern && (
                      <button
                        className={`btn small ghost${savedGrammars[currentQ.grammar_point.pattern] ? " fav" : ""}`}
                        onClick={() => toggleGrammarFav(currentQ)}
                      >
                        <Icon name="heart" size={14} filled={!!savedGrammars[currentQ.grammar_point.pattern]} />
                        {savedGrammars[currentQ.grammar_point.pattern] ? "已收藏文法" : "收藏文法"}
                      </button>
                    )}
                    <button className="btn small" onClick={() => setZakoQ(currentQ)}>
                      <Icon name="chat" size={14} /> 問ZAKO先生這題
                    </button>
                  </div>
                </div>
                <div className="ex-instant-body">
                  {currentQ.stemToks?.length ? (
                    <div className="ex-instant-ja">
                      <ReviewTokenText text={currentQ.stem} toks={currentQ.stemToks} onOpenEntry={onOpenEntry} />
                    </div>
                  ) : null}
                  {currentQ.assembled && (
                    <div className="small">
                      <b>正確完整句：</b>
                      <ReviewTokenText text={currentQ.assembled} toks={currentQ.assembledToks} onOpenEntry={onOpenEntry} />
                    </div>
                  )}
                  {currentQ.stem_zh && <div className="muted small"><b>中譯：</b>{currentQ.stem_zh}</div>}
                  {currentQ.explain && (
                    <div className="ex-explain">
                      <Prose text={currentQ.explain} terms={currentQ.terms ?? []} />
                    </div>
                  )}
                  {currentQ.grammar_point?.pattern && (
                    <div className="small">
                      <button
                        className="grammar-tag jp"
                        onClick={() => onOpenGrammar(currentQ.grammar_point!.pattern, currentQ.grammar_point!.explain)}
                      >
                        {currentQ.grammar_point.pattern}
                      </button>
                      <span className="muted"> {currentQ.grammar_point.explain}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 換題列 */}
            <footer className="ex-nav-foot">
              <button className="btn" disabled={secIdx === 0 && qIdx === 0} onClick={goPrev}>
                <Icon name="left" size={16} /> 上一題
              </button>
              <span className="muted small ex-kbd-hint">快捷鍵：1–4 選答・←/→ 換題・F 標記</span>
              {nextStep === "submit" ? (
                // 和「下一題」同一個位置，連點時可能誤按，所以一律先跳確認視窗
                <button key="submit" className="btn primary" disabled={submitting} onClick={() => setConfirmSubmit(true)}>
                  <Icon name="check" size={16} /> 交卷
                </button>
              ) : (
                <button key="next" className="btn primary" onClick={goNext} disabled={nextStep === "wait"}>
                  {nextStep === "wait" ? "下一題出題中…" : <>下一題 <Icon name="right" size={16} /></>}
                </button>
              )}
            </footer>
          </section>
        </div>
      )}

      {/* 答題卡彈窗 */}
      {sheetOpen &&
        createPortal(
          <div className="modal-back" role="dialog" aria-modal="true" aria-label="答題卡" onMouseDown={(e) => e.target === e.currentTarget && setSheetOpen(false)}>
            <div className="modal ex-sheet-modal">
              <div className="share-top">
                <h2>答題卡（已答 {answeredQs} / {totalQs}）</h2>
                <button className="icon-btn" onClick={() => setSheetOpen(false)} aria-label="關閉"><Icon name="x" size={18} /></button>
              </div>
              <div className="ex-sheet-groups">
                {sections.map((s, si) => (
                  <div key={s.id} className="ex-sheet-group">
                    <div className="ex-sheet-label">{SECTION_LABEL[s.id]}</div>
                    <div className="ex-sheet-grid">
                      {s.questions.length === 0 ? (
                        <span className="muted small">{s.status === "error" ? "出題失敗" : "準備中…"}</span>
                      ) : (
                        s.questions.map((q, qi) => {
                          const st = answers[q.id];
                          const rev = exam.practice && exam.instant_check && st?.revealed;
                          const cls = [
                            "ex-sheet-cell",
                            si === secIdx && qi === qIdx ? "cur" : "",
                            st?.choice != null ? "ans" : "",
                            st?.flagged ? "flag" : "",
                            rev ? (st?.choice === q.answer ? "ok" : "bad") : "",
                          ]
                            .filter(Boolean)
                            .join(" ");
                          const globalNo = (qNums.offsets[si] ?? 0) + qi + 1;
                          return (
                            <button key={q.id} className={cls} onClick={() => jumpTo(si, qi)} aria-label={`Q${globalNo}`}>
                              {globalNo}
                              {st?.flagged && <i className="ex-flag-dot" />}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="set-line" style={{ justifyContent: "flex-end", marginTop: 12 }}>
                <button className="btn" onClick={() => setSheetOpen(false)}>繼續作答</button>
                <button className="btn primary" onClick={() => { setSheetOpen(false); setConfirmSubmit(true); }}>交卷</button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* 交卷確認視窗 */}
      {confirmSubmit &&
        createPortal(
          <div className="modal-back" role="dialog" aria-modal="true" aria-label="確認交卷" onMouseDown={(e) => e.target === e.currentTarget && setConfirmSubmit(false)}>
            <div className="modal ex-confirm-modal">
              <h2>確定要現在交卷嗎？</h2>
              <p>
                目前已作答 <b>{answeredQs} / {totalQs}</b> 題
                {unanswered > 0 ? `，還有 ${unanswered} 題未作答` : ""}。
                {anyGenerating ? "提醒：還有考科正在背景出題中，交卷會只計算目前已生成的題目。" : ""}
              </p>
              <div className="set-line" style={{ justifyContent: "flex-end", marginTop: 12 }}>
                <button className="btn" onClick={() => setConfirmSubmit(false)}>再檢查一下</button>
                <button className="btn primary" onClick={handleSubmit}>確定交卷</button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* 練習即時對答案的「問ZAKO先生這題」 */}
      {zakoQ && (
        <ExamZakoPanel
          examId={exam.id}
          examSeq={exam.seq}
          examTitle={exam.title}
          qno={qNums.byId.get(zakoQ.id) ?? 0}
          question={zakoQ}
          passage={zakoQ.passage_id ? sections.flatMap((s) => s.passages).find((p) => p.id === zakoQ.passage_id) : undefined}
          answerState={answers[zakoQ.id]}
          onClose={() => setZakoQ(null)}
        />
      )}
    </div>
  );
}
