import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, Entry, ExamRecord } from "../lib/api";
import { buildQuestionNumbers, formatExamCode, QTYPE_LABEL, SECTION_LABEL, SECTION_SHORT } from "../lib/examBlueprint";
import { retryExamSection, startExamGeneration, useExamJob } from "../lib/examJobs";
import { forgetExamPos, loadExamPos, saveExamPos } from "../lib/examPos";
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

/** 計時的兩次跳動相隔超過這麼久，當成電腦睡眠（視窗在背景時計時器最慢約一分鐘跳一次），睡眠的時間不算進考試 */
const SLEEP_GAP_MS = 90_000;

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
  onSubmit: (latest: ExamRecord, data: ExamPaperData, answers: Record<string, ExamAnswerState>, elapsed: number) => Promise<void>;
  onOpenEntry: (e: Entry<Core>) => void;
  onOpenGrammar: (pattern: string, explain?: string) => void;
}) {
  const config = exam.config as ExamConfig;
  const level = (exam.level as JlptLevel) || config.level || "N5";
  const job = useExamJob(exam.id);
  // 交卷會先停掉出題工作；交卷失敗時要沿用停掉前的題目，不能退回開考時讀到的 exam.data
  const lastDataRef = useRef<ExamPaperData | null>(null);
  const data: ExamPaperData = job?.data?.sections?.length ? job.data : (lastDataRef.current ?? (exam.data as ExamPaperData));
  lastDataRef.current = data;
  const sections = data?.sections ?? [];
  // job.data 會在串流中直接更新 sec.questions（同一物件參照），不可只依 [data] memo
  const qNums = buildQuestionNumbers(data);

  const [answers, setAnswers] = useState<Record<string, ExamAnswerState>>(() => (exam.answers ?? {}) as Record<string, ExamAnswerState>);
  // 續考、切到別的分頁再回來時停在上次看的那一題
  const [startPos] = useState(() => loadExamPos(exam, sections));
  const [secIdx, setSecIdx] = useState(startPos.sec);
  const [qIdx, setQIdx] = useState(startPos.q);
  const [elapsed, setElapsed] = useState(exam.elapsed_sec ?? 0);
  const [paused, setPaused] = useState(false);
  const [showFurigana, setShowFurigana] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [zakoQ, setZakoQ] = useState<ExamQuestion | null>(null);
  const [savedGrammars, setSavedGrammars] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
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
  const passage: ExamPassage | undefined = currentQ?.passage_id
    ? currentSec?.passages.find((p) => p.id === currentQ.passage_id)
    : undefined;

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

  const limitSec = exam.practice ? 0 : config.timeLimitSec || 0;
  const timeUp = limitSec > 0 && elapsed >= limitSec;

  const submit = async (finalElapsed: number) => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    setConfirmSubmit(false);
    setSheetOpen(false);
    setSubmitError(null);
    setSubmitting(true);
    const paper = dataRef.current;
    const ans = answersRef.current;
    try {
      await onSubmit(exam, paper, ans, finalElapsed);
      forgetExamPos(exam.id);
    } catch (e: any) {
      // 存檔失敗：留在考場，作答與題目都還在，可以再交一次；交卷時停掉的出題接著跑
      submittedRef.current = false;
      setSubmitting(false);
      setSubmitError(String(e?.message ?? e));
      if (paper.sections.some((s) => s.status === "pending" || s.status === "generating"))
        startExamGeneration({ ...exam, data: paper, answers: ans, elapsed_sec: finalElapsed });
    }
  };

  // 計時器（第一題產生前不扣時間；實戰倒數歸零自動交卷；練習正數可暫停）。
  // 用實際經過的時間累計：視窗縮小或在背景時計時器會被降速，數跳動次數會少算
  useEffect(() => {
    if (paused || submitting || timeUp || totalQs === 0) return;
    let last = Date.now();
    let carry = 0;
    const t = window.setInterval(() => {
      const now = Date.now();
      const gap = now - last;
      last = now;
      carry += gap < 0 || gap > SLEEP_GAP_MS ? 1000 : gap;
      const add = Math.floor(carry / 1000);
      if (add <= 0) return;
      carry -= add * 1000;
      const prev = elapsedRef.current;
      const next = limitSec > 0 ? Math.min(limitSec, prev + add) : prev + add;
      elapsedRef.current = next;
      setElapsed(next);
      if (limitSec > 0 && next >= limitSec) submit(next);
      else if (Math.floor(next / 15) !== Math.floor(prev / 15)) saveProgress(answersRef.current, next);
    }, 1000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, submitting, timeUp, totalQs === 0, limitSec]);

  // 上次時間到、但沒交成就離開的考卷：打開時直接交卷
  useEffect(() => {
    if (timeUp && totalQs > 0) submit(elapsedRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 記住目前看到哪一題
  useEffect(() => {
    if (currentSec) saveExamPos(exam, currentSec.id, qIdx);
  }, [exam.id, exam.created_at, currentSec?.id, qIdx]);

  // 換題後題目開頭如果已經捲到畫面上方外面，捲回來（上一題的文章或解析很長時）
  const workRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef(currentQ?.id);
  useLayoutEffect(() => {
    if (shownRef.current === currentQ?.id) return;
    shownRef.current = currentQ?.id;
    const el = workRef.current;
    const box = el?.closest(".content");
    if (el && box && el.getBoundingClientRect().top < box.getBoundingClientRect().top) el.scrollIntoView({ block: "start" });
  }, [currentQ?.id]);

  // 按 Esc 關掉答題卡、確認交卷視窗
  useEffect(() => {
    if (!sheetOpen && !confirmSubmit) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setSheetOpen(false);
      setConfirmSubmit(false);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [sheetOpen, confirmSubmit]);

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

  // 一律從最新的作答往上改：聽解播完才回呼，用當時 render 的 answers 會蓋掉播放中選的答案
  const patchAnswer = (q: ExamQuestion, patch: (cur: ExamAnswerState) => ExamAnswerState) => {
    if (submittedRef.current || timeUp) return;
    const next = { ...answersRef.current, [q.id]: patch(answersRef.current[q.id] ?? {}) };
    answersRef.current = next;
    setAnswers(next);
    saveProgress(next);
  };

  const setChoice = (q: ExamQuestion, choice: number) => {
    const instant = exam.practice && exam.instant_check;
    if (instant && answersRef.current[q.id]?.revealed) return;
    patchAnswer(q, (cur) => ({ ...cur, choice, revealed: instant ? true : cur.revealed }));
  };

  const toggleFlag = (q: ExamQuestion) => patchAnswer(q, (cur) => ({ ...cur, flagged: !cur.flagged }));

  const bumpPlayCount = (q: ExamQuestion) => patchAnswer(q, (cur) => ({ ...cur, playCount: (cur.playCount ?? 0) + 1 }));

  const jumpTo = (sIdx: number, qIndex: number) => {
    setSecIdx(sIdx);
    setQIdx(qIndex);
    setSheetOpen(false);
    setZakoQ(null);
  };

  // 前面最近一個有題目的考科；沒有就不能再往前
  const prevSecIdx = sections.reduce((found, s, i) => (i < secIdx && s.questions.length > 0 ? i : found), -1);
  const canPrev = qIdx > 0 || prevSecIdx >= 0;
  const goPrev = () => {
    if (qIdx > 0) jumpTo(secIdx, qIdx - 1);
    else if (prevSecIdx >= 0) jumpTo(prevSecIdx, sections[prevSecIdx].questions.length - 1);
  };

  // 「下一題」要去哪裡：同科還有題目＝question；這科還在出題、下一題還沒好＝wait；
  // 後面還有考科（含排隊中、出題中、失敗的）＝section（這科一題都還沒有時也可以先去後面的考科）；都沒有了＝submit（整份考卷的最後一題，按鈕改成「交卷」）
  const nextSecIdx = sections.findIndex((s, i) => i > secIdx && (s.questions.length > 0 || s.status !== "done"));
  const nextStep: "question" | "wait" | "section" | "submit" =
    currentSec && qIdx < currentSec.questions.length - 1
      ? "question"
      : (currentSec?.status === "generating" || currentSec?.status === "pending") && (currentQ || nextSecIdx < 0)
        ? "wait"
        : nextSecIdx >= 0
          ? "section"
          : "submit";

  const goNext = () => {
    if (nextStep === "question") jumpTo(secIdx, qIdx + 1);
    else if (nextStep === "section") jumpTo(nextSecIdx, 0);
  };

  // 鍵盤快捷鍵：1-4 選答、左右箭頭切題、F 標記。
  // 每次 render 都換成最新的處理函式：出題中 sections 是原地更新，靠相依陣列會漏掉剛出好的題目
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || e.ctrlKey || e.altKey || e.metaKey) return;
    // 答題卡、確認視窗或 App 的提示視窗開著時不處理
    if (submitting || document.querySelector(".modal-back, .notice-backdrop")) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      goPrev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      goNext();
    } else if (currentQ && ["1", "2", "3", "4"].includes(e.key)) {
      const idx = Number(e.key) - 1;
      if (idx < currentQ.options.length) {
        e.preventDefault();
        setChoice(currentQ, idx);
      }
    } else if (currentQ && e.key.toLowerCase() === "f" && !e.repeat) {
      e.preventDefault();
      toggleFlag(currentQ);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleSubmit = () => {
    submit(elapsedRef.current);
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
  const failedSecs = sections.filter((s) => s.status === "error").map((s) => SECTION_LABEL[s.id]);
  const anyGenerating = sections.some((s) => s.status === "generating" || s.status === "pending");

  const secElapsed = job?.t0 ? Math.max(0, Math.floor((Date.now() - job.t0) / 1000)) : 0;

  const navFoot = (
    <footer className="ex-nav-foot">
      <button className="btn" disabled={!canPrev} onClick={goPrev}>
        <Icon name="left" size={16} /> 上一題
      </button>
      <span className="muted small ex-kbd-hint">快捷鍵：1–4 選答・←/→ 換題・F 標記</span>
      {nextStep === "submit" ? (
        // 和「下一題」同一個位置，連點時可能誤按，所以一律先跳確認視窗
        <button key="submit" className="btn primary" disabled={totalQs === 0 || submitting} onClick={() => setConfirmSubmit(true)}>
          <Icon name="check" size={16} /> 交卷
        </button>
      ) : (
        <button key="next" className="btn primary" onClick={goNext} disabled={nextStep === "wait"}>
          {nextStep === "wait" ? "下一題出題中…" : <>下一題 <Icon name="right" size={16} /></>}
        </button>
      )}
    </footer>
  );

  return (
    <div className="exam-runner">
      {/* 頂部狀態列 */}
      <header className="ex-top">
        <button
          className="btn ghost ex-back"
          disabled={submitting}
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
          <button className="btn primary small" disabled={totalQs === 0 || submitting} onClick={() => setConfirmSubmit(true)}>
            {submitting ? "交卷中…" : "交卷"}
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
              onClick={() => jumpTo(i, 0)}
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

      {/* 交卷失敗 */}
      {submitError && (
        <GenFailure
          title="交卷沒有成功"
          error={submitError}
          note={timeUp ? "作答時間已到，答案都還在，請再交一次。" : "題目和答案都還在，可以再交一次，也可以繼續作答。"}
          retryLabel="重新交卷"
          retry={handleSubmit}
        />
      )}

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

      {!currentQ && currentSec && navFoot}

      {/* 題目主體 */}
      {currentQ && (
        <div ref={workRef} className={`ex-workspace${passage ? " with-passage" : ""}`}>
          {passage && (
            <aside key={passage.id} className={`panel ex-passage${passage.kind === "info" ? " info-box" : ""}`}>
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

            {navFoot}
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
              {failedSecs.length > 0 && (
                <p>
                  提醒：「{failedSecs.join("」「")}」出題失敗、題目不完整，沒出好的題目不會計分。想考完整份可以先回到該科重試。
                </p>
              )}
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
