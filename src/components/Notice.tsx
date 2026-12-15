// 通知彈窗（使用者 2026-12-15 規格 F）：輸出上限截斷、背景生成完成或失敗、App 更新共用同一套樣式與互動。
// 不會中斷正在進行的生成；同一件事只彈一次，選了之後不再出現。按 Esc 或背景＝最後一個（通常是「稍後」）。
import { ReactNode, useEffect } from "react";
import { Icon, IconName } from "./Icons";

export interface NoticeAction {
  label: string;
  primary?: boolean;
  run?: () => void;
}

export interface Notice {
  /** 同一件事只彈一次的識別碼 */
  id: string;
  icon: IconName;
  tone?: "warn" | "ok" | "info";
  title: string;
  body?: ReactNode;
  actions: NoticeAction[];
  /** 進度（0～100），更新下載中用 */
  progress?: number | null;
  /** 不能用 Esc／背景關掉（例如安裝中） */
  sticky?: boolean;
}

export function NoticeModal({ notice, onClose }: { notice: Notice; onClose: (a?: NoticeAction) => void }) {
  const dismiss = notice.actions[notice.actions.length - 1];
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !notice.sticky) onClose(dismiss);
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [notice, dismiss, onClose]);
  return (
    <div className="notice-backdrop" onClick={() => !notice.sticky && onClose(dismiss)}>
      <div className={`notice-modal notice-${notice.tone ?? "info"}`} role="alertdialog" aria-modal="true" aria-labelledby="notice-title" onClick={(e) => e.stopPropagation()}>
        <div className="notice-head">
          <span className="notice-icon"><Icon name={notice.icon} size={20} /></span>
          <h2 id="notice-title">{notice.title}</h2>
        </div>
        {notice.body && <div className="notice-body">{notice.body}</div>}
        {notice.progress != null && (
          <div className="notice-bar"><i style={{ width: `${Math.max(0, Math.min(100, notice.progress))}%` }} /></div>
        )}
        {notice.actions.length > 0 && (
          <div className="notice-actions">
            {notice.actions.map((a) => (
              <button key={a.label} className={`btn${a.primary ? " primary" : ""}`} autoFocus={a.primary} onClick={() => onClose(a)}>
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
