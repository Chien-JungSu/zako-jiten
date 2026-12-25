import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, InstallInfo } from "../lib/api";
import { isLinux, systemTtsName, useOs } from "../lib/platform";
import { saveSettings } from "../lib/settings";
import { ensureEngine } from "../lib/engine";

export const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

/**
 * 詢問是否安裝 VOICEVOX：顯示下載大小、安裝後大小與剩餘空間，同意才安裝。
 * firstRun 時按「不用了」會記住，之後開 App 不再詢問（可到設定安裝）。
 */
/** 安裝 VOICEVOX 需要的空間（詢問視窗與首次導覽共用）。 */
export function VoicevoxSpace({ info }: { info: InstallInfo | null }) {
  const short = info?.free_bytes != null && info.free_bytes < info.peak_bytes;
  return (
    <>
      <dl className="space">
        <dt>下載大小</dt>
        <dd>{info ? `${gb(info.download_bytes)}${info.estimated ? "（估計）" : ""}` : "計算中…"}</dd>
        <dt>安裝後佔用</dt>
        <dd>{info ? `約 ${gb(info.install_bytes)}` : "計算中…"}</dd>
        <dt>安裝過程最多需要</dt>
        <dd>{info ? `約 ${gb(info.peak_bytes)}（下載檔解壓後會刪除）` : "計算中…"}</dd>
        <dt>目前剩餘空間</dt>
        <dd className={short ? "error-text" : undefined}>
          {info ? (info.free_bytes != null ? gb(info.free_bytes) : "無法取得") : "計算中…"}
          {short && "，空間不足"}
        </dd>
      </dl>
      <p className="muted small">
        引擎來自 VOICEVOX 官方 GitHub，使用前請確認
        <button className="link-btn" onClick={() => openUrl("https://voicevox.hiroshiba.jp/term/")}>VOICEVOX 使用規約</button>與
        <button className="link-btn" onClick={() => openUrl("https://voicevox.hiroshiba.jp/product/zundamon/")}>ずんだもん規約</button>。
      </p>
    </>
  );
}

export const spaceShort = (info: InstallInfo | null) => info?.free_bytes != null && info.free_bytes < info.peak_bytes;

export function VoicevoxDialog({ firstRun, onClose }: { firstRun: boolean; onClose: () => void }) {
  const os = useOs();
  const linux = isLinux(os);
  const [info, setInfo] = useState<InstallInfo | null>(null);
  useEffect(() => {
    api.voicevoxInstallInfo().then(setInfo).catch(() => setInfo(null));
  }, []);
  const short = spaceShort(info);
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="vv-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h2 id="vv-title">要安裝 VOICEVOX 語音朗讀嗎？</h2>
        <p>
          {linux
            ? `安裝後用 VOICEVOX（ずんだもん）朗讀日文。多數 Linux 環境無內建日文語音，建議安裝；不安裝也能查辭典，朗讀會改用${systemTtsName(os)}。`
            : "安裝後用 VOICEVOX（ずんだもん）朗讀日文，發音比 Windows 內建語音自然。不安裝也能用，朗讀會改用 Windows 內建語音。"}
        </p>
        <VoicevoxSpace info={info} />
        <div className="modal-btns">
          <button
            className="btn"
            onClick={async () => {
              if (firstRun) await saveSettings({ voicevoxConsent: "declined" });
              onClose();
            }}
          >
            {firstRun ? "不用了" : "取消"}
          </button>
          <button
            className="btn primary"
            disabled={!info || short}
            onClick={async () => {
              await saveSettings({ voicevoxConsent: "accepted" });
              onClose();
              ensureEngine(true);
            }}
          >
            安裝
          </button>
        </div>
        {firstRun && <p className="muted small modal-note">選「不用了」之後不會再詢問，隨時可以到「設定 › 朗讀」安裝。</p>}
      </div>
    </div>
  );
}
