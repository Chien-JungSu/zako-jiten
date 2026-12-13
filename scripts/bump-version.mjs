// 一次更新所有版本號（package.json、package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock）。
// 用法：npm run version:bump 0.2.0   （或 0.2.0-beta.1）
import { readFileSync, writeFileSync } from "node:fs";
import { SEMVER } from "./version-files.mjs";
const ver = process.argv[2]?.replace(/^v/, "");
if (!ver || !SEMVER.test(ver)) {
  console.error("請給 SemVer 版本號，例如 0.2.0 或 0.2.0-beta.1");
  process.exit(1);
}
const at = (f) => new URL(`../${f}`, import.meta.url);
const edit = (f, fn) => writeFileSync(at(f), fn(readFileSync(at(f), "utf8")));
for (const f of ["package.json", "src-tauri/tauri.conf.json"]) edit(f, (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${ver}$2`));
edit("package-lock.json", (s) => {
  const j = JSON.parse(s);
  j.version = ver;
  if (j.packages?.[""]) j.packages[""].version = ver;
  return JSON.stringify(j, null, 2) + "\n";
});
edit("src-tauri/Cargo.toml", (s) => s.replace(/^(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${ver}$2`));
edit("src-tauri/Cargo.lock", (s) => s.replace(/(name = "jp-smart-dictionary"\nversion = ")[^"]+(")/, `$1${ver}$2`));
console.log(`版本號已改成 ${ver}。記得更新 CHANGELOG.md，再 commit 並打 tag v${ver}。`);
