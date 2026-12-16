import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { setReadingResolver } from "./lib/furigana";
import { api } from "./lib/api";
import { invoke } from "@tauri-apps/api/core";

// AI 沒給讀音的日文詞，用內建辭典（Kanjium）補振假名
setReadingResolver((words) => api.dictReadings(words));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// 視窗啟動時是隱藏的（tauri.conf.json visible: false，已是最大化）：第一個畫面畫好才顯示，
// 不閃小視窗、白底或錯色標題列（後端 frame.rs；前端出錯時後端 4 秒後照樣顯示）
requestAnimationFrame(() => requestAnimationFrame(() => invoke("window_show").catch(() => {})));
