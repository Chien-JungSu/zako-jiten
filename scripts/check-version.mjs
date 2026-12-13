// 確認三個檔案的版本號一致；給了 tag（v1.2.3）時也要和 tag 相同。CI 在建置 tag 時執行。
// 用法：node scripts/check-version.mjs [v1.2.3]
import { SEMVER, versions } from "./version-files.mjs";
const v = versions();
const set = new Set(Object.values(v));
let bad = set.size !== 1;
const ver = [...set][0];
if (!SEMVER.test(ver ?? "")) bad = true;
const tag = process.argv[2];
if (tag && tag !== `v${ver}`) bad = true;
console.log(v, tag ? `tag ${tag}` : "");
if (bad) {
  console.error("版本號不一致或不是 SemVer：請用 npm run version:bump <版本> 更新後再打 tag。");
  process.exit(1);
}
console.log(`OK ${ver}`);
