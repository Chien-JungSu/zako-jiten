import { useEffect, useState } from "react";
import { api } from "./api";

export type OsKind = "windows" | "linux" | "macos";

function parseOs(raw: string): OsKind | null {
  const s = raw.toLowerCase();
  if (s.includes("win")) return "windows";
  if (s.includes("linux")) return "linux";
  if (s.includes("mac") || s.includes("darwin")) return "macos";
  return null;
}

/** 同步猜測目前作業系統，避免首次繪製前缺少 data-os。 */
export function detectOsSync(): OsKind {
  if (typeof navigator === "undefined") return "windows";
  const hint =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    "";
  const ua = navigator.userAgent ?? "";
  const plat = navigator.platform ?? "";
  return parseOs(hint) ?? parseOs(plat) ?? parseOs(ua) ?? "windows";
}

let currentOs: OsKind = detectOsSync();
let initPromise: Promise<OsKind> | null = null;
const listeners = new Set<(os: OsKind) => void>();

function applyDataset(os: OsKind) {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.os = os;
  }
}

applyDataset(currentOs);

/** 透過後端 sysInfo 校正作業系統快取，並同步 <html data-os="...">。 */
export function initPlatform(): Promise<OsKind> {
  applyDataset(currentOs);
  if (!initPromise) {
    initPromise = api
      .sysInfo()
      .then((info) => {
        const next = parseOs(info.os) ?? currentOs;
        if (next !== currentOs) {
          currentOs = next;
          listeners.forEach((fn) => fn(next));
        }
        applyDataset(currentOs);
        return currentOs;
      })
      .catch(() => currentOs);
  }
  return initPromise;
}

export function getOs(): OsKind {
  return currentOs;
}

export function useOs(): OsKind {
  const [os, setOs] = useState<OsKind>(currentOs);
  useEffect(() => {
    listeners.add(setOs);
    if (os !== currentOs) setOs(currentOs);
    return () => {
      listeners.delete(setOs);
    };
  }, [os]);
  return os;
}

export const isLinux = (os: OsKind = currentOs): boolean => os === "linux";
export const isWindows = (os: OsKind = currentOs): boolean => os === "windows";

export function osDisplayName(os: OsKind = currentOs): string {
  if (os === "linux") return "系統";
  if (os === "macos") return "macOS";
  return "Windows";
}

export function systemTtsName(os: OsKind = currentOs): string {
  if (os === "linux") return "系統語音";
  if (os === "macos") return "macOS 內建語音";
  return "Windows 內建語音";
}

export function systemJaTtsName(os: OsKind = currentOs): string {
  if (os === "linux") return "系統語音（多數 Linux 無內建日文語音）";
  if (os === "macos") return "macOS 內建日文語音";
  return "Windows 內建日文語音";
}

export function keyringName(os: OsKind = currentOs): string {
  if (os === "linux") return "系統鑰匙圈（Secret Service）";
  if (os === "macos") return "macOS 鑰匙圈";
  return "Windows 認證管理員";
}
