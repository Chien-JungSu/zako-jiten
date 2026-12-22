// 模擬考背景分科出題佇列：
// 第一科開始串流即可進考場作答，其餘科目在背景自動排隊預產並存進 SQLite；
// 切換分頁不取消；沒人在看模擬考時完成／失敗／被截斷送出 exam-job 事件。
import { useEffect, useState } from "react";
import { api, ExamRecord, TRUNCATED_MSG } from "./api";
import { buildBlueprint, formatExamLabel, SECTION_LABEL } from "./examBlueprint";
import { streamExamSection } from "./examGen";
import type { ExamConfig, ExamPaperData, ExamSectionId } from "./examTypes";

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

async function persistSections(job: ActiveJob) {
  // 存檔前先讀最新 answers/elapsed/status，避免蓋掉作答中的選擇
  try {
    const fresh = await api.examGet(job.examId);
    if (!fresh) return;
    await api.examSave({
      ...fresh,
      data: job.data,
    });
  } catch {
    /* 寫檔失敗不中斷串流，下次完成或交卷時會重寫 */
  }
}

async function runQueue(job: ActiveJob, onlySection?: ExamSectionId) {
  const plans = buildBlueprint(job.config.level, job.config.mode, job.config.singleSection);
  const targets = job.data.sections.filter((s) =>
    onlySection ? s.id === onlySection : s.status === "pending" || s.status === "error",
  );
  if (!targets.length) return;

  job.running = true;
  notify(job.examId);

  let anyError = false;
  let lastError: string | null = null;

  for (let i = 0; i < targets.length; i++) {
    if (job.ctl.signal.aborted) break;
    const sec = targets[i];
    const plan = plans.find((p) => p.id === sec.id);
    if (!plan) continue;

    sec.status = "generating";
    sec.error = null;
    job.currentSection = sec.id;
    job.t0 = Date.now();
    notify(job.examId);

    let done = false;
    let attempt = 0;
    while (!done && !job.ctl.signal.aborted) {
      attempt++;
      try {
        const result = await streamExamSection(
          job.config.level,
          plan,
          job.config.personalize,
          (partial) => {
            sec.passages = partial.passages;
            sec.questions = partial.questions;
            notify(job.examId);
          },
          job.ctl.signal,
          attempt * 13 + i * 7,
        );
        sec.passages = result.passages;
        sec.questions = result.questions;
        sec.status = "done";
        sec.error = null;
        sec.tokenized = true;
        done = true;
        notify(job.examId);
        await persistSections(job);
      } catch (e: any) {
        if (e?.name === "AbortError" || job.ctl.signal.aborted) return;
        const msg = String(e?.message ?? e);
        const rateLimited = /429|rate|速率|過載|busy|overload/i.test(msg);
        if (rateLimited && attempt <= 2) {
          await wait(attempt * 2500, job.ctl.signal).catch(() => {});
          continue;
        }
        sec.status = "error";
        sec.error = msg;
        anyError = true;
        lastError = `${SECTION_LABEL[sec.id]}：${msg}`;
        notify(job.examId);
        await persistSections(job);
        if (msg === TRUNCATED_MSG) {
          fireNotice({
            examId: job.examId,
            title: formatExamLabel({ seq: job.seq, title: job.title }),
            sectionId: sec.id,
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

  if (!job.ctl.signal.aborted && !examTabVisible) {
    fireNotice({
      examId: job.examId,
      title: formatExamLabel({ seq: job.seq, title: job.title }),
      ok: !anyError,
      error: lastError,
      truncated: lastError?.includes(TRUNCATED_MSG) ?? false,
    });
  }
}

/** 啟動整份考卷的分科背景出題。 */
export function startExamGeneration(exam: ExamRecord) {
  const existing = JOBS.get(exam.id);
  if (existing?.running) return;
  existing?.ctl.abort();

  const data: ExamPaperData = exam.data?.sections
    ? JSON.parse(JSON.stringify(exam.data))
    : { sections: [] };
  const job: ActiveJob = {
    examId: exam.id,
    seq: exam.seq ?? 0,
    title: exam.title,
    config: exam.config as ExamConfig,
    data,
    running: false,
    currentSection: null,
    t0: Date.now(),
    ctl: new AbortController(),
  };
  JOBS.set(exam.id, job);
  runQueue(job).catch(() => {});
}

/** 單獨重試失敗的某一科。 */
export function retryExamSection(exam: ExamRecord, sectionId: ExamSectionId) {
  let job = JOBS.get(exam.id);
  if (job?.running) return;
  if (!job) {
    job = {
      examId: exam.id,
      seq: exam.seq ?? 0,
      title: exam.title,
      config: exam.config as ExamConfig,
      data: exam.data?.sections ? JSON.parse(JSON.stringify(exam.data)) : { sections: [] },
      running: false,
      currentSection: null,
      t0: Date.now(),
      ctl: new AbortController(),
    };
    JOBS.set(exam.id, job);
  } else {
    job.seq = exam.seq ?? job.seq;
    job.title = exam.title;
    job.ctl = new AbortController();
  }
  const sec = job.data.sections.find((s) => s.id === sectionId);
  if (sec) {
    sec.status = "pending";
    sec.error = null;
    sec.passages = [];
    sec.questions = [];
  }
  runQueue(job, sectionId).catch(() => {});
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
        t0: j.t0,
        data: j.data,
      }
    : null;
}
