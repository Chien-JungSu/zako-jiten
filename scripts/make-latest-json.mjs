// 產生 App 內更新用的 latest.json（Tauri 更新外掛的靜態格式），CI 發布草稿時執行：
//   node scripts/make-latest-json.mjs <tag> <資料夾>
// 資料夾裡要有 zako-jiten-<版本>-x64-setup.exe(.sig) 與 -arm64-setup.exe(.sig)。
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

const platforms = {};
for (const [arch, key] of [["x64", "windows-x86_64"], ["arm64", "windows-aarch64"]]) {
  const file = readdirSync(dir).find((f) => f.endsWith(`-${arch}-setup.exe`));
  if (!file || !existsSync(join(dir, `${file}.sig`))) throw new Error(`找不到 ${arch} 的安裝檔或簽章`);
  platforms[key] = {
    signature: readFileSync(join(dir, `${file}.sig`), "utf8").trim(),
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(file)}`,
  };
}
const out = { version, notes: notesFor(version), pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"), platforms };
writeFileSync(join(dir, "latest.json"), JSON.stringify(out, null, 2) + "\n");
// Release 草稿的說明：同一段 CHANGELOG＋下載說明（寫在資料夾外，不會被當成附件上傳）
const notes = out.notes || "（這一版沒有更新紀錄）";
const body = `${notes}

---

### 下載
- 一般 Windows 電腦（Intel／AMD）：\`zako-jiten-${version}-x64-setup.exe\`
- ARM 電腦（Snapdragon 等）：\`zako-jiten-${version}-arm64-setup.exe\`

也可以下載 zip（內含安裝檔與 SHA256SUMS.txt）。檔案的 SHA-256 列在 \`SHA256SUMS.txt\`。
`;
writeFileSync(join(dir, "..", "release-notes.md"), body);
console.log(JSON.stringify({ ...out, platforms: Object.fromEntries(Object.entries(platforms).map(([k, v]) => [k, v.url])) }, null, 2));
