import type { RubyPart } from "./kana";

// 振假名不讓 AI 手寫標記，而是由「原文＋整體讀音」用程式對齊：
// 假名部分必須逐字對上讀音，漢字部分才分到剩下的讀音，對不上就不標（寧缺勿錯）。

import INITIALS from "../data/kanjiInitials.json";
import KUN from "../data/kanjiKun.json";

const initials = INITIALS as Record<string, string>;
const kunList = KUN as Record<string, string>;

// 熟字訓或特殊讀音常見詞的第一個字（KANJIDIC 沒列出的讀音開頭）
const EXTRA: Record<string, string> = {
  腹: "な", 部: "へ", 下: "へ", 土: "み", 果: "く", 紅: "も", 二: "は", 七: "た", 梅: "つ", 為: "か",
  相: "す", 素: "し", 欠: "あ", 玄: "く", 竹: "し", 大: "や", 息: "む", 今: "けき", 昨: "き", 一: "おつ", 母: "か",
  父: "と", 兄: "に", 姉: "ね", 叔: "お", 伯: "お", 時: "し", 雪: "な", 五: "さう", 田: "い", 眼: "め",
  海: "あ", 乳: "う", 小: "あ", 心: "こ", 足: "た", 三: "し", 八: "や", 百: "や", 真: "ま", 白: "し",
  若: "わ", 早: "さ", 河: "か", 草: "ぞ", 寄: "よ", 景: "け", 浴: "ゆ", 硫: "い", 意: "い",
};

/** 補充的熟字訓與特殊讀音（美味しい、何処、流行る、煙草…）：沒有列出來時，這些詞會被當成讀音錯誤，不標振假名、打開就重查。 */
const EXTRA_WORDS: Record<string, string> = {
  昨: "ゆ", 美: "お", 従: "い", 微: "ほま", 所: "せ", 流: "はさ", 清: "す", 赤: "か", 青: "さ", 台: "せ", 火: "や", 団: "う",
  何: "どい", 一: "ち", 如: "いど", 蒲: "た", 向: "ひ", 紫: "あ", 百: "ゆ", 海: "えの", 玩: "お", 煙: "た", 珈: "こ", 硝: "か",
  麦: "ひ", 貴: "あ", 胡: "あき", 南: "か", 茄: "な", 老: "し", 生: "あ", 狼: "う", 黄: "た", 陽: "か", 山: "たわ", 神: "み",
  案: "か", 秋: "さ", 曾: "ひ", 祖: "しは", 巡: "ま", 可: "お", 似: "え", 刺: "い", 不: "ま", 永: "と", 強: "ね", 熱: "ほ",
  土: "も", 草: "わ", 母: "お", 扇: "あ", 剃: "か", 蒸: "ふ", 鈍: "の", 予: "か", 擦: "か", 斑: "む", 溝: "と", 空: "う",
  華: "き", 詰: "な", 明: "し", 私: "あ", 気: "か", 傾: "な", 禍: "ま", 白: "お",
};
for (const [k, v] of Object.entries(EXTRA_WORDS)) EXTRA[k] = (EXTRA[k] ?? "") + v;

const UNVOICE: Record<string, string> = Object.fromEntries(
  [..."がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ"].map((c, i) => [c, "かきくけこさしすせそたちつてとはひふへほはひふへほ"[i]]),
);
const base = (c: string) => UNVOICE[c] ?? c;

/** 漢字段的讀音第一個假名，必須是第一個漢字可能的讀音開頭（含連濁）。查不到的字不檢查。 */
function plausible(kanji: string, reading: string): boolean {
  const first = [...kanji][0];
  const ok = initials[first];
  if (!ok || !reading) return true;
  if (reading.length > [...kanji].length * 5) return false;
  const c = base(reading[0]);
  return [...ok + (EXTRA[first] ?? "")].some((x) => base(x) === c);
}

const isKanji = (c: string) => /[㐀-鿿豈-﫿々〆ヶ]/.test(c);
const isDigit = (c: string) => /[0-9０-９]/.test(c);
const toHalf = (c: string) => (/[０-９]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 0xfee0) : c);
// 數字念法的第一個假名（第3 不能分成 だ｜いさん）
const DIGIT_INITIALS: Record<string, string> = {
  "0": "ぜれまお", "1": "いひじせ", "2": "にふ", "3": "さみ", "4": "よしす", "5": "ごいこ", "6": "ろむ", "7": "なしひ", "8": "はやほ", "9": "きくこ",
};

export function toHiragana(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/**
 * strict：用在說明文字（annotate）。只有單一漢字段時也檢查讀音開頭，且每個漢字都必須是日文常用／人名用漢字，
 * 避免把「」裡的中文句子（例如「直到你死之前都想談戀愛」）當成日文標上讀音。
 */
/** 整段都是數字的念法（含音便與和語數詞的詞幹） */
const NUMBER_KANA =
  /^(?:ぜろ|れい|いち|いっ|に|さん|よん|よ|し|ご|ろく|ろっ|なな|しち|はち|はっ|きゅう|く|じゅう|じゅっ|じっ|[ひびぴ]ゃ[くっ]|[せぜ]ん|まん|てん|ひと|ふた|みっ|よっ|いつ|むっ|やっ|ここの)+$/;

export function furigana(surface: string, reading: string | null | undefined, strict: boolean | "check" = false): RubyPart[] {
  if (!surface) return [];
  if (!reading || ![...surface].some(isKanji)) return [{ t: surface }];
  // 切成漢字段與非漢字段
  // 數字（8.8畳、3人、１本）：讀音裡有數字的念法，數字本身不標振假名，只分走那一段讀音
  const runs: { t: string; kanji: boolean; num?: boolean }[] = [];
  const cs = [...surface];
  cs.forEach((c, i) => {
    const k = isKanji(c);
    const num = isDigit(c) || (/[.,．，]/.test(c) && isDigit(cs[i - 1] ?? "") && isDigit(cs[i + 1] ?? ""));
    const last = runs[runs.length - 1];
    if (last && last.kanji === k && !!last.num === num) last.t += c;
    else runs.push({ t: c, kanji: k, num: num || undefined });
  });
  const norm = (s: string) => toHiragana(s).replace(/[\s・、。,.!?！？「」『』（）()〜~]/g, "");
  const rd = norm(reading);
  // 讀音必須全是假名：AI 偶爾把中文詞配上漢語拼音（zhídào…），這種一律不標
  if (!/^[ぁ-ゖー]+$/.test(rd)) return [{ t: surface }];
  if (strict === true && [...surface].some((c) => isKanji(c) && c !== "々" && !initials[c] && !EXTRA[c])) return [{ t: surface }];
  // 逐段對齊：假名段必須逐字對上；漢字段由短到長嘗試，有假名夾雜時跳過不合理的讀音（例如「明日友達と東京」
  // 不能讓「東京」分到「もだちととうきょう」）。完全對不上或讀音不合理就整個不標（寧缺勿錯）。
  // 純漢字詞（含熟字訓，例如「田舎」）只有一段，不會錯位，不檢查。
  const check = strict || runs.length > 1;
  const solve = (i: number, pos: number): string[] | null => {
    if (i === runs.length) return pos === rd.length ? [] : null;
    const r = runs[i];
    if (r.num) {
      // 由長到短：數字念法通常比助數詞長，先短會把「はちじょう」切成 は｜ちじょう（畳 也能念ち…）。
      // 後面必須接著漢字段（才有讀音可以分），且整段至少一拍、最多每位數 6 拍
      const max = Math.min([...r.t].length * 6, rd.length - pos);
      const d = DIGIT_INITIALS[toHalf([...r.t][0])] ?? "";
      // 先試剛好是數字念法的長度（8月 はちがつ 是 はち｜がつ，不是 はちが｜つ），都不行才試其他長度
      const lens = Array.from({ length: Math.max(0, max) }, (_, k) => max - k);
      const isNum = (len: number) => NUMBER_KANA.test(rd.slice(pos, pos + len));
      for (const len of [...lens.filter(isNum), ...lens.filter((n) => !isNum(n))]) {
        if (!d.includes(rd[pos])) break;
        const rest = solve(i + 1, pos + len);
        if (rest) return [rd.slice(pos, pos + len), ...rest];
      }
      return null;
    }
    if (!r.kanji) {
      const lit = norm(r.t);
      return rd.startsWith(lit, pos) ? solve(i + 1, pos + lit.length) : null;
    }
    const max = Math.min([...r.t].length * 5, rd.length - pos);
    for (let len = 1; len <= max; len++) {
      const part = rd.slice(pos, pos + len);
      if (check && !plausible(r.t, part)) continue;
      const rest = solve(i + 1, pos + len);
      if (rest) return [part, ...rest];
    }
    return null;
  };
  const got = solve(0, 0);
  if (!got) return [{ t: surface }];
  let g = 0;
  return runs.map((r) => {
    if (r.num) {
      g++;
      return { t: r.t };
    }
    return r.kanji ? { t: r.t, r: got[g++] } : { t: r.t };
  });
}

/**
 * 讀音和漢字對不對得上（每段漢字的讀音開頭都要合理）。用來發現 AI 給錯的讀音，例如「勉強」配「きょう」。
 * 沒有漢字、或夾著英文字母的詞只要求讀音是假名（標點不算）。
 */
export function readingFits(surface: string, reading: string | null | undefined): boolean {
  if (!reading) return false;
  const kana = reading.replace(/[\s\p{P}\p{S}ー]/gu, "");
  // 沒有漢字，或夾著英文字母（JR東日本、SNS疲れ：英文念法沒辦法逐字對）
  if (![...surface].some(isKanji) || /[A-Za-zＡ-Ｚａ-ｚ]/.test(surface)) return /^[ぁ-ゖァ-ヺ]+$/.test(kana);
  return furigana(surface, reading, "check").some((p) => p.r);
}

// ---------- 假名轉羅馬拼音（平文式） ----------

const BASE: Record<string, string> = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", ゐ: "i", ゑ: "e", を: "o", ん: "n",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
  ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o", ゔ: "vu",
};
const YOON: Record<string, string> = { ゃ: "a", ゅ: "u", ょ: "o" };
const VOWEL_EXT: Record<string, string> = { a: "ā", i: "ī", u: "ū", e: "ē", o: "ō" };

export function romaji(kana: string): string {
  // 以空格分詞時，單獨的助詞は／へ念 wa／e
  const PARTICLE: Record<string, string> = { は: "wa", へ: "e", を: "o" };
  // 促音跨空格時（「だっ た」「だ っけ」）兩個詞合成一個再轉，否則促音會掉或和前詞分家（datta、dakke）
  const words: string[] = [];
  for (const w of kana.trim().split(/\s+/)) {
    const prev = words[words.length - 1];
    if (prev !== undefined && ((/[っッ]$/.test(prev) && !PARTICLE[w]) || /^[っッ]/.test(w))) words[words.length - 1] = prev + w;
    else words.push(w);
  }
  const r = words.map((w) => PARTICLE[w] ?? romajiRaw(w)).join(" ");
  return r.charAt(0).toUpperCase() + r.slice(1);
}

/** 整個詞（不是句子）的羅馬拼音：單獨一個「は」「へ」是詞本身（歯 ha、屁 he），不是助詞 wa／e。 */
export function wordRomaji(reading: string): string {
  const r = reading.trim();
  return r === "は" ? "Ha" : r === "へ" ? "He" : romaji(r);
}

function romajiRaw(kana: string): string {
  const s = toHiragana(kana);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const next = s[i + 1];
    if (c === "っ") {
      // 促音：後面接子音就重複子音（ずっと→zutto、ちょっと→chotto）。
      // 後面沒有字（行尾、感嘆的あっ）或接母音、な・ま・ら・わ・や行、ん時是喉塞音，
      // 重複首字母會變成 aaa 這種錯的拼法，一律寫成撇號（あっ→a'），規則固定、不會有時有有時無。
      const nx = romajiSyllable(s, i + 1);
      out += nx && /^[bcdfghjkpstvz]/.test(nx.r) ? (nx.r.startsWith("ch") ? "t" : nx.r[0]) : "'";
      continue;
    }
    if (c === "ー") {
      const v = out.slice(-1);
      out = VOWEL_EXT[v] ? out.slice(0, -1) + VOWEL_EXT[v] : out;
      continue;
    }
    const syl = romajiSyllable(s, i);
    if (syl) {
      out += syl.r;
      i += syl.len - 1;
      // ん 後接母音或 y 加 '
      if (c === "ん" && next && /^[aiueoy]/.test(romajiSyllable(s, i + 1)?.r ?? "")) out += "'";
      continue;
    }
    out += c;
  }
  return out;
}

function romajiSyllable(s: string, i: number): { r: string; len: number } | null {
  const c = s[i];
  if (!c || !BASE[c]) return null;
  const y = s[i + 1];
  if (y && YOON[y] && c !== "ん") {
    const b = BASE[c];
    const stem = b.startsWith("sh") || b.startsWith("ch") || b === "ji" ? b.slice(0, -1) : b.slice(0, -1) + "y";
    return { r: stem + YOON[y], len: 2 };
  }
  return { r: BASE[c], len: 1 };
}

export interface Term {
  ja: string;
  reading: string;
}

const hasKana = (s: string) => /[぀-ヿ]/.test(s);

// ---------- AI 沒給讀音時的備援 ----------
// 1. 辭典讀音（Kanjium 詞表，只採用讀音唯一的詞）：由後端非同步查，查到後通知畫面重繪。
// 2. 單一漢字＋送り仮名（験す、試した）：用 KANJIDIC 的訓讀（ため.す）推漢字的讀音，只有唯一答案才標。

const KNOWN = new Map<string, string>(); // 詞 → 讀音（"" = 查過沒有）
const PENDING = new Set<string>();
let resolver: ((words: string[]) => Promise<Record<string, string>>) | null = null;
let version = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** App 啟動時設定查辭典讀音的函式（後端 dict_readings）。沒設定時（例如回歸測試）只用訓讀備援。 */
export function setReadingResolver(fn: (words: string[]) => Promise<Record<string, string>>) {
  resolver = fn;
}
export function subscribeReadings(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
export const readingsVersion = () => version;
/** 直接加入已知讀音（測試用）。 */
export function addKnownReadings(map: Record<string, string>) {
  for (const [w, r] of Object.entries(map)) KNOWN.set(w, r);
  version++;
}

function need(word: string) {
  if (!resolver || KNOWN.has(word) || PENDING.has(word)) return;
  PENDING.add(word);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const words = [...PENDING].slice(0, 200);
    if (!resolver || !words.length) return;
    resolver(words)
      .then((res) => {
        for (const w of words) KNOWN.set(w, res[w] ?? "");
      })
      .catch(() => {
        for (const w of words) KNOWN.set(w, "");
      })
      .finally(() => {
        for (const w of words) PENDING.delete(w);
        version++;
        listeners.forEach((f) => f());
        if (PENDING.size) need([...PENDING][0]);
      });
  }, 0);
}

// 送り仮名最後一個假名活用時，後面可能接的假名
const INFLECT: Record<string, string> = {
  う: "わいうえおっ", く: "かきくけこいっ", ぐ: "がぎぐげごい", す: "さしすせそ", つ: "たちつてとっ",
  ぬ: "なにぬねのん", ぶ: "ばびぶべぼん", む: "まみむめもん", る: "らりるれろったてなまよさずん", い: "かくけさ",
};

/** 單一漢字＋後面的平假名：從訓讀推漢字的讀音（例：験＋す → ため）。有兩種以上可能就不猜。 */
export function kunStem(kanji: string, tail: string): string | null {
  const list = kunList[kanji];
  if (!list || !tail) return null;
  let best = -1;
  let stems = new Set<string>();
  for (const r of list.split("|")) {
    const [stem, oku] = r.split(".");
    if (!stem || !oku) continue;
    let score = -1;
    if (tail.startsWith(oku)) score = oku.length * 2 + 1;
    else {
      const head = oku.slice(0, -1);
      const next = tail[head.length];
      if (tail.startsWith(head) && next && (INFLECT[oku[oku.length - 1]] ?? "").includes(next)) score = head.length * 2;
    }
    if (score < 0) continue;
    if (score > best) {
      best = score;
      stems = new Set([stem]);
    } else if (score === best) stems.add(stem);
  }
  return stems.size === 1 ? [...stems][0] : null;
}

/**
 * 沒有 AI 讀音時，在位置 i（漢字段開頭）試著用辭典或訓讀標振假名。
 * pureOk：純漢字詞也可以標（確定是日文的片段）；否則只處理後面接平假名的詞。
 */
function fallbackAt(text: string, i: number, strict: boolean, pureOk: boolean): { parts: RubyPart[]; len: number } | null {
  let j = i;
  while (j < text.length && isKanji(text[j])) j++;
  const run = text.slice(i, j);
  let k = j;
  while (k < text.length && /[ぁ-ゖ]/.test(text[k])) k++;
  const tail = text.slice(j, k);
  if (!tail && !pureOk) return null;
  if (strict) {
    // 說明文字（中文）裡：漢字段前面要是句首、空白、標點、引號或假名，英數字後面的不猜（使用者 2026-12-15 反映中文被標讀音）
    const prev = text[i - 1] ?? "";
    if (prev && !/[\s\p{P}\p{S}ぁ-ゖァ-ヺー]/u.test(prev)) return null;
    // 漢字段比一個字長時，前面可能黏著中文（「中文說明開ける」）：整段查不到就只看最後一個漢字＋送り仮名，前面的中文原樣不標
    if (run.length > 1 && tail) {
      const whole = fallbackWord(text, i, j, k, true);
      if (whole) return whole;
      const last = fallbackWord(text, j - 1, j, k, false);
      return last ? { parts: [{ t: run.slice(0, -1) }, ...last.parts], len: run.length - 1 + last.len } : null;
    }
  }
  return fallbackWord(text, i, j, k, false, strict);
}

/** fallbackAt 的查法：漢字段 text[i..j) ＋平假名 text[j..k)，辭典由長到短，再試訓讀。wholeOnly：只接受包含整個漢字段＋至少一個假名的詞。 */
function fallbackWord(text: string, i: number, j: number, k: number, wholeOnly: boolean, strict = true): { parts: RubyPart[]; len: number } | null {
  const run = text.slice(i, j);
  const tail = text.slice(j, k);
  if (strict && [...run].some((c) => c !== "々" && !initials[c] && !EXTRA[c])) return null;
  // 辭典：先試整個詞（含送り仮名，由長到短），再試漢字段本身
  const cands: string[] = [];
  for (let e = k; e > j; e--) cands.push(text.slice(i, e));
  if (run.length >= 2 || !tail) cands.push(run);
  for (const w of cands) {
    const r = KNOWN.get(w);
    if (r === undefined) {
      need(w);
      continue;
    }
    if (!r) continue;
    const parts = furigana(w, r, "check");
    if (parts.some((p) => p.r)) return { parts, len: w.length };
  }
  if (run.length === 1 && !wholeOnly) {
    const stem = kunStem(run, tail);
    if (stem) return { parts: [{ t: run, r: stem }], len: 1 };
  }
  return null;
}

/** 一段日文（例句、形態變化、句子原文）沒有讀音或讀音對不上時，用辭典與訓讀逐詞補標。 */
export function fallbackRuby(text: string): RubyPart[] {
  return annotate(text, [], { all: true });
}

/**
 * 在說明文字裡找出已知的日文詞並標上振假名。
 * 含假名的詞（開ける）到處都標；純漢字的詞（約束）只在「」裡標，避免把中文誤當日文。
 */
export function annotate(text: string, terms: Term[], opts: { jaSpans?: boolean; all?: boolean; wholeQuote?: boolean } = {}): RubyPart[] {
  // wholeQuote：純漢字詞只在「」裡剛好是整個引號內容時才標（舊的聊天回覆，避免「晚餐歌」裡的「歌」被當日文）
  // all：整段都是日文（聊天回覆〖〗裡的片段），純漢字詞也標
  // jaSpans：聊天回覆裡的日文句子常不加「」，含假名的連續日文片段（漢字＋假名）裡的純漢字詞也標
  const inJa: boolean[] = [];
  if (opts.jaSpans) {
    const ja = /[ぁ-ゖァ-ヺー々〆ヶ㐀-鿿豈-﫿]/;
    // 日文的「、」也算在同一段（「明日、学校に行きます」整段是日文）
    // 以假名為錨（使用者 2026-12-15 要求）：只有和假名直接相連的漢字段才算日文；中文虛詞（的、是、了、跟、和…）所在的漢字段不算，
    // 「、」只在兩邊都是日文時連起來（「明日、学校に」），避免「這是中文的說法，學校に」這類夾雜的中文被標
    for (const m of text.matchAll(/[ぁ-ゖァ-ヺー々〆ヶ㐀-鿿豈-﫿、]+/g)) {
      const s = m[0];
      const kana = (c: string | undefined) => !!c && /[ぁ-ゖァ-ヺー]/.test(c);
      const runs: [number, number][] = [];
      for (let a = 0; a < s.length; ) {
        if (!ja.test(s[a]) || kana(s[a])) {
          a++;
          continue;
        }
        let b = a;
        while (b < s.length && ja.test(s[b]) && !kana(s[b])) b++;
        runs.push([a, b]);
        a = b;
      }
      const okRun = new Map<number, boolean>();
      for (const [a, b] of runs) {
        const body = s.slice(a, b);
        okRun.set(a, !/[的是了跟和與在這那們嗎呢吧個說用]/.test(body) && (kana(s[a - 1]) || kana(s[b])));
      }
      // 「、」連接：和已確定是日文的漢字段相鄰，另一邊又接著假名或日文漢字段
      for (const [a, b] of runs) {
        if (okRun.get(a)) continue;
        const body = s.slice(a, b);
        if (/[的是了跟和與在這那們嗎呢吧個說用]/.test(body)) continue;
        const after = s[b] === "、" && (kana(s[b + 1]) || okRun.get(b + 1));
        const before = s[a - 1] === "、" && kana(s[a - 2]);
        if (after || before) okRun.set(a, true);
      }
      for (let k = 0; k < s.length; k++) inJa[m.index! + k] = kana(s[k]);
      for (const [a, b] of runs) if (okRun.get(a)) for (let k = a; k < b; k++) inJa[m.index! + k] = true;
    }
  }
  // 「入る（はいる）」這種括號讀音：拿來當讀音來源，標成振假名後把括號拿掉（不重複顯示讀音）
  const inline: Term[] = [];
  for (const m of text.matchAll(/[「『]([^「『」』（()）\n]+?)[」』]?[（(]([ぁ-ゖァ-ヺー]+)[）)]/g)) {
    const w = m[1].trim();
    // 括號前的詞要確定是日文才拿來標（含假名、AI 給過讀音、或辭典查得到且讀音相同）；
    // 「約定（やくそく）」這類中文詞＋假名括號只顯示原文（使用者 2026-12-15 反映中文被標讀音）
    const norm = (x: string) => toHiragana(x).replace(/\s/g, "");
    const known = KNOWN.get(w);
    if (known === undefined && !hasKana(w)) need(w);
    if (hasKana(w) || terms.some((t) => t?.ja === w) || (known && norm(known) === norm(m[2]))) inline.push({ ja: w, reading: m[2] });
  }
  const list = [...terms, ...inline]
    .filter((t) => t?.ja && t?.reading && [...t.ja].some(isKanji) && /^[ぁ-ゖァ-ヺー・\s]+$/.test(t.reading))
    .sort((a, b) => b.ja.length - a.ja.length);
  if (!list.length && !/[㐀-鿿豈-﫿]/.test(text)) return [{ t: text }];
  // 引號範圍：純漢字詞只有「剛好是整個引號內容」或「引號裡有假名（是一段日文）」時才標；
  // 前面寫著「中文的『勉強』」這類明說是中文的，不標（使用者 2026-12-15 反映中日同形詞被標讀音）
  const quoteOf: ({ a: number; b: number; ja: boolean; zh: boolean } | null)[] = [];
  {
    const stack: number[] = [];
    for (let k = 0; k < text.length; k++) {
      const c = text[k];
      if (c === "「" || c === "『") stack.push(k);
      else if ((c === "」" || c === "』") && stack.length) {
        const a = stack.pop()! + 1;
        const body = text.slice(a, k);
        const q = { a, b: k, ja: hasKana(body), zh: /(中文|漢語|華語|國語|中國話|中文裡|中文的|中文說)[^「『」』]{0,3}$/.test(text.slice(Math.max(0, a - 9), a - 1)) };
        for (let x = a; x < k; x++) if (!quoteOf[x] || quoteOf[x]!.a < a) quoteOf[x] = q;
      }
    }
  }
  const pureOkAt = (at: number, len: number) => {
    const q = quoteOf[at];
    if (!q || q.zh || at + len > q.b) return false;
    return q.ja || (at === q.a && at + len === q.b) || /^[（(]/.test(text.slice(at + len, q.b));
  };
  const out: RubyPart[] = [];
  let buf = "";
  let quoteDepth = 0;
  let i = 0;
  /** 緊接在詞後面（或隔一個右引號）的括號假名讀音，和詞的讀音相同就略過。 */
  const skipParen = (j: number, reading: string): { close: string; next: number } | null => {
    let close = "";
    if (text[j] === "」" || text[j] === "』") {
      close = text[j];
      j++;
    }
    const m = /^[（(]([ぁ-ゖァ-ヺー\s]+)[）)]/.exec(text.slice(j));
    if (!m) return null;
    const norm = (x: string) => toHiragana(x).replace(/\s/g, "");
    return norm(m[1]) === norm(reading) ? { close, next: j + m[0].length } : null;
  };
  while (i < text.length) {
    const ch = text[i];
    const hit = list.find(
      (t) =>
        text.startsWith(t.ja, i) &&
        (opts.all ||
          hasKana(t.ja) ||
          (opts.wholeQuote
            ? /[「『]/.test(text[i - 1] ?? "") && /[」』（(]/.test(text[i + t.ja.length] ?? "")
            : quoteDepth > 0 && pureOkAt(i, t.ja.length)) ||
          (inJa[i] && inJa[i + t.ja.length - 1])),
    );
    if (hit) {
      if (buf) out.push({ t: buf });
      buf = "";
      // 明確標成日文的片段（all）不必再用常用漢字表擋，例如「晩餐歌」的「餐」不是常用漢字
      const parts = furigana(hit.ja, hit.reading, !opts.all);
      out.push(...parts);
      i += hit.ja.length;
      const skip = parts.some((p) => p.r) ? skipParen(i, hit.reading) : null;
      if (skip) {
        if (skip.close) {
          buf += skip.close;
          if (quoteDepth > 0) quoteDepth--;
        }
        i = skip.next;
      }
      continue;
    }
    // AI 沒給這個詞的讀音：漢字段開頭試辭典與訓讀。後面接平假名的一定是日文；純漢字詞只在確定是日文的片段（all）標。
    if (isKanji(ch) && !isKanji(text[i - 1] ?? "")) {
      const fb = fallbackAt(text, i, !opts.all, !!opts.all);
      if (fb) {
        if (buf) out.push({ t: buf });
        buf = "";
        out.push(...fb.parts);
        i += fb.len;
        continue;
      }
    }
    if (ch === "「" || ch === "『") quoteDepth++;
    if ((ch === "」" || ch === "』") && quoteDepth > 0) quoteDepth--;
    buf += ch;
    i++;
  }
  if (buf) out.push({ t: buf });
  return out;
}
