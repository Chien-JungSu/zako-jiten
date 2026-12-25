import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { formatExamLabel, formatMistakeRef, QTYPE_LABEL, SECTION_LABEL } from "../lib/examBlueprint";
import type { ExamAnswerState, ExamPassage, ExamQuestion } from "../lib/examTypes";
import { AskSamples, ChatView } from "./ChatView";
import { Icon } from "./Icons";
import { Zako } from "./Zako";
import { useEscape } from "../lib/modal";

function buildQuestionContext(
  examLabel: string,
  qLabel: string,
  q: ExamQuestion,
  passage: ExamPassage | undefined,
  ans: ExamAnswerState | undefined,
): string {
  const lines: string[] = [
    `考卷：${examLabel}`,
    `題目：${SECTION_LABEL[q.section]} / ${QTYPE_LABEL[q.qtype]}（題號 ${qLabel}）`,
  ];
  if (passage) {
    lines.push(`文章標題：${passage.title || "（無）"}`);
    lines.push(`文章原文：\n${passage.text}`);
    if (passage.zh) lines.push(`文章中譯：\n${passage.zh}`);
  }
  if (q.situation) lines.push(`聽解情境：${q.situation}`);
  if (q.dialogue?.length) {
    lines.push(
      `聽解逐字稿：\n${q.dialogue.map((d) => `[${d.speaker}] ${d.text}（${d.zh}）`).join("\n")}`,
    );
  }
  if (q.spoken_question?.text) {
    lines.push(`提問：${q.spoken_question.text}（${q.spoken_question.zh}）`);
  }
  lines.push(`題幹：${q.stem}`);
  if (q.stem_zh) lines.push(`題幹中譯：${q.stem_zh}`);
  lines.push(`選項：\n${q.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
  if (q.assembled) lines.push(`重組正確句：${q.assembled}`);
  const picked = ans?.choice != null ? `${ans.choice + 1}. ${q.options[ans.choice] ?? ""}` : "未作答";
  lines.push(`學生作答：${picked}`);
  lines.push(`正確答案：${q.answer + 1}. ${q.options[q.answer] ?? ""}`);
  if (q.explain) lines.push(`題目解析：${q.explain}`);
  return lines.join("\n\n").slice(0, 6000);
}

/** 檢討模式／即時對答案的「問ZAKO先生這題」浮動對話窗（以 ref_key 存進 chats）。 */
export function ExamZakoPanel({
  examId,
  examSeq,
  examTitle,
  qno,
  question,
  passage,
  answerState,
  onClose,
}: {
  examId: number;
  examSeq?: number;
  examTitle: string;
  qno?: number;
  question: ExamQuestion;
  passage?: ExamPassage;
  answerState?: ExamAnswerState;
  onClose: () => void;
}) {
  useEscape(true, onClose);
  const refKey = `exam:${examId}:q:${question.id}`;
  const [chatId, setChatId] = useState<number | null | undefined>(undefined);
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);

  useEffect(() => {
    setChatId(undefined);
    api
      .chatForRef(refKey)
      .then((c) => setChatId(c?.id ?? null))
      .catch(() => setChatId(null));
  }, [refKey]);

  const examLabel = formatExamLabel({ seq: examSeq, title: examTitle });
  const qLabel = qno && qno > 0 ? `Q${qno}` : question.id;
  const refLabel = formatMistakeRef(examSeq, qno) || qLabel;
  const title = `${examLabel}・${qLabel}・${QTYPE_LABEL[question.qtype]}`;
  const samples = [
    "為什麼其他選項不能選？幫我逐一比較",
    "這題的核心文法或單字可以再舉兩個例句嗎？",
    "我有什麼容易搞混的地方或記憶訣竅？",
  ];

  return (
    <div className="zako-panel ex-zako-panel" role="dialog" aria-label="問ZAKO先生這題">
      <div className="zako-head">
        <Zako size={40} />
        <div className="zako-title">
          <b>問ZAKO先生這題</b>
          <span className="muted">{refLabel}・{QTYPE_LABEL[question.qtype]}</span>
        </div>
        <button className="icon-btn" onClick={onClose} title="收起" aria-label="收起">
          <Icon name="x" size={17} />
        </button>
      </div>
      {chatId !== undefined && (
        <ChatView
          chatId={chatId}
          refKey={refKey}
          getContext={async () => buildQuestionContext(examLabel, qLabel, question, passage, answerState)}
          title={title}
          draftId={`exam-${examId}-${question.id}`}
          onSaved={(id) => setChatId(id)}
          compact
          prefill={fill}
          empty={
            <div className="zako-empty">
              <AskSamples
                samples={samples}
                onPick={(t) => setFill({ text: t, n: Date.now() })}
                info={<>已自動帶入這題的題幹、選項、你的作答與解析，可以直接追問任何卡住的地方。</>}
              />
            </div>
          }
        />
      )}
    </div>
  );
}
