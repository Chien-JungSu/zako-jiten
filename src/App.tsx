import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./styles.css";
import { api, Entry, Grammar, onDataChanged } from "./lib/api";
import { initPlatform, isLinux, systemTtsName, useOs } from "./lib/platform";
import { Core } from "./lib/lookup";
import { loadSettings, onSettings, TOKEN_FEATURES } from "./lib/settings";
import { applyTheme } from "./lib/theme";
import { useDevBuild } from "./lib/channel";
import { Onboarding } from "./components/Onboarding";
import { Splash } from "./components/Splash";
import { TitleBar } from "./components/TitleBar";
import { dismissInstalled, ensureEngine, progressText, refreshEngine, useEngine } from "./lib/engine";
import { Home, LookupRequest } from "./components/Home";
import { GrammarPage, Library } from "./components/Library";
import { Assistant } from "./components/Assistant";
import { ExamPage } from "./components/ExamPage";
import { VoicevoxDialog } from "./components/VoicevoxDialog";
import { SettingsPage } from "./components/Settings";
import { Icon, IconName } from "./components/Icons";
import { autoCheckUpdate, dismissUpdate, installUpdate, updatePercent, useUpdate } from "./lib/updater";
import { Notice, NoticeAction, NoticeModal } from "./components/Notice";
import { clearJobs, JobNotice, retryJob } from "./lib/jobs";
import { installModalKeys } from "./lib/modal";
import { onVoiceMissing } from "./lib/tts";
import { clearNotes } from "./lib/lyricsNotes";
import { clearExamJobs, ExamJobNotice, setActiveExamId, setExamTabVisible } from "./lib/examJobs";

type Tab = "dict" | "assistant" | "exam" | "words" | "grammar" | "lyrics" | "history" | "settings";

export default function App() {
  const devBuild = useDevBuild();
  const os = useOs();
  useEffect(() => {
    initPlatform();
  }, []);
  const [tab, setTab] = useState<Tab>("dict");
  const [entry, setEntry] = useState<Entry<Core> | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [request, setRequest] = useState<LookupRequest | null>(null);

  useEffect(() => {
    setExamTabVisible(tab === "exam");
  }, [tab]);

  useEffect(installModalKeys, []);
  // 各頁共用同一個捲動區：換頁或打開另一個詞條時從最上面開始，回到查辭典時還原原本看到的位置
  const content = useRef<HTMLElement>(null);
  const dictScroll = useRef(0);
  const shown = useRef<{ tab: Tab; id: number | null }>({ tab: "dict", id: null });
  useLayoutEffect(() => {
    const was = shown.current;
    const id = entry?.id ?? null;
    shown.current = { tab, id };
    if (was.tab === tab && (tab !== "dict" || was.id === id)) return;
    if (was.id !== id) dictScroll.current = 0;
    content.current?.scrollTo(0, tab === "dict" ? dictScroll.current : 0);
  }, [tab, entry?.id]);

  // 沒有 VOICEVOX、電腦也沒有日文語音時按了朗讀：說明為什麼沒聲音（每次按都會再出現，可關）
  const [voiceMissing, setVoiceMissing] = useState(false);
  useEffect(() => onVoiceMissing(() => setVoiceMissing(true)), []);

  // 清除快取或紀錄後，關掉目前開著的詞條（可能已被刪除或要重新生成），停掉背景生成
  useEffect(
    () =>
      onDataChanged(() => {
        clearJobs();
        clearNotes();
        clearExamJobs();
        setEntry(null);
      }),
    [],
  );

  const engine = useEngine();
  const u = useUpdate();
  // 通知彈窗（使用者 2026-12-15 規格 F）：截斷、背景生成完成／失敗、更新共用；同一件事只彈一次
  const [notices, setNotices] = useState<Notice[]>([]);
  const [seen] = useState(() => new Set<string>());
  const push = (n: Notice) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    setNotices((q) => [...q, n]);
  };
  const closeNotice = (a?: NoticeAction) => {
    setNotices((q) => q.slice(1));
    a?.run?.();
  };
  const featureName = (label: string) => TOKEN_FEATURES.find((f) => f.id === label)?.label;
  useEffect(() => {
    // 查詞核心、推薦、日文版（JSON）與聊天的截斷；詳細內容、歌詞與模擬考由各自的背景通知處理
    const onTrunc = (e: Event) => {
      const label = (e as CustomEvent<{ label: string }>).detail?.label ?? "";
      // 歌詞整理（lyrics_summary…）與模擬考（exam_vocab…）自己顯示狀態與重試
      if (label === "detail" || label.startsWith("lyrics") || label.startsWith("exam")) return;
      const chat = label === "chat";
      push({
        id: `trunc:${label}:${Date.now()}`,
        icon: "alert",
        tone: "warn",
        title: "AI 回覆被輸出上限截斷了",
        body: (
          <p>
            {featureName(label) ? `「${featureName(label)}」` : "這次"}的回覆達到輸出 token 上限，內容可能不完整。
            {chat ? "可以接著寫下去，或到設定把上限調高。" : "可以到「設定 › AI 用量」把上限調高再重試。"}
          </p>
        ),
        actions: [
          { label: "前往設定", run: () => setTab("settings") },
          ...(chat ? [{ label: "繼續生成", primary: true, run: () => window.dispatchEvent(new Event("chat-continue")) }] : []),
          { label: "稍後再說" },
        ],
      });
    };
    // 背景生成（離開詞條後繼續跑的詳細內容、歌詞翻譯）完成或失敗；被截斷時不管有沒有在看都詢問
    const onJob = (e: Event) => {
      const n = (e as CustomEvent<JobNotice>).detail;
      if (!n) return;
      const open = { label: "打開", primary: true, run: () => openEntry({ id: n.entryId }) };
      if (n.truncated)
        push({
          id: `job-trunc:${n.key}:${Date.now()}`,
          icon: "alert",
          tone: "warn",
          title: "內容達到輸出上限，被截斷了",
          body: <p>「{n.title}」的內容還沒寫完就達到輸出 token 上限。已寫好的部分都保留著，可以從斷掉的地方接著寫，或到「設定 › AI 用量」調高上限。</p>,
          actions: [{ label: "前往設定", run: () => setTab("settings") }, { label: "繼續生成", primary: true, run: () => retryJob(n.key) }, { label: "稍後再說" }],
        });
      else if (n.ok)
        push({
          id: `job-done:${n.key}:${Date.now()}`,
          icon: "check",
          tone: "ok",
          title: "背景生成完成",
          body: <p>「{n.title}」的內容已經在背景生成好了。</p>,
          actions: [open, { label: "稍後再看" }],
        });
      else
        push({
          id: `job-fail:${n.key}:${Date.now()}`,
          icon: "alert",
          tone: "warn",
          title: "背景生成中斷",
          body: <p style={{ whiteSpace: "pre-line" }}>「{n.title}」生成到一半中斷了：{n.error}{"\n"}已出現的內容都保留著，打開後可以從中斷處重試。</p>,
          actions: [open, { label: "稍後再說" }],
        });
    };
    const onExamJob = (e: Event) => {
      const n = (e as CustomEvent<ExamJobNotice>).detail;
      if (!n) return;
      const goExam = { label: "前往模擬考", primary: true, run: () => { setActiveExamId(n.examId); setTab("exam"); window.dispatchEvent(new Event("exam-open")); } };
      if (n.truncated) {
        push({
          id: `exam-trunc:${n.examId}:${n.sectionId ?? ""}:${Date.now()}`,
          icon: "alert",
          tone: "warn",
          title: "模擬考出題達到輸出上限",
          body: <p>「{n.title}」出題時達到輸出 token 上限。已產出的題目保留著，可以重試該科或到設定調高「JLPT 模擬考」上限。</p>,
          actions: [{ label: "前往設定", run: () => setTab("settings") }, goExam, { label: "稍後再說" }],
        });
      } else if (n.ok) {
        push({
          id: `exam-done:${n.examId}:${Date.now()}`,
          icon: "check",
          tone: "ok",
          title: "模擬考題目已全部準備好",
          body: <p>「{n.title}」的各科題目都已經在背景生成完成了。</p>,
          actions: [goExam, { label: "稍後再看" }],
        });
      } else {
        push({
          id: `exam-fail:${n.examId}:${Date.now()}`,
          icon: "alert",
          tone: "warn",
          title: "模擬考部分科目出題失敗",
          body: <p style={{ whiteSpace: "pre-line" }}>「{n.title}」有科目出題中斷：{n.error}</p>,
          actions: [goExam, { label: "稍後再說" }],
        });
      }
    };
    window.addEventListener("ai-truncated", onTrunc);
    window.addEventListener("bg-job", onJob);
    window.addEventListener("exam-job", onExamJob);
    return () => {
      window.removeEventListener("ai-truncated", onTrunc);
      window.removeEventListener("bg-job", onJob);
      window.removeEventListener("exam-job", onExamJob);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 有新版本：同一個版本只彈一次（選「稍後再說」後不再出現）
  useEffect(() => {
    if (u.phase === "ready" && !u.dismissed && u.info?.version)
      push({
        id: `update:${u.info.version}`,
        icon: "download",
        tone: "info",
        title: `ZAKO辞典有新版本 v${u.info.version}`,
        body: <p>目前是 v{u.info.current}。更新會在背景下載，裝好後 App 自動重新開啟，資料與設定都會保留。</p>,
        actions: [
          { label: "更新內容", run: () => { setTab("settings"); dismissUpdate(); } },
          { label: "前往更新", primary: true, run: installUpdate },
          { label: "稍後再說", run: () => dismissUpdate(true) },
        ],
      });
    // 只有下載或安裝失敗才彈（檢查失敗顯示在設定頁）；重試又失敗時錯誤相同也要再彈
    if (u.phase === "error" && u.failures > 0 && !u.dismissed && u.error)
      push({
        id: `update-error:${u.failures}`,
        icon: "alert",
        tone: "warn",
        title: "更新失敗",
        body: <p>{u.error}</p>,
        actions: [{ label: "重試", primary: true, run: installUpdate }, { label: "稍後再說", run: () => dismissUpdate() }],
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [u.phase, u.dismissed, u.info?.version, u.error, u.failures]);
  // 開 App：已安裝就啟動；同意過安裝但還沒裝好就繼續安裝；從沒問過且沒有引擎時跳出詢問
  const [askVoicevox, setAskVoicevox] = useState(false);
  // 首次啟動導覽（含 VOICEVOX 安裝詢問）；設定頁「重新開啟導覽」也打開它
  const [onboarding, setOnboarding] = useState(false);
  // 啟動畫面：voice＝VOICEVOX 是否連上（null＝還在啟動中）；沒安裝就直接是 false
  const [splash, setSplash] = useState(true);
  const [splashVoice, setSplashVoice] = useState<boolean | null>(null);
  // 「安裝完成」通知列 12 秒後自動收起
  useEffect(() => {
    if (!engine.justInstalled || onboarding) return;
    const t = setTimeout(dismissInstalled, 12000);
    return () => clearTimeout(t);
  }, [engine.justInstalled, onboarding]);
  useEffect(() => {
    loadSettings().then(async (s) => {
      if (!s.onboarded) setOnboarding(true);
      const st0 = await refreshEngine();
      // 已安裝（或已在執行）才等引擎；沒裝（含背景下載中）不等，啟動畫面直接播動畫、不出聲
      const willRun = st0?.state === "running" || st0?.state === "installed";
      if (!willRun) setSplashVoice(false);
      await ensureEngine(s.voicevoxConsent === "accepted");
      const st = await refreshEngine();
      if (willRun) setSplashVoice(st?.state === "running");
      if (s.onboarded && st?.state === "not_installed" && s.voicevoxConsent === "unasked") setAskVoicevox(true);
    });
    const open = () => setOnboarding(true);
    window.addEventListener("open-onboarding", open);
    return () => window.removeEventListener("open-onboarding", open);
  }, []);
  // 啟動畫面結束、導覽沒開時自動檢查更新（正式版、一天最多一次；開發版後端直接回不檢查）
  useEffect(() => {
    if (splash || onboarding || devBuild) return;
    loadSettings().then((s) => autoCheckUpdate(s.autoUpdate));
  }, [splash, onboarding, devBuild]);
  // 外觀：設定變了就套用
  useEffect(() => {
    let last = "";
    return onSettings((s) => {
      if (s.theme !== last) applyTheme((last = s.theme));
    });
  }, []);

  const goDict = () => {
    // 點「查辭典」隨時回首頁；不清掉問ZAKO先生的對話
    setEntry(null);
    setResetSignal((n) => n + 1);
    setTab("dict");
  };

  const openEntry = async (e: Pick<Entry, "id">) => {
    await api.touch(e.id);
    const fresh = await api.get(e.id);
    if (fresh) setEntry(fresh as Entry<Core>);
    setTab("dict");
  };

  // 文法頁點句型：到查辭典打開句型卡（沒查過就生成，附上收藏時的說明讓內容一致）
  const openGrammar = (g: Grammar) => {
    setTab("dict");
    setRequest((r) => ({ q: g.pattern, force: "grammar", hint: g.explain ? `收藏時的說明：${g.explain}` : undefined, n: (r?.n ?? 0) + 1 }));
  };

  const nav: [Tab, string, IconName, string?][] = [
    ["dict", "查辭典", "search"],
    ["assistant", "問ZAKO先生", "chat"],
    ["exam", "模擬考", "exam", "Beta"],
    ["words", "生字本", "book"],
    ["grammar", "文法", "grammar"],
    ["lyrics", "歌詞", "music"],
    ["history", "紀錄", "history"],
    ["settings", "設定", "settings"],
  ];

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand" data-tauri-drag-region="deep"><img src="/zako/logo.png" alt="" draggable={false} /><span className="brand-name">ZAKO辞典{devBuild && <span className="dev-badge" title="開發版：設定與資料和正式版分開">DEV 開發版</span>}</span></div>
        {nav.map(([id, label, icon, badge]) => (
          <button
            key={id}
            className={`nav-btn${tab === id ? " on" : ""}`}
            onClick={() => (id === "dict" ? goDict() : setTab(id))}
          >
            <span className="nav-icon"><Icon name={icon} size={19} /></span>
            <span className="nav-label">
              {label}
              {badge && <span className="beta-badge">{badge}</span>}
            </span>
          </button>
        ))}
      </nav>
      <div className="main">
      <TitleBar devBuild={devBuild} />
      <main className="content" ref={content} onScroll={(e) => { if (shown.current.tab === "dict") dictScroll.current = e.currentTarget.scrollTop; }}>
        <div style={{ display: tab === "dict" ? "block" : "none" }}>
          <Home entry={entry} setEntry={setEntry} resetSignal={resetSignal} request={request} />
        </div>
        {tab === "assistant" && <Assistant goSettings={() => setTab("settings")} />}
        {tab === "exam" && (
          <ExamPage
            onOpenEntry={openEntry}
            onOpenGrammar={(pattern, explain) =>
              openGrammar({
                id: 0,
                pattern,
                explain: explain ?? "",
                terms: [],
                example_ja: "",
                example_reading: "",
                example_zh: "",
                example_tokens: [],
                jlpt: "",
                entry_id: null,
                created_at: 0,
              })
            }
            goSettings={() => setTab("settings")}
          />
        )}
        {tab === "words" && <Library mode="words" onOpen={openEntry} />}
        {tab === "grammar" && <GrammarPage onOpenGrammar={openGrammar} />}
        {tab === "lyrics" && <Library mode="lyrics" onOpen={openEntry} />}
        {tab === "history" && <Library mode="history" onOpen={openEntry} />}
        {tab === "settings" && <SettingsPage />}
      </main>
      {/* VOICEVOX 引擎下載／啟動狀態：固定在視窗下方 */}
        {engine.busy && engine.phase && (
          <div className="engine-banner">
            <span>朗讀引擎 VOICEVOX：{progressText(engine)}</span>
            {engine.total > 0 && engine.phase !== "啟動中" && (
              <span className="bar"><i style={{ width: `${Math.min(100, (engine.done / engine.total) * 100)}%` }} /></span>
            )}
            <span className="muted small">
              {isLinux(os) ? `完成前會先用${systemTtsName(os)}朗讀（多數 Linux 無內建日文語音）` : "完成前會先用 Windows 內建語音朗讀"}
            </span>
          </div>
        )}
        {voiceMissing && !engine.busy && engine.status?.state !== "running" && (
          <div className="engine-banner error" role="alert">
            <Icon name="alert" size={16} />
            <span>沒辦法朗讀：VOICEVOX 沒有啟動，這台電腦也沒有日文語音。可以到「設定 › 朗讀」安裝或啟動 VOICEVOX。</span>
            <button className="btn small" onClick={() => { setVoiceMissing(false); setTab("settings"); }}>前往設定</button>
            <button className="icon-btn" aria-label="關閉" title="關閉" onClick={() => setVoiceMissing(false)}><Icon name="x" size={15} /></button>
          </div>
        )}
        {engine.justInstalled && !onboarding && (
          <div className="engine-banner ok" role="status">
            <Icon name="check" size={16} />
            <span>VOICEVOX 安裝完成，朗讀已改用 VOICEVOX:ずんだもん。</span>
            <button className="icon-btn" aria-label="關閉" onClick={dismissInstalled}><Icon name="x" size={15} /></button>
          </div>
        )}
        {engine.error && !engine.busy && (
          <div className="engine-banner error">
            <span>VOICEVOX 引擎未就緒：{engine.error}</span>
            <button className="btn small" onClick={() => loadSettings().then(() => ensureEngine(true))}>重試</button>
          </div>
        )}
      </div>
      {askVoicevox && !onboarding && <VoicevoxDialog firstRun onClose={() => setAskVoicevox(false)} />}
      {(u.phase === "downloading" || u.phase === "installing") && (
        <NoticeModal
          notice={{
            id: "update-progress",
            icon: "download",
            title: u.phase === "installing" ? "更新下載完成，正在安裝" : `正在下載更新 v${u.info?.version ?? ""}`,
            body: <p>{u.phase === "installing" ? "App 會自動關閉並重新開啟…" : updatePercent(u) === null ? "下載中…" : `已下載 ${updatePercent(u)}%`}</p>,
            progress: u.phase === "downloading" ? updatePercent(u) : null,
            actions: [],
            sticky: true,
          }}
          onClose={() => {}}
        />
      )}
      {!onboarding && !splash && notices.length > 0 && !(u.phase === "downloading" || u.phase === "installing") && (
        <NoticeModal notice={notices[0]} onClose={closeNotice} />
      )}
      {onboarding && <Onboarding onClose={() => setOnboarding(false)} />}
      {splash && <Splash voice={splashVoice} onDone={() => setSplash(false)} />}
    </div>
  );
}
