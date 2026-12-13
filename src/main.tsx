import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { setReadingResolver } from "./lib/furigana";
import { api } from "./lib/api";

// AI 沒給讀音的日文詞，用內建辭典（Kanjium）補振假名
setReadingResolver((words) => api.dictReadings(words));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
