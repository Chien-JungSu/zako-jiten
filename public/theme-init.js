// 在 React 載入前先套用上次的外觀，避免開啟時閃一下另一種顏色（CSP 不允許行內 script，所以放成檔案）。
(function () {
  try {
    var p = localStorage.getItem("theme") || "system";
    var dark = p === "dark" || (p === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  } catch (e) {}
})();
