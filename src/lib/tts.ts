import { api } from "./api";
import { getSettings } from "./settings";

let engineOk: { at: number; ok: boolean } | null = null;

export async function voicevoxAvailable(force = false): Promise<boolean> {
  if (!force && engineOk && Date.now() - engineOk.at < 60_000) return engineOk.ok;
  const v = await api.ttsVersion(getSettings().voicevoxUrl).catch(() => null);
  engineOk = { at: Date.now(), ok: !!v };
  return !!v;
}

/** 引擎狀態變了（啟動完成、解除安裝）：丟掉「連不連得到」的快取，下一次朗讀重新確認。 */
export function resetVoicevoxCheck() {
  engineOk = null;
}

const accentCache = new Map<string, Promise<number | null>>();

/** 請 VOICEVOX（OpenJTalk）推定重音；引擎沒開或推不出來時回傳 null。 */
export function estimateAccent(kana: string): Promise<number | null> {
  kana = kana.replace(/\s+/g, "");
  let p = accentCache.get(kana);
  if (!p) {
    p = (async () => {
      if (!kana || !(await voicevoxAvailable())) return null;
      const s = getSettings();
      return (await api.ttsAccent(s.voicevoxUrl, s.voicevoxStyle, kana).catch(() => null)) ?? null;
    })();
    accentCache.set(kana, p);
    // 引擎還沒就緒時推不出來：不留快取，之後引擎好了再推一次
    p.then((a) => {
      if (a === null) accentCache.delete(kana);
    });
  }
  return p;
}

/** 助詞的發音：は念わ、へ念え（を本來就念お）。 */
const PARTICLE_SOUND: Record<string, string> = {
  は: "わ", へ: "え", には: "にわ", では: "でわ", とは: "とわ", からは: "からわ", までは: "までわ", よりは: "よりわ",
  へは: "えわ", のは: "のわ", ては: "てわ", じゃは: "じゃわ", こんにちは: "こんにちわ", こんばんは: "こんばんわ",
};

/**
 * 朗讀用的假名：句子或例句有分詞時，用分詞判斷助詞（lemma 為 null）並把は／へ改成實際發音；
 * 沒有分詞但讀音以空格分詞時，單獨成詞的は／へ也照助詞處理。單一個詞（例如「歯」は）不改。
 */
export function speechKana(reading: string, tokens?: { text?: string; lemma?: string | null; reading?: string }[] | null): string {
  reading = waveDash(reading);
  // 有詞缺讀音時不能照分詞唸（那個詞會整個消失）：改用整句讀音，只從分詞找出助詞的位置
  if (tokens?.length && /[ぁ-ゖァ-ヺ]/.test(reading) && tokens.some((t) => !tokenKana(t) && HAS_WORD.test(t.text ?? ""))) {
    const aligned = alignParticles(reading, tokens);
    return aligned === null ? speechKana(reading) : tidyPauses(normPauses(aligned));
  }
  if (tokens?.length) {
    const out = tokens
      .map((t) => {
        const text = t.text ?? "";
        const r = tokenKana(t);
        // 標點的讀音是空的：用原文的標點當停頓（「先生、この…」「：」），不然整句黏在一起
        if (!r) return HAS_WORD.test(text) && !/\p{Script=Han}/u.test(text) ? normPauses(waveDash(text)) : pausesOf(text);
        const say = !t.lemma && PARTICLE_SOUND[r] ? PARTICLE_SOUND[r] : r;
        // 分詞把標點黏在詞後面（「先生、」）時，讀音沒有標點，補回停頓
        const head = /[ぁ-ゖァ-ヺー]/.test(r[0]) ? pausesOf(text.match(PUNCT_HEAD)?.[0] ?? "") : "";
        const tail = /[ぁ-ゖァ-ヺー]$/.test(r) ? pausesOf(text.match(PUNCT_TAIL)?.[0] ?? "") : "";
        return head + say + tail;
      })
      .join("");
    return tidyPauses(out);
  }
  const words = reading.trim().split(/\s+/);
  if (words.length < 2) return tidyPauses(normPauses(reading.replace(/\s+/g, "")));
  return tidyPauses(normPauses(words.map((w) => PARTICLE_SOUND[w] ?? w).join("")));
}

type SpeechToken = { text?: string; lemma?: string | null; reading?: string };
const HAS_WORD = /[\p{L}\p{N}]/u;

/** 分詞的假名讀音；沒給讀音但原文就是假名時用原文，真的沒有就是空字串。 */
function tokenKana(t: SpeechToken): string {
  const r = waveDash(t.reading ?? "").replace(/\s+/g, "");
  if (/[ぁ-ゖァ-ヺー]/.test(r)) return r;
  const text = (t.text ?? "").replace(EDGE_PUNCT, "");
  return /^[ぁ-ゖァ-ヺー]+$/.test(text) ? text : "";
}

const toHira = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * 把整句假名讀音和分詞對齊，助詞は／へ改成わ／え，其他照整句讀音唸。
 * 漢字、數字的讀音可以和分詞不同（讀音為準）；假名寫的詞要逐字相同。對不上回傳 null。
 */
export function alignParticles(reading: string, tokens: SpeechToken[]): string | null {
  const src = reading.replace(/\s+/g, "");
  const hira = toHira(src);
  const isPunct = (c: string) => !/[ぁ-ゖー]/.test(c);
  const toks = tokens.filter((t) => HAS_WORD.test(t.text ?? ""));
  let failed = new Set<number>();
  // 先假設分詞給的讀音都對、只有缺讀音的詞長度不定；對不上才放寬到所有含漢字、數字的詞
  let strict = true;
  const go = (i: number, pos: number): string | null => {
    let head = "";
    while (pos < src.length && isPunct(hira[pos])) head += src[pos++];
    if (i === toks.length) return pos === src.length ? head : null;
    const key = i * (src.length + 1) + pos;
    if (failed.has(key)) return null;
    const t = toks[i];
    const text = toHira((t.text ?? "").replace(EDGE_PUNCT, ""));
    const known = toHira(tokenKana(t));
    const lens: number[] = [];
    if (known && hira.startsWith(known, pos)) lens.push(known.length);
    // 含漢字、數字的詞：讀音長度不定，試到下一個標點為止
    if (!/^[ぁ-ゖー]+$/.test(text) && !(strict && known)) {
      for (let n = 1; pos + n <= src.length && !isPunct(hira[pos + n - 1]); n++) if (n !== lens[0]) lens.push(n);
    }
    for (const n of lens) {
      const rest = go(i + 1, pos + n);
      if (rest === null) continue;
      const word = src.slice(pos, pos + n);
      return head + (!t.lemma && n === known.length ? (PARTICLE_SOUND[word] ?? word) : word) + rest;
    }
    failed.add(key);
    return null;
  };
  const exact = go(0, 0);
  if (exact !== null) return exact;
  strict = false;
  failed = new Set();
  return go(0, 0);
}

const PUNCT_HEAD = /^[、。，,．.！!？?：:；;…‥・「」『』（）()]+/;
const PUNCT_TAIL = /[、。，,．.！!？?：:；;…‥・「」『』（）()]+$/;

/**
 * 標點換成引擎認得的停頓：冒號、分號、逗號、刪節號、中點 →「、」，句號、問號、驚嘆號保留；
 * 括號與引號不念也不停。VOICEVOX（OpenJTalk）與內建語音都會在「、。？！」停頓。
 */
function normPauses(s: string): string {
  return s
    .replace(/[「」『』（）()［］\[\]【】〖〗"“”‘’]/g, "")
    .replace(/[,，:：;；・…‥]+/g, "、")
    .replace(/[!！]+/g, "！")
    .replace(/[?？]+/g, "？")
    .replace(/[.．。]+/g, "。");
}

function pausesOf(text: string): string {
  return normPauses(text.replace(/[^、。，,．.！!？?：:；;…‥・]/g, ""));
}

/** 合併連續停頓、拿掉開頭的停頓。 */
function tidyPauses(s: string): string {
  return s
    .replace(/、+/g, "、")
    .replace(/、(?=[。！？])/g, "")
    .replace(/([。！？])[、。！？]*(?=[。！？])/g, "")
    .replace(/^[、。！？]+/, "");
}

const WAVE = /[〜～~]/;
/**
 * 句型的「〜」念成「なになに」（〜てもいい → なになにてもいい）；
 * 接在字後面、後面沒有假名的〜是拉長音的裝飾（だよ〜），直接拿掉。
 */
export function waveDash(s: string): string {
  if (!WAVE.test(s)) return s;
  return s
    .replace(/(^|[\s「『（(、。，,・/／]|なになに)[〜～~]+(?=[\s]*[ぁ-ゖァ-ヺ])/g, "$1なになに")
    .replace(/[〜～~]+/g, "");
}

/** 句型的朗讀讀音：句型以〜開頭、讀音卻沒寫〜時補上（念成なになに）。 */
export function patternReading(pattern: string, reading: string): string {
  const p = pattern.trim();
  let r = reading.trim();
  if (/^[〜～~]/.test(p) && !/^[〜～~]/.test(r)) r = "〜" + r;
  return r;
}

/** 去掉首尾標點後的詞，用來比對助詞。 */
const EDGE_PUNCT = /^[、。，,．.！!？?…・「」『』（）()［］\[\]【】〖〗"'“”‘’]+|[、。，,．.！!？?…・「」『』（）()［］\[\]【】〖〗"'“”‘’]+$/g;

/** 一個以空格分開的詞：助詞は／へ（含黏在前一個詞尾的）改成わ／え。 */
function particleWord(w: string): string {
  const core = w.replace(EDGE_PUNCT, "");
  if (!core) return w;
  let to = PARTICLE_SOUND[core];
  // AI 有時把助詞黏在前一個詞後面（「わたしは」）：詞尾的は／へ當助詞（はは、へへ這類疊字除外）
  if (!to && core.length >= 2 && /[はへ]$/.test(core) && !/(はは|へへ)$/.test(core)) {
    to = core.slice(0, -1) + (core.endsWith("は") ? "わ" : "え");
  }
  return to ? w.replace(core, to) : w;
}

const INTERJECTION = /^(?:[ぁあうえぇおんはねわ]|ええ|えっ?と?|えー|あっ|ああ|あー|あの|おお|おっ|おー|うん|うわ|うーん?|いや|いえ|はい|はは|ほら|ほう|へえ|へー|ふふ|ふん|まあ|まぁ|さあ|さぁ|ねえ|ねぇ|なあ|わあ|よし|じゃ|そう|もう|でも|では|でわ|まず)$/;

/**
 * ZAKO先生回覆的朗讀稿（一句）整理成送給語音引擎的文字：
 * 拿掉網址、Markdown 記號、括號引號、條列與表格符號，合併連續的標點，
 * 一兩個假名的感嘆後不停頓，表格儲存格之間停頓、列尾句號，助詞は／へ改念わ／え。畫面顯示不受影響。
 */
export function chatSpeechText(line: string): string {
  // 表格列（「| a | b |」）：分隔線不念；儲存格之間固定停頓（PAUSE，不會被下面刪頓號的規則吃掉），列尾句號
  const PAUSE = "\u0001";
  if (/\|/.test(line)) {
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()).filter(Boolean);
    if (!cells.length || cells.every((c) => /^:?-{2,}:?$/.test(c))) return "";
    line = cells.map((c) => c.replace(/[、。,，.！!？?\s]+$/, "")).filter(Boolean).join(` ${PAUSE} `) + "。";
  }
  let t = waveDash(line)
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_`>|~\\]/g, " ")
    .replace(/^\s*(?:[-+・•●○◆■□]|\d+[.)．])\s*/g, "")
    .replace(/[「」『』（）()［］\[\]【】〖〗"“”‘’《》〈〉]/g, " ")
    .replace(/[♡♥☆★♪〜～…‥]+/g, " ")
    .replace(/[,，]/g, "、")
    .replace(/[:：;；]/g, "、")
    .replace(/[!！]+/g, "！")
    .replace(/[?？]+/g, "？")
    .replace(/[.．。]+/g, "。");
  t = t.split(/\s+/).filter(Boolean).map(particleWord).join(" ");
  // 合併連續標點：「、、」「、。」→ 一個；開頭的標點拿掉
  t = t
    .replace(/\s*、[\s、]*/g, "、")
    .replace(/、(?=[。！？])/g, "")
    .replace(/([。！？])[\s、。！？]*(?=[。！？])/g, "")
    .replace(/^[\s、。！？]+/, "");
  // 只有一兩個假名的感嘆（「ええ、」「あ、」）後面不停頓；列舉（「いぬ、ねこ、とり」）與表格的頓號保留
  t = t.replace(/([^、。！？\u0001]*)、/g, (m, seg: string) => (INTERJECTION.test(seg.replace(/\s/g, "")) ? seg : m));
  return t.replace(/\s+/g, "").replace(/、$/, "").replace(/\u0001+/g, "、").replace(/^、|、(?=[。！？])/g, "");
}

/** 記憶體裡最多留幾句合成好的音檔（一秒約 64 KB；其餘由後端的磁碟快取提供）。 */
const SYNTH_KEEP = 40;
const inflight = new Map<string, Promise<string>>();

/** 合成一句（同一句同時只合成一次）；style 省略時用設定的聲音。 */
export function synth(kana: string, accent: number | null, style = getSettings().voicevoxStyle): Promise<string> {
  const k = `${style}|${kana}|${accent}`;
  let p = inflight.get(k);
  if (p) inflight.delete(k); // 重新放到最後面，最久沒用的先丟
  else {
    p = api.ttsSpeak(getSettings().voicevoxUrl, style, kana, accent);
    const mine = p;
    p.catch(() => {
      if (inflight.get(k) === mine) inflight.delete(k);
    });
  }
  inflight.set(k, p);
  while (inflight.size > SYNTH_KEEP) inflight.delete(inflight.keys().next().value!);
  return p;
}

/** 先合成放進快取，使用者按朗讀時就能立即播放。 */
export async function preload(kana: string, accent: number | null = null) {
  if (WAVE.test(kana)) accent = null; // 多了「なになに」，原本的重音位置不準
  kana = speechKana(kana);
  if (kana && (await voicevoxAvailable())) synth(kana, accent).catch(() => {});
}

let audio: HTMLAudioElement | null = null;
/** 每次開始或停止播放就加一；等合成、等引擎回來時對不上，表示已被新的播放取代。 */
let playSeq = 0;
/** 目前這段播放被停止或被別的播放取代時要通知誰（更新「停止」按鈕）。 */
let onInterrupt: (() => void) | null = null;

/** 停掉目前的播放並開始新的一段，回傳這一段的序號。同一時間只會有一段聲音。 */
function interrupt(next: (() => void) | null = null): number {
  const my = ++playSeq;
  const prev = onInterrupt;
  onInterrupt = next;
  audio?.pause();
  audio = null;
  cancelSpeech();
  if (prev && prev !== next) prev();
  return my;
}

/** 自己管理播放的元件（模擬考聽解）開始播放時呼叫：停掉其他朗讀；之後有別的朗讀開始就呼叫 cb。 */
export function claimPlayback(cb: () => void) {
  interrupt(cb);
}

/** 播完或自己停止時交還；已經被別的朗讀取代時不影響對方。 */
export function releasePlayback(cb: () => void) {
  if (onInterrupt === cb) onInterrupt = null;
}

let cancelActiveSpeech: (() => void) | null = null;

function hasSpeechSynthesis(): boolean {
  return (
    typeof window !== "undefined" &&
    window.speechSynthesis != null &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

function cancelSpeech() {
  cancelActiveSpeech?.();
  cancelActiveSpeech = null;
  if (!hasSpeechSynthesis()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* WebKitGTK may not support speechSynthesis */
  }
}

/** 系統語音清單；瀏覽器核心第一次查詢會先回空的，等它載入（最多 1 秒）。 */
export async function systemVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!hasSpeechSynthesis()) return [];
  const get = () => {
    try {
      return window.speechSynthesis.getVoices();
    } catch {
      return [];
    }
  };
  const now = get();
  if (now.length) return now;
  await new Promise<void>((res) => {
    const synthApi = window.speechSynthesis;
    const done = () => {
      clearTimeout(t);
      synthApi.removeEventListener?.("voiceschanged", done);
      res();
    };
    const t = setTimeout(done, 1000);
    synthApi.addEventListener?.("voiceschanged", done);
  });
  return get();
}

/** 沒有 VOICEVOX、系統也沒有日文語音，按了朗讀卻不會有聲音時通知畫面（App 顯示說明）。 */
const VOICE_MISSING = "voice-missing";
const voiceMissing = () => window.dispatchEvent(new Event(VOICE_MISSING));
export function onVoiceMissing(f: () => void): () => void {
  window.addEventListener(VOICE_MISSING, f);
  return () => window.removeEventListener(VOICE_MISSING, f);
}

/**
 * 用已知的假名讀音朗讀（不讓引擎猜漢字讀音）。
 * VOICEVOX 沒開時改用系統內建日文語音，不支援 speechSynthesis 時安全略過。
 */
export async function speak(kana: string, accent: number | null = null) {
  if (WAVE.test(kana)) accent = null; // 多了「なになに」，原本的重音位置不準
  kana = speechKana(kana);
  if (!kana) return;
  const my = interrupt();
  if (await voicevoxAvailable()) {
    if (my !== playSeq) return;
    let b64: string | null = null;
    try {
      b64 = await synth(kana, accent);
    } catch {
      engineOk = null; // 這句合成失敗：先用內建語音，下次再確認引擎還在不在
    }
    if (my !== playSeq) return;
    if (b64 !== null) {
      const a = new Audio(`data:audio/wav;base64,${b64}`);
      audio = a;
      try {
        await a.play();
        return;
      } catch {
        // 被下一次朗讀停掉不是失敗；真的播不出來才改用內建語音
      }
    }
  }
  if (my !== playSeq) return;
  const voices = await systemVoices();
  if (my !== playSeq) return;
  if (!voices.some((v) => v.lang.startsWith("ja"))) voiceMissing();
  if (!hasSpeechSynthesis()) return;
  try {
    const u = new SpeechSynthesisUtterance(kana);
    u.lang = "ja-JP";
    const ja = voices.find((v) => v.lang.startsWith("ja"));
    if (ja) u.voice = ja;
    window.speechSynthesis.speak(u);
  } catch {
    /* ignore */
  }
}

/**
 * 內建語音（public/voice/，scripts/gen-voice-clips.mjs 用 VOICEVOX:ずんだもん 預先合成）：
 * 啟動畫面與導覽完成頁用，沒裝 VOICEVOX 也能播（使用者 2026-12-13 要求）。
 */
export type Clip = "zako-jiten" | "greeting";
const clips = new Map<Clip, HTMLAudioElement>();
function clipAudio(name: Clip) {
  let a = clips.get(name);
  if (!a) {
    a = new Audio(`/voice/${name}.wav`);
    a.preload = "auto";
    clips.set(name, a);
  }
  return a;
}
/** 先載入，回傳是否可播放（最多等 timeout）。 */
export function preloadClip(name: Clip, timeout = 3000): Promise<boolean> {
  const a = clipAudio(name);
  if (a.readyState >= 3) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(t);
      a.removeEventListener("canplaythrough", yes);
      a.removeEventListener("error", no);
      resolve(ok);
    };
    const yes = () => done(true);
    const no = () => done(false);
    const t = setTimeout(() => done(a.readyState >= 3), timeout);
    a.addEventListener("canplaythrough", yes);
    a.addEventListener("error", no);
    a.load();
  });
}
export async function playClip(name: Clip): Promise<boolean> {
  try {
    interrupt();
    const a = clipAudio(name);
    a.currentTime = 0;
    audio = a;
    await a.play();
    return true;
  } catch {
    return false;
  }
}

/** 停止目前的朗讀。 */
export function stopSpeaking() {
  interrupt();
}

/**
 * 連續朗讀（ZAKO先生回覆的日文朗讀稿）：一段一段合成播放，下一段先預先合成；stopSpeaking() 可中斷。
 * onDone 在播完、被停止或被別的朗讀取代時都會呼叫一次。
 */
export async function speakAll(parts: string[], onDone?: () => void): Promise<void> {
  const done = () => onDone?.();
  const my = interrupt(done);
  let list = parts.map((p) => speechKana(p)).filter(Boolean);
  const finished = () => {
    if (my !== playSeq) return;
    onInterrupt = null;
    done();
  };
  if (list.length && (await voicevoxAvailable())) {
    if (my !== playSeq) return;
    let i = 0;
    try {
      let next: Promise<string> | null = synth(list[0], null);
      for (; i < list.length; i++) {
        const b64: string = await next!;
        if (my !== playSeq) return;
        next = i + 1 < list.length ? synth(list[i + 1], null) : null;
        next?.catch(() => {});
        const a = new Audio(`data:audio/wav;base64,${b64}`);
        audio = a;
        await new Promise<void>((res) => {
          a.onended = () => res();
          a.onpause = () => res();
          a.onerror = () => res();
          a.play().catch(() => res());
        });
        if (my !== playSeq) return;
      }
      return finished();
    } catch {
      engineOk = null;
      if (my !== playSeq) return;
      list = list.slice(i); // 前面播過的不重播，從合成失敗的那一句接著念
    }
  }
  const voices = await systemVoices();
  if (my !== playSeq) return;
  if (list.length && !voices.some((v) => v.lang.startsWith("ja"))) voiceMissing();
  // 內建語音：整串排進佇列；無 speechSynthesis 或無可用語音時立即結束，並加逾時避免卡住
  await new Promise<void>((res) => {
    if (!list.length || !voices.length) return res();
    const ja = voices.find((v) => v.lang.startsWith("ja"));
    const totalChars = list.reduce((n, k) => n + k.length, 0);
    const timeoutMs = Math.min(180_000, Math.max(8_000, totalChars * 250 + 5_000));
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (cancelActiveSpeech === finish) cancelActiveSpeech = null;
      res();
    };
    const timer = setTimeout(finish, timeoutMs);
    cancelActiveSpeech = finish;
    try {
      list.forEach((k, i) => {
        const u = new SpeechSynthesisUtterance(k);
        u.lang = "ja-JP";
        if (ja) u.voice = ja;
        if (i === list.length - 1) {
          u.onend = finish;
          u.onerror = finish;
        }
        window.speechSynthesis.speak(u);
      });
    } catch {
      finish();
    }
  });
  finished();
}
