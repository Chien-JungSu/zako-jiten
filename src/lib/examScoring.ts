import { QTYPE_LABEL, SECTION_LABEL } from "./examBlueprint";
import type {
  ExamAnswerState,
  ExamMode,
  ExamPaperData,
  ExamQuestion,
  ExamScore,
  ExamSectionId,
  JlptLevel,
  QTypeStat,
  ScoreCategory,
  SectionStat,
} from "./examTypes";

/** 官方 JLPT 合格門檻（満分 180 分）。 */
const PASS_RULES: Record<JlptLevel, { total: number; combinedReading: boolean }> = {
  N1: { total: 100, combinedReading: false },
  N2: { total: 90, combinedReading: false },
  N3: { total: 95, combinedReading: false },
  N4: { total: 90, combinedReading: true },
  N5: { total: 80, combinedReading: true },
};

const round1 = (n: number) => Math.round(n * 10) / 10;

export function scoreExam(
  level: JlptLevel,
  mode: ExamMode,
  data: ExamPaperData,
  answers: Record<string, ExamAnswerState>,
): ExamScore {
  const allQs: ExamQuestion[] = data.sections.flatMap((s) => s.questions);
  const isRight = (q: ExamQuestion) => answers[q.id]?.choice === q.answer;
  const totalCorrect = allQs.filter(isRight).length;
  const totalQuestions = allQs.length;
  const rate = totalQuestions ? round1((totalCorrect / totalQuestions) * 100) : 0;

  // 各科統計
  const sections: SectionStat[] = data.sections
    .filter((s) => s.questions.length > 0)
    .map((s) => {
      const c = s.questions.filter(isRight).length;
      const t = s.questions.length;
      return {
        id: s.id,
        label: SECTION_LABEL[s.id],
        correct: c,
        total: t,
        rate: t ? round1((c / t) * 100) : 0,
      };
    });

  // 各題型統計（正確率由低到高排序，方便顯示弱點）
  const qtMap = new Map<string, { section: ExamSectionId; qtype: ExamQuestion["qtype"]; correct: number; total: number }>();
  for (const q of allQs) {
    const k = `${q.section}|${q.qtype}`;
    const cur = qtMap.get(k) ?? { section: q.section, qtype: q.qtype, correct: 0, total: 0 };
    cur.total++;
    if (isRight(q)) cur.correct++;
    qtMap.set(k, cur);
  }
  const qtypes: QTypeStat[] = [...qtMap.values()]
    .map((x) => ({
      section: x.section,
      qtype: x.qtype,
      label: QTYPE_LABEL[x.qtype] ?? x.qtype,
      correct: x.correct,
      total: x.total,
      rate: x.total ? round1((x.correct / x.total) * 100) : 0,
    }))
    .sort((a, b) => a.rate - b.rate || b.total - a.total);

  const rule = PASS_RULES[level] ?? PASS_RULES.N5;
  const scaled = mode === "full";
  if (!scaled) {
    return {
      mode,
      level,
      scaled: false,
      total: totalCorrect,
      maxTotal: totalQuestions,
      passTotal: Math.ceil(totalQuestions * 0.6),
      correct: totalCorrect,
      totalQuestions,
      rate,
      passed: totalQuestions > 0 && rate >= 60,
      failedCutoffs: [],
      categories: [],
      sections,
      qtypes,
    };
  }

  const countOf = (ids: ExamSectionId[]) => {
    const qs = allQs.filter((q) => ids.includes(q.section));
    return { correct: qs.filter(isRight).length, total: qs.length };
  };
  const scale = (correct: number, total: number, maxScore: number) =>
    total > 0 ? Math.round((correct / total) * maxScore) : 0;

  let categories: ScoreCategory[];
  if (rule.combinedReading) {
    const lk = countOf(["vocab", "grammar", "reading"]);
    const ls = countOf(["listening"]);
    const s1 = scale(lk.correct, lk.total, 120);
    const s2 = scale(ls.correct, ls.total, 60);
    categories = [
      { id: "lang_read", label: "言語知識・讀解", score: s1, maxScore: 120, cutoff: 38, passed: s1 >= 38, ...lk },
      { id: "listening", label: "聽解", score: s2, maxScore: 60, cutoff: 19, passed: s2 >= 19, ...ls },
    ];
  } else {
    const lg = countOf(["vocab", "grammar"]);
    const rd = countOf(["reading"]);
    const ls = countOf(["listening"]);
    const s1 = scale(lg.correct, lg.total, 60);
    const s2 = scale(rd.correct, rd.total, 60);
    const s3 = scale(ls.correct, ls.total, 60);
    categories = [
      { id: "lang", label: "言語知識（文字・語彙・文法）", score: s1, maxScore: 60, cutoff: 19, passed: s1 >= 19, ...lg },
      { id: "reading", label: "讀解", score: s2, maxScore: 60, cutoff: 19, passed: s2 >= 19, ...rd },
      { id: "listening", label: "聽解", score: s3, maxScore: 60, cutoff: 19, passed: s3 >= 19, ...ls },
    ];
  }

  const total = categories.reduce((s, c) => s + c.score, 0);
  const failedCutoffs = categories.filter((c) => !c.passed).map((c) => c.label);
  const passed = total >= rule.total && failedCutoffs.length === 0;

  return {
    mode,
    level,
    scaled: true,
    total,
    maxTotal: 180,
    passTotal: rule.total,
    correct: totalCorrect,
    totalQuestions,
    rate,
    passed,
    failedCutoffs,
    categories,
    sections,
    qtypes,
  };
}
