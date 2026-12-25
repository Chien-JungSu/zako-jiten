import { ComboInput, Dropdown } from "./Dropdown";
import { ReactNode, useEffect, useRef, useState } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { diagnostics, issueUrl } from "../lib/feedback";
import { useDevBuild } from "../lib/channel";
import { api, CliStatus, ClearOptions, DataSizes, isCli, notifyDataChanged, Provider, providerName, PROVIDERS, resetUsageStats, usageStats } from "../lib/api";
import { isLinux, keyringName, osDisplayName, systemJaTtsName, systemTtsName, useOs } from "../lib/platform";
import { DEFAULT_TOKEN_LIMITS, examPrefer, FAST_MODEL, getSettings, lyricsPrefer, saveSettings, TOKEN_FEATURES, TOKEN_MAX, TOKEN_MIN, useSettings } from "../lib/settings";
import {
  buildExportPackage,
  categorySupported,
  detailsApplicable,
  EXPORT_CATEGORIES,
  EXPORT_FORMATS,
  ExportCategory,
  ExportPrefs,
  loadExportPrefs,
  loadSavedExportPrefs,
  saveExportPrefs,
} from "../lib/export";
import { voicevoxAvailable, speak } from "../lib/tts";
import { clearEngineError, ensureEngine, progressText, refreshEngine, useEngine } from "../lib/engine";
import { Icon, IconName } from "./Icons";
import { Info } from "./Info";
import { VoicevoxDialog } from "./VoicevoxDialog";
import { THEME_OPTIONS } from "../lib/theme";
import { clearLyricsMiss } from "../lib/lyrics";
import { getVersion } from "@tauri-apps/api/app";
import { checkUpdate, fmtMB, installUpdate, updatePercent, useUpdate } from "../lib/updater";

// ---------- 版面元件：分組卡片、左標籤右內容的設定列、開關 ----------

export function Card({ icon, title, info, children }: { icon: IconName; title: string; info?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-card">
      <header className="set-head">
        <span className="set-icon"><Icon name={icon} size={18} /></span>
        <h2>{title}</h2>
        {info && <Info>{info}</Info>}
      </header>
      <div className="set-body">{children}</div>
    </section>
  );
}

export function Row({ label, info, hint, children }: { label: string; info?: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label">
        {label}
        {info && <Info>{info}</Info>}
      </div>
      <div className="set-ctrl">
        <div className="set-line">{children}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className={`toggle${disabled ? " disabled" : ""}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track"><span className="toggle-knob" /></span>
      <span>{label}</span>
    </label>
  );
}

export function Link({ href, children }: { href: string; children: ReactNode }) {
  return <button className="link-btn" onClick={() => openUrl(href)}>{children}</button>;
}

/** 數字欄位：打字途中（清空、只打了一半）不存，範圍內的值才存；離開欄位時夾回範圍，空白則還原。 */
function NumberInput({ value, min, max, step, className, ariaLabel, onChange }: {
  value: number;
  min: number;
  max: number;
  step?: number;
  className: string;
  ariaLabel: string;
  onChange: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = (n: number) => n !== value && onChange(n);
  return (
    <input
      className={className}
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft ?? value}
      aria-label={ariaLabel}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value && Number.isInteger(n) && n >= min && n <= max) save(n);
      }}
      onBlur={() => {
        const n = Math.round(Number(draft));
        if (draft && Number.isFinite(n)) save(Math.min(max, Math.max(min, n)));
        setDraft(null);
      }}
    />
  );
}

/** API key 欄位：狀態標籤＋輸入＋儲存／移除。key 存在 Windows 認證管理員或 Linux 系統鑰匙圈（Secret Service）。 */
function KeyInput({ has, placeholder, onSave, onDelete, onError }: {
  has: boolean;
  placeholder: string;
  onSave: (k: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onError?: (msg: string | null) => void;
}) {
  const [val, setVal] = useState("");
  return (
    <>
      <span className={`badge${has ? " ok" : ""}`}>{has ? "已設定" : "未設定"}</span>
      <input
        type="password"
        placeholder={has ? "輸入新的 key 可取代" : placeholder}
        value={val}
        onChange={(e) => {
          setVal(e.target.value);
          onError?.(null);
        }}
      />
      <button
        className="btn"
        disabled={!val.trim()}
        onClick={async () => {
          onError?.(null);
          try {
            await onSave(val.trim());
            setVal("");
          } catch (e: any) {
            onError?.(String(e?.message ?? e));
          }
        }}
      >
        儲存
      </button>
      {has && (
        <button
          className="btn ghost"
          onClick={async () => {
            onError?.(null);
            try {
              await onDelete();
            } catch (e: any) {
              onError?.(String(e?.message ?? e));
            }
          }}
        >
          移除
        </button>
      )}
    </>
  );
}

// ---------- AI 供應商 ----------

export function ProviderPanel({ id, keyUrl, hasKey, onKeyChanged, cli, detecting = false }: {
  id: Provider;
  keyUrl: string;
  hasKey: boolean;
  onKeyChanged: () => void;
  /** 本機 CLI 的偵測結果（API 供應商為 undefined） */
  cli?: CliStatus;
  /** 正在偵測本機 CLI */
  detecting?: boolean;
}) {
  const os = useOs();
  const linux = isLinux(os);
  const meta = PROVIDERS.find((p) => p.id === id);
  const installCmd = linux ? meta?.installLinux : meta?.install;
  const s = useSettings();
  const [models, setModels] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const picked = s.models[id] ?? "";
  const [confirmInstall, setConfirmInstall] = useState(false);
  const [installMsg, setInstallMsg] = useState<string | null>(null);
  // 只採用最後一次讀取的結果（換 key、移除 key 時，較早的回應作廢）
  const seq = useRef(0);

  const loadModels = async () => {
    const my = ++seq.current;
    setMsg("讀取模型清單中…");
    try {
      const list = await api.listModels(id);
      if (my !== seq.current) return;
      setModels(list);
      setMsg(list.length ? null : "沒有取得任何模型");
      const cur = getSettings();
      // 讀設定裡最新的值：等清單時使用者可能已經自己輸入了模型
      const model = cur.models[id] || list[0];
      if (model) {
        // 第一次設定時，自動把挑好的模型當主要模型
        await saveSettings({
          models: { ...cur.models, [id]: model },
          ...(cur.chain.length ? {} : { chain: [{ provider: id, model }] }),
        });
      }
    } catch (e) {
      if (my === seq.current) setMsg(String(e));
    }
  };

  useEffect(() => {
    seq.current++;
    setModels([]);
    setMsg(null);
    if (hasKey) loadModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hasKey]);

  const inChain = s.chain.some((m) => m.provider === id && m.model === picked.trim());
  const add = () => {
    const model = picked.trim();
    if (!model || inChain) return;
    saveSettings({ chain: [...s.chain, { provider: id, model }] });
  };

  return (
    <>
      {meta?.cli ? (
        <Row
          label="狀態"
          info={`在背景執行電腦上已登入的 ${meta.name}，用它自己的登入與額度，不需要 API key。第一次使用前請先在終端機執行一次「${meta.exe}」完成登入。${meta.note ? meta.note : ""}`}
          hint={cli?.path ? cli.path : undefined}
        >
          {!cli && detecting ? (
            <span className="cli-missing">偵測中…</span>
          ) : cli?.path ? (
            <span className="cli-ok">已找到{cli.version ? `（${cli.version}）` : ""}</span>
          ) : (
            <>
              <span className="cli-missing">找不到 {meta.exe}</span>
              <Link href={keyUrl}>安裝說明</Link>
              {installCmd && !confirmInstall && (
                <button className="btn ghost install-btn" onClick={() => { setConfirmInstall(true); setInstallMsg(null); }}>
                  <Icon name="download" size={15} /> 快速安裝
                </button>
              )}
            </>
          )}
          <button className="btn ghost" disabled={detecting} onClick={onKeyChanged}>{cli && detecting ? "偵測中…" : "重新偵測"}</button>
        </Row>
      ) : null}
      {meta?.cli && confirmInstall && installCmd && !cli?.path && (
        <div className="install-confirm" role="alertdialog" aria-label={`安裝 ${meta.name}`}>
          <div className="ic-title">要安裝 {meta.name} 嗎？</div>
          <p>{linux ? "請在終端機執行官方安裝指令：" : "會開啟 PowerShell 視窗執行官方安裝指令："}</p>
          <code className="ic-cmd">{installCmd}</code>
          <p className="muted small">
            {meta.installNote ?? ""}
            {linux
              ? `安裝完成後，在同一個終端機輸入「${meta.exe}」登入，再回來按「重新偵測」。`
              : `安裝完成後，在同一個視窗輸入「${meta.exe}」登入，再回來按「重新偵測」。`}
          </p>
          <div className="ic-btns">
            <button className="btn" onClick={() => setConfirmInstall(false)}>取消</button>
            <button
              className="btn primary"
              onClick={async () => {
                if (linux) {
                  try {
                    await navigator.clipboard.writeText(installCmd);
                    setConfirmInstall(false);
                    setInstallMsg("已複製安裝指令。請貼到終端機執行，完成並登入後再按「重新偵測」。");
                  } catch {
                    setInstallMsg("無法複製，請手動選取上方指令執行。");
                  }
                  return;
                }
                setConfirmInstall(false);
                try {
                  await api.cliInstall(id);
                  setInstallMsg("已開啟 PowerShell 安裝視窗。完成並登入後請按「重新偵測」。");
                } catch (e) {
                  setInstallMsg(String(e));
                }
              }}
            >
              {linux ? "複製安裝指令" : "開啟 PowerShell 安裝"}
            </button>
          </div>
        </div>
      )}
      {meta?.cli && installMsg && !cli?.path && <p className="set-hint install-msg">{installMsg}</p>}
      {!meta?.cli && (
      <Row
        label="API key"
        info={linux ? `存在${keyringName(os)}，不會寫進設定檔。` : "存在 Windows 認證管理員，不會寫進設定檔。"}
        hint={keyErr ? <span className="error-text">{keyErr}</span> : undefined}
      >
        <KeyInput
          has={hasKey}
          placeholder="貼上 API key"
          onError={setKeyErr}
          onSave={async (k) => {
            await api.setKey(id, k);
            onKeyChanged();
            if (hasKey) loadModels(); // 換成新的 key：用新 key 重讀清單，清掉舊 key 的錯誤訊息
          }}
          onDelete={async () => {
            await api.deleteKey(id);
            onKeyChanged();
          }}
        />
        {!hasKey && <Link href={keyUrl}>取得 key</Link>}
      </Row>
      )}
      <Row
        label="模型"
        info={
          meta?.cli
            ? "「default」使用 CLI 自己的預設模型；也可以輸入別名或完整模型名稱。"
            : "清單向供應商即時查詢，只列出文字輸出的模型；找不到時也可以直接輸入名稱。"
        }
        hint={msg}
      >
        <ComboInput
          value={picked}
          options={models}
          placeholder="選擇或輸入模型名稱"
          onChange={(v) => saveSettings({ models: { ...s.models, [id]: v } })}
          onEnter={add}
        />
        <button className="btn primary" disabled={!picked.trim() || inChain} onClick={add} title="加到下方的使用順序">
          <Icon name="plus" size={15} /> {inChain ? "已新增" : "新增模型"}
        </button>
        <button className="icon-btn" disabled={!hasKey} onClick={loadModels} title="重新讀取模型清單">
          <Icon name="refresh" size={16} />
        </button>
      </Row>
    </>
  );
}

/** 使用順序：第一個是主要模型，失敗時依序改用下一個（可跨供應商）。 */
export function ChainList({ keys, empty = "還沒有模型。在上面選好模型後按「新增模型」。" }: { keys: Record<string, boolean>; empty?: string }) {
  const s = useSettings();
  const move = (i: number, d: number) => {
    const c = [...s.chain];
    [c[i], c[i + d]] = [c[i + d], c[i]];
    saveSettings({ chain: c });
  };
  return (
    <Row label="使用順序" info="由上到下使用。上面的模型失敗（沒 key、額度用完、服務異常、寫到一半中斷、格式不對）就自動改用下一個，可以跨供應商；剛失敗的模型兩分鐘內會先排到後面。">
      {s.chain.length === 0 ? (
        <span className="set-text muted">{empty}</span>
      ) : (
        <ol className="chain-list">
          {s.chain.map((m, i) => (
            <li key={`${m.provider}|${m.model}`}>
              <span className="chain-no">{i + 1}</span>
              <span className="chain-name">
                <b>{m.model}</b>
                <span className="muted">{providerName(m.provider)}{/* 還在偵測時（undefined）先不下結論 */ keys[m.provider] !== false ? "" : isCli(m.provider) ? "・找不到 CLI" : "・未設定 key"}</span>
              </span>
              {i === 0 && <span className="badge ok">主要</span>}
              <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} title="往上移"><Icon name="up" size={16} /></button>
              <button className="icon-btn" disabled={i === s.chain.length - 1} onClick={() => move(i, 1)} title="往下移"><Icon name="down" size={16} /></button>
              <button
                className="icon-btn"
                onClick={() => saveSettings({ chain: s.chain.filter((_, j) => j !== i) })}
                title="移除"
              >
                <Icon name="x" size={16} />
              </button>
            </li>
          ))}
        </ol>
      )}
    </Row>
  );
}

// ---------- 網路搜尋 ----------

export function TavilyRow({ onStatus }: { onStatus?: (has: boolean) => void }) {
  const [has, setHas] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const refresh = () =>
    api
      .searchKeyStatus()
      .catch(() => false)
      .then((v) => {
        setHas(v);
        onStatus?.(v);
      });
  useEffect(() => {
    refresh();
  }, []);
  return (
    <Row
      label="Tavily key"
      info="選填。DuckDuckGo 查不到或被擋時改用 Tavily，再不行才用維基百科。Tavily 免費註冊，每月 1,000 次、不需信用卡。"
      hint={err ? <span className="error-text">{err}</span> : undefined}
    >
      <KeyInput
        has={has}
        placeholder="貼上 Tavily API key"
        onError={setErr}
        onSave={async (k) => {
          await api.setSearchKey(k);
          refresh();
        }}
        onDelete={async () => {
          await api.deleteSearchKey();
          refresh();
        }}
      />
      {!has && <Link href="https://app.tavily.com/">取得 key</Link>}
    </Row>
  );
}

// ---------- 朗讀 ----------

function EngineRow() {
  const os = useOs();
  const linux = isLinux(os);
  const v = useEngine();
  const [owned, setOwned] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => {
    refreshEngine();
    api.voicevoxInstallInfo().then((i) => setOwned(i.owned)).catch(() => {});
  };
  useEffect(() => {
    // 開始安裝或啟動：收起「已解除安裝」訊息與確認列
    if (v.busy) {
      setMsg(null);
      setConfirm(false);
    }
    refresh();
  }, [v.busy]);
  const st = v.status;
  const text = v.busy
    ? progressText(v)
    : !st
      ? "檢查中…"
      : st.state === "running"
        ? `執行中（${st.version}${st.managed ? "" : "，使用電腦上的 VOICEVOX"}）`
        : st.state === "installed"
          ? "已安裝，尚未啟動"
          : st.state === "unsupported"
            ? "此平台不支援"
            : "尚未安裝";
  const running = st?.state === "running";
  return (
    <>
      <Row
        label="VOICEVOX"
        info={
          linux
            ? `用 VOICEVOX（ずんだもん）朗讀；沒安裝或還沒就緒時改用${systemJaTtsName(os)}，建議安裝 VOICEVOX。`
            : "用 VOICEVOX（ずんだもん）朗讀；沒安裝或還沒就緒時用 Windows 內建日文語音。Windows ARM 電腦沒有官方原生版，會以 x64 模擬執行，速度較慢。"
        }
        hint={(v.error && !v.busy && <span className="error-text">{v.error}</span>) || msg}
      >
        <span className={`badge${running ? " ok" : ""}`}>{running ? "就緒" : v.busy ? "處理中" : "未就緒"}</span>
        <span className="set-text">{text}</span>
        {!v.busy && st?.state === "not_installed" && (
          <button className="btn primary" onClick={() => setDialog(true)}>安裝</button>
        )}
        {!v.busy && st?.state === "installed" && (
          <button className="btn" onClick={() => ensureEngine(false)}>啟動</button>
        )}
        {!v.busy && owned && !confirm && (
          <button className="btn ghost" onClick={() => { setMsg(null); setConfirm(true); }}>解除安裝</button>
        )}
      </Row>
      {confirm && (
        <div className="confirm-bar">
          <span>
            {linux
              ? `確定解除安裝 VOICEVOX？會關閉引擎並刪除下載的引擎檔案，之後朗讀改用${systemTtsName(os)}（多數 Linux 無內建日文語音）。`
              : "確定解除安裝 VOICEVOX？會關閉引擎並刪除下載的引擎檔案，之後朗讀改用 Windows 內建語音。"}
          </span>
          <div className="data-btns">
            <button
              className="btn danger"
              onClick={async () => {
                setConfirm(false);
                setMsg("解除安裝中…");
                try {
                  await api.voicevoxUninstall();
                  clearEngineError();
                  await saveSettings({ voicevoxConsent: "declined" });
                  setMsg("已解除安裝。");
                } catch (e: any) {
                  setMsg(String(e?.message ?? e));
                }
                refresh();
              }}
            >
              確定解除安裝
            </button>
            <button className="btn" onClick={() => setConfirm(false)}>取消</button>
          </div>
        </div>
      )}
      {dialog && <VoicevoxDialog firstRun={false} onClose={() => setDialog(false)} />}
    </>
  );
}

// ---------- 資料 ----------

/** 回報問題與建議：開 GitHub issue（預填診斷資訊）、複製診斷資訊、除錯記錄。 */
/** 更新內容（CHANGELOG 的 Markdown）轉成好讀的純文字：小標題去掉 #，條列改成「・」。 */
function plainNotes(md: string): string {
  return md
    .replace(/^#{1,6}\s*(.+)$/gm, "【$1】")
    .replace(/^>\s?/gm, "")
    .replace(/^(\s*)[-*]\s+/gm, "$1・")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

/** 更新：目前版本、檢查更新、下載並安裝、自動檢查開關（開發版只顯示說明）。 */
function UpdateRows() {
  const devBuild = useDevBuild();
  const s = useSettings();
  const u = useUpdate();
  const [ver, setVer] = useState("");
  useEffect(() => { getVersion().then(setVer).catch(() => {}); }, []);
  const pct = updatePercent(u);
  const busy = u.phase === "checking" || u.phase === "downloading" || u.phase === "installing";
  const when = u.checkedAt ? new Date(u.checkedAt).toLocaleString("zh-TW", { hour12: false }) : null;
  if (devBuild) {
    return (
      <Row label="目前版本" hint="開發版不檢查更新，請用 CI 建置的新版安裝檔覆蓋安裝。">
        <span className="ver-tag">v{ver}（開發版）</span>
      </Row>
    );
  }
  let hint: ReactNode = when ? `上次檢查：${when}` : null;
  if (u.phase === "checking") hint = "正在檢查…";
  else if (u.phase === "latest") hint = `已是最新版本（${when}）`;
  else if (u.phase === "ready" && u.info?.version) hint = `有新版本 v${u.info.version}（${when}）`;
  else if (u.info && !u.info.enabled && u.info.reason) hint = u.info.reason;
  else if (u.phase === "downloading") hint = pct === null ? "正在下載更新…" : `正在下載更新 ${pct}%（${fmtMB(u.done)} / ${fmtMB(u.total)}）`;
  else if (u.phase === "installing") hint = "下載完成，正在安裝。App 會自動關閉，裝好後重新開啟。";
  return (
    <>
      <Row label="目前版本" info="從 GitHub 公開 repo 的正式發佈檢查新版本，只會下載更新資訊與安裝檔，不會上傳任何資料。更新檔有簽章，驗證不過不會安裝。" hint={hint}>
        <span className="ver-tag">v{ver || u.info?.current}</span>
        <button className="btn" disabled={busy} onClick={() => checkUpdate(true)}>
          <Icon name="refresh" size={15} /> 檢查更新
        </button>
      </Row>
      {u.phase === "downloading" && pct !== null && <div className="update-bar"><i style={{ width: `${pct}%` }} /></div>}
      {u.info?.available && (u.phase === "ready" || u.phase === "downloading" || u.phase === "installing" || u.phase === "error") && (
        <Row label="新版本" info="安裝時 App 會關閉，以安靜模式更新，設定、生字本、對話紀錄與 API key 都會保留，裝好後自動重新開啟。">
          <div className="update-new">
            <b>v{u.info.version}</b>
            {u.info.notes && <pre className="diag-box update-notes">{plainNotes(u.info.notes)}</pre>}
            <div className="set-line">
              <button className="btn primary" disabled={busy} onClick={installUpdate}>
                <Icon name="download" size={15} /> {u.phase === "error" ? "重新下載並安裝" : "下載並安裝"}
              </button>
            </div>
          </div>
        </Row>
      )}
      {u.phase === "error" && u.error && <div className="error-box">{u.error}</div>}
      <Row label="自動檢查" info="開 App 時檢查有沒有新版本（一天最多一次），有新版時會跳出提示，不會自動安裝。">
        <Toggle checked={s.autoUpdate} onChange={(v) => saveSettings({ autoUpdate: v })} label="開啟時自動檢查更新" />
      </Row>
    </>
  );
}

function FeedbackRows() {
  const devBuild = useDevBuild();
  const s = useSettings();
  const [diag, setDiag] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    diagnostics().then(setDiag);
  }, [s.chain, s.webSearch, s.voicevoxConsent, s.voicevoxStyle]);
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMsg(`已複製${what}`);
    } catch {
      setMsg("無法複製，請手動選取");
    }
  };
  return (
    <>
      <Row label="回報" info="問題會附上下方的診斷資訊；建議不附。">
        <div className="set-line">
          <button className="btn" onClick={() => openUrl(issueUrl("bug", diag, devBuild))}>
            <Icon name="info" size={15} /> 回報問題
          </button>
          <button className="btn" onClick={() => openUrl(issueUrl("idea", diag, devBuild))}>
            <Icon name="sparkles" size={15} /> 提供建議
          </button>
        </div>
      </Row>
      <Row label="診斷資訊" info="App 版本、系統與架構、使用中的供應商類型與功能開關。不含 API key、對話內容或查詢紀錄。">
        <pre className="diag-box">{diag || "讀取中…"}</pre>
        <div className="set-line">
          <button className="btn ghost" disabled={!diag} onClick={() => copy(diag, "診斷資訊")}>
            <Icon name="copy" size={15} /> 複製診斷資訊
          </button>
        </div>
      </Row>
      <Row label="除錯記錄" info="記錄每次網路搜尋用的關鍵字與結果筆數（debug.log），不含 API key 與對話內容。複製時會再遮罩 key、email 與使用者資料夾名稱；貼到回報前請再確認一次。">
        <div className="set-line">
          <button className="btn ghost" onClick={() => api.debugLogTail(200).then((t) => (t.trim() ? copy(t, "最近 200 行除錯記錄（已遮罩）") : setMsg("目前沒有除錯記錄"))).catch((e) => setMsg(String(e)))}>
            <Icon name="copy" size={15} /> 複製除錯記錄
          </button>
          <button className="btn ghost" onClick={() => api.openDebugLog().then((d) => setMsg(`記錄資料夾：${d}`)).catch((e) => setMsg(String(e)))}>
            <Icon name="book" size={15} /> 開啟記錄資料夾
          </button>
        </div>
      </Row>
      {msg && <p className="muted small set-msg">{msg}</p>}
    </>
  );
}

const CLEAR_ITEMS: { key: keyof ClearOptions; label: string; unit: string; group: "快取" | "資料" }[] = [
  { key: "details", label: "AI 生成的詳細內容", unit: "筆", group: "快取" },
  { key: "reco", label: "推薦單字", unit: "組", group: "快取" },
  { key: "audio", label: "朗讀音檔", unit: "個檔案", group: "快取" },
  { key: "history", label: "查詢紀錄（生字本、歌詞以外）", unit: "筆", group: "資料" },
  { key: "favorites", label: "生字本", unit: "個詞", group: "資料" },
  { key: "grammar", label: "文法收藏", unit: "個句型", group: "資料" },
  { key: "lyrics", label: "歌詞（含翻譯與收藏）", unit: "首", group: "資料" },
  { key: "chats", label: "所有對話紀錄", unit: "段", group: "資料" },
  { key: "exams", label: "模擬考紀錄與錯題本", unit: "筆", group: "資料" },
];

/** 位元組 → 「12.4 MB」。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

type ExportStatus = { kind: "ok"; text: string; path: string } | { kind: "err"; text: string } | null;

function ExportData({ sizes }: { sizes: DataSizes | null }) {
  const [prefs, setPrefs] = useState<ExportPrefs>(() => loadExportPrefs(null));
  const [initialized, setInitialized] = useState(() => loadSavedExportPrefs() !== null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ExportStatus>(null);

  useEffect(() => {
    if (!initialized && sizes) {
      setPrefs(loadExportPrefs(sizes));
      setInitialized(true);
    }
  }, [initialized, sizes]);

  const updatePrefs = (next: ExportPrefs) => {
    setStatus(null);
    setPrefs(next);
    saveExportPrefs(next, sizes);
  };

  const toggleCat = (key: ExportCategory) => {
    if (!categorySupported(prefs.format, key)) return;
    updatePrefs({ ...prefs, selection: { ...prefs.selection, [key]: !prefs.selection[key] } });
  };

  const activeCategories = EXPORT_CATEGORIES.filter((c) => categorySupported(prefs.format, c.key) && prefs.selection[c.key]);
  const activeSelection = EXPORT_CATEGORIES.reduce(
    (acc, c) => {
      acc[c.key] = categorySupported(prefs.format, c.key) && prefs.selection[c.key];
      return acc;
    },
    {} as Record<ExportCategory, boolean>,
  );
  const selectedWithData = sizes
    ? activeCategories.filter((c) => (sizes[c.key]?.count ?? 0) > 0 || (sizes[c.key]?.bytes ?? 0) > 0)
    : activeCategories;
  const canDetails = detailsApplicable(activeSelection);
  const estimatedBytes = sizes
    ? selectedWithData.reduce((n, c) => n + (sizes[c.key]?.bytes ?? 0), 0) +
      (canDetails && prefs.includeDetails ? sizes.details?.bytes ?? 0 : 0)
    : 0;
  const canExport = selectedWithData.length > 0;

  const run = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const appVersion = await getVersion().catch(() => "0.0.0");
      const snapshot = await api.exportSnapshot({
        favorites: activeSelection.favorites,
        history: activeSelection.history,
        grammar: activeSelection.grammar,
        lyrics: activeSelection.lyrics,
        chats: activeSelection.chats,
        exams: activeSelection.exams,
        settings: activeSelection.settings,
        include_details: prefs.includeDetails,
      });
      const pkg = buildExportPackage(
        snapshot,
        { format: prefs.format, selection: activeSelection, includeDetails: prefs.includeDetails },
        { appVersion },
      );
      const saved = await api.exportSave(pkg);
      const detail = saved.file_count > 1 ? `${saved.file_count} 個檔案・${formatBytes(saved.bytes)}` : formatBytes(saved.bytes);
      setStatus({
        kind: "ok",
        text: `已存到「下載」：${saved.filename}（${detail}）`,
        path: saved.path,
      });
    } catch (e: any) {
      setStatus({ kind: "err", text: `匯出失敗：${e?.message ?? e}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="export-block">
      <Row label="匯出格式" info="選擇備份或匯出格式；切換格式時會保留原本勾選的類別。單一檔案直接存進「下載」，多個檔案會自動打包成 .zip。">
        <Dropdown
          className="pick-dd"
          ariaLabel="匯出格式"
          title={EXPORT_FORMATS.find((f) => f.id === prefs.format)?.info}
          value={prefs.format}
          onChange={(format) => updatePrefs({ ...prefs, format })}
          options={EXPORT_FORMATS.map((f) => ({ value: f.id, label: f.label }))}
        />
      </Row>
      <Row label="匯出資料" info="勾選要匯出的資料類別；不支援目前格式的項目會暫時停用並保留原本的勾選狀態。此處與下方清除資料各自獨立勾選。">
        <div className="pick-list" role="group" aria-label="匯出資料">
          {EXPORT_CATEGORIES.map((c) => {
            const supported = categorySupported(prefs.format, c.key);
            const on = supported && prefs.selection[c.key];
            const z = sizes?.[c.key];
            return (
              <button
                key={c.key}
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={!supported}
                className={"pick-item" + (on ? " on" : "") + (!supported ? " disabled" : "")}
                onClick={() => toggleCat(c.key)}
              >
                <span className="pick-box" aria-hidden>
                  {on && <Icon name="check" size={13} />}
                </span>
                <span className="pick-label">{c.label}</span>
                <span className="pick-meta">
                  {!supported ? (
                    <span className="pick-reason">{c.unsupportedReason ?? "不支援此格式"}</span>
                  ) : z ? (
                    c.key === "settings" ? (
                      z.bytes > 0 ? (
                        <>
                          <span className="pick-count">已設定</span>
                          <span className="pick-size">{formatBytes(z.bytes)}</span>
                        </>
                      ) : (
                        <span className="pick-size empty">沒有資料</span>
                      )
                    ) : (
                      <>
                        {z.count > 0 && <span className="pick-count">{z.count} {c.unit}</span>}
                        <span className={"pick-size" + (z.bytes > 0 ? "" : " empty")}>{z.bytes > 0 ? formatBytes(z.bytes) : "沒有資料"}</span>
                      </>
                    )
                  ) : (
                    <span className="pick-count">計算中…</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </Row>
      <Row
        label="詳細內容"
        info="包含詞條的說明、例句、形態變化、漢字拆解、延伸詞彙、常見搭配與小提醒等。歌詞一律保留逐句翻譯與整理。"
        hint={
          canDetails
            ? sizes?.details.bytes
              ? `預估增加約 ${formatBytes(sizes.details.bytes)}（不含歌詞）`
              : undefined
            : "勾選「生字本」或「查詢紀錄」時可調整。"
        }
      >
        <Toggle
          checked={prefs.includeDetails}
          disabled={!canDetails}
          onChange={(v) => updatePrefs({ ...prefs, includeDetails: v })}
          label="包含詞條的 AI 詳細內容（例句、形態變化、小提醒等）"
        />
      </Row>
      <div className="data-row export-foot">
        {status?.kind === "ok" ? (
          <span className="data-msg">
            {status.text}
            <button className="link-btn" onClick={() => revealItemInDir(status.path).catch(() => {})}>打開資料夾</button>
          </span>
        ) : status?.kind === "err" ? (
          <span className="error-text small">{status.text}</span>
        ) : (
          <span className="data-total">
            {selectedWithData.length > 0 ? (
              <>已選 <b>{selectedWithData.length}</b> 類{sizes && <>，預估約 <b>{formatBytes(estimatedBytes)}</b></>}</>
            ) : (
              "請至少勾選一項有資料的類別"
            )}
          </span>
        )}
        <button className="btn primary" disabled={busy || !canExport} onClick={run}>
          <Icon name="download" size={15} /> {busy ? "匯出中…" : "匯出所選"}
        </button>
      </div>
    </div>
  );
}

function ClearData({ sizes, onReload }: { sizes: DataSizes | null; onReload: () => void }) {
  const [sel, setSel] = useState<ClearOptions>({});
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const picked = CLEAR_ITEMS.filter((i) => sel[i.key]);
  const sum = (items: typeof CLEAR_ITEMS) => items.reduce((n, i) => n + (sizes?.[i.key]?.bytes ?? 0), 0);
  const toggle = (k: keyof ClearOptions) => {
    if (busy) return;
    setMsg(null);
    setAsking(false);
    setMsg(null);
    setSel((s) => ({ ...s, [k]: !s[k] }));
  };
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.clear(sel);
      if (sel.lyrics) clearLyricsMiss();
      const parts = [
        sel.details && `${r.details} 筆詳細內容`,
        (sel.history || sel.favorites) && `${r.entries} 筆詞條`,
        sel.grammar && `${r.grammar} 筆文法`,
        sel.lyrics && `${r.lyrics} 首歌詞`,
        sel.chats && `${r.chats} 段對話`,
        sel.exams && `${r.exams} 份模擬考、${r.mistakes} 筆錯題`,
        sel.audio && `${r.audio_files} 個音檔`,
        sel.reco && "推薦",
      ].filter(Boolean);
      setMsg(`已刪除 ${parts.join("、")}，釋出約 ${formatBytes(sum(picked))}。`);
      setSel({});
      notifyDataChanged();
    } catch (e: any) {
      setMsg(`刪除失敗：${e?.message ?? e}`);
    } finally {
      setBusy(false);
      setAsking(false);
      onReload();
    }
  };
  return (
    <>
      {(["快取", "資料"] as const).map((g) => {
        const items = CLEAR_ITEMS.filter((i) => i.group === g);
        return (
          <Row
            key={g}
            label={g === "快取" ? "清除快取" : "清除資料"}
            info={
              g === "快取"
                ? "詞條本身保留，之後打開會重新生成。"
                : "無法復原。核心意思有誤時刪除查詢紀錄，就能整個重新查。詞條的大小不含詳細內容（算在快取），刪除詞條時它的詳細內容也會一起刪掉。"
            }
          >
            <div className="pick-list" role="group" aria-label={g === "快取" ? "清除快取" : "清除資料"}>
              {items.map((i) => {
                const z = sizes?.[i.key];
                const on = !!sel[i.key];
                return (
                  <button
                    key={i.key}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    className={"pick-item" + (on ? " on" : "")}
                    onClick={() => toggle(i.key)}
                  >
                    <span className="pick-box" aria-hidden>
                      {on && <Icon name="check" size={13} />}
                    </span>
                    <span className="pick-label">{i.label}</span>
                    <span className="pick-meta">
                      {z ? (
                        <>
                          {z.count > 0 && <span className="pick-count">{z.count} {i.unit}</span>}
                          <span className={"pick-size" + (z.bytes > 0 ? "" : " empty")}>{z.bytes > 0 ? formatBytes(z.bytes) : "沒有資料"}</span>
                        </>
                      ) : (
                        <span className="pick-count">計算中…</span>
                      )}
                    </span>
                  </button>
                );
              })}
              {sizes && <div className="pick-sum">小計 {formatBytes(sum(items))}</div>}
            </div>
          </Row>
        );
      })}
      <div className="data-row">
        {msg ? (
          <span className={`data-msg${msg.startsWith("刪除失敗") ? " err" : ""}`}>{msg}</span>
        ) : (
          <span className="data-total">
            {sizes && <>共佔用約 <b>{formatBytes(sum(CLEAR_ITEMS))}</b>{picked.length > 0 && <>，已選 <b>{formatBytes(sum(picked))}</b></>}{sizes.free != null && <span className="data-free">・磁碟可用 <b>{formatBytes(sizes.free)}</b></span>}</>}
          </span>
        )}
        {asking ? (
          <div className="data-confirm">
            <span>確定刪除：{picked.map((i) => i.label).join("、")}？</span>
            <div className="data-btns">
              <button className="btn danger" disabled={busy} onClick={run}>確定刪除</button>
              <button className="btn" disabled={busy} onClick={() => setAsking(false)}>取消</button>
            </div>
          </div>
        ) : (
          <button className="btn danger" disabled={!picked.length} onClick={() => { setMsg(null); setAsking(true); }}>
            <Icon name="trash" size={15} /> 刪除所選
          </button>
        )}
      </div>
    </>
  );
}

function DataSection() {
  const [sizes, setSizes] = useState<DataSizes | null>(null);
  const loadSizes = () => api.dataSizes().then(setSizes).catch(() => setSizes(null));
  useEffect(() => {
    loadSizes();
  }, []);
  return (
    <>
      <ExportData sizes={sizes} />
      <ClearData sizes={sizes} onReload={loadSizes} />
    </>
  );
}

// ---------- 頁面 ----------

/** 各供應商是否可用：API 有 key、本機 CLI 找得到執行檔。 */
export function useProviderReady() {
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [clis, setClis] = useState<CliStatus[]>([]);
  const refreshKeys = () => api.keyStatus().then(setKeys).catch(() => {});
  // 偵測要逐一執行各 CLI 的 --version，可能要好幾秒
  const [detecting, setDetecting] = useState(true);
  const running = useRef(false);
  const refreshCli = () => {
    if (running.current) return;
    running.current = true;
    setDetecting(true);
    api
      .cliStatus()
      .then(setClis)
      .catch(() => setClis([]))
      .finally(() => {
        running.current = false;
        setDetecting(false);
      });
  };
  useEffect(() => {
    refreshKeys();
    refreshCli();
  }, []);
  const ready: Record<string, boolean> = { ...keys };
  for (const c of clis) ready[c.provider] = !!c.path;
  return { ready, clis, detecting, refreshKeys, refreshCli };
}

/** AI 供應商：下拉選單（API／本機 CLI 分組）＋目前供應商的 key 與模型（設定頁與首次導覽共用）。 */
export function ProviderSection({ pr }: { pr: ReturnType<typeof useProviderReady> }) {
  const s = useSettings();
  const { ready, clis, detecting, refreshKeys, refreshCli } = pr;
  const current = PROVIDERS.find((p) => p.id === s.provider) ?? PROVIDERS[0];
  return (
    <>
      <Row
        label="供應商"
        info="API：使用自己的 API key，依供應商的用量計費。本機 CLI：在背景執行電腦上已登入的 CLI，用它自己的登入與額度，不需要 API key。綠點表示已設定 key 或已找到 CLI。"
      >
        <Dropdown
          className="pick-dd provider-dd"
          ariaLabel="供應商"
          value={current.id}
          onChange={(provider) => saveSettings({ provider })}
          options={[...PROVIDERS.filter((p) => !p.cli), ...PROVIDERS.filter((p) => p.cli)].map((p) => ({
            value: p.id,
            label: p.name,
            hint: p.vendor,
            dot: !!ready[p.id],
            group: p.cli ? "本機 CLI" : "API",
          }))}
        />
      </Row>
      {/* key：換供應商就整塊重來，沒存的 API key、模型清單與錯誤訊息不會帶到另一家 */}
      <ProviderPanel
        key={current.id}
        id={current.id}
        keyUrl={current.keyUrl}
        hasKey={!!ready[current.id]}
        onKeyChanged={current.cli ? refreshCli : refreshKeys}
        cli={clis.find((c) => c.provider === current.id)}
        detecting={detecting}
      />
    </>
  );
}

/** 外觀：跟隨系統／亮色／暗色。 */
/** 歌詞逐行翻譯用的模型（使用者 2026-12-15 規格 B6）：預設用使用順序裡的速度型模型，寓意與文法整理仍用主要模型。 */
function LyricsModelRow() {
  const s = useSettings();
  const chain = s.chain.filter((m) => m.model.trim());
  if (!chain.length) return null;
  const fast = lyricsPrefer();
  // 指定的模型已從使用順序移除時，和沒指定一樣走「自動」
  const auto = s.lyricsModel !== "chain" && !chain.some((m) => `${m.provider}|${m.model}` === s.lyricsModel);
  const opts = [
    { value: "fast", label: `自動（速度型優先${auto ? `：${fast ? fast.model : "使用順序裡沒有，照順序"}` : ""}）` },
    { value: "chain", label: "照使用順序" },
    ...chain.map((m) => ({ value: `${m.provider}|${m.model}`, label: `${providerName(m.provider)}・${m.model}${FAST_MODEL.test(m.model) ? "（速度型）" : ""}` })),
  ];
  const v = opts.some((o) => o.value === s.lyricsModel) ? s.lyricsModel : "fast";
  return (
    <Row
      label="歌詞翻譯模型"
      info="歌詞逐行翻譯、逐詞對照與整理（寓意、學習重點、重點單字、文法）用的模型。速度型模型（名稱含 flash、mini、haiku、lite 等）快很多；失敗時照使用順序備援。"
    >
      <Dropdown className="pick-dd auto" ariaLabel="歌詞翻譯模型" value={v} options={opts} onChange={(x) => saveSettings({ lyricsModel: x })} />
    </Row>
  );
}

/** JLPT 模擬考出題與總評用的模型：預設照使用順序主力模型。 */
function ExamModelRow() {
  const s = useSettings();
  const chain = s.chain.filter((m) => m.model.trim());
  if (!chain.length) return null;
  const pref = examPrefer();
  const opts = [
    { value: "chain", label: "照使用順序（主力模型優先）" },
    { value: "fast", label: `速度型優先${s.examModel === "fast" ? `：${pref ? pref.model : "使用順序裡沒有，照順序"}` : ""}` },
    ...chain.map((m) => ({ value: `${m.provider}|${m.model}`, label: `${providerName(m.provider)}・${m.model}${FAST_MODEL.test(m.model) ? "（速度型）" : ""}` })),
  ];
  const v = opts.some((o) => o.value === s.examModel) ? s.examModel : "chain";
  return (
    <Row
      label="模擬考模型"
      info="JLPT 模擬考分科出題（語彙、文法、讀解、聽解）與ZAKO先生總評用的模型。預設使用主力模型以確保題目與干擾項品質；失敗時照使用順序備援。"
    >
      <Dropdown className="pick-dd auto" ariaLabel="模擬考模型" value={v} options={opts} onChange={(x) => saveSettings({ examModel: x })} />
    </Row>
  );
}

/** AI 用量：各功能每次呼叫的輸出 token 上限，旁邊顯示這台電腦實際用過的平均值。 */
function TokenLimitRows() {
  const s = useSettings();
  const [stats, setStats] = useState(usageStats);
  useEffect(() => {
    const f = () => setStats(usageStats());
    window.addEventListener("ai-usage-changed", f);
    return () => window.removeEventListener("ai-usage-changed", f);
  }, []);
  const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
  const anyStats = Object.values(stats).some((x) => x.calls > 0 || (x.timed ?? 0) > 0);
  return (
    <>
      {TOKEN_FEATURES.map((f) => {
        const st = stats[f.id];
        const v = s.tokenLimits?.[f.id] ?? DEFAULT_TOKEN_LIMITS[f.id];
        const low = v < TOKEN_MIN;
        const sec = (ms: number, n: number) => `${(ms / n / 1000).toFixed(1)} 秒`;
        const parts: string[] = [];
        if (st?.calls)
          parts.push(
            `最近 ${st.calls} 次：平均輸入 ${fmt(st.input / st.calls)}、輸出 ${fmt((st.output + st.thinking) / st.calls)}${st.thinking ? `（含思考 ${fmt(st.thinking / st.calls)}）` : ""}、最多 ${fmt(st.maxOut)}${st.truncated ? `，被截斷 ${st.truncated} 次，建議調高` : ""}`,
          );
        if (st?.timed) parts.push(`每次平均等第一個字 ${sec(st.firstMs ?? 0, st.timed)}、完成 ${sec(st.totalMs ?? 0, st.timed)}`);
        if (f.id === "lyrics") {
          const fd = stats.lyrics_find, all = stats.lyrics_all;
          if (fd?.timed) parts.push(`找歌平均 ${sec(fd.totalMs ?? 0, fd.timed)}（${fd.timed} 首）`);
          if (all?.timed) parts.push(`整首翻譯平均 ${sec(all.totalMs ?? 0, all.timed)}（${all.timed} 首）`);
          const nt = stats.lyrics_notes;
          if (nt?.timed) parts.push(`整理（四段）平均 ${sec(nt.totalMs ?? 0, nt.timed)}（${nt.timed} 首）`);
          const each = (["summary", "points", "vocab", "grammar"] as const)
            .map((k) => [k, stats[`lyrics_${k}`]] as const)
            .filter(([, x]) => x?.timed)
            .map(([k, x]) => `${{ summary: "寓意", points: "重點", vocab: "單字", grammar: "文法" }[k]} ${sec(x!.totalMs ?? 0, x!.timed!)}・輸出 ${x!.calls ? fmt((x!.output + x!.thinking) / x!.calls) : "—"}`);
          if (each.length) parts.push(`各段平均：${each.join("、")}`);
        }
        if (f.id === "exam") {
          const each = (["vocab", "grammar", "reading", "listening", "review"] as const)
            .map((k) => [k, stats[`exam_${k}`]] as const)
            .filter(([, x]) => x?.timed || x?.calls)
            .map(([k, x]) => `${{ vocab: "語彙", grammar: "文法", reading: "讀解", listening: "聽解", review: "總評" }[k]} ${x!.timed ? sec(x!.totalMs ?? 0, x!.timed) : "—"}・輸出 ${x!.calls ? fmt((x!.output + x!.thinking) / x!.calls) : "—"}`);
          if (each.length) parts.push(`各科平均：${each.join("、")}`);
        }
        const hint = low ? `最少 ${fmt(TOKEN_MIN)}，太低時內容會被截斷。` : parts.length ? parts.join("；") : undefined;
        return (
          <Row key={f.id} label={f.label} info={f.info} hint={hint}>
            <NumberInput
              className="narrow tok-input"
              min={TOKEN_MIN}
              max={TOKEN_MAX}
              step={500}
              value={v}
              ariaLabel={`${f.label}輸出上限`}
              onChange={(n) => saveSettings({ tokenLimits: { ...getSettings().tokenLimits, [f.id]: n } })}
            />
            <span className="muted small">tokens</span>
            {v !== DEFAULT_TOKEN_LIMITS[f.id] && (
              <button className="link-btn" onClick={() => saveSettings({ tokenLimits: { ...s.tokenLimits, [f.id]: DEFAULT_TOKEN_LIMITS[f.id] } })}>
                預設 {fmt(DEFAULT_TOKEN_LIMITS[f.id])}
              </button>
            )}
          </Row>
        );
      })}
      {anyStats && (
        <p className="set-foot">
          用量是供應商回報的數字，等待時間是這台電腦實際量到的，都只存在這台電腦。<button className="link-btn" onClick={resetUsageStats}>清除統計</button>
        </p>
      )}
    </>
  );
}

/** ZAKO先生回覆的日文版與朗讀稿：設定頁與首次導覽共用。 */
export function ZakoJaRow() {
  const s = useSettings();
  return (
    <Row
      label="日文版與朗讀"
      info="開啟後，ZAKO先生每則回覆完成時會在背景多呼叫一次 AI，產生內容相同的日文版和口語朗讀稿，回覆下方出現「朗讀」「日本語」按鈕。每則約多 2,300～4,700 tokens。關閉時不產生，也不顯示這兩個按鈕。"
    >
      <Toggle checked={s.zakoJa} onChange={(v) => saveSettings({ zakoJa: v })} label="回覆附日文版與朗讀" />
    </Row>
  );
}

export function ThemeRow() {
  const os = useOs();
  const s = useSettings();
  return (
    <Row
      label="配色"
      info={
        isLinux(os)
          ? `只換顏色，不改版面。「跟隨系統」會隨${osDisplayName(os)}的深淺色設定即時切換。`
          : "只換顏色，不改版面。「跟隨系統」會隨 Windows 的深淺色設定即時切換。"
      }
    >
      <Dropdown
        className="pick-dd"
        ariaLabel="配色"
        value={s.theme}
        onChange={(theme) => saveSettings({ theme })}
        options={THEME_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
      />
    </Row>
  );
}

/** 打開首次啟動導覽（App 監聽這個事件）。 */
export const openOnboarding = () => window.dispatchEvent(new Event("open-onboarding"));

export function SettingsPage() {
  const os = useOs();
  const s = useSettings();
  const pr = useProviderReady();
  const [vv, setVv] = useState<string | null>(null);
  const checkVv = async () => {
    setVv("檢查中…");
    const ok = await voicevoxAvailable(true);
    setVv(
      ok
        ? "已連上 VOICEVOX。"
        : isLinux(os)
          ? `連不到 VOICEVOX，將改用${systemJaTtsName(os)}；建議安裝 VOICEVOX。`
          : "連不到 VOICEVOX，將改用 Windows 內建日文語音。",
    );
  };

  return (
    <div className="settings">
      <div className="set-title-row">
        <h1 className="set-title">設定</h1>
        <button className="btn ghost" onClick={openOnboarding}>
          <Icon name="sparkles" size={15} /> 重新開啟導覽
        </button>
      </div>

      <Card icon="sun" title="外觀">
        <ThemeRow />
      </Card>

      <Card icon="sparkles" title="AI 模型" info="查詞、推薦與問ZAKO先生都用這裡設定的模型。">
        <ProviderSection pr={pr} />
        <ChainList keys={pr.ready} />
        <LyricsModelRow />
        <ExamModelRow />
      </Card>

      <Card
        icon="filter"
        title="AI 用量"
        info="每次呼叫 AI 時，回覆最多能有多少 tokens（輸出上限）。上限越高，長內容越不會被切掉，但不會多花錢：只照實際輸出的量計費。上限設太低時，內容可能被截斷（例句、表格只寫一半，或整段沒出來）；思考型模型（例如 Gemini 2.5、OpenAI o 系列）的思考過程也算在上限裡，更容易不夠。本機 CLI 不受這個設定影響。"
      >
        <TokenLimitRows />
      </Card>

      <Card icon="search" title="網路搜尋" info="遇到作品名稱、流行用法或沒把握的資訊時，讓 AI 先上網查證再回答。">
        <Row label="查證" info="優先用供應商內建的搜尋（各家另收搜尋費用）。">
          <Toggle checked={s.webSearch} onChange={(v) => saveSettings({ webSearch: v })} label="AI 沒把握時先上網查證" />
        </Row>
        {s.webSearch && (
          <>
            <Row label="備用搜尋" info="內建搜尋不能用時（例如 Gemini 免費方案）自動改用，依序嘗試。">
              <span className="chain">
                <span className="badge">DuckDuckGo</span>
                <span className="arrow">›</span>
                <span className="badge">Tavily（有 key 時）</span>
                <span className="arrow">›</span>
                <span className="badge">維基百科</span>
              </span>
            </Row>
            <TavilyRow />
          </>
        )}
      </Card>

      <Card icon="volume" title="朗讀">
        <EngineRow />
        <Row label="聲音" info="style ID 5 是ずんだもん（セクシー）。" hint={vv}>
          <NumberInput
            className="narrow"
            min={0}
            max={2147483647}
            value={s.voicevoxStyle}
            ariaLabel="聲音 style ID"
            onChange={(n) => saveSettings({ voicevoxStyle: n })}
          />
          <button className="btn ghost" onClick={() => speak("めいちょう", 0)}>
            <Icon name="volume" size={15} /> 試聽
          </button>
          <button className="btn ghost" onClick={checkVv}>測試連線</button>
        </Row>
        <p className="set-foot">
          <Link href="https://voicevox.hiroshiba.jp/term/">VOICEVOX 使用規約</Link>・
          <Link href="https://voicevox.hiroshiba.jp/product/zundamon/">ずんだもん規約</Link>
        </p>
      </Card>

      <Card icon="chat" title="ZAKO先生">
        <Row label="打招呼" info="打開詞條時，ZAKO先生會在右下角按鈕上方說一句話，約 5 秒後消失；一分鐘內最多一次。">
          <Toggle checked={s.zakoGreeting} onChange={(v) => saveSettings({ zakoGreeting: v })} label="打開詞條時打招呼" />
        </Row>
        <ZakoJaRow />
      </Card>

      <Card icon="book" title="資料">
        <DataSection />
      </Card>

      <Card icon="download" title="更新">
        <UpdateRows />
      </Card>

      <Card icon="chat" title="回報問題與建議" info="透過 GitHub Issues 回報（需要 GitHub 帳號）。App 不會自動上傳任何資料：按鈕只會打開填好分類與診斷資訊的頁面，送出前你可以檢查、修改內容。">
        <FeedbackRows />
      </Card>

      <p className="set-about">
        發音：VOICEVOX:ずんだもん（使用 VOICEVOX 時；啟動與導覽的內建語音也是 VOICEVOX:ずんだもん）。詞條內容由 AI 生成，可能有誤。
        振假名檢查使用 <Link href="https://www.edrdg.org/edrdg/licence.html">KANJIDIC2</Link>（EDRDG，CC BY-SA 4.0）。
        重音資料：The pitch accent notation, verb particle data, phonetics, homonyms and other additions or modifications to EDICT, KANJIDIC or KRADFILE were provided by Uros O. through his free database（
        <Link href="https://github.com/mifunetoshiro/kanjium">Kanjium</Link>，CC BY-SA 4.0；底稿為 EDRDG 的 EDICT）。
        歌詞分詞與讀音：<Link href="https://github.com/gembleman/mecab_rs">mecab_rs</Link>（MeCab 的 Rust 移植，BSD-3-Clause）＋ IPADIC（Copyright 2000-2003 Nara Institute of Science and Technology, All Rights Reserved；
        大部分詞條源自 ICOT Free Software，依其條款以「NO WARRANTY」原樣提供，完整通知見安裝資料夾的 licenses/IPADIC.txt）。
        JLPT 等級：<Link href="https://github.com/jamsinclair/open-anki-jlpt-decks">open-anki-jlpt-decks</Link>（MIT），原始資料為 Jonathan Waller 的 JLPT 詞彙表（<Link href="https://www.tanos.co.uk/jlpt/">tanos.co.uk</Link>，CC BY）。
      </p>
    </div>
  );
}
