// 正式版與開發版：開發版用 src-tauri/tauri.dev.conf.json 建置，App 名稱是「ZAKO辞典 (dev)」，
// identifier、執行檔、資料夾與認證管理員的 key 都和正式版分開，兩版可以同時安裝、同時開著比較。
import { getName } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";

let cached: Promise<boolean> | null = null;

export function isDevBuild(): Promise<boolean> {
  cached ??= getName().then((n) => /\(dev\)/i.test(n)).catch(() => false);
  return cached;
}

export function useDevBuild(): boolean {
  const [dev, setDev] = useState(false);
  useEffect(() => { isDevBuild().then(setDev); }, []);
  return dev;
}
