import { useEffect, useRef, useState } from "react";
import { prepareVoicevoxOnly, speakVoicevoxOnly } from "../lib/tts";
import { Zako } from "./Zako";

/**
 * 啟動畫面（使用者 2026-12-13 要求）：
 * 1. LOGO＋「ZAKO辞典」，下面是跳動的 LOADING... 動畫，等 VOICEVOX 在背景啟動。
 * 2. 連上 VOICEVOX（voice = true）後 LOADING 淡出，LOGO 與文字往上移，下方放大出現ZAKO先生，
 *    並用 VOICEVOX 念「雑魚辞典（ざこじてん）」；沒安裝 VOICEVOX（voice = false）就直接播動畫、不出聲。
 * 3. 停留一下後整個淡出。VOICEVOX 啟動太久時最多等 WAIT_MAX，不卡住畫面。
 * 語音在 LOADING 期間先合成好（prepareVoicevoxOnly，使用者 2026-12-13 要求預先加載），轉場時立刻播放。
 */
const MIN_LOADING = 1200;
const WAIT_MAX = 15000;
const HOLD = 1900;
const FADE = 500;
const SOUND = "ざこじてん";
const PREP_MAX = 5000;

export function Splash({ voice, onDone }: { voice: boolean | null; onDone: () => void }) {
  const [stage, setStage] = useState<"loading" | "reveal" | "out">("loading");
  const [minDone, setMinDone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const started = useRef(false);
  // 引擎連上後先合成「ざこじてん」，好了才轉場（合成最多再等 PREP_MAX）
  const [audioReady, setAudioReady] = useState<boolean | null>(null);
  useEffect(() => {
    if (voice !== true) return;
    let done = false;
    const t = setTimeout(() => !done && setAudioReady(false), PREP_MAX);
    prepareVoicevoxOnly(SOUND).then((ok) => {
      done = true;
      clearTimeout(t);
      setAudioReady(ok);
    });
    return () => clearTimeout(t);
  }, [voice]);

  useEffect(() => {
    const a = setTimeout(() => setMinDone(true), MIN_LOADING);
    const b = setTimeout(() => setTimedOut(true), WAIT_MAX);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, []);

  useEffect(() => {
    const waiting = voice === null || (voice === true && audioReady === null);
    if (started.current || !minDone || (waiting && !timedOut)) return;
    started.current = true;
    setStage("reveal");
    // ZAKO先生放大到一半時發聲（已在快取，馬上能播）
    if (voice && audioReady) setTimeout(() => speakVoicevoxOnly(SOUND), 350);
    setTimeout(() => setStage("out"), HOLD);
    setTimeout(onDone, HOLD + FADE);
  }, [minDone, voice, audioReady, timedOut, onDone]);

  return (
    <div className={`splash ${stage}`} role="status" aria-label="ZAKO辞典 啟動中">
      <div className="splash-center">
        <div className="splash-brand">
          <img src="/zako/logo.png" alt="" draggable={false} />
          <span>ZAKO辞典</span>
        </div>
        <div className="splash-loading" aria-hidden="true">
          {"LOADING...".split("").map((c, i) => (
            <i key={i} style={{ animationDelay: `${i * 0.09}s` }}>{c}</i>
          ))}
        </div>
        <div className="splash-zako">
          <Zako size={148} />
        </div>
      </div>
    </div>
  );
}
