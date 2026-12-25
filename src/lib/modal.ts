// 鍵盤操作（全 App 共用）。
// 彈窗：畫面上只要有 aria-modal="true" 的彈窗就自動套用，彈窗元件不必各自處理。
// - 打開時焦點移進彈窗，Tab／Shift+Tab 只在彈窗裡循環；關掉後焦點回到原本的位置
// - Esc 等於點最上層彈窗的背景（背景不能關的彈窗，例如首次導覽、安裝中，Esc 也不會關）
// - 彈窗開著時，底下頁面的快捷鍵（例如模擬考的 1–4、方向鍵）不作用
import type React from "react";
import { useEffect, useRef } from "react";

const MODAL = '[aria-modal="true"]';
const FOCUSABLE = 'a[href], button, input, textarea, select, summary, [tabindex]';

/** 最上層的彈窗：z-index 最大的，一樣大時取最後放進畫面的。 */
function topModal(): HTMLElement | null {
  let top: HTMLElement | null = null;
  let max = -1;
  document.querySelectorAll<HTMLElement>(MODAL).forEach((m) => {
    const z = Number(getComputedStyle(backdropOf(m)).zIndex) || 0;
    if (z >= max) {
      max = z;
      top = m;
    }
  });
  return top;
}

const backdropOf = (m: HTMLElement) => m.closest<HTMLElement>(".modal-back, .notice-backdrop") ?? m;

function focusables(m: HTMLElement): HTMLElement[] {
  return [...m.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (e) => e.tabIndex >= 0 && !e.matches(":disabled") && e.getClientRects().length > 0,
  );
}

/** App 啟動時呼叫一次；回傳解除函式。 */
export function installModalKeys(): () => void {
  let current: HTMLElement | null = null;
  // 每一層（頁面本身＝null、各彈窗）最後的焦點，上層彈窗關掉後還原
  let pageFocus: HTMLElement | null = null;
  const modalFocus = new WeakMap<HTMLElement, HTMLElement>();
  const layerOf = (el: Element) => el.closest<HTMLElement>(MODAL);

  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    const layer = layerOf(el);
    if (layer) modalFocus.set(layer, el);
    else if (!current) pageFocus = el;
  };
  const onFocusOut = (e: FocusEvent) => {
    // 點空白處取消焦點（不是切到別的視窗）：之後不要再還原到那裡
    if (!e.relatedTarget && !current && document.hasFocus()) pageFocus = null;
  };
  const sync = () => {
    const top = topModal();
    if (top === current) return;
    const closed = !!current && !current.isConnected;
    current = top;
    const active = document.activeElement;
    if (top) {
      if (top.contains(active)) return; // autoFocus 已經放好
      const box = top.querySelector<HTMLElement>(".modal") ?? top;
      const back = closed ? modalFocus.get(top) : undefined;
      if (!box.hasAttribute("tabindex")) box.tabIndex = -1;
      (back?.isConnected ? back : box).focus({ preventScroll: true });
    } else if (closed && (!active || active === document.body) && pageFocus?.isConnected) {
      pageFocus.focus({ preventScroll: true });
    }
  };
  const onKey = (e: KeyboardEvent) => {
    sync();
    const top = current;
    if (!top) return;
    // 頁面層級的快捷鍵都掛在 window，到這裡為止
    e.stopPropagation();
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === "Escape") {
      const back = backdropOf(top);
      back.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      if (back.isConnected) back.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    } else if (e.key === "Tab") {
      const list = focusables(top);
      const active = document.activeElement as HTMLElement | null;
      if (!list.length) return e.preventDefault();
      const first = list[0];
      const last = list[list.length - 1];
      const inside = !!active && top.contains(active);
      const atBox = inside && !list.includes(active!) && active!.contains(first);
      if (!inside || (e.shiftKey ? active === first || atBox : active === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
  };
  const mo = new MutationObserver(sync);
  mo.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("keydown", onKey);
  sync();
  return () => {
    mo.disconnect();
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("keydown", onKey);
  };
}

/** 整列可點的清單列、詞卡（不是 button）：可以用 Tab 移到，按 Enter 打開；列裡的按鈕照常各自作用。 */
export const rowKeys = (open: () => void) => ({
  tabIndex: 0,
  onKeyDown: (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && e.target === e.currentTarget && !e.nativeEvent.isComposing) open();
  },
});

/** 不是彈窗的浮動面板（問ZAKO先生的即時視窗）：按 Esc 收起。有彈窗開著時由彈窗先處理。 */
export function useEscape(active: boolean, close: () => void) {
  const fn = useRef(close);
  fn.current = close;
  useEffect(() => {
    if (!active) return;
    const f = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) fn.current();
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [active]);
}
