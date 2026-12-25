import { Confetti } from "./Confetti";
import { ReactNode, useEffect, useRef, useState } from "react";
import { playClip, preloadClip } from "../lib/tts";
import { api, InstallInfo, isCli, providerName } from "../lib/api";
import { isLinux, osDisplayName, systemJaTtsName, systemTtsName, useOs } from "../lib/platform";
import { saveSettings, useSettings } from "../lib/settings";
import { dismissInstalled, ensureEngine, progressText, refreshEngine, useEngine } from "../lib/engine";
import { ChainList, ProviderSection, Row, TavilyRow, ThemeRow, Toggle, useProviderReady, ZakoJaRow } from "./Settings";
import { spaceShort, VoicevoxSpace } from "./VoicevoxDialog";
import { Icon } from "./Icons";
import { Zako } from "./Zako";

/**
 * 首次啟動導覽（使用者 2026-12-12 要求）：歡迎 → 朗讀 → 外觀 → AI 供應商 → 使用順序 → 網路搜尋 → 完成。
 * 朗讀放第二步（使用者 2026-12-13 要求）：VOICEVOX 在背景下載，邊做後面的設定，完成時通知；
 * 到完成頁時引擎已就緒，就用 VOICEVOX 說「準備しました、よろしくお願いします！」。
 * 每一步都能略過；略過「會影響功能」的步驟時先提示哪些功能會受影響，再按一次才略過。
 * 按「開始使用」後記下 onboarded，不再自動出現；設定頁可重新開啟。
 */
type StepId = "welcome" | "theme" | "ai" | "chain" | "search" | "voice" | "done";
const STEPS: { id: StepId; label: string }[] = [
  { id: "welcome", label: "歡迎" },
  { id: "voice", label: "朗讀" },
  { id: "theme", label: "外觀" },
  { id: "ai", label: "AI 供應商" },
  { id: "chain", label: "使用順序" },
  { id: "search", label: "網路搜尋" },
  { id: "done", label: "完成" },
];

// 略過時的提示：沒設定會影響哪些功能
const BASE_WARN: Partial<Record<StepId, string>> = {
  ai: "還沒有可用的 AI（沒有 API key，也沒找到本機 CLI）。查辭典、依紀錄推薦和問ZAKO先生都需要 AI，略過的話這些功能無法使用。",
  chain: "使用順序裡還沒有可用的模型。查辭典、依紀錄推薦和問ZAKO先生會顯示「尚未選擇模型」而無法使用。",
  search: "關掉網路搜尋後，AI 不會先上網查證。作品名稱、網路流行用法這類較新的內容可能過時或不正確，作品的中文名稱也會標成「未經查證」。",
};

export function Onboarding({ onClose }: { onClose: () => void }) {
  const os = useOs();
  const linux = isLinux(os);
  const WARN: Partial<Record<StepId, string>> = {
    ...BASE_WARN,
    voice: linux
      ? `不安裝 VOICEVOX 時，朗讀會改用${systemTtsName(os)}，但多數 Linux 環境沒有內建日文語音，可能無法朗讀；建議安裝 VOICEVOX。`
      : "不安裝 VOICEVOX 時，朗讀會改用 Windows 內建的日文語音，發音與重音比較不自然；沒有內建日文語音的電腦可能無法朗讀。",
  };
  const s = useSettings();
  const pr = useProviderReady();
  const engine = useEngine();
  const [step, setStep] = useState(0);
  const [warned, setWarned] = useState<StepId | null>(null);
  const [vvInfo, setVvInfo] = useState<InstallInfo | null>(null);
  const [hasTavily, setHasTavily] = useState(false);
  const id = STEPS[step].id;
  const modal = useRef<HTMLDivElement>(null);

  useEffect(() => {
    refreshEngine();
    api.voicevoxInstallInfo().then(setVvInfo).catch(() => setVvInfo(null));
  }, []);
  useEffect(() => {
    setWarned(null);
    modal.current?.scrollTo(0, 0); // 小視窗捲到下面後換步驟，從頭開始看
    if (id === "search" || id === "done") api.searchKeyStatus().then(setHasTavily).catch(() => {});
    if (id === "ai" || id === "chain" || id === "done") {
      pr.refreshKeys();
      pr.refreshCli();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const st = engine.status?.state;
  // 完成頁：ZAKO先生打招呼一次（內建音檔，沒裝 VOICEVOX 也會播，使用者 2026-12-13 要求）
  const greeted = useRef(false);
  useEffect(() => {
    preloadClip("greeting");
  }, []);
  useEffect(() => {
    if (id !== "done" || greeted.current) return;
    greeted.current = true;
    playClip("greeting");
  }, [id]);
  const anyReady = Object.values(pr.ready).some(Boolean);
  const usable = s.chain.find((m) => m.model.trim() && pr.ready[m.provider]);
  const chainReady = !!usable;
  const voiceOk = st === "running" || st === "installed" || engine.busy;
  const ok: Record<StepId, boolean> = {
    welcome: true,
    theme: true,
    ai: anyReady,
    chain: chainReady,
    search: s.webSearch,
    voice: voiceOk,
    done: true,
  };

  const finish = async () => {
    // 朗讀沒裝也沒同意：記成「不要」，之後開 App 不再另外詢問
    try {
      await saveSettings({ onboarded: true, ...(!voiceOk && s.voicevoxConsent === "unasked" ? { voicevoxConsent: "declined" as const } : {}) });
    } finally {
      dismissInstalled(); // 導覽裡已經通知過
      onClose();
    }
  };
  const next = () => {
    if (!ok[id] && WARN[id] && warned !== id) {
      setWarned(id);
      return;
    }
    setStep((n) => Math.min(n + 1, STEPS.length - 1));
  };
  const installVoice = async () => {
    await saveSettings({ voicevoxConsent: "accepted" });
    ensureEngine(true);
  };

  let body: ReactNode = null;
  if (id === "welcome") {
    body = (
      <div className="ob-welcome">
        <Zako size={96} />
        <h2>歡迎使用 ZAKO辞典</h2>
        <p>
          接下來花一兩分鐘完成幾項設定：外觀、要用的 AI、網路搜尋和朗讀。
          每一步都可以略過，之後隨時能在「設定」修改，也能從設定頁重新打開這個導覽。
        </p>
      </div>
    );
  } else if (id === "theme") {
    body = (
      <>
        <StepHead
          title="選擇外觀"
          desc={
            linux
              ? `預設跟著${osDisplayName(os)}的深淺色設定，也可以固定成亮色或暗色。只換顏色，不改版面。`
              : "預設跟著 Windows 的深淺色設定，也可以固定成亮色或暗色。只換顏色，不改版面。"
          }
        />
        <ThemeRow />
      </>
    );
  } else if (id === "ai") {
    body = (
      <>
        <StepHead
          title="設定要用的 AI"
          desc="ZAKO辞典的詞條內容與問ZAKO先生都由 AI 產生。可以填入 Claude、OpenAI、Gemini 或 DeepSeek 的 API key，或直接使用電腦上已登入的 AI CLI（免 key）。選好模型後按「新增模型」。"
        />
        <ProviderSection pr={pr} />
      </>
    );
  } else if (id === "chain") {
    body = (
      <>
        <StepHead
          title="確認使用順序"
          desc="第一個是主要模型。它在開始回答前失敗（沒 key、額度用完、服務異常）時，會自動改用下一個，API 與本機 CLI 可以混著排。"
        />
        <ChainList keys={pr.ready} empty="還沒有模型。按「上一步」選好模型後按「新增模型」。" />
      </>
    );
  } else if (id === "search") {
    body = (
      <>
        <StepHead
          title="網路搜尋"
          desc="遇到作品名稱、流行用法或沒把握的資訊時，讓 AI 先上網查證再回答。建議開著。"
        />
        <Row label="查證" info="優先用供應商內建的搜尋（各家另收搜尋費用）。內建搜尋不能用時，改用 DuckDuckGo、Tavily、維基百科。">
          <Toggle checked={s.webSearch} onChange={(v) => saveSettings({ webSearch: v })} label="AI 沒把握時先上網查證" />
        </Row>
        {s.webSearch && <TavilyRow onStatus={setHasTavily} />}
        {s.webSearch && !hasTavily && (
          <p className="ob-note">
            Tavily key 是選填。沒填時，內建搜尋不能用（例如 Gemini 免費方案）就只用 DuckDuckGo 和維基百科，冷門的作品或用語可能查不到。
          </p>
        )}
      </>
    );
  } else if (id === "voice") {
    const busy = engine.busy;
    body = (
      <>
        <StepHead
          title="朗讀"
          desc={
            linux
              ? "用 VOICEVOX（ずんだもん）朗讀日文（多數 Linux 環境無內建日文語音，建議安裝）。引擎在背景下載，可以一邊繼續後面的設定，裝好會通知你；之後開 App 會自動啟動、關 App 一起關。"
              : "用 VOICEVOX（ずんだもん）朗讀日文，發音比 Windows 內建語音自然。引擎在背景下載，可以一邊繼續後面的設定，裝好會通知你；之後開 App 會自動啟動、關 App 一起關。"
          }
        />
        {st === "running" || st === "installed" ? (
          <p className="ob-ok"><Icon name="check" size={16} /> 已找到 VOICEVOX，不用另外安裝。</p>
        ) : busy ? (
          <p className="ob-ok">
            <Icon name="check" size={16} /> 正在背景安裝：{progressText(engine)}。可以直接按「下一步」繼續設定，裝好會通知你；
            {linux
              ? `完成前會暫時改用${systemTtsName(os)}（多數 Linux 無內建日文語音）。`
              : "完成前會用 Windows 內建語音。"}
          </p>
        ) : st === "unsupported" ? (
          <p className="ob-note">
            {linux
              ? `這台電腦不支援 VOICEVOX，朗讀會使用${systemJaTtsName(os)}。`
              : "這台電腦不支援 VOICEVOX，朗讀會使用 Windows 內建語音。"}
          </p>
        ) : (
          <>
            <VoicevoxSpace info={vvInfo} />
            {engine.error && <p className="error-text">安裝沒有完成：{engine.error}</p>}
            <button className="btn primary" disabled={!vvInfo || spaceShort(vvInfo)} onClick={installVoice}>
              {engine.error ? "重新安裝 VOICEVOX" : "安裝 VOICEVOX"}
            </button>
          </>
        )}
        <div className="ob-sub">
          <h3>ZAKO先生的日文版</h3>
          <p>要不要讓ZAKO先生每則回覆都附上日文版，並能用日文朗讀講解？每則回覆會多呼叫一次 AI，預設關閉。</p>
          <ZakoJaRow />
        </div>
      </>
    );
  } else {
    const items: { label: string; ok: boolean; text: string }[] = [
      {
        label: "AI",
        ok: chainReady,
        text: usable
          ? `${usable === s.chain[0] ? "主要模型" : "可用的模型"}：${usable.model}（${providerName(usable.provider)}${isCli(usable.provider) ? "，本機 CLI" : ""}）`
          : WARN.chain!,
      },
      { label: "網路搜尋", ok: s.webSearch, text: s.webSearch ? (hasTavily ? "開啟，備用搜尋含 Tavily。" : "開啟。") : WARN.search! },
      {
        label: "朗讀",
        ok: voiceOk,
        text: !voiceOk ? WARN.voice! : st === "running" ? "使用 VOICEVOX。" : engine.busy ? `VOICEVOX 背景安裝中（${progressText(engine)}），裝好會通知你。` : "使用 VOICEVOX。",
      },
      { label: "日文版", ok: true, text: s.zakoJa ? "ZAKO先生的回覆附日文版與朗讀。" : "不產生（回覆下方不顯示朗讀、日本語按鈕）。" },
      { label: "外觀", ok: true, text: { system: "跟隨系統", light: "亮色", dark: "暗色" }[s.theme] },
    ];
    body = (
      <>
        <StepHead title={items.every((i) => i.ok) ? "設定完成" : "差不多好了"} desc="之後都可以在「設定」修改。" />
        <ul className="ob-summary">
          {items.map((i) => (
            <li key={i.label} className={i.ok ? "ok" : "warn"}>
              <span className="ob-sum-icon"><Icon name={i.ok ? "check" : "alert"} size={16} /></span>
              <b>{i.label}</b>
              <span>{i.text}</span>
            </li>
          ))}
        </ul>
        <button className="btn small ob-greet" onClick={() => playClip("greeting")}>
          <Icon name="volume" size={15} /> 再聽一次ZAKO先生的問候
        </button>
      </>
    );
  }

  const last = id === "done";
  const skipping = !ok[id] && !!WARN[id];
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="首次使用導覽">
      {id === "done" && <Confetti />}
      <div className="modal onboard" ref={modal}>
        <ol className="ob-steps" aria-label="步驟">
          {STEPS.map((x, i) => (
            <li key={x.id} className={i === step ? "on" : i < step ? "past" : undefined} aria-current={i === step ? "step" : undefined}>
              <span className="ob-dot">{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
              <span className="ob-label">{x.label}</span>
            </li>
          ))}
        </ol>
        <div className="ob-body">{body}</div>
        <div className="ob-bottom">
        {warned === id && skipping && (
          <div className="ob-warn" role="alert">
            <Icon name="alert" size={16} />
            <span>{WARN[id]}之後可以到「設定」補上。</span>
          </div>
        )}
        <div className="ob-foot">
          {id !== "voice" && engine.busy && (
            <span className="ob-bg" role="status"><span className="spin-dot" /> VOICEVOX 背景安裝中：{progressText(engine)}</span>
          )}
          {id !== "voice" && !engine.busy && engine.justInstalled && (
            <span className="ob-bg done" role="status"><Icon name="check" size={15} /> VOICEVOX 安裝完成</span>
          )}
          <span className="spacer" />
          {step > 0 && <button className="btn" onClick={() => setStep((n) => n - 1)}>上一步</button>}
          {last ? (
            <button className="btn primary" onClick={finish}>開始使用</button>
          ) : (
            <button className={`btn${skipping && warned === id ? " danger" : " primary"}`} onClick={next}>
              {step === 0 ? "開始設定" : skipping ? (warned === id ? "仍要略過" : "略過") : "下一步"}
            </button>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}


function StepHead({ title, desc }: { title: string; desc: string }) {
  return (
    <header className="ob-head">
      <h2>{title}</h2>
      <p>{desc}</p>
    </header>
  );
}
