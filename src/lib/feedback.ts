// 問題回報與建議：不架後端，用 GitHub Issues 當管道。
// 回報網址集中在這裡：正式版回報到公開 repo，開發版回報到私人的開發 repo（只有協作者能開 issue）。
import { getVersion } from "@tauri-apps/api/app";
import { isDevBuild } from "./channel";
import { api, providerName } from "./api";
import { getSettings } from "./settings";

export const FEEDBACK = {
  /** GitHub repo（owner/name） */
  repo: "Chien-JungSu/zako-jiten",
  devRepo: "Chien-JungSu/jp-smart-dictionary",
};

export type FeedbackKind = "bug" | "idea";

/** 診斷資訊：App 版本、系統、架構、使用中的供應商類型與功能開關。不含 API key、對話內容或查詢紀錄。 */
export async function diagnostics(): Promise<string> {
  const s = getSettings();
  const [version, sys, dev] = await Promise.all([
    getVersion().catch(() => "未知"),
    api.sysInfo().catch(() => null),
    isDevBuild(),
  ]);
  const providers = [...new Set(s.chain.map((m) => providerName(m.provider)))].join("、") || "尚未設定";
  return [
    `App 版本：${version}${dev ? "（開發版）" : ""}`,
    `系統：${sys ? `${sys.os} ${sys.arch}${sys.os_version ? `（${sys.os_version}）` : ""}` : "未知"}`,
    `AI 供應商（使用順序）：${providers}`,
    `網路搜尋：${s.webSearch ? "開" : "關"}`,
    `VOICEVOX：${s.voicevoxConsent === "declined" ? "不使用" : "使用"}（style ${s.voicevoxStyle}）`,
  ].join("\n");
}

/** GitHub issue 表單的網址，預先填好分類與診斷資訊（欄位 id 對應 .github/ISSUE_TEMPLATE）。 */
export function issueUrl(kind: FeedbackKind, diag: string, dev = false): string {
  // 用 %20 而不是 +，避免空白在表單裡變成「+」
  const params: [string, string][] = [["template", kind === "bug" ? "bug_report.yml" : "feature_request.yml"]];
  if (kind === "bug") params.push(["environment", diag]);
  return `https://github.com/${dev ? FEEDBACK.devRepo : FEEDBACK.repo}/issues/new?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}
