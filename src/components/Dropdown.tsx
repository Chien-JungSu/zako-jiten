import { Fragment, ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./Icons";

export interface DropOption<T extends string = string> {
  value: T;
  label: string;
  /** 選項右側的小字（例如供應商） */
  hint?: string;
  /** 標籤後面的小膠囊（例如 Beta） */
  badge?: string;
  /** 標籤前面的狀態圓點（true＝綠色已就緒、false＝灰色）；不給就不顯示 */
  dot?: boolean;
  /** 分組標題：和前一個選項不同組時，選單裡先顯示一行組名 */
  group?: string;
}

/** 點外面、按 Esc 或焦點移到外面時關閉（下拉選單、句中小單字卡共用）。 */
export function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    // 用 capture 先攔下 Esc：在彈窗裡展開選單時，按 Esc 只收起選單、不連彈窗一起關掉
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.stopPropagation();
      close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("focusin", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("focusin", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, close, ref]);
}

function Menu({
  id,
  options,
  value,
  active,
  setActive,
  pick,
  up,
  align,
  footer,
  empty,
}: {
  id: string;
  options: DropOption[];
  value: string;
  active: number;
  setActive: (i: number) => void;
  pick: (v: string) => void;
  up?: boolean;
  /** center：以按鈕的中軸對齊（超出視窗時往內收）；left：和輸入框左緣對齊 */
  align?: "left" | "center";
  footer?: ReactNode;
  empty?: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const m = box.current;
    const anchor = m?.parentElement;
    if (!m || !anchor || align !== "center") return;
    const a = anchor.getBoundingClientRect();
    const w = m.offsetWidth;
    const margin = 8;
    let left = a.left + a.width / 2 - w / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    m.style.left = `${left - a.left}px`;
  });
  // 展開時依可用空間調整：下方放不下就縮短清單（可捲動），太擠而上方較寬就改往上展開；
  // 以彈窗或內容區為界，不會被彈窗下緣或底部導覽切掉
  useLayoutEffect(() => {
    const m = box.current;
    const ul = list.current;
    const anchor = m?.parentElement;
    if (!m || !ul || !anchor || up) return;
    const clip = (m.closest(".modal, .content") ?? document.documentElement).getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const extra = m.offsetHeight - ul.offsetHeight + 14;
    const below = Math.min(clip.bottom, window.innerHeight) - a.bottom - extra;
    const above = a.top - Math.max(clip.top, 0) - extra;
    const h = ul.offsetHeight;
    if (h <= below) return;
    const flip = below < 160 && above > below;
    m.classList.toggle("up", flip);
    ul.style.maxHeight = `${Math.max(80, Math.min(h, flip ? above : below))}px`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div ref={box} className={`dd-menu${up ? " up" : ""}`}>
      <ul ref={list} id={id} role="listbox" tabIndex={-1}>
        {options.length === 0 && <li className="dd-empty">{empty ?? "沒有選項"}</li>}
        {options.map((o, i) => (
          <Fragment key={o.value}>
          {o.group && o.group !== options[i - 1]?.group && <li className="dd-group" role="presentation">{o.group}</li>}
          <li
            data-i={i}
            role="option"
            aria-selected={o.value === value}
            className={`dd-item${i === active ? " active" : ""}${o.value === value ? " selected" : ""}`}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(o.value)}
          >
            {o.dot !== undefined && <span className={`dot${o.dot ? " ok" : ""}`} />}
            <span className="dd-label">{o.label}{o.badge && <span className="beta-badge">{o.badge}</span>}</span>
            {o.hint && <span className="dd-hint">{o.hint}</span>}
            <span className="dd-check">{o.value === value && <Icon name="check" size={15} />}</span>
          </li>
          </Fragment>
        ))}
      </ul>
      {footer && <div className="dd-footer">{footer}</div>}
    </div>
  );
}

/** 圓角下拉選單（取代系統原生的 select，選單本身也是圓角）。 */
export function Dropdown<T extends string = string>({
  value,
  options,
  onChange,
  label,
  ariaLabel,
  className = "",
  up,
  title,
  footer,
  display,
}: {
  value: T;
  options: DropOption<T>[];
  onChange: (v: T) => void;
  /** 按鈕前面的小標籤，例如「JLPT」 */
  label?: string;
  /** 標籤寫在按鈕外面時，給螢幕報讀用的名稱 */
  ariaLabel?: string;
  className?: string;
  /** 往上展開（放在畫面下方時） */
  up?: boolean;
  title?: string;
  footer?: ReactNode;
  /** 按鈕上要顯示的文字（預設用選中選項的 label） */
  display?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismiss(open, () => setOpen(false), ref);
  const current = options.find((o) => o.value === value);
  const toggle = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen((v) => !v);
  };
  const pick = (v: string) => {
    onChange(v as T);
    setOpen(false);
  };
  return (
    <div ref={ref} className={`dd ${className}${open ? " open" : ""}${value ? " on" : ""}`}>
      <button
        type="button"
        className="dd-btn"
        title={title}
        aria-label={ariaLabel && `${ariaLabel}：${display ?? current?.label ?? "請選擇"}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) return toggle();
            const d = e.key === "ArrowDown" ? 1 : -1;
            setActive((a) => (a + d + options.length) % Math.max(options.length, 1));
          } else if ((e.key === "Enter" || e.key === " ") && open && options[active]) {
            e.preventDefault();
            pick(options[active].value);
          } else if (e.key === "Tab" && !footer) {
            setOpen(false);
          }
        }}
      >
        {label && <span className="dd-prefix">{label}</span>}
        {current?.dot !== undefined && <span className={`dot${current.dot ? " ok" : ""}`} />}
        <span className="dd-value">{display ?? current?.label ?? "請選擇"}{!display && current?.badge && <span className="beta-badge">{current.badge}</span>}</span>
        <Icon name="down" size={15} />
      </button>
      {open && (
        <Menu id={id} options={options} value={value} active={active} setActive={setActive} pick={pick} up={up} align="center" footer={footer} />
      )}
    </div>
  );
}

/** 可輸入的下拉（例如模型名稱：可從清單挑，也可直接輸入）。 */
export function ComboInput({
  value,
  options,
  onChange,
  onEnter,
  placeholder,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  onEnter?: () => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismiss(open, () => setOpen(false), ref);
  const q = value.trim().toLowerCase();
  const shown = (typed && q ? options.filter((o) => o.toLowerCase().includes(q)) : options).map((o) => ({ value: o, label: o }));
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setTyped(false);
  };
  return (
    <div ref={ref} className={`dd combo${open ? " open" : ""}`}>
      <input
        value={value}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={open}
        aria-controls={id}
        onFocus={() => {
          setTyped(false);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            const d = e.key === "ArrowDown" ? 1 : -1;
            setActive((a) => (a + d + shown.length) % Math.max(shown.length, 1));
          } else if (e.key === "Enter") {
            if (open && shown[active] && shown[active].value !== value) {
              e.preventDefault();
              pick(shown[active].value);
            } else {
              setOpen(false);
              onEnter?.();
            }
          }
        }}
      />
      <button type="button" className="combo-arrow" tabIndex={-1} onClick={() => setOpen((v) => !v)} title="展開清單">
        <Icon name="down" size={15} />
      </button>
      {open && shown.length > 0 && (
        <Menu id={id} options={shown} value={value} active={active} setActive={setActive} pick={pick} />
      )}
    </div>
  );
}
