// 每份進行中的模擬考上次看到哪一題（只存位置，作答在 SQLite）：續考或切換分頁回來時停在原題。
import type { ExamSectionData, ExamSectionId } from "./examTypes";

const KEY = "examPos";
const MAX = 30;

/** at＝建立時間：清空紀錄後 SQLite 會重用 id，只比 id 會讓新考卷從別份的位置開始 */
type Saved = { id: number; at: number; sec: ExamSectionId; q: number };
type Exam = { id: number; created_at: number };

function read(): Saved[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const write = (list: Saved[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* 存不了就從第一題開始 */
  }
};

export function saveExamPos(exam: Exam, sec: ExamSectionId, q: number) {
  write([{ id: exam.id, at: exam.created_at, sec, q }, ...read().filter((x) => x.id !== exam.id)]);
}

export function forgetExamPos(id: number) {
  write(read().filter((x) => x.id !== id));
}

/** 上次的位置；沒有紀錄或那一科已經不在時從頭開始，題目變少時停在最後一題。 */
export function loadExamPos(exam: Exam, sections: ExamSectionData[]): { sec: number; q: number } {
  const p = read().find((x) => x.id === exam.id && x.at === exam.created_at);
  const sec = p ? sections.findIndex((s) => s.id === p.sec) : -1;
  if (!p || sec < 0) return { sec: 0, q: 0 };
  return { sec, q: Math.min(Math.max(0, Number(p.q) || 0), Math.max(0, sections[sec].questions.length - 1)) };
}
