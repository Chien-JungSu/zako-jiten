import { forwardRef, ReactNode, RefObject, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Entry } from "../lib/api";
import { LyricsCore, lyricsTimelines, patchCore } from "../lib/lyrics";
import { clampOffset, clockText, fitTimelines, lineAt, offsetText, stepLine, timeToLine, youTubeId } from "../lib/lyricsSync";
import { claimPlayback, releasePlayback } from "../lib/tts";
import { useDismiss } from "./Dropdown";
import { Icon } from "./Icons";

/**
 * 跟著 YouTube 影片看歌詞（使用者 2026-12-25 要求，互動方式參考 MARUMARU）：影片在上、歌詞在下，標出正在唱的那句。
 * YouTube 的規定（Required Minimum Functionality、Developer Policies）決定了幾件事：
 * - 播放器至少 200×200，前面不能有任何東西：控制鈕都放在影片外；彈窗、浮動視窗擋到影片時先暫停並收起影片。
 * - 不能在背景播放：影片捲出畫面、換頁、視窗縮到最小時就暫停。不自動開始播放。
 */

export interface PlayerHandle {
  /** 從第 i 行開始播放 */
  playLine: (i: number) => void;
  /** 重複第 i 行；再按一次取消 */
  toggleLoop: (i: number) => void;
}

interface Follow {
  /** 正在唱的行（間奏或沒有影片時 -1） */
  now: number;
  /** 正在重複的行 */
  loop: number | null;
  /** 可以逐句播放（有影片、有時間軸、播放器準備好了） */
  ready: boolean;
  playing: boolean;
}
export const NO_FOLLOW: Follow = { now: -1, loop: null, ready: false, playing: false };

type ErrCode = number | "api" | "timeout" | "start";
const errText = (c: ErrCode): string =>
  c === 101 || c === 150
    ? "這部影片的擁有者不開放在其他程式裡播放（很多官方 MV 都這樣）。可以換一部，例如「歌名＋Lyric Video」或演唱者頻道上的音源版。"
    : c === 100
      ? "找不到這部影片，可能已經刪除或設成不公開。"
      : c === 2
        ? "影片網址不正確，請重新貼上。"
        : c === 153
          ? "YouTube 沒有接受 App 的播放要求（錯誤 153）。請先在 YouTube 開啟，並到「設定 › 回報問題」告訴我們。"
          : c === "api" || c === "timeout"
            ? "連不上 YouTube。請確認網路連線，再重試一次。"
            : `影片無法播放（錯誤 ${c}）。`;

const PLAYING = 1;
/** 擋到影片的東西：彈窗、問ZAKO先生的浮動視窗與按鈕、問候泡泡 */
const COVERS = ".zako-panel, .zako-fab, .to-top, .zako-greet";
const loadFollow = () => localStorage.getItem("lyricsAutoScroll") !== "off";

interface Props {
  entry: Entry;
  core: LyricsCore;
  /** 歌詞列的容器：每一行是 [data-line="行號"] */
  rows: RefObject<HTMLElement | null>;
  onFollow: (f: Follow) => void;
}

export const LyricsPlayer = forwardRef<PlayerHandle, Props>(function LyricsPlayer({ entry, core: c, rows, onFollow }, ref) {
  const [edit, setEdit] = useState(false);
  const video = c.video;
  const save = (v: LyricsCore["video"]) => patchCore(entry, (cur) => ({ ...cur, video: v }));
  if (video && !edit) return <Player key={video.id} ref={ref} entry={entry} core={c} video={video} rows={rows} onFollow={onFollow} onChange={() => setEdit(true)} onRemove={() => save(null)} />;
  return (
    <LinkForm
      core={c}
      onCancel={video ? () => setEdit(false) : undefined}
      onSave={async (id) => {
        // 換了影片：歌詞時間的調整是跟著影片的，重新開始
        if (id !== video?.id) await save({ id, offset: 0 });
        setEdit(false);
      }}
    />
  );
});

/** 貼上 YouTube 連結 */
function LinkForm({ core: c, onSave, onCancel }: { core: LyricsCore; onSave: (id: string) => Promise<void>; onCancel?: () => void }) {
  const [val, setVal] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const q = encodeURIComponent(`${c.title} ${c.artist}`.trim());
  const submit = async (text = val) => {
    if (!text.trim() || busy) return;
    const id = youTubeId(text);
    if (!id) return setErr("這不是 YouTube 影片的連結。請貼上單一影片的網址，例如 https://www.youtube.com/watch?v=…（播放清單、頻道的網址不行）。");
    setBusy(true);
    try {
      await onSave(id);
    } catch (e: any) {
      setErr(`沒有存起來：${String(e?.message ?? e)}`);
      setBusy(false);
    }
  };
  return (
    <section className="ly-yt-form">
      <h3 className="ly-yt-title">跟著 YouTube 影片看歌詞</h3>
      <p className="ly-yt-lead">找到這首歌的影片，把網址貼回來。播放時會標出正在唱的那句，下次打開也記得這部影片。</p>
      <div className="ly-yt-steps">
        <button className="btn ly-yt-find" onClick={() => openUrl(`https://www.youtube.com/results?search_query=${q}`)}>在 YouTube 找影片 <Icon name="external" size={14} /></button>
        <div className={`ly-yt-paste${err ? " bad" : ""}`}>
          <input
            className="ly-yt-input"
            value={val}
            disabled={busy}
            placeholder="貼上影片網址"
            aria-label="YouTube 影片網址"
            aria-invalid={!!err}
            spellCheck={false}
            onChange={(e) => {
              setVal(e.target.value);
              setErr(null);
            }}
            // 貼上的就是影片網址：直接使用，不用再按一次
            onPaste={(e) => {
              const text = e.clipboardData.getData("text");
              if (!youTubeId(text)) return;
              e.preventDefault();
              setVal(text.trim());
              setErr(null);
              submit(text);
            }}
            onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === "Enter" && submit()}
          />
          <button className="ly-yt-ok" disabled={!val.trim() || busy} title="使用這部影片" aria-label="使用這部影片" onClick={() => submit()}>
            {busy ? <span className="spin-dot" /> : <Icon name="play" size={15} filled />}
          </button>
        </div>
        {onCancel && <button className="btn ghost" disabled={busy} onClick={onCancel}>取消</button>}
      </div>
      {err && <p className="ly-yt-err" role="alert">{err}</p>}
      <p className="ly-yt-terms">
        影片由 YouTube 提供，適用 <button onClick={() => openUrl("https://www.youtube.com/t/terms")}>YouTube 服務條款</button>與 <button onClick={() => openUrl("https://policies.google.com/privacy")}>Google 隱私權政策</button>。
      </p>
    </section>
  );
}

/** 按鈕下方的小視窗。一律往播放區下方展開，不能蓋到影片（YouTube 規定）。 */
function Pop({ label, className, trigger, children }: { label: string; className: string; trigger: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  return (
    <div className="ly-pop-root" ref={root}>
      <button className={`ly-tool ${className}${open ? " open" : ""}`} aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>{trigger}</button>
      {open && <div className="ly-pop" role="group" aria-label={label}>{children(close)}</div>}
    </div>
  );
}

interface PlayerProps extends Props {
  video: { id: string; offset: number };
  onChange: () => void;
  onRemove: () => void;
}

const Player = forwardRef<PlayerHandle, PlayerProps>(function Player({ entry, core: c, video, rows, onFollow, onChange, onRemove }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [appReferer, setAppReferer] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<ErrCode | null>(null);
  const [startErr, setStartErr] = useState("");
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [covered, setCovered] = useState(false);
  const [pos, setPos] = useState<{ now: number; last: number }>({ now: -1, last: -1 });
  const [loop, setLoop] = useState<number | null>(null);
  const [offset, setOffset] = useState(video.offset);
  const [auto, setAuto] = useState(loadFollow);
  const [tl, setTl] = useState<"" | "loading" | "none" | string>("");
  const times = c.times?.length === c.lines.length ? c.times : null;

  // 影片每 0.1 秒回報一次時間：放在 ref，只有換行時才重畫
  const at = useRef(0);
  // 播放頭與時間每 0.1 秒動一次：直接改畫面，不重畫整個元件
  const track = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const total = duration || c.duration || 0;
  const paint = useCallback(() => {
    const t = Math.min(at.current, total || at.current);
    track.current?.style.setProperty("--at", `${total ? (t / total) * 100 : 0}%`);
    track.current?.setAttribute("aria-valuenow", String(Math.round(t)));
    track.current?.setAttribute("aria-valuetext", clockText(t));
    if (clock.current) clock.current.textContent = clockText(t);
  }, [total]);
  const painter = useRef(paint);
  painter.current = paint;
  useEffect(paint);
  /** 剛要求跳到的位置：影片還沒跳過去之前回報的舊時間不能拿來判斷 */
  const seeking = useRef<{ t: number; until: number } | null>(null);
  const live = useRef({ times, offset, loop, playing, covered, appReferer, ready });
  live.current = { times, offset, loop, playing, covered, appReferer, ready };

  const post = useCallback((m: object) => {
    const f = frame.current;
    if (f?.contentWindow && f.src) f.contentWindow.postMessage({ zako: "yt", ...m }, new URL(f.src).origin);
  }, []);
  const [interrupted] = useState(() => () => post({ cmd: "pause" }));

  // 外框頁的網址（後端決定；見 ytplayer.rs）
  useEffect(() => {
    let alive = true;
    setReady(false);
    setErr(null);
    setSrc(null);
    invoke<string>("yt_player_url", { appReferer })
      .then((u) => alive && setSrc(`${u}?v=${video.id}&app=${encodeURIComponent(location.origin)}`))
      .catch((e) => {
        if (!alive) return;
        setStartErr(String(e?.message ?? e));
        setErr("start");
      });
    live.current.ready = false;
    const t = setTimeout(() => !live.current.ready && setErr((x) => x ?? "timeout"), 20000);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [video.id, appReferer, attempt]);

  const seek = useCallback(
    (t: number, play: boolean) => {
      seeking.current = { t, until: Date.now() + 3000 };
      at.current = t;
      painter.current();
      post({ cmd: "seek", t, play });
    },
    [post],
  );

  // 依目前時間更新正在唱的行；重複播放時到句尾就跳回句首
  const follow = useCallback(() => {
    const { times, offset, loop, playing } = live.current;
    if (!times) return;
    const t = at.current - offset;
    const span = loop != null ? times[loop] : null;
    if (span && playing && !seeking.current) {
      if (t < span[0] - 1.5 || t > span[1] + 1.5) setLoop(null); // 使用者自己拉到別處：不再重複
      else if (t >= span[1] - 0.05) return seek(span[0] + offset, true);
    }
    const p = lineAt(times, t);
    // 重複時停在句尾的一瞬間，不要閃到下一行
    setPos((x) => (x.now === p.now && x.last === p.last ? x : p));
  }, [seek]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const f = frame.current;
      if (!f || e.source !== f.contentWindow || e.origin !== new URL(f.src).origin || e.data?.zako !== "yt") return;
      const d = e.data;
      if (d.ev === "ready") {
        live.current.ready = true;
        setReady(true);
      }
      if (d.ev === "error") {
        // 改送 App 識別碼反而不被接受：用網頁原本的來源再試一次
        if (d.code === 153 && live.current.appReferer) return setAppReferer(false);
        setPlaying(false);
        releasePlayback(interrupted);
        setErr(d.code);
      }
      if (d.ev === "time" || d.ev === "state") {
        const on = d.state === PLAYING;
        if (on && live.current.covered) post({ cmd: "pause" });
        if (on !== live.current.playing) {
          // 緩衝中（3）不算停止，免得一直交還又搶回聲音
          if (on || d.state !== 3) {
            live.current.playing = on;
            setPlaying(on);
            if (on) claimPlayback(interrupted);
            else releasePlayback(interrupted);
          }
        }
      }
      if (d.ev === "time") {
        if (d.d) setDuration((x) => (Math.abs(x - d.d) > 0.5 ? d.d : x));
        const s = seeking.current;
        if (s) {
          if (Math.abs(d.t - s.t) > 1.5 && Date.now() < s.until) return;
          seeking.current = null;
        }
        at.current = d.t;
        painter.current();
        follow();
      }
      // 重複最後一句而影片已經播完
      if (d.ev === "state" && d.state === 0) {
        const { loop, times, offset } = live.current;
        if (loop != null && times?.[loop]) seek(times[loop]![0] + offset, true);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [follow, interrupted, post, seek]);
  useEffect(() => () => releasePlayback(interrupted), [interrupted]);
  useEffect(follow, [follow, times, offset]);

  // 看不到影片就暫停：捲出畫面、換頁（查辭典頁只是隱藏）、視窗縮到最小、被彈窗或浮動視窗擋住
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const pause = () => live.current.playing && post({ cmd: "pause" });
    const io = new IntersectionObserver((es) => es[es.length - 1].intersectionRatio < 0.5 && pause(), { threshold: [0, 0.25, 0.5, 0.75] });
    io.observe(el);
    const vis = () => document.hidden && pause();
    document.addEventListener("visibilitychange", vis);
    let off: (() => void) | undefined;
    let alive = true;
    try {
      const win = getCurrentWindow();
      win
        .onResized(() => void win.isMinimized().then((m) => m && pause()).catch(() => {}))
        .then((u) => (alive ? (off = u) : u()))
        .catch(() => {});
    } catch {
      /* 不在 Tauri 視窗裡 */
    }
    const check = () => {
      const r = el.getBoundingClientRect();
      const hit =
        r.width > 0 &&
        (!!document.querySelector('[aria-modal="true"]') ||
          [...document.querySelectorAll(COVERS)].some((x) => {
            const b = x.getBoundingClientRect();
            return b.width > 0 && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
          }));
      if (hit === live.current.covered) return;
      live.current.covered = hit;
      setCovered(hit);
      if (hit) pause();
    };
    check();
    // 彈窗一出現就要讓開，不能等下一次定時檢查
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    const t = setInterval(check, 300);
    return () => {
      alive = false;
      off?.();
      io.disconnect();
      mo.disconnect();
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
    // 出錯時影片框會拿掉，重試後要重新觀察新的框
  }, [post, err]);

  // 時間軸：沒有存過就向 LRCLIB 查（舊歌也會在這裡補上）
  const loadTimes = useCallback(async () => {
    setTl("loading");
    try {
      const got = fitTimelines(c.lines, await lyricsTimelines(c));
      if (got) await patchCore(entry, (cur) => (cur.lines.join("\n") === c.lines.join("\n") ? { ...cur, times: got } : cur));
      setTl(got ? "" : "none");
    } catch (e: any) {
      setTl(String(e?.message ?? e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id, c.lrclib_id]);
  useEffect(() => {
    if (!times) loadTimes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id, c.lrclib_id]);

  // 微調後停手 0.4 秒再存；離開時還沒存的馬上存
  const pending = useRef<number | null>(null);
  const flush = useCallback(() => {
    const v = pending.current;
    pending.current = null;
    if (v != null) patchCore(entry, (cur) => (cur.video?.id === video.id ? { ...cur, video: { ...cur.video, offset: v } } : cur)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id, video.id]);
  useEffect(() => {
    if (offset === video.offset && pending.current == null) return;
    pending.current = offset;
    const t = setTimeout(flush, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset, flush]);
  useEffect(() => flush, [flush]);
  const shift = (d: number) => setOffset((o) => clampOffset(o + d));

  const show = () => {
    // 影片要看得到才能播：不在畫面上就先捲過去
    const r = holder.current?.getBoundingClientRect();
    if (r && (r.top < 0 || r.bottom > window.innerHeight)) box.current?.scrollIntoView({ block: "start" });
  };
  const goto = (i: number) => {
    const x = times?.[i];
    if (!x || !ready || covered) return;
    show();
    setPos({ now: i, last: i });
    seek(x[0] + offset, true);
  };
  const jump = (dir: 1 | -1) => {
    const i = times ? stepLine(times, loop ?? pos.last, dir) : -1;
    if (i < 0) return;
    if (loop != null) setLoop(i);
    goto(i);
  };
  const toggleLoop = (i: number) => {
    if (loop === i) return setLoop(null);
    if (!times?.[i]) return;
    setLoop(i);
    goto(i);
  };
  /** 在進度條上點一下：點到有歌詞的地方就從那句的開頭播，間奏就從點的位置播 */
  const scrub = (t: number) => {
    const i = times ? timeToLine(times, t - offset) : -1;
    if (loop != null) setLoop(null);
    if (i >= 0) return goto(i);
    show();
    seek(t, playing);
  };
  useImperativeHandle(ref, () => ({
    playLine: (i) => {
      setLoop(null);
      goto(i);
    },
    toggleLoop,
  }));

  const canStep = ready && !err && !!times;
  useEffect(() => onFollow({ now: canStep ? pos.now : -1, loop, ready: canStep, playing }), [canStep, pos.now, loop, playing, onFollow]);
  useEffect(() => () => onFollow(NO_FOLLOW), [onFollow]);

  // 自動捲動：把正在唱的那句放到影片下方。使用者自己捲動後 5 秒內、正在看小卡或改讀音時不搶
  const touched = useRef(0);
  useEffect(() => {
    const sc = box.current?.closest<HTMLElement>(".content");
    if (!sc) return;
    const f = () => void (touched.current = Date.now());
    const bar = (e: PointerEvent) => void (e.target === sc && f()); // 拖捲軸
    sc.addEventListener("wheel", f, { passive: true });
    sc.addEventListener("touchmove", f, { passive: true });
    sc.addEventListener("pointerdown", bar);
    return () => {
      sc.removeEventListener("wheel", f);
      sc.removeEventListener("touchmove", f);
      sc.removeEventListener("pointerdown", bar);
    };
  }, []);
  useEffect(() => {
    if (!auto || !playing || pos.now < 0 || Date.now() - touched.current < 5000) return;
    const list = rows.current;
    const row = list?.querySelector<HTMLElement>(`[data-line="${pos.now}"]`);
    const sc = box.current?.closest<HTMLElement>(".content");
    if (!row || !sc || !box.current || list!.querySelector(".mini-card, .ly-yomi-edit")) return;
    const view = sc.getBoundingClientRect();
    // 影片固定在最上面時的下緣
    const top = view.top + box.current.offsetHeight;
    const r = row.getBoundingClientRect();
    const want = top + Math.min(90, Math.max(8, (view.bottom - top - r.height) * 0.25));
    if (Math.abs(r.top - want) < 4) return;
    sc.scrollBy({ top: r.top - want, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [auto, playing, pos.now, rows]);

  const watch = `https://www.youtube.com/watch?v=${video.id}`;
  const longer = c.duration && duration ? Math.round(duration - c.duration) : 0;
  const first = times?.find((x) => x);
  if (err != null)
    return (
      <section className="ly-yt-form">
        <h3 className="ly-yt-title">這部影片不能在這裡播放</h3>
        <p className="ly-yt-lead" role="alert">{err === "start" ? startErr : errText(err)}{err === 101 || err === 150 ? "也可以聽上面的試聽，或直接在 YouTube 開啟。" : ""}</p>
        <div className="ly-yt-steps">
          <button className="btn ly-yt-find" onClick={onChange}>換一部影片</button>
          <button className="btn ghost" onClick={() => openUrl(watch)}>在 YouTube 開啟 <Icon name="external" size={14} /></button>
          <button className="btn ghost" onClick={() => setAttempt((n) => n + 1)}>重試</button>
        </div>
      </section>
    );
  // 影片和音源長度差很多又還沒調整過：多半有片頭，提醒可以調時間
  const mismatch = Math.abs(longer) >= 8 && offset === 0;
  const off = !ready || covered;
  const note = covered
    ? "有視窗擋住影片，已先暫停。"
    : !ready
      ? "正在載入影片…"
      : times
        ? null
        : tl === "loading"
          ? "正在找歌詞時間…"
          : tl === "none"
            ? "這首歌沒有歌詞時間，只能播放，不會標出唱到哪一句。"
            : null;
  const pct = (t: number) => `${Math.max(0, Math.min(100, (t / total) * 100))}%`;
  return (
    <div className="ly-yt" ref={box}>
      <div className="ly-deck">
        <div className="ly-yt-video" ref={holder}>
          {src && (
            <iframe
              key={`${attempt}:${appReferer}:${src}`}
              ref={frame}
              src={src}
              title={`YouTube：${c.title}`}
              style={covered ? { visibility: "hidden" } : undefined}
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              referrerPolicy="strict-origin-when-cross-origin"
            />
          )}
        </div>
        <div className="ly-yt-side">
          <div className="ly-now">
            <div className="ly-now-title jp">{c.title}</div>
            <div className="ly-now-artist">{c.artist}</div>
          </div>
          <div className="ly-seek">
            {/* 每一段是一句歌詞，空白是前奏、間奏 */}
            <div
              className={`ly-track${times ? "" : " plain"}`}
              ref={track}
              role="slider"
              aria-label="播放位置"
              aria-valuemin={0}
              aria-valuemax={Math.round(total)}
              aria-valuenow={0}
              aria-disabled={off || !total}
              tabIndex={off || !total ? -1 : 0}
              onClick={(e) => {
                if (off || !total) return;
                const r = e.currentTarget.getBoundingClientRect();
                scrub(((e.clientX - r.left) / r.width) * total);
              }}
              onKeyDown={(e) => {
                const d = e.key === "ArrowRight" ? 5 : e.key === "ArrowLeft" ? -5 : 0;
                if (!d || off || !total) return;
                e.preventDefault();
                seek(Math.max(0, Math.min(total, at.current + d)), playing);
              }}
            >
              {total > 0 &&
                times?.map((x, i) =>
                  x ? (
                    <i
                      key={i}
                      className={i === loop ? "loop" : i === pos.now ? "now" : i <= pos.last ? "past" : undefined}
                      style={{ left: pct(x[0] + offset), width: `calc(${pct(x[1] - x[0])} - 2px)` }}
                    />
                  ) : null,
                )}
            </div>
            <div className="ly-time"><span ref={clock}>0:00</span><span>{total ? clockText(total) : ""}</span></div>
          </div>
          <div className="ly-yt-btns">
            {times && <button className="ly-step" disabled={!canStep || covered || stepLine(times, loop ?? pos.last, -1) < 0} title="上一句" aria-label="上一句" onClick={() => jump(-1)}><Icon name="prev" size={20} filled /></button>}
            <button
              className="ly-play"
              disabled={off}
              title={playing ? "暫停" : "播放"}
              aria-label={playing ? "暫停" : "播放"}
              onClick={() => {
                if (!playing) show();
                post({ cmd: playing ? "pause" : "play" });
              }}
            >
              <Icon name={playing ? "pause" : "play"} size={22} filled />
            </button>
            {times && <button className="ly-step" disabled={!canStep || covered || stepLine(times, loop ?? pos.last, 1) < 0} title="下一句" aria-label="下一句" onClick={() => jump(1)}><Icon name="next" size={20} filled /></button>}
          </div>
          <div className="ly-tools">
            {times && (
              <>
                <button
                  className={`ly-tool ly-yt-toggle${loop != null ? " on" : ""}`}
                  aria-pressed={loop != null}
                  aria-label="重複這句"
                  title={loop != null ? "取消重複" : "一直重複正在唱的這句"}
                  disabled={!canStep || covered || (loop == null && pos.last < 0)}
                  onClick={() => toggleLoop(loop ?? pos.last)}
                >
                  <Icon name="repeat" size={16} /> <span>重複</span>
                </button>
                <button
                  className={`ly-tool${auto ? " on" : ""}`}
                  aria-pressed={auto}
                  aria-label="歌詞自動捲動"
                  title={auto ? "歌詞會自動捲到正在唱的那句" : "歌詞不會自動捲動"}
                  onClick={() => {
                    localStorage.setItem("lyricsAutoScroll", auto ? "off" : "on");
                    setAuto(!auto);
                  }}
                >
                  <Icon name="follow" size={16} /> <span>捲動</span>
                </button>
                <Pop
                  label="調整歌詞時間"
                  className={`ly-shift-btn${offset !== 0 ? " on" : mismatch ? " hint-dot" : ""}`}
                  trigger={<><Icon name="clock" size={16} /> <span>{offset ? `${offset > 0 ? "+" : "−"}${Math.abs(offset).toFixed(1)} 秒` : "時間"}</span></>}
                >
                  {() => (
                    <>
                      <p className="ly-pop-text">
                        {mismatch ? `影片比音源${longer > 0 ? "長" : "短"} ${Math.abs(longer)} 秒，歌詞可能對不上。` : ""}
                        唱到第一句的瞬間，按：
                      </p>
                      <button className="btn ly-first" disabled={!ready || !first} onClick={() => setOffset(clampOffset(at.current - first![0]))}>第一句是現在</button>
                      <div className="ly-shift">
                        <button onClick={() => shift(-0.5)} title="歌詞提早 0.5 秒">提早 0.5</button>
                        <span role="status">{offsetText(offset)}</span>
                        <button onClick={() => shift(0.5)} title="歌詞延後 0.5 秒">延後 0.5</button>
                      </div>
                      {offset !== 0 && <button className="ly-reset" onClick={() => setOffset(0)}>還原成沒有調整</button>}
                    </>
                  )}
                </Pop>
              </>
            )}
            <Pop label="更多" className="ly-more" trigger={<Icon name="more" size={18} />}>
              {(close) => (
                <div className="ly-menu">
                  <button onClick={() => (close(), openUrl(watch))}>在 YouTube 開啟</button>
                  <button onClick={onChange}>換一部影片</button>
                  <button onClick={onRemove}>移除影片</button>
                </div>
              )}
            </Pop>
          </div>
          {note ? (
            <p className="ly-status" role="status">{note}</p>
          ) : !times && tl && tl !== "loading" && tl !== "none" ? (
            <p className="ly-status bad" role="alert">沒有取得歌詞時間：{tl} <button className="link-btn" onClick={loadTimes}>重試</button></p>
          ) : null}
        </div>
      </div>
    </div>
  );
});
