import { useEffect, useState } from "react";
import { accentName, loanwordAccent, morae, pitchPattern } from "../lib/kana";
import { toHiragana } from "../lib/furigana";
import { estimateAccent } from "../lib/tts";
import { toTrad } from "../lib/zh";

/**
 * 小字平假名讀音＋重音線。所有假名在同一基線上，
 * 高音畫上線、低音畫下線，高低轉折處畫垂直線；線條用絕對定位，不佔版面高度。
 * 讀音一律顯示平假名（片假名詞也一樣）。AI 沒給重音時先請 VOICEVOX 推定，
 * 不行再用外來語規則，並標示「推定」。
 */
export function Pitch({
  reading,
  accent,
  pos,
  surface = "",
  source,
}: {
  reading: string;
  accent: number | null;
  pos?: string;
  surface?: string;
  /** dict＝重音辭典；ai＝AI 給的（標「未經查證」） */
  source?: "dict" | "ai";
}) {
  const [guess, setGuess] = useState<number | null>(null);
  useEffect(() => {
    setGuess(null);
    if (accent != null || !reading) return;
    let alive = true;
    estimateAccent(reading).then((a) => {
      if (alive) setGuess(a ?? loanwordAccent(surface, reading));
    });
    return () => {
      alive = false;
    };
  }, [reading, accent, surface]);

  // 標點（作品名的「・」「！」）不算拍；重音位置超過拍數一定是錯的，不畫
  const m = morae(toHiragana(reading).replace(/[^\p{L}ー\s]/gu, ""));
  const acc0 = accent ?? guess;
  const acc = acc0 != null && acc0 <= m.length ? acc0 : null;
  const estimated = accent == null && guess != null;
  const unverified = accent != null && source === "ai";
  const mark = estimated ? "（推定）" : unverified ? "（未經查證）" : "";
  const tip = estimated
    ? "重音辭典與 AI 都沒有這個詞的重音，這是程式推定的結果"
    : unverified
      ? "重音辭典查不到這個詞，這是 AI 給的重音，可能不正確"
      : source === "dict"
        ? "重音來自重音辭典（Kanjium）"
        : undefined;
  const type = accentName(m.length, acc);
  const pat = acc == null ? null : pitchPattern(m.length, acc);
  return (
    <div className="pitch-row">
      <span className="pitch" aria-label={`${reading} ${type}`}>
        {m.map((mora, i) => {
          if (!pat) return <span key={i} className="mora">{mora}</span>;
          const hi = pat[i];
          const change = i > 0 && pat[i - 1] !== hi;
          return (
            <span key={i} className={`mora ${hi ? "h" : "l"}${change ? " chg" : ""}`}>
              {mora}
            </span>
          );
        })}
        {pat && pat[m.length] !== pat[m.length - 1] && <span className={`mora tail chg ${pat[m.length] ? "h" : "l"}`} />}
      </span>
      {(type || pos) && (
        <span className="pitch-meta" title={tip}>
          {[type && `${type}${mark}`, toTrad(pos)].filter(Boolean).join("・")}
        </span>
      )}
    </div>
  );
}
