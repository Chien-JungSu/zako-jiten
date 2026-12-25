import { useEffect, useMemo, useRef, useState } from "react";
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
 * - 實戰模式：限播 1 次（開始出聲就算一次，中途停止或切題也不能重播；沒出聲不算）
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
  const playedThisRun = useRef(false);
  // 播放途中會作答：播完時要用最新的 onPlayed，用開始播放時那個會把途中選的答案蓋掉
  const onPlayedRef = useRef(onPlayed);
  onPlayedRef.current = onPlayed;

  const segments = useMemo(() => buildQuestionSegments(question), [question]);

  useEffect(() => {
    const ctrl = new ExamAudioController((next) => {
      setSt(next);
      onTurnChange?.(next.turnIndex);
    });
    ctrl.setRate(rate); // 切到下一題是新的播放器，要沿用選好的語速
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
    // 情境說明和剛串流出來的題目還沒有分詞，播放前補上
    const ready = buildQuestionSegments(await ensureQuestionToks(question));
    if (ctrlRef.current !== ctrl) return; // 分詞時已經換題
    playedThisRun.current = false;
    const count = () => {
      if (playedThisRun.current) return;
      playedThisRun.current = true;
      onPlayedRef.current();
    };
    // 實戰：開始出聲就算；練習：聽完才加次數
    ctrl.playSegments(ready, practice ? count : undefined, practice ? undefined : count);
  };

  return (
    <div className={`ex-audio${isBusy ? " playing" : ""}${locked ? " locked" : ""}`}>
      <div className="ex-audio-main">
        {st.status === "idle" ? (
          <button type="button" className="btn primary ex-play-btn" disabled={locked || !segments.length} onClick={startPlay}>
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
            <button type="button" className="btn" onClick={() => ctrlRef.current?.stop()}>
              <Icon name="stop" size={16} /> 停止
            </button>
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
          {st.status === "idle" && st.error && <span className="error-text small">{st.error}</span>}
          {st.status === "idle" && !st.error && !locked && (
            <span className="muted small">
              {practice ? `不限重播（已聽 ${playCount} 次）` : "實戰模式只播放 1 次，中途停止也算，請專心聆聽"}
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
