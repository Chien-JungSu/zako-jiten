import { useEffect, useRef, useState } from "react";
import { playClip, preloadClip } from "../lib/tts";
import { Zako } from "./Zako";

/**
 * 啟動畫面（使用者 2026-12-13 要求）：
 * 1. LOGO＋「ZAKO辞典」，下面是跳動的 LOADING... 動畫，等 VOICEVOX 在背景啟動。
 * 2. 連上 VOICEVOX（voice = true）或沒安裝（voice = false）後 LOADING 淡出，LOGO 與文字往上移，
 *    下方放大出現ZAKO先生，並念「雑魚辞典（ざこじてん）」。
 * 3. 停留一下後整個淡出。VOICEVOX 啟動太久時最多等 WAIT_MAX，不卡住畫面。
 * 語音是內建的音檔（public/voice/zako-jiten.wav，VOICEVOX:ずんだもん 預先合成），沒裝 VOICEVOX 也會播
 * （使用者 2026-12-13 要求）；LOADING 期間先載入，轉場時立刻播放。
 */
const MIN_LOADING = 1200;
const WAIT_MAX = 15000;
const HOLD = 1900;
const FADE = 500;

export function Splash({ voice, onDone }: { voice: boolean | null; onDone: () => void }) {
  const [stage, setStage] = useState<"loading" | "reveal" | "out">("loading");
  const [minDone, setMinDone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const started = useRef(false);
  const [audioReady, setAudioReady] = useState<boolean | null>(null);
  useEffect(() => {
    preloadClip("zako-jiten").then(setAudioReady);
  }, []);

  useEffect(() => {
    const a = setTimeout(() => setMinDone(true), MIN_LOADING);
    const b = setTimeout(() => setTimedOut(true), WAIT_MAX);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, []);

  useEffect(() => {
    const waiting = voice === null || audioReady === null;
    if (started.current || !minDone || (waiting && !timedOut)) return;
    started.current = true;
    setStage("reveal");
    // ZAKO先生放大到一半時發聲（已在快取，馬上能播）
    if (audioReady) setTimeout(() => playClip("zako-jiten"), 350);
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
