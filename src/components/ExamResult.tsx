import { useEffect, useMemo, useRef, useState } from "react";
import { api, Entry, ExamRecord } from "../lib/api";
import { ExamAudioController, ROLE_LABEL, resolveLineKana } from "../lib/examAudio";
import { buildQuestionNumbers, formatExamCode, QTYPE_LABEL, SECTION_LABEL, SECTION_SHORT } from "../lib/examBlueprint";
import { runExamReview } from "../lib/examGen";
import { scoreExam } from "../lib/examScoring";
import type {
  DialogueTurn,
  ExamAnswerState,
  ExamPaperData,
  ExamPassage,
  ExamQuestion,
  ExamReview,
  ExamScore,
  ExamSectionId,
} from "../lib/examTypes";
import type { Core } from "../lib/lookup";
import { Confetti } from "./Confetti";
import { GenFailure, Prose, zh } from "./Detail";
import { ExamPdfDialog } from "./ExamPdf";
import { ExamShareDialog } from "./ExamShare";
import { ReviewTokenText } from "./ExamText";
import { ExamZakoPanel } from "./ExamZakoPanel";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icons";
import { Dots } from "./Markdown";
import { Zako } from "./Zako";

export function ExamResult({
  exam,
  initialQno = null,
  onJumpConsumed,
  onTitleChanged,
  onBack,
  onRetake,
  onRetryMistakes,
  onOpenEntry,
  onOpenGrammar,
  onReviewSaved,
}: {
  exam: ExamRecord;
  initialQno?: number | null;
  onJumpConsumed?: () => void;
  onTitleChanged?: (title: string) => void;
  onBack: () => void;
  onRetake: () => void;
  onRetryMistakes: (questions: ExamQuestion[]) => void;
  onOpenEntry: (e: Entry<Core>) => void;
  onOpenGrammar: (pattern: string, explain?: string) => void;
  onReviewSaved: (review: ExamReview) => void;
}) {
  const data = (exam.data ?? { sections: [] }) as ExamPaperData;
  const answers = (exam.answers ?? {}) as Record<string, ExamAnswerState>;
  const qNums = useMemo(() => buildQuestionNumbers(data), [data]);
  const score: ExamScore = useMemo(
    () => (exam.score as ExamScore | null) ?? scoreExam(exam.level as any, exam.mode as any, data, answers),
    [exam.score, exam.level, exam.mode, data, answers],
  );

  const [review, setReview] = useState<ExamReview | null>(exam.review as ExamReview | null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewErr, setReviewErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "wrong" | "flagged">("all");
  const [secFilter, setSecFilter] = useState<"all" | ExamSectionId>("all");
  const [shareOpen, setShareOpen] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [zakoQ, setZakoQ] = useState<ExamQuestion | null>(null);
  const [savedGrammars, setSavedGrammars] = useState<Record<string, boolean>>({});
  const [playingTurn, setPlayingTurn] = useState<string | null>(null);
  const [showConfetti, setShowConfetti] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(exam.title);
  const [hiQno, setHiQno] = useState<number | null>(null);
  const cancelEditRef = useRef(false);
  const audioRef = useRef<ExamAudioController | null>(null);
  const genStarted = useRef(false);

  useEffect(() => {
    setTitleDraft(exam.title);
    setEditingTitle(false);
  }, [exam.id, exam.title]);

  const saveTitle = async () => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditingTitle(false);
      setTitleDraft(exam.title);
      return;
    }
    const t = titleDraft.trim();
    setEditingTitle(false);
    if (!t || t === exam.title) {
      setTitleDraft(exam.title);
      return;
    }
    try {
      await api.examRename(exam.id, t);
      onTitleChanged?.(t);
    } catch {
      setTitleDraft(exam.title);
    }
  };

  useEffect(() => {
    if (!initialQno || initialQno <= 0) return;
    setFilter("all");
    setSecFilter("all");
    setHiQno(initialQno);
    const outerTimer = window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-qno="${initialQno}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      onJumpConsumed?.();
    }, 60);
    return () => {
      window.clearTimeout(outerTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQno, exam.id]);

  useEffect(() => {
    if (hiQno == null) return;
    const t = window.setTimeout(() => setHiQno(null), 2600);
    return () => window.clearTimeout(t);
  }, [hiQno]);

  useEffect(() => {
    if (score.scaled && score.passed) {
      setShowConfetti(true);
      const t = setTimeout(() => setShowConfetti(false), 3800);
      return () => clearTimeout(t);
    }
  }, [score.scaled, score.passed]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      audioRef.current?.stop();
    };
  }, []);

  // 載入文法收藏狀態
  const allQuestions = useMemo(() => data.sections.flatMap((s) => s.questions), [data]);
  const wrongQuestions = useMemo(() => allQuestions.filter((q) => answers[q.id]?.choice !== q.answer), [allQuestions, answers]);

  useEffect(() => {
    const pats = [...new Set(allQuestions.map((q) => q.grammar_point?.pattern).filter(Boolean) as string[])];
    if (!pats.length) return;
    api
      .grammarSaved(pats)
      .then((res) => {
        const m: Record<string, boolean> = {};
        pats.forEach((p, i) => (m[p] = !!res[i]));
        setSavedGrammars(m);
      })
      .catch(() => {});
  }, [allQuestions]);

  const runReview = async () => {
    setReviewBusy(true);
    setReviewErr(null);
    try {
      const r = await runExamReview(exam, score);
      // 已經離開這份成績（可能正在考下一份）：總評已存檔，不可以交給畫面上的另一份考卷
      if (!mounted.current) return;
      setReview(r);
      onReviewSaved(r);
    } catch (e: any) {
      setReviewErr(String(e?.message ?? e));
    } finally {
      setReviewBusy(false);
    }
  };

  useEffect(() => {
    if (!review && !genStarted.current && allQuestions.length > 0) {
      genStarted.current = true;
      runReview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam.id]);

  const playTurn = (key: string, turn: DialogueTurn) => {
    if (!audioRef.current) {
      audioRef.current = new ExamAudioController((st) => {
        if (st.status === "idle") setPlayingTurn(null);
      });
    }
    if (playingTurn === key) {
      audioRef.current.stop();
      setPlayingTurn(null);
      return;
    }
    // playSegments 一開始會先停掉上一句（通知 idle），所以播放中的標記要在它之後設
    audioRef.current.playSegments(
      [{ role: turn.speaker, text: turn.text, kana: resolveLineKana(turn.text, turn.reading, turn.toks), turnIndex: 0 }],
      () => setPlayingTurn(null),
    );
    setPlayingTurn(key);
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
      jlpt: gp.jlpt || exam.level,
      entry_id: null,
    });
    setSavedGrammars((m) => ({ ...m, [gp.pattern]: on }));
  };

  const pMap = useMemo(() => {
    const m = new Map<string, ExamPassage>();
    data.sections.forEach((s) => s.passages.forEach((p) => m.set(p.id, p)));
    return m;
  }, [data]);

  const visibleSections = data.sections
    .filter((s) => secFilter === "all" || s.id === secFilter)
    .map((s) => ({
      ...s,
      filtered: s.questions.filter((q) => {
        const st = answers[q.id];
        if (filter === "wrong") return st?.choice !== q.answer;
        if (filter === "flagged") return !!st?.flagged;
        return true;
      }),
    }))
    .filter((s) => s.filtered.length > 0);

  return (
    <div className="exam-result">
      {showConfetti && <Confetti />}

      <header className="ex-res-top">
        <button className="btn ghost" onClick={onBack}>
          <Icon name="left" size={16} /> 返回模擬考大廳
        </button>
        <div className="ex-res-actions">
          <button className="btn small" onClick={() => setShareOpen(true)}>
            <Icon name="share" size={15} /> 分享成績圖片
          </button>
          <button className="btn small" onClick={() => setPdfOpen(true)}>
            <Icon name="download" size={15} /> 匯出 PDF
          </button>
          {wrongQuestions.length > 0 && (
            <button className="btn small" onClick={() => onRetryMistakes(wrongQuestions)}>
              <Icon name="refresh" size={15} /> 重練本次錯題（{wrongQuestions.length}）
            </button>
          )}
          <button className="btn primary small" onClick={onRetake}>
            再考一次
          </button>
        </div>
      </header>

      {/* 成績總覽卡 */}
      <section className="panel ex-score-card">
        <div className="ex-score-head">
          <div>
            <div className="ex-score-tags">
              <span className="tag jlpt">JLPT {exam.level}</span>
              <span className="badge">{exam.practice ? "練習模式" : "實戰模式"}</span>
              <span className={`ex-verdict ${score.passed ? "pass" : "fail"}`}>
                <Icon name="award" size={15} />
                {score.scaled
                  ? score.passed
                    ? "模擬合格"
                    : score.failedCutoffs.length
                      ? `未達單科基準（${score.failedCutoffs.join("、")}）`
                      : "未達總分合格線"
                  : score.passed
                    ? "達標（≥60%）"
                    : "繼續加油"}
              </span>
            </div>
            {editingTitle ? (
              <div className="ex-title-row">
                {exam.seq > 0 && <span className="ex-code lg">{formatExamCode(exam.seq)}</span>}
                <input
                  className="ex-title-input"
                  autoFocus
                  value={titleDraft}
                  maxLength={80}
                  aria-label="考卷標題／備註"
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) saveTitle();
                    if (e.key === "Escape") {
                      cancelEditRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={saveTitle}
                />
              </div>
            ) : (
              <div className="ex-title-row">
                {exam.seq > 0 && <span className="ex-code lg">{formatExamCode(exam.seq)}</span>}
                <h1>{exam.title}</h1>
                <button
                  className="icon-btn"
                  title="修改標題／備註"
                  aria-label="修改標題／備註"
                  onClick={() => {
                    cancelEditRef.current = false;
                    setTitleDraft(exam.title);
                    setEditingTitle(true);
                  }}
                >
                  <Icon name="pencil" size={16} />
                </button>
              </div>
            )}
          </div>

          <div className="ex-big-score">
            <b>{score.scaled ? score.total : `${score.rate}%`}</b>
            <span>{score.scaled ? "/ 180" : `答對 ${score.correct} / ${score.totalQuestions}`}</span>
          </div>
        </div>

        {score.scaled && (
          <p className="muted small ex-irt-note">
            模擬換算分（非官方 IRT 計分）：總分合格線 {score.passTotal} 分，各評分大項須達門檻；實際答對 {score.correct} / {score.totalQuestions} 題（{score.rate}%）。
          </p>
        )}

        {score.scaled && score.categories.length > 0 && (
          <div className="ex-cat-grid">
            {score.categories.map((c) => {
              const pct = Math.min(100, (c.score / c.maxScore) * 100);
              const cutPct = (c.cutoff / c.maxScore) * 100;
              return (
                <div key={c.id} className={`ex-cat-item${c.passed ? "" : " fail"}`}>
                  <div className="ex-cat-head">
                    <span>{c.label}</span>
                    <b>
                      {c.score} / {c.maxScore}
                      <small className="muted">（門檻 {c.cutoff}）</small>
                    </b>
                  </div>
                  <div className="ex-bar-track">
                    <i style={{ width: `${pct}%` }} />
                    <span className="ex-cutoff-line" style={{ left: `${cutPct}%` }} title={`合格基準 ${c.cutoff} 分`} />
                  </div>
                  <div className="muted small">答對 {c.correct} / {c.total} 題</div>
                </div>
              );
            })}
          </div>
        )}

        {/* 各題型表現 */}
        {score.qtypes.length > 0 && (
          <div className="ex-qtypes">
            <div className="d-label">各題型表現（依正確率由低到高）</div>
            <div className="ex-qt-grid">
              {score.qtypes.map((t) => (
                <div key={`${t.section}-${t.qtype}`} className="ex-qt-row">
                  <span className="ex-qt-name">{SECTION_SHORT[t.section]}・{t.label}</span>
                  <div className="ex-bar-track sm">
                    <i className={t.rate < 50 ? "weak" : t.rate >= 80 ? "strong" : ""} style={{ width: `${t.rate}%` }} />
                  </div>
                  <span className="ex-qt-val">{t.correct}/{t.total}（{t.rate}%）</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ZAKO先生總評卡 */}
      <section className="panel ex-review-card">
        <div className="ex-review-head">
          <Zako size={48} />
          <div>
            <h2>ZAKO先生總評與補強建議</h2>
            <span className="muted small">根據這次答題表現與錯題產生的個人化講評</span>
          </div>
          <button className="btn ghost small" disabled={reviewBusy} onClick={runReview}>
            <Icon name="refresh" size={14} /> {review ? "重新生成" : "生成總評"}
          </button>
        </div>

        {reviewBusy && (
          <div className="ex-review-wait">
            <Dots /> <span className="muted small">ZAKO先生正在幫你批改考卷…</span>
          </div>
        )}
        {!reviewBusy && reviewErr && (
          <GenFailure
            compact
            error={reviewErr}
            title="ZAKO先生總評沒有產生出來"
            note="成績和逐題檢討不受影響，可以再試一次。"
            retryLabel="重新產生總評"
            retry={runReview}
          />
        )}
        {!reviewBusy && review && (
          <div className="ex-review-body">
            <p className="ex-review-summary">
              <Prose text={review.summary} terms={review.terms ?? []} />
            </p>
            <div className="ex-review-cols">
              {review.strengths.length > 0 && (
                <div className="ex-review-box ok">
                  <b>表現不錯</b>
                  <ul>
                    {review.strengths.map((s, i) => (
                      <li key={i}><Prose text={s} terms={review.terms ?? []} /></li>
                    ))}
                  </ul>
                </div>
              )}
              {review.weaknesses.length > 0 && (
                <div className="ex-review-box warn">
                  <b>待加強弱點</b>
                  <ul>
                    {review.weaknesses.map((s, i) => (
                      <li key={i}><Prose text={s} terms={review.terms ?? []} /></li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {review.next_steps.length > 0 && (
              <div className="ex-review-next">
                <b>下一步建議</b>
                <ul>
                  {review.next_steps.map((s, i) => (
                    <li key={i}><Prose text={s} terms={review.terms ?? []} /></li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 逐題檢討清單 */}
      <section className="ex-detail-sec">
        <div className="ex-filter-bar">
          <h2>逐題檢討</h2>
          <Dropdown
            className="filter-dd"
            label="題目"
            value={filter === "all" ? "" : filter}
            onChange={(v) => setFilter(v || "all")}
            options={[
              { value: "", label: `全部（${allQuestions.length}）` },
              { value: "wrong", label: `只看錯題（${wrongQuestions.length}）` },
              { value: "flagged", label: "已標記" },
            ]}
          />
          {data.sections.length > 1 && (
            <Dropdown
              className="filter-dd"
              label="科目"
              value={secFilter === "all" ? "" : secFilter}
              onChange={(v) => setSecFilter(v || "all")}
              options={[{ value: "", label: "全部" }, ...data.sections.map((s) => ({ value: s.id, label: SECTION_LABEL[s.id] }))]}
            />
          )}
        </div>

        {visibleSections.length === 0 ? (
          <div className="panel muted" style={{ textAlign: "center" }}>沒有符合篩選條件的題目。</div>
        ) : (
          visibleSections.map((sec) => (
            <div key={sec.id} className="ex-rev-sec">
              <h3 className="ex-rev-sec-title">{SECTION_LABEL[sec.id]}</h3>
              {sec.filtered.map((q) => {
                const st = answers[q.id];
                const ok = st?.choice === q.answer;
                const p = q.passage_id ? pMap.get(q.passage_id) : undefined;
                const qno = qNums.byId.get(q.id) ?? 0;
                return (
                  <article
                    key={q.id}
                    data-qno={qno || undefined}
                    className={`panel ex-rev-q${ok ? " ok" : " bad"}${hiQno != null && hiQno === qno ? " jump-hi" : ""}`}
                  >
                    <div className="ex-q-top">
                      <div className="ex-q-badges">
                        {qno > 0 && <span className="ex-q-no">Q{qno}</span>}
                        <span className={`badge ${ok ? "ok" : "bad"}`}>{ok ? "答對" : st?.choice == null ? "未作答" : "答錯"}</span>
                        <span className="badge">{QTYPE_LABEL[q.qtype]}</span>
                        {st?.flagged && <span className="badge">已標記</span>}
                      </div>
                      <div className="set-line">
                        {q.grammar_point?.pattern && (
                          <button
                            className={`btn small ghost${savedGrammars[q.grammar_point.pattern] ? " fav" : ""}`}
                            onClick={() => toggleGrammarFav(q)}
                          >
                            <Icon name="heart" size={14} filled={!!savedGrammars[q.grammar_point.pattern]} />
                            {savedGrammars[q.grammar_point.pattern] ? "已收藏文法" : "收藏文法"}
                          </button>
                        )}
                        <button className="btn small" onClick={() => setZakoQ(q)}>
                          <Icon name="chat" size={14} /> 問ZAKO先生這題
                        </button>
                      </div>
                    </div>

                    {p && (
                      <details className="ex-rev-passage">
                        <summary>{p.title || "查看閱讀文章與中譯"}</summary>
                        <div className="ex-p-text jp">
                          {p.text.split(/\r?\n/).map((ln, li) => (
                            <div key={li} className="ex-p-line">
                              <ReviewTokenText text={ln} toks={p.lineToks?.[li]} onOpenEntry={onOpenEntry} />
                            </div>
                          ))}
                        </div>
                        {p.zh && <div className="ex-p-zh muted small">{zh(p.zh)}</div>}
                      </details>
                    )}

                    <div className="ex-rev-stem">
                      <ReviewTokenText text={q.stem} toks={q.stemToks} onOpenEntry={onOpenEntry} />
                      <span className="muted small" style={{ marginLeft: 8 }}>（可點單字開小卡）</span>
                    </div>
                    {q.stem_zh && <div className="muted small ex-rev-zh">{zh(q.stem_zh)}</div>}

                    {/* 聽解逐字稿與逐句重聽 */}
                    {q.dialogue && q.dialogue.length > 0 && (
                      <div className="ex-transcript">
                        <div className="d-label" style={{ marginBottom: 6 }}>聽解逐字稿（點喇叭逐句重聽）</div>
                        {q.situation && <div className="muted small" style={{ marginBottom: 6 }}>{q.situation}</div>}
                        {q.dialogue.map((d, di) => {
                          const tk = `${q.id}:${di}`;
                          const active = playingTurn === tk;
                          return (
                            <div key={di} className={`ex-turn${active ? " on" : ""}`}>
                              <button className="round-btn" title={active ? "停止" : "重聽這句"} onClick={() => playTurn(tk, d)}>
                                <Icon name={active ? "stop" : "volume"} size={15} />
                              </button>
                              <span className="ex-role-badge sm">{ROLE_LABEL[d.speaker]}</span>
                              <div className="ex-turn-body">
                                <ReviewTokenText text={d.text} toks={d.toks} onOpenEntry={onOpenEntry} />
                                {d.zh && <div className="muted small">{zh(d.zh)}</div>}
                              </div>
                            </div>
                          );
                        })}
                        {q.spoken_question?.text && (
                          <div className={`ex-turn${playingTurn === `${q.id}:sq` ? " on" : ""}`}>
                            <button
                              className="round-btn"
                              title={playingTurn === `${q.id}:sq` ? "停止" : "重聽提問"}
                              onClick={() =>
                                playTurn(`${q.id}:sq`, {
                                  speaker: "narrator",
                                  text: q.spoken_question!.text,
                                  reading: q.spoken_question!.reading,
                                  zh: q.spoken_question!.zh,
                                  toks: q.spoken_question!.toks,
                                })
                              }
                            >
                              <Icon name={playingTurn === `${q.id}:sq` ? "stop" : "volume"} size={15} />
                            </button>
                            <span className="ex-role-badge sm">提問</span>
                            <div className="ex-turn-body">
                              <ReviewTokenText text={q.spoken_question.text} toks={q.spoken_question.toks} onOpenEntry={onOpenEntry} />
                              {q.spoken_question.zh && <div className="muted small">{zh(q.spoken_question.zh)}</div>}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <ul className="ex-rev-opts">
                      {q.options.map((o, oi) => {
                        const isAns = oi === q.answer;
                        const isMine = oi === st?.choice;
                        return (
                          <li key={oi} className={isAns ? "ans" : isMine && !ok ? "wrong" : ""}>
                            <span className="ex-opt-idx">{oi + 1}</span>
                            <div className="ex-rev-opt-body">
                              <ReviewTokenText text={o} toks={q.optionToks?.[oi]} onOpenEntry={onOpenEntry} />
                              {q.voice_options?.[oi]?.zh && <span className="muted small"> — {zh(q.voice_options[oi].zh)}</span>}
                            </div>
                            {isAns && <span className="ex-opt-mark ok">正解</span>}
                            {isMine && !ok && <span className="ex-opt-mark bad">你的作答</span>}
                          </li>
                        );
                      })}
                    </ul>

                    {q.assembled && (
                      <div className="ex-assembled small">
                        <b>正確完整句：</b>
                        <ReviewTokenText text={q.assembled} toks={q.assembledToks} onOpenEntry={onOpenEntry} />
                      </div>
                    )}

                    {q.explain && (
                      <div className="ex-explain">
                        <Prose text={q.explain} terms={q.terms ?? []} />
                      </div>
                    )}

                    {q.grammar_point?.pattern && (
                      <div className="ex-gp-row">
                        <button className="grammar-tag jp" onClick={() => onOpenGrammar(q.grammar_point!.pattern, q.grammar_point!.explain)}>
                          {q.grammar_point.pattern}
                        </button>
                        <span className="muted small">{q.grammar_point.explain}</span>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ))
        )}
      </section>

      {shareOpen && <ExamShareDialog exam={exam} score={score} review={review} onClose={() => setShareOpen(false)} />}
      {pdfOpen && <ExamPdfDialog exam={exam} data={data} answers={answers} score={score} review={review} onClose={() => setPdfOpen(false)} />}
      {zakoQ && (
        <ExamZakoPanel
          examId={exam.id}
          examSeq={exam.seq}
          examTitle={exam.title}
          qno={qNums.byId.get(zakoQ.id) ?? 0}
          question={zakoQ}
          passage={zakoQ.passage_id ? pMap.get(zakoQ.passage_id) : undefined}
          answerState={answers[zakoQ.id]}
          onClose={() => setZakoQ(null)}
        />
      )}
    </div>
  );
}
