import { useEffect, useMemo, useRef, useState } from "react";
import { api, Entry, ExamMistake, ExamRecord, ExamSummary, onDataChanged } from "../lib/api";
import {
  buildBlueprint,
  buildQuestionNumbers,
  defaultTimeLimitSec,
  formatExamCode,
  formatExamLabel,
  formatMistakeRef,
  JLPT_LEVELS,
  makeExamTitle,
  modeLabel,
  QTYPE_LABEL,
  SECTION_LABEL,
  SECTION_ORDER,
} from "../lib/examBlueprint";
import { createEmptySections, tokenizeSection } from "../lib/examGen";
import {
  cancelExamJob,
  getActiveExamId,
  setActiveExamId,
  startExamGeneration,
  updateExamJobTitle,
} from "../lib/examJobs";
import { buildDrillSections, withMistakeKeys } from "../lib/examMistakes";
import { scoreExam } from "../lib/examScoring";
import type {
  ExamAnswerState,
  ExamConfig,
  ExamMode,
  ExamPaperData,
  ExamPassage,
  ExamQuestion,
  ExamReview,
  ExamSectionId,
  JlptLevel,
} from "../lib/examTypes";
import type { Core } from "../lib/lookup";
import { Dropdown } from "./Dropdown";
import { ExamResult } from "./ExamResult";
import { ExamRunner } from "./ExamRunner";
import { rowKeys } from "../lib/modal";
import { Icon } from "./Icons";
import { Info } from "./Info";

export function ExamPage({
  onOpenEntry,
  onOpenGrammar,
  goSettings,
}: {
  onOpenEntry: (e: Entry<Core>) => void;
  onOpenGrammar: (pattern: string, explain?: string) => void;
  goSettings: () => void;
}) {
  const [active, setActive] = useState<ExamRecord | null>(null);
  const [lobbyTab, setLobbyTab] = useState<"history" | "mistakes">("history");
  const [history, setHistory] = useState<ExamSummary[]>([]);
  const [mistakes, setMistakes] = useState<ExamMistake[]>([]);
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; text: string } | null>(null);
  const cancelRenameRef = useRef(false);
  const [jumpQno, setJumpQno] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // 新考卷設定
  const [level, setLevel] = useState<JlptLevel>("N5");
  const [mode, setMode] = useState<ExamMode>("full");
  const [singleSec, setSingleSec] = useState<ExamSectionId>("vocab");
  const [practice, setPractice] = useState(false);
  const [instantCheck, setInstantCheck] = useState(true);
  const [personalize, setPersonalize] = useState(false);

  // 錯題本篩選
  const [mLevel, setMLevel] = useState<string>("");
  const [mSec, setMSec] = useState<string>("");
  const [mExamSeq, setMExamSeq] = useState<string>("");
  const [mShowMastered, setMShowMastered] = useState(false);

  const loadLobby = async () => {
    try {
      const [h, m] = await Promise.all([
        api.examList(100),
        api.examMistakeList(mLevel || null, mSec || null, mShowMastered),
      ]);
      setHistory(h);
      setMistakes(m);
    } catch {
      /* 忽略 */
    }
  };

  useEffect(() => {
    loadLobby();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mLevel, mSec, mShowMastered]);

  useEffect(() => {
    const id = getActiveExamId();
    if (id != null) {
      api
        .examGet(id)
        .then((ex) => {
          if (ex) setActive(ex);
        })
        .catch((e: any) => setErr(`考卷打不開：${String(e?.message ?? e)}`));
    }
    return onDataChanged(() => {
      setActive(null);
      setActiveExamId(null);
      setJumpQno(null);
      loadLobby();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 提示窗的「前往模擬考」：已經在這個分頁時不會重新掛載，要另外通知才會打開那份考卷
  const activeIdRef = useRef<number | null>(null);
  activeIdRef.current = active?.id ?? null;
  useEffect(() => {
    const onOpen = () => {
      const id = getActiveExamId();
      if (id != null && id !== activeIdRef.current) openExam(id);
    };
    window.addEventListener("exam-open", onOpen);
    return () => window.removeEventListener("exam-open", onOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openExam = async (id: number, targetQno: number | null = null) => {
    setErr(null);
    const ex = await api.examGet(id).catch((e: any) => {
      setErr(`考卷打不開：${String(e?.message ?? e)}`);
      return null;
    });
    if (ex) {
      setJumpQno(targetQno);
      setActive(ex);
      setActiveExamId(ex.id);
      // 還有尚未完成的考科且是進行中時自動續產
      if (ex.status === "in_progress" && ex.mode !== "mistakes") {
        const secs = (ex.data as ExamPaperData)?.sections ?? [];
        // generating：上次出題到一半就關掉 App，存下來的狀態停在出題中
        if (secs.some((s) => s.status !== "done")) {
          startExamGeneration(ex);
        }
      }
    }
  };

  const saveRename = async () => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setRenaming(null);
      return;
    }
    if (!renaming) return;
    const { id, text } = renaming;
    const t = text.trim();
    setRenaming(null);
    const old = history.find((h) => h.id === id)?.title;
    if (!t || t === old) return;
    try {
      await api.examRename(id, t);
      updateExamJobTitle(id, t);
      loadLobby();
    } catch {
      /* 忽略 */
    }
  };

  const examFilterOptions = useMemo(() => {
    const map = new Map<number, { seq: number; label: string }>();
    for (const m of mistakes) {
      if (!m.exam_seq || m.exam_seq <= 0 || map.has(m.exam_seq)) continue;
      const code = formatExamCode(m.exam_seq);
      const label = m.exam_exists && m.exam_title ? `${code} ${m.exam_title}` : `${code}（已刪除）`;
      map.set(m.exam_seq, { seq: m.exam_seq, label });
    }
    return [...map.values()].sort((a, b) => b.seq - a.seq);
  }, [mistakes]);

  const activeExamSeq =
    mExamSeq && examFilterOptions.some((o) => String(o.seq) === mExamSeq) ? mExamSeq : "";

  const visibleMistakes = useMemo(
    () => (activeExamSeq ? mistakes.filter((m) => String(m.exam_seq) === activeExamSeq) : mistakes),
    [mistakes, activeExamSeq],
  );

  // 開考：連點只算一次（每多建一份就多一輪出題費用），失敗時顯示原因
  const startingRef = useRef(false);
  const begin = async (start: () => Promise<void>) => {
    if (startingRef.current) return;
    startingRef.current = true;
    try {
      await start();
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      startingRef.current = false;
    }
  };

  const startNewExam = async (override?: {
    level?: JlptLevel;
    mode?: ExamMode;
    singleSec?: ExamSectionId;
    practice?: boolean;
    instantCheck?: boolean;
    personalize?: boolean;
  }) => {
    setErr(null);
    const lv = override?.level ?? level;
    const md = override?.mode ?? mode;
    const ss = override?.singleSec ?? singleSec;
    const pr = override?.practice ?? practice;
    const config: ExamConfig = {
      level: lv,
      mode: md,
      practice: pr,
      instantCheck: pr ? override?.instantCheck ?? instantCheck : false,
      personalize: override?.personalize ?? personalize,
      singleSection: md === "section" ? ss : undefined,
      timeLimitSec: defaultTimeLimitSec(lv, md, ss),
    };
    const data: ExamPaperData = { sections: createEmptySections(config) };
    const title = makeExamTitle(lv, md, ss);
    try {
      const id = await api.examSave({
        level: lv,
        mode: md,
        practice: config.practice,
        instant_check: config.instantCheck,
        status: "in_progress",
        title,
        config,
        data,
        answers: {},
        elapsed_sec: 0,
      });
      const rec = await api.examGet(id);
      if (!rec) throw new Error("無法建立模擬考紀錄");
      setActive(rec);
      setActiveExamId(rec.id);
      startExamGeneration(rec);
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    }
  };

  const startMistakeDrill = async (sourceQs?: ExamQuestion[], sourcePassages?: ExamPassage[]) => {
    setErr(null);
    let qs: ExamQuestion[] = sourceQs ?? [];
    if (!qs.length) {
      const pool = visibleMistakes.filter((m) => !m.mastered).slice(0, 20);
      qs = pool.map((m) => ({
        ...(m.question as ExamQuestion),
        mistake_id: m.id,
        level: m.level as JlptLevel,
      }));
    }
    if (!qs.length) {
      setErr("目前沒有可練習的錯題。");
      return;
    }
    const known = new Map<string, number>();
    if (sourceQs?.length) {
      const all = await api.examMistakeList(null, null, true).catch(() => [] as ExamMistake[]);
      all.forEach((m) => known.set(m.qkey, m.id));
    }
    const sections = buildDrillSections(qs, sourcePassages ?? [], qs[0].level || level, known);
    const lv = (qs[0].level || mLevel || level) as JlptLevel;
    const config: ExamConfig = {
      level: lv,
      mode: "mistakes",
      practice: true,
      instantCheck: true,
      personalize: false,
      timeLimitSec: 15 * 60,
      mistakeCount: qs.length,
    };
    const id = await api.examSave({
      level: lv,
      mode: "mistakes",
      practice: true,
      instant_check: true,
      status: "in_progress",
      title: `JLPT 錯題重練（${qs.length} 題）`,
      config,
      data: { sections },
      answers: {},
      elapsed_sec: 0,
    });
    const rec = await api.examGet(id);
    if (rec) {
      setJumpQno(null);
      setActive(rec);
      setActiveExamId(rec.id);
    }
  };

  const handleSubmit = async (
    exam: ExamRecord,
    submitted: ExamPaperData,
    answers: Record<string, ExamAnswerState>,
    elapsed: number,
  ) => {
    cancelExamJob(exam.id);
    // 還在出題的那一科題目還沒分詞，檢討時才能點單字；錯題的去重鍵也在這裡算好
    const secs = await Promise.all(
      submitted.sections.map((s) =>
        s.tokenized || !s.questions.length ? s : tokenizeSection(s, exam.level as JlptLevel).catch(() => s),
      ),
    );
    const data = withMistakeKeys({ ...submitted, sections: secs }, exam.level);
    const sc = scoreExam(exam.level as JlptLevel, exam.mode as ExamMode, data, answers);
    const qNums = buildQuestionNumbers(data);
    const updated: ExamRecord = {
      ...exam,
      data,
      answers,
      elapsed_sec: elapsed,
      status: "completed",
      score: sc,
      completed_at: Date.now(),
    };
    await api.examSave(updated);

    // 寫入錯題本（答錯收錄並附帶所屬文章快照、原始考試編號與全卷題號；錯題重練答對自動標記為已掌握）
    for (const sec of data.sections) {
      const pMap = new Map(sec.passages.map((p) => [p.id, p]));
      for (const q of sec.questions) {
        const picked = answers[q.id]?.choice;
        if (picked !== q.answer) {
          const p = q.passage_id ? pMap.get(q.passage_id) : undefined;
          const snapshot = p ? { ...q, _passage: p } : q;
          await api
            .examMistakeUpsert({
              qkey: q.qkey,
              exam_id: exam.id,
              exam_seq: exam.seq ?? 0,
              qno: qNums.byId.get(q.id) ?? 0,
              level: q.level || exam.level,
              section: q.section,
              qtype: q.qtype,
              question: snapshot,
              user_choice: picked ?? null,
              correct_choice: q.answer,
            })
            .catch(() => {});
        } else if (q.mistake_id) {
          await api.examMistakeSetMastered(q.mistake_id, true).catch(() => {});
        }
      }
    }

    setActive(updated);
    loadLobby();
  };

  if (active?.status === "in_progress") {
    return (
      <ExamRunner
        key={active.id}
        exam={active}
        onExit={() => {
          setActive(null);
          setActiveExamId(null);
          setJumpQno(null);
          loadLobby();
        }}
        onSubmit={handleSubmit}
        onOpenEntry={onOpenEntry}
        onOpenGrammar={onOpenGrammar}
      />
    );
  }

  if (active?.status === "completed") {
    return (
      <ExamResult
        key={active.id}
        exam={active}
        initialQno={jumpQno}
        onJumpConsumed={() => setJumpQno(null)}
        onTitleChanged={(newTitle) => {
          updateExamJobTitle(active.id, newTitle);
          setActive((prev) => (prev ? { ...prev, title: newTitle } : prev));
          loadLobby();
        }}
        onBack={() => {
          setActive(null);
          setActiveExamId(null);
          setJumpQno(null);
          loadLobby();
        }}
        onRetake={() => {
          const lv = active.level as JlptLevel;
          const md = active.mode as ExamMode;
          const ss = (active.config as ExamConfig)?.singleSection;
          setActive(null);
          setActiveExamId(null);
          setJumpQno(null);
          // 沿用這份考卷的作答規則，不是大廳目前選的（開舊紀錄再考時兩者常常不同）
          startNewExam({
            level: lv,
            mode: md === "mistakes" ? "quick" : md,
            singleSec: ss,
            practice: active.practice,
            instantCheck: active.instant_check,
            personalize: (active.config as ExamConfig)?.personalize,
          });
        }}
        onRetryMistakes={(qs) => {
          const activePassages = ((active.data as ExamPaperData)?.sections ?? []).flatMap((s) => s.passages ?? []);
          setActive(null);
          setActiveExamId(null);
          setJumpQno(null);
          begin(() => startMistakeDrill(qs, activePassages));
        }}
        onOpenEntry={onOpenEntry}
        onOpenGrammar={onOpenGrammar}
        onReviewSaved={(r: ExamReview) => setActive((prev) => (prev ? { ...prev, review: r } : prev))}
      />
    );
  }

  const bp = buildBlueprint(level, mode, singleSec);
  const estCount = bp.reduce((s, x) => s + x.total, 0);
  const estMin = Math.round(defaultTimeLimitSec(level, mode, singleSec) / 60);
  const inProgress = history.filter((h) => h.status === "in_progress");

  return (
    <div className="exam-page">
      <header className="ex-lobby-head">
        <div>
          <h1>
            JLPT 模擬考 <span className="beta-badge">Beta</span>
          </h1>
          <p className="muted small">
            支援 N5～N1 四大考科（語彙、文法、讀解、聽解）。第一科出好立刻進考場，其餘科目在背景自動續產。
          </p>
        </div>
      </header>

      {/* 未完成續考提示 */}
      {inProgress.length > 0 && (
        <section className="panel ex-resume-banner">
          <div className="ex-resume-info">
            <Icon name="clock" size={18} />
            <div>
              <b>你有 {inProgress.length} 份進行中的模擬考</b>
              <div className="muted small">{formatExamLabel(inProgress[0])}・上次儲存 {new Date(inProgress[0].updated_at).toLocaleString("zh-TW", { hour12: false })}</div>
            </div>
          </div>
          <button className="btn primary small" onClick={() => openExam(inProgress[0].id)}>
            繼續作答
          </button>
        </section>
      )}

      {/* 開考設定卡片 */}
      <section className="panel ex-setup-card">
        <div className="ex-setup-fields">
          <div className="ex-setup-field">
            <div className="ex-setup-label">目標等級</div>
            <Dropdown
              className="pick-dd"
              ariaLabel="目標等級"
              value={level}
              onChange={setLevel}
              options={JLPT_LEVELS.map((lv) => ({ value: lv, label: lv }))}
            />
          </div>

          <div className="ex-setup-field">
            <div className="ex-setup-label">考試模式</div>
            <Dropdown
              className="pick-dd"
              ariaLabel="考試模式"
              value={mode}
              onChange={setMode}
              options={[
                { value: "full", label: "完整模擬考" },
                { value: "section", label: "單科練習" },
                { value: "quick", label: "快速測驗" },
              ]}
            />
          </div>

          {mode === "section" && (
            <div className="ex-setup-field">
              <div className="ex-setup-label">練習科目</div>
              <Dropdown
                className="pick-dd"
                ariaLabel="練習科目"
                value={singleSec}
                onChange={setSingleSec}
                options={SECTION_ORDER.map((id) => ({ value: id, label: SECTION_LABEL[id] }))}
              />
            </div>
          )}

          <div className="ex-setup-field">
            <div className="ex-setup-label">
              作答規則
              <Info>
                實戰模式：倒數計時（歸零自動交卷）、聽解限播 1 次、交卷才看解析、N3～N1 不標振假名。練習模式：不限時可暫停、聽解可重播調速、可手動開關非考點振假名。漢字讀音題的目標詞在任何模式都絕不標振假名。
              </Info>
            </div>
            <Dropdown
              className="pick-dd"
              ariaLabel="作答規則"
              value={practice ? "practice" : "real"}
              onChange={(v) => setPractice(v === "practice")}
              options={[
                { value: "real", label: "實戰模式" },
                { value: "practice", label: "練習模式" },
              ]}
            />
          </div>
        </div>

        <div className="ex-setup-field">
          <div className="ex-setup-label">選項</div>
          <div className="ex-checks">
            {practice && (
              <button type="button" role="checkbox" aria-checked={instantCheck} className={`pick-item compact${instantCheck ? " on" : ""}`} onClick={() => setInstantCheck((v) => !v)}>
                <span className="pick-box" aria-hidden>{instantCheck && <Icon name="check" size={13} />}</span>
                <span className="pick-label">逐題即時對答案</span>
              </button>
            )}
            <button type="button" role="checkbox" aria-checked={personalize} className={`pick-item compact${personalize ? " on" : ""}`} onClick={() => setPersonalize((v) => !v)}>
              <span className="pick-box" aria-hidden>{personalize && <Icon name="check" size={13} />}</span>
              <span className="pick-label">融入我的生字本／文法／錯題（約 30%）</span>
            </button>
          </div>
        </div>

        {err && (
          <div className="error-box">
            {err}
            {err.includes("尚未選擇模型") && (
              <div style={{ marginTop: 6 }}>
                <button className="btn small" onClick={goSettings}>前往設定模型</button>
              </div>
            )}
          </div>
        )}

        <footer className="ex-setup-foot">
          <div className="muted small">
            預計 <b>{estCount}</b> 題・{practice ? `建議約 ${estMin} 分鐘（不限時）` : `倒數 ${estMin} 分鐘`}
            {mode === "full" && "・採 180 分模擬換算制"}
          </div>
          <button className="btn primary ex-start-btn" onClick={() => begin(() => startNewExam())}>
            <Icon name="exam" size={17} /> 開始模擬考
          </button>
        </footer>
      </section>

      {/* 歷史紀錄／錯題本切換 */}
      <section className="ex-lobby-lists">
        <div className="ex-lobby-tabs">
          <div className="seg" role="tablist">
            <button role="tab" aria-selected={lobbyTab === "history"} className={`seg-btn${lobbyTab === "history" ? " on" : ""}`} onClick={() => setLobbyTab("history")}>
              考試紀錄（{history.length}）
            </button>
            <button role="tab" aria-selected={lobbyTab === "mistakes"} className={`seg-btn${lobbyTab === "mistakes" ? " on" : ""}`} onClick={() => setLobbyTab("mistakes")}>
              錯題本（{visibleMistakes.length}）
            </button>
          </div>
          {lobbyTab === "mistakes" && visibleMistakes.some((m) => !m.mastered) && (
            <button className="btn primary small" onClick={() => begin(() => startMistakeDrill())}>
              <Icon name="refresh" size={14} /> 開始錯題重練
            </button>
          )}
        </div>

        {lobbyTab === "history" ? (
          history.length === 0 ? (
            <div className="panel muted" style={{ textAlign: "center" }}>
              還沒有考試紀錄。選好等級與模式，按「開始模擬考」就可以開始練習！
            </div>
          ) : (
            <ul className="panel ex-hist-list">
              {history.map((h) => (
                <li key={h.id} className="ex-hist-row">
                  <span className="jlpt-slot">{h.level}</span>
                  {renaming?.id === h.id ? (
                    <div className="ex-rename">
                      {h.seq > 0 && <span className="ex-code">{formatExamCode(h.seq)}</span>}
                      <input
                        autoFocus
                        value={renaming.text}
                        maxLength={80}
                        aria-label="考卷標題／備註"
                        onChange={(e) => setRenaming({ id: h.id, text: e.target.value })}
                        onFocus={(e) => e.currentTarget.select()}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) saveRename();
                          if (e.key === "Escape") {
                            cancelRenameRef.current = true;
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={saveRename}
                      />
                    </div>
                  ) : (
                    <>
                      <div className="ex-hist-main" onClick={() => openExam(h.id)} {...rowKeys(() => openExam(h.id))}>
                        <div className="ex-hist-title">
                          {h.seq > 0 && <span className="ex-code">{formatExamCode(h.seq)}</span>}
                          <b>{h.title}</b>
                        </div>
                        <div className="muted small">
                          {h.status === "in_progress" ? "進行中" : "已完成"}・{h.practice ? "練習" : "實戰"}・
                          {modeLabel(h.mode as ExamMode)}・
                          {new Date(h.updated_at).toLocaleDateString("zh-TW")}
                        </div>
                      </div>
                      <div className="ex-hist-score">
                        {h.status === "completed" && h.score ? (
                          h.score.scaled ? (
                            <b className={h.score.passed ? "ok-txt" : "bad-txt"}>{h.score.total}/180</b>
                          ) : (
                            <b>{h.score.rate}%</b>
                          )
                        ) : (
                          <span className="badge">續考</span>
                        )}
                      </div>
                      {confirmDelId === h.id ? (
                        <div className="set-line">
                          <button className="btn small" onClick={() => setConfirmDelId(null)}>取消</button>
                          <button
                            className="btn danger small"
                            onClick={async () => {
                              await api.examDelete(h.id);
                              cancelExamJob(h.id);
                              setConfirmDelId(null);
                              loadLobby();
                            }}
                          >
                            刪除
                          </button>
                        </div>
                      ) : (
                        <div className="ex-hist-acts">
                          <button
                            className="icon-btn"
                            title="修改標題／備註"
                            aria-label="修改標題／備註"
                            onClick={() => {
                              cancelRenameRef.current = false;
                              setRenaming({ id: h.id, text: h.title });
                            }}
                          >
                            <Icon name="pencil" size={14} />
                          </button>
                          <button className="icon-btn" title="刪除紀錄" aria-label="刪除紀錄" onClick={() => setConfirmDelId(h.id)}>
                            <Icon name="trash" size={15} />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )
        ) : (
          <div className="ex-mistakes-wrap">
            <div className="ex-m-filters">
              <Dropdown
                value={mLevel}
                onChange={setMLevel}
                label="篩選等級"
                options={[
                  { value: "", label: "全部等級" },
                  ...JLPT_LEVELS.map((lv) => ({ value: lv, label: lv })),
                ]}
              />
              <Dropdown
                value={mSec}
                onChange={setMSec}
                label="篩選考科"
                options={[
                  { value: "", label: "全部考科" },
                  ...SECTION_ORDER.map((id) => ({ value: id, label: SECTION_LABEL[id] })),
                ]}
              />
              <Dropdown
                value={activeExamSeq}
                onChange={setMExamSeq}
                label="篩選考卷"
                options={[
                  { value: "", label: "全部考卷" },
                  ...examFilterOptions.map((o) => ({ value: String(o.seq), label: o.label })),
                ]}
              />
              <button
                type="button"
                role="checkbox"
                aria-checked={mShowMastered}
                className={`pick-item compact${mShowMastered ? " on" : ""}`}
                onClick={() => setMShowMastered((v) => !v)}
              >
                <span className="pick-box" aria-hidden>{mShowMastered && <Icon name="check" size={13} />}</span>
                <span className="pick-label">顯示已掌握</span>
              </button>
            </div>

            {visibleMistakes.length === 0 ? (
              <div className="panel muted" style={{ textAlign: "center" }}>
                目前沒有符合條件的錯題。
              </div>
            ) : (
              <ul className="panel ex-hist-list">
                {visibleMistakes.map((m) => {
                  const refLabel = formatMistakeRef(m.exam_seq, m.qno);
                  const canJump = !!m.exam_exists && m.exam_id != null;
                  return (
                    <li key={m.id} className={`ex-hist-row${m.mastered ? " mastered" : ""}`}>
                      <span className="jlpt-slot">{m.level}</span>
                      <div className="ex-hist-main">
                        <b className="jp">{m.question?.target || String(m.question?.stem ?? "").slice(0, 40)}</b>
                        <div className="muted small ex-m-meta">
                          {refLabel &&
                            (canJump ? (
                              <button
                                type="button"
                                className="ex-ref-badge link"
                                title={m.exam_title ? `前往 ${formatExamCode(m.exam_seq)} ${m.exam_title} 檢討這題` : `前往 ${refLabel}`}
                                onClick={() => openExam(m.exam_id!, m.qno > 0 ? m.qno : null)}
                              >
                                {refLabel}
                              </button>
                            ) : (
                              <span className="ex-ref-badge deleted" title="原考卷已刪除">
                                {refLabel}
                              </span>
                            ))}
                          <span>
                            {SECTION_LABEL[m.section as ExamSectionId] ?? m.section}・
                            {QTYPE_LABEL[m.qtype as keyof typeof QTYPE_LABEL] ?? m.qtype}・錯 {m.wrong_count} 次
                          </span>
                        </div>
                      </div>
                      <button
                        className={`btn small${m.mastered ? "" : " ghost"}`}
                        onClick={async () => {
                          await api.examMistakeSetMastered(m.id, !m.mastered);
                          loadLobby();
                        }}
                      >
                        <Icon name="check" size={14} /> {m.mastered ? "已掌握" : "標記掌握"}
                      </button>
                      <button
                        className="icon-btn"
                        title="移除錯題"
                        aria-label="移除錯題"
                        onClick={async () => {
                          await api.examMistakeDelete(m.id);
                          loadLobby();
                        }}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
