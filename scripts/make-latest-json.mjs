// 產生 App 內更新用的 latest.json（Tauri 更新外掛的靜態格式），CI 發布草稿時執行：
//   node scripts/make-latest-json.mjs <tag> <資料夾>
// 資料夾裡要有 zako-jiten-<版本>-x64-setup.exe(.sig) 與 -arm64-setup.exe(.sig)，
// 若有 Linux AppImage（zako-jiten-<版本>-linux-<arch>.AppImage(.sig)）也會一併寫入；
// 設環境變數 REQUIRE_LINUX=1 時，缺少任一 Linux 架構的 AppImage 會直接報錯。
// 設 DEV_DRAFT=1（私人 repo 的開發版草稿，沒有簽章）時不產生 latest.json，只寫 release-notes.md。
// 更新內容取自 CHANGELOG.md 該版本的段落；同時在資料夾外寫 release-notes.md 給 Release 草稿當說明。
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [tag, dir] = process.argv.slice(2);
if (!tag || !dir) throw new Error("用法：node scripts/make-latest-json.mjs <tag> <資料夾>");
const version = tag.replace(/^v/, "");
const repo = process.env.GITHUB_REPOSITORY || "Chien-JungSu/zako-jiten";

function notesFor(v) {
  const text = readFileSync("CHANGELOG.md", "utf8");
  const start = text.search(new RegExp(`^## \\[${v.replace(/\./g, "\\.")}\\]`, "m"));
  if (start < 0) return "";
  const rest = text.slice(start).split("\n").slice(1).join("\n");
  const end = rest.search(/^## \[/m);
  return (end < 0 ? rest : rest.slice(0, end)).replace(/^\[.*\]:.*$/gm, "").trim();
}

if (process.env.DEV_DRAFT === "1") {
  const text = `${notesFor(version) || "（這一版沒有更新紀錄）"}

---

開發版（dev）：和正式版分開安裝，不支援 App 內更新。檔案的 SHA-256 列在 \`SHA256SUMS.txt\`。
`;
  writeFileSync(join(dir, "..", "release-notes.md"), text);
  console.log("開發版草稿：只產生 release-notes.md");
  process.exit(0);
}

const files = readdirSync(dir);
const platforms = {};
for (const [arch, key] of [["x64", "windows-x86_64"], ["arm64", "windows-aarch64"]]) {
  const file = files.find((f) => f.endsWith(`-${arch}-setup.exe`));
  if (!file || !existsSync(join(dir, `${file}.sig`))) throw new Error(`找不到 ${arch} 的安裝檔或簽章`);
  platforms[key] = {
    signature: readFileSync(join(dir, `${file}.sig`), "utf8").trim(),
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(file)}`,
  };
}
const requireLinux = process.env.REQUIRE_LINUX === "1";
for (const [arch, keys] of [
  ["x64", ["linux-x86_64", "linux-x86_64-appimage"]],
  ["arm64", ["linux-aarch64", "linux-aarch64-appimage"]],
]) {
  const file = files.find((f) => f.endsWith(`-linux-${arch}.AppImage`));
  if (!file) {
    if (requireLinux) throw new Error(`找不到 linux-${arch} 的 AppImage`);
    continue;
  }
  const sigPath = join(dir, `${file}.sig`);
  if (!existsSync(sigPath)) throw new Error(`找到 ${file} 但缺少簽章檔 ${file}.sig`);
  const entry = {
    signature: readFileSync(sigPath, "utf8").trim(),
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(file)}`,
  };
  for (const key of keys) platforms[key] = entry;
}
const out = { version, notes: notesFor(version), pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"), platforms };
writeFileSync(join(dir, "latest.json"), JSON.stringify(out, null, 2) + "\n");
// Release 草稿的說明：同一段 CHANGELOG＋下載說明（寫在資料夾外，不會被當成附件上傳）
const notes = out.notes || "（這一版沒有更新紀錄）";
const body = `${notes}

---

### 下載

#### Windows
- 一般 Windows 電腦（Intel／AMD）：\`zako-jiten-${version}-x64-setup.exe\`
- ARM 電腦（Snapdragon 等）：\`zako-jiten-${version}-arm64-setup.exe\`

也可以下載 zip（內含安裝檔與 SHA256SUMS.txt）。

#### Linux（Ubuntu 22.04+／Debian 12+／Fedora 39+，x64 與 ARM64）
- Debian／Ubuntu（\`.deb\`）：\`zako-jiten-${version}-linux-x64.deb\` 或 \`zako-jiten-${version}-linux-arm64.deb\`
- Fedora／RHEL 相容（\`.rpm\`）：\`zako-jiten-${version}-linux-x64.rpm\` 或 \`zako-jiten-${version}-linux-arm64.rpm\`
- 通用免安裝（\`.AppImage\`，支援 App 內更新）：\`zako-jiten-${version}-linux-x64.AppImage\` 或 \`zako-jiten-${version}-linux-arm64.AppImage\`（先 \`chmod +x\` 再執行；Ubuntu 24.04+ 需安裝 \`libfuse2t64\`，Ubuntu 22.04 需 \`libfuse2\`，也可設 \`APPIMAGE_EXTRACT_AND_RUN=1\` 免 FUSE 執行）

\`.deb\` 與 \`.rpm\` 不支援 App 內自動更新，請下載新版覆蓋安裝。檔案的 SHA-256 列在 \`SHA256SUMS.txt\`。
`;
writeFileSync(join(dir, "..", "release-notes.md"), body);
console.log(JSON.stringify({ ...out, platforms: Object.fromEntries(Object.entries(platforms).map(([k, v]) => [k, v.url])) }, null, 2));
