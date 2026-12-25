// 模擬考背景分科出題佇列：
// 第一科開始串流即可進考場作答，其餘科目在背景自動排隊預產並存進 SQLite；
// 切換分頁不取消；沒人在看模擬考時完成／失敗／被截斷送出 exam-job 事件。
import { useEffect, useState } from "react";
import { api, ExamRecord, TRUNCATED_MSG } from "./api";
import { canResume, Route } from "./fallback";
import { buildBlueprint, formatExamLabel, SECTION_LABEL } from "./examBlueprint";
import { streamExamSection, tokenizeSection } from "./examGen";
import type { ExamConfig, ExamPaperData, ExamSectionData, ExamSectionId } from "./examTypes";
import { retriable } from "./lyricsNotes";

/** 自動重試次數（不含第一次），和歌詞整理相同 */
const RETRIES = 2;

/** 自動重試中：第幾次、上次為什麼失敗、什麼時候重送 */
export interface ExamRetry {
  attempt: number;
  max: number;
  reason: string;
  retryAt?: number;
}

export interface ExamJobNotice {
  examId: number;
  title: string;
  sectionId?: ExamSectionId;
  ok: boolean;
  error: string | null;
  truncated: boolean;
}

interface ActiveJob {
  examId: number;
  seq: number;
  title: string;
  config: ExamConfig;
  data: ExamPaperData;
  running: boolean;
  currentSection: ExamSectionId | null;
  retry: ExamRetry | null;
  t0: number;
  ctl: AbortController;
}

const JOBS = new Map<number, ActiveJob>();
const LISTENERS = new Map<number, Set<() => void>>();
let activeExamId: number | null = null;
let examTabVisible = false;

export const getActiveExamId = () => activeExamId;
export const setActiveExamId = (id: number | null) => {
  activeExamId = id;
};
export const setExamTabVisible = (v: boolean) => {
  examTabVisible = v;
};
export const updateExamJobTitle = (examId: number, title: string) => {
  const j = JOBS.get(examId);
  if (j) j.title = title;
};

const notify = (examId: number) => {
  LISTENERS.get(examId)?.forEach((f) => f());
};

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      rej(new DOMException("已取消", "AbortError"));
    });
  });

function fireNotice(d: ExamJobNotice) {
  window.dispatchEvent(new CustomEvent<ExamJobNotice>("exam-job", { detail: d }));
}

/** 只寫題目：作答與狀態由考場存，不先讀再整筆寫回，才不會蓋掉中間剛存的作答或交卷。 */
async function persistSections(job: ActiveJob) {
  await api.examSaveSections(job.examId, job.data).catch(() => {
    /* 寫檔失敗不中斷串流，下次完成或交卷時會重寫 */
  });
}

/** 依序出完所有排隊中（pending）的考科；執行中又有科目被重試時，會接著排到後面。 */
async function runQueue(job: ActiveJob) {
  const plans = buildBlueprint(job.config.level, job.config.mode, job.config.singleSection);
  const planOf = (s: ExamSectionData) => plans.find((p) => p.id === s.id);
  const next = () => job.data.sections.find((s) => s.status === "pending" && planOf(s));
  if (!next()) return;

  const aborted = () => job.ctl.signal.aborted;
  job.running = true;
  notify(job.examId);

  // 這一輪的失敗（重試成功就拿掉）；被截斷的當下已經另外通知過
  const failed = new Map<ExamSectionId, string>();

  for (let i = 0, sec = next(); sec && !aborted(); sec = next(), i++) {
    const cur = sec;
    const plan = planOf(cur)!;
    cur.status = "generating";
    cur.error = null;
    cur.tokenized = false;
    failed.delete(cur.id);
    job.currentSection = cur.id;
    job.t0 = Date.now();
    notify(job.examId);

    const route = new Route();
    for (let attempt = 1; !aborted(); attempt++) {
      try {
        const result = await streamExamSection(
          job.config.level,
          plan,
          job.config.personalize,
          (partial) => {
            if (aborted()) return;
            cur.passages = partial.passages;
            cur.questions = partial.questions;
            notify(job.examId);
          },
          job.ctl.signal,
          attempt * 13 + i * 7,
          // 重試時已經出好的題目保留（考生可能已經在作答），只補還沒出的
          { passages: cur.passages, questions: cur.questions },
          route,
        );
        // 分詞途中交卷或刪除考卷：題目已經拿去計分，不可以再改
        if (aborted()) return;
        cur.passages = result.passages;
        cur.questions = result.questions;
        cur.status = "done";
        cur.error = null;
        cur.tokenized = true;
        job.retry = null;
        notify(job.examId);
        await persistSections(job);
        break;
      } catch (e: any) {
        if (e?.name === "AbortError" || aborted()) return;
        // 還有沒試過的模型：馬上換過去補還沒出的題目，不算一次重試
        if (canResume(e, route)) {
          attempt--;
          continue;
        }
        const msg = String(e?.message ?? e);
        if (attempt <= RETRIES && retriable(e)) {
          const ms = 2000 * 2 ** (attempt - 1);
          job.retry = { attempt: attempt + 1, max: RETRIES + 1, reason: msg, retryAt: Date.now() + ms };
          notify(job.examId);
          await wait(ms, job.ctl.signal).catch(() => {});
          continue;
        }
        job.retry = null;
        // 保留下來的題目也要有分詞（振假名、檢討時點單字都靠它）
        if (cur.questions.length) {
          const t = await tokenizeSection(cur, job.config.level).catch(() => null);
          if (aborted()) return;
          if (t) {
            cur.passages = t.passages;
            cur.questions = t.questions;
            cur.tokenized = true;
          }
        }
        cur.status = "error";
        cur.error = msg;
        failed.set(cur.id, msg);
        notify(job.examId);
        await persistSections(job);
        if (msg === TRUNCATED_MSG) {
          fireNotice({
            examId: job.examId,
            title: formatExamLabel({ seq: job.seq, title: job.title }),
            sectionId: cur.id,
            ok: false,
            error: msg,
            truncated: true,
          });
        }
        break;
      }
    }
  }

  job.running = false;
  job.currentSection = null;
  notify(job.examId);

  if (aborted() || examTabVisible) return;
  const others = [...failed].filter(([, msg]) => msg !== TRUNCATED_MSG).map(([id, msg]) => `${SECTION_LABEL[id]}：${msg}`);
  // 還有別科停在失敗時不能說「全部準備好」；只剩被截斷的，上面已經通知過
  const allDone = job.data.sections.every((s) => s.status === "done");
  if (!others.length && !allDone) return;
  fireNotice({
    examId: job.examId,
    title: formatExamLabel({ seq: job.seq, title: job.title }),
    ok: allDone,
    error: others.join("\n") || null,
    truncated: false,
  });
}

/** 啟動整份考卷的分科背景出題。 */
export function startExamGeneration(exam: ExamRecord) {
  const existing = JOBS.get(exam.id);
  if (existing?.running) return;
  existing?.ctl.abort();

  const data: ExamPaperData = exam.data?.sections
    ? JSON.parse(JSON.stringify(exam.data))
    : { sections: [] };
  // 沒有工作在跑卻標成出題中＝上次出到一半 App 就關了，當成還沒出完、接著補題；失敗的也再試一次
  for (const s of data.sections) if (s.status !== "done") s.status = "pending";
  const job: ActiveJob = {
    examId: exam.id,
    seq: exam.seq ?? 0,
    title: exam.title,
    config: exam.config as ExamConfig,
    data,
    running: false,
    currentSection: null,
    retry: null,
    t0: Date.now(),
    ctl: new AbortController(),
  };
  JOBS.set(exam.id, job);
  runQueue(job).catch(() => {});
}

/** 重試失敗的某一科：已經出好的題目與作答保留，只補還沒出的。其他科還在出題時排在後面，輪到就出。 */
export function retryExamSection(exam: ExamRecord, sectionId: ExamSectionId) {
  let job = JOBS.get(exam.id);
  if (!job) {
    job = {
      examId: exam.id,
      seq: exam.seq ?? 0,
      title: exam.title,
      config: exam.config as ExamConfig,
      data: exam.data?.sections ? JSON.parse(JSON.stringify(exam.data)) : { sections: [] },
      running: false,
      currentSection: null,
      retry: null,
      t0: Date.now(),
      ctl: new AbortController(),
    };
    JOBS.set(exam.id, job);
  } else if (!job.running) {
    job.seq = exam.seq ?? job.seq;
    job.title = exam.title;
    job.ctl = new AbortController();
  }
  const sec = job.data.sections.find((s) => s.id === sectionId);
  if (sec?.status === "error") {
    sec.status = "pending";
    sec.error = null;
  }
  if (job.running) notify(exam.id);
  else runQueue(job).catch(() => {});
}

export function cancelExamJob(examId: number) {
  const j = JOBS.get(examId);
  if (j) {
    j.ctl.abort();
    JOBS.delete(examId);
  }
}

export function clearExamJobs() {
  JOBS.forEach((j) => j.ctl.abort());
  JOBS.clear();
  activeExamId = null;
}

export function useExamJob(examId: number | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (examId == null) return;
    const f = () => tick((n) => n + 1);
    if (!LISTENERS.has(examId)) LISTENERS.set(examId, new Set());
    LISTENERS.get(examId)!.add(f);
    return () => {
      LISTENERS.get(examId)?.delete(f);
    };
  }, [examId]);
  const j = examId != null ? JOBS.get(examId) : undefined;
  return j
    ? {
        running: j.running,
        currentSection: j.currentSection,
        retry: j.retry,
        t0: j.t0,
        data: j.data,
      }
    : null;
}
