const IDLE_WEBM = "/zako/idle.webm";
const IDLE_MP4 = "/zako/idle.mp4";
const IDLE_POSTER = "/zako/idle.jpg";

/**
 * ZAKO先生的圓形頭像：一律播放待機動畫（使用者 2026-12-12 決定先只保留待機狀態）。
 * still 時只顯示靜態圖（例如歷史訊息旁的小頭像），減少同時播放的影片數量。
 */
export function Zako({ size = 40, still = false }: { size?: number; still?: boolean }) {
  return (
    <span className="zako" style={{ width: size, height: size }} aria-hidden="true">
      {still ? (
        <img src={IDLE_POSTER} alt="" draggable={false} />
      ) : (
        <video poster={IDLE_POSTER} autoPlay loop muted playsInline disablePictureInPicture>
          <source src={IDLE_WEBM} type="video/webm" />
          <source src={IDLE_MP4} type="video/mp4" />
        </video>
      )}
    </span>
  );
}
