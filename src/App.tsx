import { useEffect, useState } from "react";
import "./styles.css";
import { api, Entry, Grammar, onDataChanged } from "./lib/api";
import { Core } from "./lib/lookup";
import { loadSettings, onSettings, TOKEN_FEATURES } from "./lib/settings";
import { applyTheme } from "./lib/theme";
import { useDevBuild } from "./lib/channel";
import { Onboarding } from "./components/Onboarding";
import { Splash } from "./components/Splash";
import { dismissInstalled, ensureEngine, progressText, refreshEngine, useEngine } from "./lib/engine";
import { Home, LookupRequest } from "./components/Home";
import { GrammarPage, Library } from "./components/Library";
import { Assistant } from "./components/Assistant";
import { VoicevoxDialog } from "./components/VoicevoxDialog";
import { SettingsPage } from "./components/Settings";
import { Icon, IconName } from "./components/Icons";
import { autoCheckUpdate, dismissUpdate, installUpdate, updatePercent, useUpdate } from "./lib/updater";

type Tab = "dict" | "assistant" | "words" | "grammar" | "lyrics" | "history" | "settings";

export default function App() {
  const devBuild = useDevBuild();
  const [tab, setTab] = useState<Tab>("dict");
  const [entry, setEntry] = useState<Entry<Core> | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [request, setRequest] = useState<LookupRequest | null>(null);

  // 清除快取或紀錄後，關掉目前開著的詞條（可能已被刪除或要重新生成）
  useEffect(() => onDataChanged(() => setEntry(null)), []);

  const engine = useEngine();
  const u = useUpdate();
  // AI 回覆被輸出上限截斷時，在下方提示到設定調高
  const [truncated, setTruncated] = useState<string | null>(null);
  useEffect(() => {
    const f = (e: Event) => setTruncated((e as CustomEvent<{ label: string }>).detail?.label ?? "");
    window.addEventListener("ai-truncated", f);
    return () => window.removeEventListener("ai-truncated", f);
  }, []);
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

  const nav: [Tab, string, IconName][] = [
    ["dict", "查辭典", "search"],
    ["assistant", "問ZAKO先生", "chat"],
    ["words", "生字本", "book"],
    ["grammar", "文法", "grammar"],
    ["lyrics", "歌詞", "music"],
    ["history", "紀錄", "history"],
    ["settings", "設定", "settings"],
  ];

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand"><img src="/zako/logo.png" alt="" /><span className="brand-name">ZAKO辞典{devBuild && <span className="dev-badge" title="開發版：設定與資料和正式版分開">DEV 開發版</span>}</span></div>
        {nav.map(([id, label, icon]) => (
          <button
            key={id}
            className={`nav-btn${tab === id ? " on" : ""}`}
            onClick={() => (id === "dict" ? goDict() : setTab(id))}
          >
            <span className="nav-icon"><Icon name={icon} size={19} /></span>
            <span className="nav-label">{label}</span>
          </button>
        ))}
      </nav>
      <div className="main">
      <main className="content">
        <div style={{ display: tab === "dict" ? "block" : "none" }}>
          <Home entry={entry} setEntry={setEntry} resetSignal={resetSignal} request={request} />
        </div>
        {tab === "assistant" && <Assistant goSettings={() => setTab("settings")} />}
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
            <span className="muted small">完成前會先用 Windows 內建語音朗讀</span>
          </div>
        )}
        {engine.justInstalled && !onboarding && (
          <div className="engine-banner ok" role="status">
            <Icon name="check" size={16} />
            <span>VOICEVOX 安裝完成，朗讀已改用 VOICEVOX:ずんだもん。</span>
            <button className="icon-btn" aria-label="關閉" onClick={dismissInstalled}><Icon name="x" size={15} /></button>
          </div>
        )}
        {(u.phase === "ready" && !u.dismissed) && u.info?.version && (
          <div className="engine-banner ok" role="status">
            <Icon name="download" size={16} />
            <span>ZAKO辞典有新版本 v{u.info.version}（目前 v{u.info.current}）</span>
            <button className="btn small" onClick={() => { setTab("settings"); dismissUpdate(); }}>更新內容</button>
            <button className="btn small primary" onClick={installUpdate}>立即更新</button>
            <button className="icon-btn" aria-label="稍後再說" onClick={dismissUpdate}><Icon name="x" size={15} /></button>
          </div>
        )}
        {(u.phase === "downloading" || u.phase === "installing") && (
          <div className="engine-banner">
            <span>{u.phase === "installing" ? "更新下載完成，正在安裝，App 會自動關閉並重新開啟…" : `正在下載更新 v${u.info?.version ?? ""}${updatePercent(u) === null ? "…" : ` ${updatePercent(u)}%`}`}</span>
            {u.phase === "downloading" && updatePercent(u) !== null && <span className="bar"><i style={{ width: `${updatePercent(u)}%` }} /></span>}
          </div>
        )}
        {u.phase === "error" && u.info?.available && tab !== "settings" && !u.dismissed && (
          <div className="engine-banner error">
            <Icon name="alert" size={16} />
            <span>更新失敗：{u.error}</span>
            <button className="btn small" onClick={installUpdate}>重試</button>
            <button className="icon-btn" aria-label="關閉" onClick={dismissUpdate}><Icon name="x" size={15} /></button>
          </div>
        )}
        {truncated !== null && (
          <div className="engine-banner error">
            <Icon name="alert" size={16} />
            <span>
              AI 回覆被輸出上限截斷了{TOKEN_FEATURES.find((f) => f.id === truncated) ? `（${TOKEN_FEATURES.find((f) => f.id === truncated)!.label}）` : ""}
              {["detail", "chat", "lyrics"].includes(truncated) ? "。可以按內容下方的「繼續生成」接著寫，或到設定把上限調高。" : "，內容可能不完整。可以到設定把上限調高再重試。"}
            </span>
            <button className="btn small" onClick={() => { setTab("settings"); setTruncated(null); }}>前往設定</button>
            <button className="icon-btn" aria-label="關閉" onClick={() => setTruncated(null)}><Icon name="x" size={15} /></button>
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
      {onboarding && <Onboarding onClose={() => setOnboarding(false)} />}
      {splash && <Splash voice={splashVoice} onDone={() => setSplash(false)} />}
    </div>
  );
}
