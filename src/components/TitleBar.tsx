import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * 自訂標題列（使用者 2026-12-16 要求）：視窗是 decorations: false，這一條取代 Windows 的系統標題列。
 * - 放在內容區最上方，底色和內容區相同（--bg），側欄頂端的 LOGO＋「ZAKO辞典」那一塊也是拖曳區，名稱只出現一次；
 *   窄視窗側欄移到底部時，標題列左側才顯示小 LOGO＋名稱。
 * - 空白處 data-tauri-drag-region：拖曳移動、雙擊最大化／還原（Tauri 內建 drag.js，走 Windows 原生拖曳，
 *   所以最大化時往下拉會還原並跟著游標、拖到螢幕邊緣會貼齊）。按鈕不在拖曳區裡。
 * - 右側最小化／最大化（還原）／關閉，46px 寬、撐滿高度，關閉 hover 紅底白圖示；最大化圖示依視窗狀態切換。
 */
export function TitleBar({ devBuild }: { devBuild: boolean }) {
  const [maximized, setMaximized] = useState(true);
  useEffect(() => {
    document.documentElement.dataset.maximized = String(maximized);
  }, [maximized]);
  useEffect(() => {
    const win = getCurrentWindow();
    let off: (() => void) | undefined;
    let alive = true;
    const sync = () =>
      win
        .isMaximized()
        .then((m) => {
          if (!alive) return;
          document.documentElement.dataset.maximized = String(m);
          setMaximized(m);
        })
        .catch(() => {});
    sync();
    win.onResized(sync).then((u) => (alive ? (off = u) : u())).catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  const win = () => getCurrentWindow();
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="tb-brand" data-tauri-drag-region="deep">
        <img src="/zako/logo.png" alt="" draggable={false} />
        <span>ZAKO辞典</span>
        {devBuild && <span className="dev-badge">DEV 開發版</span>}
      </div>
      <div className="tb-controls">
        <button className="tb-btn" aria-label="最小化" title="最小化" tabIndex={-1} onClick={() => win().minimize()}>
          <Glyph d="M1 6h10" />
        </button>
        <button
          className="tb-btn"
          aria-label={maximized ? "還原" : "最大化"}
          title={maximized ? "還原" : "最大化"}
          tabIndex={-1}
          onClick={() => win().toggleMaximize()}
        >
          {maximized ? <Glyph d="M3 3.5V2.6A1.1 1.1 0 0 1 4.1 1.5h5.3a1.1 1.1 0 0 1 1.1 1.1v5.3A1.1 1.1 0 0 1 9.4 9H8.5M2.6 3.5h5.3a1.1 1.1 0 0 1 1.1 1.1v5.3A1.1 1.1 0 0 1 7.9 11H2.6a1.1 1.1 0 0 1-1.1-1.1V4.6a1.1 1.1 0 0 1 1.1-1.1Z" /> : <Glyph d="M2.6 1.5h6.8a1.1 1.1 0 0 1 1.1 1.1v6.8a1.1 1.1 0 0 1-1.1 1.1H2.6a1.1 1.1 0 0 1-1.1-1.1V2.6a1.1 1.1 0 0 1 1.1-1.1Z" />}
        </button>
        <button className="tb-btn close" aria-label="關閉" title="關閉" tabIndex={-1} onClick={() => win().close()}>
          <Glyph d="M1.5 1.5l9 9M10.5 1.5l-9 9" />
        </button>
      </div>
    </header>
  );
}

/** 控制鈕的細線條圖示（12×12，線寬約 1px，圓角端點，和 App 的 Lucide 風格圖示一致）。 */
function Glyph({ d }: { d: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
