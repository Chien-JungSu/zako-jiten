// 振假名對齊的回歸檢查：npm run check:furigana
import { furigana, annotate, readingFits, addKnownReadings, fallbackRuby, kunStem } from "../src/lib/furigana";
import { chatSpeechText, patternReading, speechKana } from "../src/lib/tts";
const show = (p: any[]) => p.map((x) => (x.r ? `${x.t}[${x.r}]` : x.t)).join("");
const cases: [string, any, string][] = [
  ["pinyin term", annotate("意思是「直到你死之前都想談戀愛」。", [{ ja: "直到你死之前都想談戀愛", reading: "zhídào nǐ sǐ zhīqián dōu xiǎng tán liàn'ài" }]), "意思是「直到你死之前都想談戀愛」。"],
  ["chinese with kana reading", annotate("「直到你死之前都想談戀愛」", [{ ja: "直到你死之前都想談戀愛", reading: "ちょくとうにし" }]), "「直到你死之前都想談戀愛」"],
  ["約束", annotate("「約束」是承諾", [{ ja: "約束", reading: "やくそく" }]), "「約束[やくそく]」是承諾"],
  ["田舎", annotate("「田舎」", [{ ja: "田舎", reading: "いなか" }]), "「田舎[いなか]」"],
  ["今日", annotate("「今日」", [{ ja: "今日", reading: "きょう" }]), "「今日[きょう]」"],
  ["開ける", annotate("用開ける", [{ ja: "開ける", reading: "あける" }]), "用開[あ]ける"],
  ["headword pinyin", furigana("推", "tuī"), "推"],
  ["headword", furigana("鳴潮", "めいちょう"), "鳴潮[めいちょう]"],
  ["inline", annotate("「入る（はいる）」", []), "「入[はい]る」"],
];
const fits: [string, string, boolean][] = [
  ["勉強", "きょう", false], ["勉強", "べんきょう", true], ["田舎", "いなか", true], ["今日", "きょう", true], ["大人", "おとな", true],
  ["一人", "ひとり", true], ["明日", "あした", true], ["時計", "とけい", true], ["眼鏡", "めがね", true], ["上手", "じょうず", true],
  ["果物", "くだもの", true], ["部屋", "へや", true], ["お土産", "おみやげ", true], ["入れる", "いれる", true], ["推し", "おし", true],
  ["アズールプロミリア", "アズールプロミリア", true], ["鳴潮", "なしお", true], ["一日", "ついたち", true], ["二十歳", "はたち", true],
];
for (const [w, r, want] of fits) cases.push([`fits ${w} ${r}`, [{ t: String(readingFits(w, r)) }], String(want)]);
const tk = (a: [string, string | null, string][]) => a.map(([text, lemma, reading]) => ({ text, lemma, reading }));
const sp: [string, string][] = [
  [speechKana("わたし は あした とうきょう へ いきます"), "わたしわあしたとうきょうえいきます"],
  [speechKana("は"), "は"],
  [speechKana("", tk([["歯", "歯", "は"], ["が", null, "が"], ["痛い", "痛い", "いたい"]])), "はがいたい"],
  [speechKana("", tk([["私", "私", "わたし"], ["は", null, "は"], ["学校", "学校", "がっこう"], ["へ", null, "へ"], ["行く", "行く", "いく"]])), "わたしわがっこうえいく"],
  [speechKana("", tk([["ここ", "ここ", "ここ"], ["では", null, "では"]])), "ここでわ"],
  [chatSpeechText("わたし は、 にほんご が すき です。"), "わたしわ、にほんごがすきです。"],
  [chatSpeechText("ZAKOせんせいは、 「えらい」 ね！！"), "ZAKOせんせいわ、えらいね！"],
  [chatSpeechText("- きょう は、、 はは と でかけます♡"), "きょうわ、ははとでかけます"],
  [chatSpeechText("くわしく は https://example.com を みて ね。"), "くわしくわをみてね。"],
  [chatSpeechText("| ます けい | たべます | ていねい |"), "ますけい、たべます、ていねい。"],
  [chatSpeechText("|---|:---:|---|"), ""],
  [chatSpeechText("たべる、 たべない、 たべた"), "たべる、たべない、たべた"],
  [chatSpeechText("ええ、 そう です。"), "ええそうです。"],
  [speechKana("〜てもいい"), "なになにてもいい"],
  // 例句的標點要留下來當停頓（讀音是空的標點分詞、黏在詞後面的標點、冒號）
  [speechKana("", tk([["先生", "先生", "せんせい"], ["、", null, ""], ["この", "この", "この"], ["問題", "問題", "もんだい"], ["を", null, "を"], ["教えて", "教える", "おしえて"], ["ください", "くださる", "ください"], ["。", null, ""]])), "せんせい、このもんだいをおしえてください。"],
  [speechKana("", tk([["先輩、", "先輩", "せんぱい"], ["今度", "今度", "こんど"], ["の", null, "の"], ["試合、", "試合", "しあい"], ["よろしく", "よろしく", "よろしく"], ["お願いします", "お願いする", "おねがいします"], ["。", null, ""]])), "せんぱい、こんどのしあい、よろしくおねがいします。"],
  [speechKana("", tk([["注意", "注意", "ちゅうい"], ["：", null, ""], ["ここ", "ここ", "ここ"], ["は", null, "は"], ["危ない", "危ない", "あぶない"], ["！", null, ""]])), "ちゅうい、ここわあぶない！"],
  [speechKana("", tk([["「", null, ""], ["はい", "はい", "はい"], ["」", null, ""], ["と", null, "と"], ["言った", "言う", "いった"]])), "はいといった"],
  [speechKana("ちゅうい： ここ は あぶない"), "ちゅうい、ここわあぶない"],
  [speechKana(patternReading("〜てもいい", "て も いい")), "なになにてもいい"],
  [speechKana("～ても いい"), "なになにてもいい"],
  [chatSpeechText("「〜てもいい」 は きょか だ よ〜"), "なになにてもいいわきょかだよ"],
  [chatSpeechText("| 〜たら | もし |"), "なになにたら、もし。"],
];
sp.forEach(([got, want], i) => cases.push([`speech ${i}`, [{ t: got }], want]));
const T = [{ ja: "明日", reading: "あした" }, { ja: "学校", reading: "がっこう" }, { ja: "行きます", reading: "いきます" }, { ja: "先生", reading: "せんせい" }];
cases.push(["chat jaSpans", annotate("明日、学校に行きます。問ZAKO先生嗎？", T, { jaSpans: true }), "明日[あした]、学校[がっこう]に行[い]きます。問ZAKO先生嗎？"]);
cases.push(["no jaSpans", annotate("明日、学校に行きます。", T), "明日、学校に行[い]きます。"]);
// AI 沒給讀音時的備援：訓讀（験す）與辭典讀音
addKnownReadings({ 試験: "しけん", 受ける: "うける", 勉強: "べんきょう" });
cases.push(["kun 験す", annotate("「試験」由「試す」與「験す」組成", [{ ja: "試験", reading: "しけん" }, { ja: "試す", reading: "ためす" }]), "「試験[しけん]」由「試[ため]す」與「験[ため]す」組成"]);
cases.push(["kun inflect", annotate("「試した」「受けて」", []), "「試[ため]した」「受[う]けて」"]);
cases.push(["kun ambiguous 行った", annotate("「行った」", []), "「行った」"]);
cases.push(["kun particle 外に", annotate("「外に」", []), "「外に」"]);
cases.push(["chinese untouched", annotate("中文通常說「考試」", []), "中文通常說「考試」"]);
cases.push(["dict in ja", fallbackRuby("試験を受ける"), "試験[しけん]を受[う]ける"]);
cases.push(["dict する", annotate("「勉強する」", []), "「勉強[べんきょう]する」"]);
cases.push(["上がる", [{ t: kunStem("上", "がる") ?? "-" }], "あ"]);
let bad = 0;
for (const [n, got, want] of cases) { const s = show(got); const ok = s === want; if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", n, s); }
process.exit(bad ? 1 : 0);
