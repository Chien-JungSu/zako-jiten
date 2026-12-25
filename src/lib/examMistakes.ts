// 錯題本：去重鍵與錯題重練的組卷（純函式，回歸檢查在 npm run check:exam）。
import type { ExamPaperData, ExamPassage, ExamQuestion, ExamSectionData, ExamSectionId, JlptLevel } from "./examTypes";
import { makeQKey } from "./examGen";
import { SECTION_ORDER } from "./examBlueprint";

type Snapshot = ExamQuestion & { _passage?: ExamPassage };

const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

/**
 * 錯題去重鍵。有考點詞或完整題幹的題目用考點詞／題幹；文章文法、讀解、聽解的題幹常常一樣
 * （「[1]」「何をしますか」，聽解甚至沒有題幹），所以加上文章、對話與選項內容的雜湊，不同題目才不會併成同一筆。
 */
export function mistakeKey(q: ExamQuestion, level: string, passage?: ExamPassage): string {
  const base = makeQKey(q.level || level, q.qtype, q.stem, q.target);
  if (q.section !== "listening" && q.section !== "reading" && q.qtype !== "passage_grammar") return base;
  const body = [
    passage?.text,
    q.situation,
    ...(q.dialogue ?? []).map((d) => d.text),
    q.spoken_question?.text,
    q.stem,
    ...q.options,
  ];
  return `${base}|${fnv(body.map((x) => x ?? "").join("\n"))}`;
}

/** 交卷時整份考卷重算去重鍵；從錯題本抽出來的題目（mistake_id）沿用原本那一筆的鍵。 */
export function withMistakeKeys(data: ExamPaperData, level: string): ExamPaperData {
  return {
    ...data,
    sections: data.sections.map((s) => ({
      ...s,
      questions: s.questions.map((q) =>
        q.mistake_id && q.qkey ? q : { ...q, qkey: mistakeKey(q, level, s.passages.find((p) => p.id === q.passage_id)) },
      ),
    })),
  };
}

/**
 * 把選好的錯題組成一份重練考卷。題目可能來自好幾份考卷，題目 id（v1）和文章 id（rp1）都會重複，
 * 重複的要換新的，否則作答會互相影響、題目會配到別份考卷的文章。
 * known：錯題本現有的題目（qkey → id），從成績頁重練時靠它對回錯題本，答對才能標成已掌握。
 */
export function buildDrillSections(
  source: ExamQuestion[],
  sourcePassages: ExamPassage[],
  level: string,
  known: Map<string, number> = new Map(),
): ExamSectionData[] {
  const srcPassages = new Map(sourcePassages.map((p) => [p.id, p]));
  const usedQ = new Set<string>();
  const usedP = new Map<string, ExamPassage>();
  const unique = (id: string, taken: (x: string) => boolean) => {
    let out = id;
    for (let n = 2; taken(out); n++) out = `${id}_m${n}`;
    return out;
  };
  const secs = new Map<ExamSectionId, { questions: ExamQuestion[]; passages: ExamPassage[] }>();
  source.forEach((src, i) => {
    const { _passage, ...q } = src as Snapshot;
    const passage = _passage ?? (q.passage_id ? srcPassages.get(q.passage_id) : undefined);
    const sec = secs.get(q.section) ?? { questions: [], passages: [] };
    secs.set(q.section, sec);
    let pid = q.passage_id;
    if (passage?.id) {
      // 同一篇文章（內容相同）共用；id 一樣但內容不同就換新的 id
      const same = sec.passages.find((p) => p.text === passage.text);
      pid = same?.id ?? unique(passage.id, (x) => usedP.has(x));
      if (!same) {
        const p = { ...passage, id: pid };
        usedP.set(pid, p);
        sec.passages.push(p);
      }
    }
    const id = unique(q.id || `${q.section[0]}${i + 1}`, (x) => usedQ.has(x));
    usedQ.add(id);
    const qkey = q.mistake_id && q.qkey ? q.qkey : mistakeKey(q, level, passage);
    sec.questions.push({ ...q, id, passage_id: pid, qkey, mistake_id: q.mistake_id ?? known.get(qkey), level: (q.level || level) as JlptLevel });
  });
  return SECTION_ORDER.filter((id) => secs.has(id)).map((id) => {
    const { questions, passages } = secs.get(id)!;
    return { id, status: "done", passages, questions, targetCount: questions.length, tokenized: true };
  });
}
