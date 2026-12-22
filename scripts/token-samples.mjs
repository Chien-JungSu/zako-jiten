const tk = (s) => s; // plain strings
export const wordCore = `{"kind":"word","direction":"日 → 中","headword":"入れる","reading":"いれる","accent":0,"pos":"一段動詞（他動詞）","jlpt":"N5","meaning":"放進；裝入；加入；打開（電源）","title_source":null,"tags":[],"special_note":null,"note_terms":[],"input_correction":null}`;
export const wordDetail = [
`{"type":"explanation","text":"「入れる」是把東西從外面放到某個範圍裡面，最基本的用法是「〜に〜を入れる」（把〜放進〜）。也能用在抽象的「加入」，例如把人加進團體、把意見加進計畫；打開電源、泡茶、打電話給人也常用它。","terms":[{"ja":"入れる","reading":"いれる"}]}`,
`{"type":"forms","items":[{"name":"原形","ja":"入れる","reading":"いれる","zh":"辭書形，放進"},{"name":"ます形","ja":"入れます","reading":"いれます","zh":"禮貌說法"},{"name":"て形","ja":"入れて","reading":"いれて","zh":"連接、請求（入れてください）"},{"name":"た形","ja":"入れた","reading":"いれた","zh":"過去，放進了"},{"name":"ない形","ja":"入れない","reading":"いれない","zh":"否定，不放"},{"name":"なかった形","ja":"入れなかった","reading":"いれなかった","zh":"過去否定，沒有放"},{"name":"可能形","ja":"入れられる","reading":"いれられる","zh":"能放進"},{"name":"意向形","ja":"入れよう","reading":"いれよう","zh":"放進去吧"}]}`,
`{"type":"kanji","items":[{"char":"入","on":["にゅう"],"kun":["い.る","い.れる","はい.る"],"meaning":"進入、放入"}]}`,
`{"type":"examples","items":[{"ja":"コップに水を入れてください。","reading":"こっぷ に みず を いれて ください","zh":"請把水倒進杯子裡。","tokens":[{"text":"コップ","lemma":"コップ","reading":"こっぷ"},{"text":"に","lemma":null,"reading":"に"},{"text":"水","lemma":"水","reading":"みず"},{"text":"を","lemma":null,"reading":"を"},{"text":"入れて","lemma":"入れる","reading":"いれて"},{"text":"ください","lemma":"くださる","reading":"ください"},{"text":"。","lemma":null,"reading":""}]},{"ja":"かばんに本を入れました。","reading":"かばん に ほん を いれました","zh":"把書放進了包包。","tokens":[{"text":"かばん","lemma":"かばん","reading":"かばん"},{"text":"に","lemma":null,"reading":"に"},{"text":"本","lemma":"本","reading":"ほん"},{"text":"を","lemma":null,"reading":"を"},{"text":"入れました","lemma":"入れる","reading":"いれました"},{"text":"。","lemma":null,"reading":""}]},{"ja":"先輩、私もチームに入れてもらえませんか。","reading":"せんぱい わたし も ちーむ に いれて もらえません か","zh":"學長，可以讓我也加入隊伍嗎？","tokens":[{"text":"先輩","lemma":"先輩","reading":"せんぱい"},{"text":"、","lemma":null,"reading":""},{"text":"私","lemma":"私","reading":"わたし"},{"text":"も","lemma":null,"reading":"も"},{"text":"チーム","lemma":"チーム","reading":"ちーむ"},{"text":"に","lemma":null,"reading":"に"},{"text":"入れて","lemma":"入れる","reading":"いれて"},{"text":"もらえません","lemma":"もらう","reading":"もらえません"},{"text":"か","lemma":null,"reading":"か"},{"text":"。","lemma":null,"reading":""}]}]}`,
`{"type":"synonyms","items":[{"ja":"しまう","reading":"しまう","diff":"收好、收起來，重點在整理歸位","terms":[]},{"ja":"詰める","reading":"つめる","diff":"塞滿、裝滿，強調裝得很緊","terms":[{"ja":"詰める","reading":"つめる"}]}]}`,
`{"type":"antonyms","items":[{"ja":"出す","reading":"だす","diff":"拿出來，和「入れる」方向相反","terms":[{"ja":"出す","reading":"だす"}]}]}`,
`{"type":"related","items":[{"ja":"入る","reading":"はいる","note":"自動詞版本：自己進入"},{"ja":"入口","reading":"いりぐち","note":"同字族：入口"},{"ja":"お茶を入れる","reading":"おちゃをいれる","note":"泡茶的固定說法"}]}`,
`{"type":"collocations","items":[{"ja":"電源を入れる","reading":"でんげんをいれる","zh":"打開電源"},{"ja":"お茶を入れる","reading":"おちゃをいれる","zh":"泡茶"},{"ja":"力を入れる","reading":"ちからをいれる","zh":"用力；下功夫"},{"ja":"連絡を入れる","reading":"れんらくをいれる","zh":"聯絡一下"}]}`,
`{"type":"tip","text":"「入れる」是他動詞，要用「を」；自己進去用自動詞「入る」（部屋に入る）。兩個漢字一樣，別搞混。","terms":[{"ja":"入る","reading":"はいる"},{"ja":"部屋に入る","reading":"へやにはいる"}]}`,
].join("\n");
export const sentenceCore = `{"kind":"sentence","direction":"日 → 中","japanese":"明日は雨が降るかもしれないので、傘を持って行きます。","chinese":"明天可能會下雨，所以我會帶傘去。","tokens":[{"text":"明日","lemma":"明日","reading":"あした"},{"text":"は","lemma":null,"reading":"は"},{"text":"雨","lemma":"雨","reading":"あめ"},{"text":"が","lemma":null,"reading":"が"},{"text":"降る","lemma":"降る","reading":"ふる"},{"text":"かもしれない","lemma":null,"reading":"かもしれない"},{"text":"ので","lemma":null,"reading":"ので"},{"text":"、","lemma":null,"reading":""},{"text":"傘","lemma":"傘","reading":"かさ"},{"text":"を","lemma":null,"reading":"を"},{"text":"持って","lemma":"持つ","reading":"もって"},{"text":"行きます","lemma":"行く","reading":"いきます"},{"text":"。","lemma":null,"reading":""}],"reading":"あした は あめ が ふる かもしれない ので かさ を もって いきます","romaji":"ashita wa ame ga furu kamoshirenai node, kasa o motte ikimasu.","alternative":"明天說不定會下雨，我帶把傘出門。","correction":null,"tags":[],"special_note":null,"note_terms":[]}`;
export const sentenceDetail = [
`{"type":"breakdown","items":[{"ja":"明日は","zh":"明天","note":"は 提示主題，念わ"},{"ja":"雨が降る","zh":"下雨","note":"日文說「雨降下來」"},{"ja":"かもしれない","zh":"可能會","note":"表示推測，把握大約一半"},{"ja":"ので","zh":"因為","note":"說明理由，語氣比から客觀"},{"ja":"傘を持って行きます","zh":"帶傘去","note":"持って行く＝帶著去"}],"terms":[{"ja":"降る","reading":"ふる"},{"ja":"持って行く","reading":"もっていく"}]}`,
`{"type":"grammar","items":[{"pattern":"〜かもしれない","jlpt":"N4","explain":"可能～、說不定～，接在動詞普通形、名詞後面。","example":"明日は雨が降るかもしれない。","terms":[]},{"pattern":"〜ので","jlpt":"N4","explain":"因為～所以，用在說明客觀理由，比「から」柔和有禮貌。","example":"雨なので、家にいます。","terms":[{"ja":"家","reading":"いえ"}]},{"pattern":"〜て行く","jlpt":"N4","explain":"做了某事再去；持って行く是帶著東西去。","example":"お弁当を持って行く。","terms":[{"ja":"お弁当","reading":"おべんとう"}]}]}`,
`{"type":"nuance","text":"整句是很自然的日常說法，「かもしれないので」語氣溫和，用來向別人說明自己為什麼帶傘。對朋友可以說「傘持ってく」。","terms":[{"ja":"傘","reading":"かさ"}]}`,
].join("\n");
export const grammarCore = `{"kind":"grammar","direction":"日 → 中","pattern":"〜てもいい","reading":"て も いい","jlpt":"N5","meaning":"可以～；～也沒關係","connection":"動詞て形＋もいい／い形容詞くて＋もいい／名詞・な形容詞で＋もいい","tags":[],"special_note":null,"note_terms":[],"input_correction":null}`;
export const grammarDetail = [
`{"type":"explanation","text":"表示允許或許可：「做～也可以」。問句「〜てもいいですか」是請求許可，回答用「はい、いいですよ」或「すみません、ちょっと…」。","terms":[]}`,
`{"type":"formation","items":[{"kind":"動詞","rule":"て形＋もいい","ja":"食べてもいい","reading":"たべて も いい","zh":"可以吃"},{"kind":"い形容詞","rule":"〜くて＋もいい","ja":"高くてもいい","reading":"たかくて も いい","zh":"貴一點也沒關係"},{"kind":"な形容詞","rule":"〜で＋もいい","ja":"静かでもいい","reading":"しずか で も いい","zh":"安靜也可以"},{"kind":"名詞","rule":"〜で＋もいい","ja":"明日でもいい","reading":"あした で も いい","zh":"明天也可以"}]}`,
`{"type":"examples","items":[{"ja":"ここで写真を撮ってもいいですか。","reading":"ここ で しゃしん を とって も いい です か","zh":"可以在這裡拍照嗎？","tokens":[{"text":"ここ","lemma":"ここ","reading":"ここ"},{"text":"で","lemma":null,"reading":"で"},{"text":"写真","lemma":"写真","reading":"しゃしん"},{"text":"を","lemma":null,"reading":"を"},{"text":"撮って","lemma":"撮る","reading":"とって"},{"text":"も","lemma":null,"reading":"も"},{"text":"いい","lemma":"いい","reading":"いい"},{"text":"です","lemma":null,"reading":"です"},{"text":"か","lemma":null,"reading":"か"},{"text":"。","lemma":null,"reading":""}]},{"ja":"窓を開けてもいいですよ。","reading":"まど を あけて も いい です よ","zh":"可以開窗喔。","tokens":[{"text":"窓","lemma":"窓","reading":"まど"},{"text":"を","lemma":null,"reading":"を"},{"text":"開けて","lemma":"開ける","reading":"あけて"},{"text":"も","lemma":null,"reading":"も"},{"text":"いい","lemma":"いい","reading":"いい"},{"text":"です","lemma":null,"reading":"です"},{"text":"よ","lemma":null,"reading":"よ"},{"text":"。","lemma":null,"reading":""}]},{"ja":"安くなくてもいい。","reading":"やすく なくて も いい","zh":"不便宜也沒關係。","tokens":[{"text":"安く","lemma":"安い","reading":"やすく"},{"text":"なくて","lemma":"ない","reading":"なくて"},{"text":"も","lemma":null,"reading":"も"},{"text":"いい","lemma":"いい","reading":"いい"},{"text":"。","lemma":null,"reading":""}]}]}`,
`{"type":"similar","items":[{"pattern":"〜てはいけない","relation":"相反","diff":"不可以～，禁止"},{"pattern":"〜なくてもいい","relation":"相近","diff":"不～也可以，不必～"}]}`,
`{"type":"tip","text":"請求許可時加「ですか」比較有禮貌；對長輩可說「〜てもよろしいですか」。","terms":[]}`,
].join("\n");
export const reco = `{"words":["片付ける","並べる","置く","運ぶ","詰める","しまう","渡す","戻す"]}`;
export const chatQ = "「入れる」和「入る」差在哪裡？";
export const chatReply = `ふふん，這個很多人會搞混喔。

〖入れる〗是「把東西放進去」，一定有個被放的東西，用「を」：〖かばんに本を入れる〗（把書放進包包）。
〖入る〗是「自己進去」，主角自己移動，用「に」或「が」：〖部屋に入る〗（進房間）。

| 詞 | 誰在動 | 例句 |
|---|---|---|
| 〖入れる〗 | 把別的東西放進去 | 〖コップに水を入れる〗 |
| 〖入る〗 | 自己進去 | 〖お風呂に入る〗 |

簡單記：看得到「を＋東西」就用〖入れる〗；主詞自己進去就用〖入る〗。〖お風呂に入る〗是「去泡澡」，很常用喔。
@@讀音@@[{"ja":"入れる","reading":"いれる"},{"ja":"入る","reading":"はいる"},{"ja":"かばんに本を入れる","reading":"かばんにほんをいれる"},{"ja":"部屋に入る","reading":"へやにはいる"},{"ja":"コップに水を入れる","reading":"こっぷにみずをいれる"},{"ja":"お風呂に入る","reading":"おふろにはいる"}]`;
export const jaVersion = `{"ja":"ふふん、これはよく混同されますね。\\n\\n「入れる」は「物を中に入れる」こと。入れられる物が必ずあって、「を」を使います：かばんに本を入れる。\\n「入る」は「自分が中に入る」こと。主語自身が動くので「に」や「が」を使います：部屋に入る。\\n\\n| 言葉 | 動くのは | 例文 |\\n|---|---|---|\\n| 入れる | ほかの物を入れる | コップに水を入れる |\\n| 入る | 自分が入る | お風呂に入る |\\n\\n覚え方：「を＋物」があれば入れる、自分が入るなら入る。お風呂に入るは「お風呂に浸かる」の意味で、よく使いますよ。","speech":["ふふん、これ わ よく まちがえる ところ だね。","いれる わ、もの を なか に いれる こと。","だから かならず を を つかう よ。たとえば、かばん に ほん を いれる。","はいる わ、じぶん が なか に はいる こと。","たとえば、へや に はいる。","ひょう で いうと、いれる わ ほか の もの を いれる、れい わ こっぷ に みず を いれる。","はいる わ じぶん が はいる、れい わ おふろ に はいる。","おぼえかた わ かんたん。を と もの が あったら いれる、じぶん が はいる なら はいる。","おふろ に はいる わ、よく つかう から おぼえて ね。"],"terms":[{"ja":"入れる","reading":"いれる"},{"ja":"入る","reading":"はいる"},{"ja":"本","reading":"ほん"},{"ja":"部屋","reading":"へや"},{"ja":"水","reading":"みず"},{"ja":"お風呂","reading":"おふろ"},{"ja":"言葉","reading":"ことば"},{"ja":"例文","reading":"れいぶん"},{"ja":"覚え方","reading":"おぼえかた"},{"ja":"物","reading":"もの"},{"ja":"自分","reading":"じぶん"},{"ja":"主語","reading":"しゅご"},{"ja":"混同","reading":"こんどう"},{"ja":"浸かる","reading":"つかる"}]}`;
export const plan = `{"queries":["晩餐歌","晩餐歌 曲","晩餐歌 中文"]}`;

// 歌詞模式：自編的 54 行歌詞（不是真實歌曲；CI 量到 LRCLIB 上 8 首熱門日文歌的非空白行數中位數 53、平均 57）
const verse = [
  "夜明け前の街を一人で歩いていた",
  "冷たい風が君の名前を運んでくる",
  "あの日交わした約束を覚えてる？",
  "言えなかった言葉が胸の奥で揺れる",
  "信号が青に変わっても動けなくて",
  "ポケットの中で握りしめた切符",
];
const chorus = [
  "もう一度だけ君に会いたい",
  "星が消えても忘れないよ",
  "遠く離れた空の下で",
  "同じ月を見上げているなら",
  "この歌が届くまで歌い続ける",
];
const verse2 = [
  "季節は何度も通り過ぎていった",
  "笑い方さえ少し変わってしまった",
  "それでも窓を開けるたびに思い出す",
  "君がくれた小さな勇気のこと",
  "傷ついた夜も無駄じゃなかったと",
  "今ならきっと言える気がするんだ",
];
const bridge = ["怖くてもいい", "迷ってもいい", "君のままで笑っていて", "明日の向こうで待ってるから"];
export const lyricLines = [...verse, ...chorus, ...verse2, ...chorus, ...bridge, ...chorus, ...verse, ...chorus, ...bridge, ...chorus, ...chorus.slice(0, 3)];
// 逐行翻譯的輸出：只有中文（讀音、分詞由本機形態素解析產生）；特殊念法才附 yomi
export const lyricLineOut = [
`{"type":"line","i":0,"zh":"黎明前獨自走在街上"}`,
`{"type":"line","i":6,"zh":"好想再見你一面"}`,
`{"type":"line","i":21,"zh":"害怕也沒關係"}`,
];
export const lyricAlignOut = `{"zh":["黎明","前",null,"街上",null,"獨自",null,"走",null,null,null]}`;
export const lyricId = `{"title":"夜に駆ける","title_reading":"よるにかける","artist":"YOASOBI","alt_titles":["Yoru ni Kakeru","Racing into the Night"],"title_zh":"向夜晚奔去","title_source":"common","note":"YOASOBI 2019 年的出道曲，改編自網路小說。","found":true}`;
// 整理拆成四個小請求（2026-12-15 notes 修復）：每段各自一個 JSON 物件
export const lyricSummary = `{"text":"這首歌寫的是和重要的人分開之後，主角在黎明前的街上想起對方。\\n前半段是說不出口的話和停在原地的自己；副歌反覆「想再見一面」，用同一個月亮連起兩個人。\\n最後一段從後悔轉成接受，告訴對方害怕、迷惘都沒關係，自己會在明天等著。","terms":[{"ja":"会いたい","reading":"あいたい"}]}`;
export const lyricPoints = `{"items":[{"text":"副歌的「〜たい」是自己想做的事，對別人的願望要用「〜たがる」。","terms":[]},{"text":"「〜ても」前後意思相反：「星が消えても」＝就算星星消失。","terms":[{"ja":"消える","reading":"きえる"}]},{"text":"歌詞常省略主語，看動詞和語氣判斷是誰。","terms":[]},{"text":"「君」「僕」是歌詞常見的你我，日常對長輩不要用。","terms":[{"ja":"君","reading":"きみ"},{"ja":"僕","reading":"ぼく"}]}],"terms":[]}`;
export const lyricVocab = `{"items":[{"word":"夜明け","reading":"よあけ","meaning":"黎明、天亮前","jlpt":"N2","line":"夜明け前の街を一人で歩いていた","note":"常用來象徵新的開始","terms":[]},{"word":"約束","reading":"やくそく","meaning":"約定","jlpt":"N4","line":"あの日交わした約束を覚えてる？","note":"「約束を交わす」是互相約定","terms":[]},{"word":"握りしめる","reading":"にぎりしめる","meaning":"緊緊握住","jlpt":"N2","line":"ポケットの中で握りしめた切符","note":"比「握る」更用力","terms":[]},{"word":"見上げる","reading":"みあげる","meaning":"抬頭看","jlpt":"N3","line":"同じ月を見上げているなら","note":"","terms":[]},{"word":"届く","reading":"とどく","meaning":"傳到、送達","jlpt":"N3","line":"この歌が届くまで歌い続ける","note":"心意或聲音傳到對方那裡","terms":[]},{"word":"季節","reading":"きせつ","meaning":"季節","jlpt":"N4","line":"季節は何度も通り過ぎていった","note":"","terms":[]},{"word":"勇気","reading":"ゆうき","meaning":"勇氣","jlpt":"N3","line":"君がくれた小さな勇気のこと","note":"","terms":[]},{"word":"無駄","reading":"むだ","meaning":"白費、沒用","jlpt":"N3","line":"傷ついた夜も無駄じゃなかったと","note":"「無駄じゃない」＝不是白費的","terms":[]}],"terms":[]}`;
export const lyricGrammar = `{"items":[{"pattern":"〜ていた","explain":"過去持續的動作或狀態，這裡是「當時正走著」。","jlpt":"N5","line":"夜明け前の街を一人で歩いていた","zh":"黎明前獨自走在街上","terms":[]},{"pattern":"〜たい","explain":"表示自己想做某事。","jlpt":"N5","line":"もう一度だけ君に会いたい","zh":"好想再見你一面","terms":[]},{"pattern":"〜ても","explain":"即使～也，前後是相反的情況。","jlpt":"N4","line":"星が消えても忘れないよ","zh":"就算星星消失也不會忘記","terms":[]},{"pattern":"〜まで","explain":"直到某個時間點為止。","jlpt":"N5","line":"この歌が届くまで歌い続ける","zh":"我會一直唱到這首歌傳到你那裡","terms":[]},{"pattern":"〜てしまう","explain":"表示完全變成某狀態，常帶遺憾。","jlpt":"N4","line":"笑い方さえ少し変わってしまった","zh":"連笑的方式都變了一點","terms":[]},{"pattern":"〜てもいい","explain":"～也沒關係，用來安慰對方。","jlpt":"N5","line":"怖くてもいい","zh":"害怕也沒關係","terms":[]}],"terms":[]}`;
// 舊版（一次寫完三段）的輸出範例，留著對照
export const lyricNotes = [
`{"type":"summary","text":"這首歌寫的是和重要的人分開之後，主角在黎明前的街上想起對方。\\n前半段是說不出口的話和停在原地的自己；副歌反覆「想再見一面」，用同一個月亮連起兩個人。\\n最後一段從後悔轉成接受，告訴對方害怕、迷惘都沒關係，自己會在明天等著。"}`,
`{"type":"vocab","items":[{"word":"夜明け","reading":"よあけ","meaning":"黎明、天亮前","jlpt":"N2","line":"夜明け前の街を一人で歩いていた","note":"常用來象徵新的開始"},{"word":"約束","reading":"やくそく","meaning":"約定","jlpt":"N4","line":"あの日交わした約束を覚えてる？","note":"「約束を交わす」是互相約定"},{"word":"握りしめる","reading":"にぎりしめる","meaning":"緊緊握住","jlpt":"N2","line":"ポケットの中で握りしめた切符","note":"比「握る」更用力"},{"word":"見上げる","reading":"みあげる","meaning":"抬頭看","jlpt":"N3","line":"同じ月を見上げているなら","note":""},{"word":"届く","reading":"とどく","meaning":"傳到、送達","jlpt":"N3","line":"この歌が届くまで歌い続ける","note":"心意或聲音傳到對方那裡"},{"word":"季節","reading":"きせつ","meaning":"季節","jlpt":"N4","line":"季節は何度も通り過ぎていった","note":""},{"word":"勇気","reading":"ゆうき","meaning":"勇氣","jlpt":"N3","line":"君がくれた小さな勇気のこと","note":""},{"word":"無駄","reading":"むだ","meaning":"白費、沒用","jlpt":"N3","line":"傷ついた夜も無駄じゃなかったと","note":"「無駄じゃない」＝不是白費的"}]}`,
`{"type":"grammar","items":[{"pattern":"〜ていた","explain":"過去持續的動作或狀態，這裡是「當時正走著」。","jlpt":"N5","line":"夜明け前の街を一人で歩いていた","zh":"黎明前獨自走在街上"},{"pattern":"〜たい","explain":"表示自己想做某事。","jlpt":"N5","line":"もう一度だけ君に会いたい","zh":"好想再見你一面"},{"pattern":"〜ても","explain":"即使～也，前後是相反的情況。","jlpt":"N4","line":"星が消えても忘れないよ","zh":"就算星星消失也不會忘記"},{"pattern":"〜まで","explain":"直到某個時間點為止。","jlpt":"N5","line":"この歌が届くまで歌い続ける","zh":"我會一直唱到這首歌傳到你那裡"},{"pattern":"〜てしまう","explain":"表示完全變成某狀態，常帶遺憾。","jlpt":"N4","line":"笑い方さえ少し変わってしまった","zh":"連笑的方式都變了一點"},{"pattern":"〜てもいい","explain":"～也沒關係，用來安慰對方。","jlpt":"N5","line":"怖くてもいい","zh":"害怕也沒關係"}]}`,
].join("\n");

// JLPT 模擬考單題範例輸出（量測時依各科配比估算）
export const examVocabOne = `{"type":"question","id":"v1","qtype":"kanji_reading","prompt":"請選出【　】裡漢字的正確平假名讀音。","stem":"あしたは【早い】時間におきます。","target":"早い","options":["はやい","おそい","ながい","あまい"],"answer":0,"stem_zh":"明天要早點起床。","explain":"「早い」念「はやい」，表示時間早；「おそい」是「遅い」（晚）、「ながい」是「長い」（長）、「あまい」是「甘い」（甜）。","terms":[{"ja":"早い","reading":"はやい"}]}`;
export const examGrammarOne = `{"type":"question","id":"g1","qtype":"star_order","prompt":"重組四個選項填入空格，選出落在「★」位置的選項。","stem":"つくえの うえに ＿＿　＿＿　＿★＿　＿＿ あります。","options":["が","ほん","さんさつ","の"],"answer":2,"order":[1,3,0,2],"star_pos":2,"assembled":"つくえの うえに ほん の が さんさつ あります。","stem_zh":"桌上有三本書。","explain":"數量詞放在助詞後，先說「ほんが」、再接「さんさつ」。","grammar_point":{"pattern":"〜が〜あります","jlpt":"N5","explain":"表示某處有某物。"},"terms":[]}`;
export const examReadingPassage = `{"type":"passage","id":"rp1","kind":"short","title":"図書館の知らせ","text":"来週の月曜日は休館日です。本を返したい人は、入口の横にあるポストに入れてください。火曜日から通常通り開きます。","zh":"下週一是休館日。想還書的人請投入入口旁的還書箱。週二起照常開館。"}`;
export const examReadingOne = `{"type":"question","id":"r1","qtype":"reading_short","passage_id":"rp1","prompt":"讀完文章後回答問題。","stem":"月曜日に本を返したいとき、どうしますか。","options":["入口の横のポストに入れます。","火曜日まで待ちます。","電話をかけます。","図書館の中に入ります。"],"answer":0,"stem_zh":"週一想還書時該怎麼辦？","explain":"文中明寫「入口の横にあるポストに入れてください」，因此選 1。","terms":[]}`;
export const examListeningOne = `{"type":"question","id":"l1","qtype":"listen_task","prompt":"聽完對話與提問後，選出正確答案。","situation":"会社で男の人と女の人が話しています。","dialogue":[{"speaker":"female","text":"田中さん、会議の資料はもうできましたか。","reading":"たなかさん、かいぎのしりょうはもうできましたか。","zh":"田中先生，會議資料做好了嗎？"},{"speaker":"male","text":"はい、できました。今からコピーしてきます。","reading":"はい、できました。いまからコピーしてきます。","zh":"好了，我現在去影印。"}],"spoken_question":{"text":"男の人はこれから何をしますか。","reading":"おとこのひとはこれからなにをしますか。","zh":"男人接下來要做什麼？"},"options":["資料をコピーします。","会議室を掃除します。","電話をかけます。","資料を作ります。"],"voice_options":null,"answer":0,"stem_zh":"男人接下來要做什麼？","explain":"男生說「今からコピーしてきます」，所以選 1。","terms":[]}`;
export const examReview = `{"summary":"ふふん，N5 完整模擬考考完了呢！語彙和聽解表現不錯，文法重組稍微粗心了一點，多練幾題馬上就上手囉。","strengths":["漢字讀音掌握度高","聽解重點抓得很準"],"weaknesses":["句子重組（★）容易搞錯助詞順序"],"next_steps":["先重練這次標記和答錯的文法題","用查辭典複習助詞「が」「を」「に」的差別"],"terms":[{"ja":"助詞","reading":"じょし"}]}`;

