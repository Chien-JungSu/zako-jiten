import { ReactNode, useRef } from "react";
import { Icon } from "./Icons";

/** 說明文字收在圓圈 i 圖示裡，滑鼠停留或鍵盤聚焦時才顯示。 */
export function Info({ children }: { children: ReactNode }) {
  const pop = useRef<HTMLSpanElement>(null);
  // 說明框超出內容區（或彈窗）左右邊時往內收，不被側欄蓋住、不切到字
  const place = () => {
    const el = pop.current;
    if (!el) return;
    el.style.marginLeft = "0px";
    const box = (el.closest(".modal, .content") ?? document.documentElement).getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const min = box.left + 8;
    const max = box.right - 16;
    const shift = r.left < min ? min - r.left : r.right > max ? Math.max(max - r.right, min - r.left) : 0;
    el.style.marginLeft = `${shift}px`;
  };
  return (
    <span className="info" tabIndex={0} role="note" aria-label="說明" onMouseEnter={place} onFocus={place}>
      <Icon name="info" size={15} />
      <span ref={pop} className="info-pop" role="tooltip">{children}</span>
    </span>
  );
}
