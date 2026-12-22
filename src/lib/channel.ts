// 正式版與開發版：Windows 開發版用 src-tauri/tauri.dev.conf.json 建置（App 名稱「ZAKO辞典 (dev)」），
// Linux 開發版另疊加 src-tauri/tauri.dev.linux.conf.json（productName「zako-jiten-dev」），
// identifier、執行檔、資料夾與認證管理員／系統鑰匙圈的 key 都和正式版分開，兩版可以同時安裝、同時開著比較。
import { getName } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";

let cached: Promise<boolean> | null = null;

export function isDevBuild(): Promise<boolean> {
  cached ??= getName().then((n) => /(?:\(dev\)|-dev$)/i.test(n)).catch(() => false);
  return cached;
}

export function useDevBuild(): boolean {
  const [dev, setDev] = useState(false);
  useEffect(() => { isDevBuild().then(setDev); }, []);
  return dev;
}
