// 振假名對齊的回歸檢查：npm run check:furigana
import { romaji, furigana, annotate, readingFits, addKnownReadings, fallbackRuby, kunStem } from "../src/lib/furigana";
import { lineRomaji } from "../src/lib/lineRomaji";
import { resolveLineKana } from "../src/lib/examAudio";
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
  // 數字＋助數詞：數字不標，助數詞照樣標（8.8畳 原本整個不標）
  ["8.8畳", furigana("8.8畳", "はってんはちじょう"), "8.8畳[じょう]"],
  ["8月", furigana("8月", "はちがつ"), "8月[がつ]"],
  ["7月", furigana("7月", "しちがつ"), "7月[がつ]"],
  ["12月", furigana("12月", "じゅうにがつ"), "12月[がつ]"],
  ["100回", furigana("100回", "ひゃっかい"), "100回[かい]"],
  ["1人", furigana("1人", "ひとり"), "1人[り]"],
  ["8畳", furigana("8畳", "はちじょう"), "8畳[じょう]"],
  ["８畳", furigana("８畳", "はちじょう"), "８畳[じょう]"],
  ["1人", furigana("1人", "ひとり"), "1人[り]"],
  ["10人", furigana("10人", "じゅうにん"), "10人[にん]"],
  ["1本", furigana("1本", "いっぽん"), "1本[ぽん]"],
  ["1,000円", furigana("1,000円", "せんえん"), "1,000円[えん]"],
  ["3人目", furigana("3人目", "さんにんめ"), "3人目[にんめ]"],
  ["第3話", furigana("第3話", "だいさんわ"), "第[だい]3話[わ]"],
  ["2.5次元", furigana("2.5次元", "にてんごじげん"), "2.5次元[じげん]"],
  ["美味しくて", furigana("美味しくて", "おいしくて"), "美味[おい]しくて"],
  ["8畳 wrong", furigana("8畳", "あいう"), "8畳"],
];
const fits: [string, string, boolean][] = [
  ["勉強", "きょう", false], ["勉強", "べんきょう", true], ["田舎", "いなか", true], ["今日", "きょう", true], ["大人", "おとな", true],
  ["一人", "ひとり", true], ["明日", "あした", true], ["時計", "とけい", true], ["眼鏡", "めがね", true], ["上手", "じょうず", true],
  ["果物", "くだもの", true], ["部屋", "へや", true], ["お土産", "おみやげ", true], ["入れる", "いれる", true], ["推し", "おし", true],
  ["アズールプロミリア", "アズールプロミリア", true], ["鳴潮", "なしお", true], ["一日", "ついたち", true], ["二十歳", "はたち", true],
  // 特殊讀音與夾英文字母的詞：曾被當成讀音錯誤，每次打開都刪掉重查
  ["美味しい", "おいしい", true], ["流行る", "はやる", true], ["何処", "どこ", true], ["煙草", "たばこ", true], ["真っ赤", "まっか", true],
  ["お祖父さん", "おじいさん", true], ["JR東日本", "ジェイアールひがしにほん", true], ["けいおん！", "けいおん！", true], ["美味しい", "まずい", false],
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
  // 短詞的列舉要停頓，只有感嘆詞才拿掉頓號
  [chatSpeechText("いぬ、 ねこ、 とり です。"), "いぬ、ねこ、とりです。"],
  // 有詞缺讀音：用整句讀音，不能把那個詞吃掉
  [speechKana("たなか さん は にじ に くる", tk([["田中", "田中", ""], ["さん", null, "さん"], ["は", null, "は"], ["2時", null, ""], ["に", null, "に"], ["来る", "来る", "くる"]])), "たなかさんわにじにくる"],
  [speechKana("ははははをみがく", tk([["母", "母", ""], ["は", null, "は"], ["歯", "歯", "は"], ["を", null, "を"], ["磨く", "磨く", "みがく"]])), "ははわはをみがく"],
  [speechKana("コーヒー を のむ", tk([["コーヒー", "コーヒー", ""], ["を", null, "を"], ["飲む", "飲む", "のむ"]])), "コーヒーをのむ"],
  // 聽解：AI 給的讀音優先，分詞只決定助詞
  [resolveLineKana("駅まで十分です。私は行きます。", "えきまでじゅっぷんです。わたしはいきます。", [["駅", "えき", "駅"], ["まで", "まで", null], ["十分", "", "十分"], ["です", "です", null], ["。", "", null], ["私", "わたし", "私"], ["は", "は", null], ["行きます", "いきます", "行く"], ["。", "", null]].map(([t, r, l]) => ({ t: t!, r: r!, l, p: "" }))), "えきまでじゅっぷんです。わたしわいきます。"],
  [resolveLineKana("十分です。", undefined, [["十分", "", "十分"], ["です", "です", null]].map(([t, r, l]) => ({ t: t!, r: r!, l, p: "" }))), ""],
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
// 中文說明誤標振假名（使用者 2026-12-15 規格 G）：同形詞引號、漢字黏假名、中文詞＋假名括號都不標；真正的日文照標
addKnownReadings({ 丈夫: "じょうぶ", 手紙: "てがみ", 開ける: "あける", 説明: "せつめい" });
cases.push(["zh quote in sentence", annotate("跟中文的「勉強」不同，日文是用功", [{ ja: "勉強", reading: "べんきょう" }]), "跟中文的「勉強」不同，日文是用功"]);
cases.push(["zh partial quote", annotate("「他很勉強才答應」", [{ ja: "勉強", reading: "べんきょう" }]), "「他很勉強才答應」"]);
cases.push(["ja quote kana", annotate("例如「勉強する」", [{ ja: "勉強", reading: "べんきょう" }]), "例如「勉強[べんきょう]する」"]);
cases.push(["ja quote phrase", annotate("「手紙を書く」很常用", [{ ja: "手紙", reading: "てがみ" }]), "「手紙[てがみ]を書[か]く」很常用"]);
cases.push(["zh+kana glued", annotate("中文說明開ける是他動詞", []), "中文說明開[あ]ける是他動詞"]);
cases.push(["zh after latin", annotate("ZAKO先生は", []), "ZAKO先生は"]);
cases.push(["zh paren reading", annotate("「約定（やくそく）」是中文", []), "「約定（やくそく）」是中文"]);
cases.push(["ja paren reading known", annotate("「丈夫（じょうぶ）」是結實", []), "「丈夫[じょうぶ]」是結實"]);
cases.push(["jaSpans zh mixed", annotate("這是中文的說法，学校に行く", T, { jaSpans: true }), "這是中文的說法，学校[がっこう]に行く"]);
cases.push(["example sentence ja", fallbackRuby("手紙を開ける"), "手紙[てがみ]を開[あ]ける"]);
// 歌詞羅馬拼音的促音（使用者 2026-12-15〈だって僕は〉實例）：分詞用 IPADIC 實際切法
const lr = (a: [string, string, string?][]) => [{ t: lineRomaji(a.map(([text, reading, pos]) => ({ text, reading, lemma: null, pos }))) ?? "(null)" }];
const R: [string, [string, string, string?][], string][] = [
  ["寒かった", [["少し", "すこし"], ["寒かっ", "さむかっ"], ["た", "た", "助動詞"], ["な", "な", "助詞"]], "sukoshi samukatta na"],
  ["だっけ", [["震え", "ふるえ"], ["て", "て", "助詞"], ["い", "い"], ["た", "た", "助動詞"], ["ん", "ん"], ["だ", "だ", "助動詞"], ["っけ", "っけ", "助詞"]], "furue te i ta n dakke"],
  ["空回って", [["空", "そら"], ["回っ", "まわっ"], ["て", "て", "助詞"]], "sora mawatte"],
  ["そうだったな", [["そう", "そう"], ["だっ", "だっ", "助動詞"], ["た", "た", "助動詞"], ["な", "な", "助詞"]], "sou datta na"],
  ["思ってた", [["思っ", "おもっ"], ["て", "て"], ["た", "た", "助動詞"]], "omotte ta"],
  ["話そう", [["話そ", "はなそ"], ["う", "う", "助動詞"]], "hanasou"],
  ["促音＋空白", [["だっ", "だっ", "助動詞"], [" ", ""], ["た", "た", "助動詞"]], "datta"],
  ["促音＋標點", [["あっ", "あっ", "感嘆詞"], ["、", ""], ["そう", "そう"], ["か", "か", "助詞"]], "a' sou ka"],
  ["促音＋英文", [["あっ", "あっ", "感嘆詞"], [" ", ""], ["Yeah", ""]], "a' Yeah"],
  ["行尾促音", [["えっ", "えっ", "感嘆詞"]], "e'"],
  ["促音＋は", [["だっ", "だっ"], ["は", "は", "助詞"]], "da' wa"],
  ["讀音缺促音", [["ずっと", "ずと"]], "(null)"],
  ["詞內促音", [["ずっと", "ずっと"], ["、", ""], ["しっかり", "しっかり"], ["がっこう", "がっこう"], ["いっしょ", "いっしょ"], ["ちょっと", "ちょっと"], ["やっぱり", "やっぱり"], ["びっくり", "びっくり"], ["カップ", "カップ"], ["ベッド", "ベッド"], ["こんな", "こんな"]], "zutto shikkari gakkou issho chotto yappari bikkuri kappu beddo konna"],
  ["促音接母音", [["あっあ", "あっあ"]], "a'a"],
  // 2026-12-16 切詞改成合併活用鏈後的分詞（寒かった、だった 整個是一個詞）
  ["合併 寒かった", [["少し", "すこし"], ["寒かった", "さむかった"], ["な", "な", "助詞"]], "sukoshi samukatta na"],
  ["合併 だった", [["そう", "そう"], ["だった", "だった", "助動詞"], ["な", "な", "助詞"]], "sou datta na"],
  ["合併 空回って", [["空回って", "からまわって"]], "karamawatte"],
  ["合併 行ってしまった", [["行ってしまった", "いってしまった"], ["の", "の", "助詞"]], "itteshimatta no"],
  ["合併 だっけ", [["震えていた", "ふるえていた"], ["ん", "ん"], ["だ", "だ", "助動詞"], ["っけ", "っけ", "助詞"]], "furueteita n dakke"],
];
cases.push(["romaji spaced", [{ t: romaji("いま だっ た し、 そう だ っけ") }], "Ima datta shi、 sou dakke"]);
for (const [n, a, want] of R) cases.push([`romaji ${n}`, lr(a), want]);
cases.push(["romaji 英文縮寫與數字", lr([["I'm", ""], [" ", ""], ["100", ""], ["%", ""], ["本気", "ほんき"]]), "I'm 100 honki"]);
let bad = 0;
for (const [n, got, want] of cases) { const s = show(got); const ok = s === want; if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", n, s); }
process.exit(bad ? 1 : 0);
