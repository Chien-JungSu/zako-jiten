import { ReactNode } from "react";
import { Icon } from "./Icons";

/** 說明文字收在圓圈 i 圖示裡，滑鼠停留或鍵盤聚焦時才顯示。 */
export function Info({ children }: { children: ReactNode }) {
  return (
    <span className="info" tabIndex={0} role="note" aria-label="說明">
      <Icon name="info" size={15} />
      <span className="info-pop" role="tooltip">{children}</span>
    </span>
  );
}
