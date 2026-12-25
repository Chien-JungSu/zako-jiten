import { useEffect, useRef, useState } from "react";
import {
  buildQuestionSegments,
  ensureQuestionToks,
  ExamAudioController,
  PlaybackState,
  ROLE_LABEL,
} from "../lib/examAudio";
import type { ExamQuestion } from "../lib/examTypes";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icons";

const RATES = [0.8, 1.0, 1.2] as const;

/**
 * 聽解音訊播放器：
 * - 實戰模式：限播 1 次（開始播就算 1 次，中途換題也不能重聽；沒有停止鈕，避免誤按）
 * - 練習模式：不限重播，支援 0.8x / 1.0x / 1.2x 語速調整與暫停
 * - 考中隱藏原文稿，只顯示目前說話角色標籤（旁白／男性／女性）與聲波指示
 */
export function ExamAudioPlayer({
  question,
  practice,
  playCount,
  onPlayed,
  onTurnChange,
}: {
  question: ExamQuestion;
  practice: boolean;
  playCount: number;
  onPlayed: () => void;
  onTurnChange?: (idx: number) => void;
}) {
  const [st, setSt] = useState<PlaybackState>({ status: "idle", role: null, turnIndex: -1, segmentIndex: -1, engine: null });
  const [rate, setRate] = useState<number>(1.0);
  const ctrlRef = useRef<ExamAudioController | null>(null);
  const counted = useRef(true);
  // 播放要好幾十秒，中間考生會作答：計次時要用最新的 onPlayed，不能用按下播放當時的
  const onPlayedRef = useRef(onPlayed);
  onPlayedRef.current = onPlayed;
  const count = () => {
    if (counted.current) return;
    counted.current = true;
    onPlayedRef.current();
  };
  const playable = !!(question.dialogue?.length || question.spoken_question?.text || question.situation || question.voice_options?.length);

  useEffect(() => {
    const ctrl = new ExamAudioController((next) => {
      setSt(next);
      if (!practice && next.status === "playing") count();
      onTurnChange?.(next.turnIndex);
    });
    ctrl.setRate(rate); // 換題會換新的控制器，語速要帶過去
    ctrlRef.current = ctrl;
    return () => {
      ctrl.stop();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question.id]);

  useEffect(() => {
    ctrlRef.current?.setRate(rate);
  }, [rate]);

  const locked = !practice && playCount >= 1 && st.status === "idle";
  const isBusy = st.status === "playing" || st.status === "loading";

  const startPlay = async () => {
    const ctrl = ctrlRef.current;
    if (locked || !ctrl) return;
    const segments = buildQuestionSegments(await ensureQuestionToks(question));
    if (ctrlRef.current !== ctrl) return; // 分詞時已經換題
    counted.current = false;
    ctrl.playSegments(segments, count);
  };

  return (
    <div className={`ex-audio${isBusy ? " playing" : ""}${locked ? " locked" : ""}`}>
      <div className="ex-audio-main">
        {st.status === "idle" ? (
          <button type="button" className="btn primary ex-play-btn" disabled={locked || !playable} onClick={startPlay}>
            <Icon name={locked ? "check" : "play"} size={16} />
            {locked ? "已播放（實戰限播 1 次）" : playCount > 0 ? "再聽一次" : "播放聽解音檔"}
          </button>
        ) : st.status === "paused" ? (
          <button type="button" className="btn primary ex-play-btn" onClick={() => ctrlRef.current?.resume()}>
            <Icon name="play" size={16} /> 繼續播放
          </button>
        ) : (
          <div className="ex-audio-ctrls">
            {practice && (
              <button type="button" className="btn" onClick={() => ctrlRef.current?.pause()}>
                <Icon name="pause" size={16} /> 暫停
              </button>
            )}
            {practice && (
              <button type="button" className="btn" onClick={() => ctrlRef.current?.stop()}>
                <Icon name="stop" size={16} /> 停止
              </button>
            )}
          </div>
        )}

        <div className="ex-audio-status" role="status" aria-live="polite">
          {st.status === "loading" && <span className="muted small">語音合成中…</span>}
          {st.status === "playing" && (
            <>
              <span className="ex-wave" aria-hidden="true"><i /><i /><i /><i /></span>
              <span className="ex-role-badge">{st.role ? ROLE_LABEL[st.role] : "播放中"}</span>
            </>
          )}
          {st.status === "paused" && <span className="muted small">已暫停</span>}
          {st.status === "idle" && !locked && (
            <span className="muted small">
              {practice ? `不限重播（已聽 ${playCount} 次）` : "實戰模式僅播放 1 次，播放中換題也不能重聽"}
            </span>
          )}
        </div>
      </div>

      <div className="ex-audio-foot">
        {practice && (
          <Dropdown
            className="rate-dd"
            label="語速"
            value={String(rate)}
            onChange={(v) => setRate(Number(v))}
            options={RATES.map((r) => ({ value: String(r), label: `${r.toFixed(1)}x` }))}
          />
        )}
        <span className="ex-engine-note muted small">
          {st.engine === "voicevox"
            ? "發音：VOICEVOX（多角色自動配音）"
            : st.engine === "webspeech"
              ? "發音：系統內建日文語音（VOICEVOX 未開啟）"
              : "考中隱藏原文稿，交卷解析後可檢視與逐句重聽"}
        </span>
      </div>
    </div>
  );
}
