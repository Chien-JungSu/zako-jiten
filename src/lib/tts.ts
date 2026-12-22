import { api } from "./api";
import { getSettings } from "./settings";

let engineOk: { at: number; ok: boolean } | null = null;

export async function voicevoxAvailable(force = false): Promise<boolean> {
  if (!force && engineOk && Date.now() - engineOk.at < 60_000) return engineOk.ok;
  const v = await api.ttsVersion(getSettings().voicevoxUrl).catch(() => null);
  engineOk = { at: Date.now(), ok: !!v };
  return !!v;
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
  if (tokens?.length) {
    const out = tokens
      .map((t) => {
        const text = t.text ?? "";
        const r = waveDash(t.reading ?? "").replace(/\s+/g, "");
        // 標點的讀音是空的：用原文的標點當停頓（「先生、この…」「：」），不然整句黏在一起
        if (!r || !/[ぁ-ゖァ-ヺー]/.test(r)) return pausesOf(text);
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
  // 只有一兩個假名的感嘆（「ええ、」「あ、」）後面不停頓；列舉與表格的頓號保留
  t = t.replace(/([^、。！？\u0001]*)、/g, (m, seg: string) => (seg.replace(/\s/g, "").length <= 2 ? seg : m));
  return t.replace(/\s+/g, "").replace(/、$/, "").replace(/\u0001+/g, "、").replace(/^、|、(?=[。！？])/g, "");
}

const inflight = new Map<string, Promise<string>>();

function synth(kana: string, accent: number | null) {
  const s = getSettings();
  const k = `${s.voicevoxStyle}|${kana}|${accent}`;
  let p = inflight.get(k);
  if (!p) {
    p = api.ttsSpeak(s.voicevoxUrl, s.voicevoxStyle, kana, accent);
    inflight.set(k, p);
    p.catch(() => inflight.delete(k));
  }
  return p;
}

/** 先合成放進快取，使用者按朗讀時就能立即播放。 */
export async function preload(kana: string, accent: number | null = null) {
  if (WAVE.test(kana)) accent = null; // 多了「なになに」，原本的重音位置不準
  kana = speechKana(kana);
  if (kana && (await voicevoxAvailable())) synth(kana, accent).catch(() => {});
}

let audio: HTMLAudioElement | null = null;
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

/**
 * 用已知的假名讀音朗讀（不讓引擎猜漢字讀音）。
 * VOICEVOX 沒開時改用系統內建日文語音，不支援 speechSynthesis 時安全略過。
 */
export async function speak(kana: string, accent: number | null = null) {
  if (WAVE.test(kana)) accent = null; // 多了「なになに」，原本的重音位置不準
  kana = speechKana(kana);
  if (!kana) return;
  audio?.pause();
  cancelSpeech();
  if (await voicevoxAvailable()) {
    try {
      const b64 = await synth(kana, accent);
      audio = new Audio(`data:audio/wav;base64,${b64}`);
      await audio.play();
      return;
    } catch {
      engineOk = { at: Date.now(), ok: false };
    }
  }
  if (!hasSpeechSynthesis()) return;
  try {
    const u = new SpeechSynthesisUtterance(kana);
    u.lang = "ja-JP";
    const ja = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith("ja"));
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
    audio?.pause();
    cancelSpeech();
    const a = clipAudio(name);
    a.currentTime = 0;
    audio = a;
    await a.play();
    return true;
  } catch {
    return false;
  }
}

/** 連續朗讀（ZAKO先生回覆的日文朗讀稿）：一段一段合成播放，下一段先預先合成；stopSpeaking() 可中斷。 */
let playSeq = 0;
export function stopSpeaking() {
  playSeq++;
  audio?.pause();
  cancelSpeech();
}

export async function speakAll(parts: string[], onDone?: () => void): Promise<void> {
  const my = ++playSeq;
  audio?.pause();
  cancelSpeech();
  const list = parts.map((p) => speechKana(p)).filter(Boolean);
  try {
    if (list.length && (await voicevoxAvailable())) {
      let next: Promise<string> | null = synth(list[0], null);
      for (let i = 0; i < list.length; i++) {
        const b64 = await next!;
        if (my !== playSeq) return;
        next = i + 1 < list.length ? synth(list[i + 1], null) : null;
        next?.catch(() => {});
        audio = new Audio(`data:audio/wav;base64,${b64}`);
        const a = audio;
        await new Promise<void>((res) => {
          a.onended = () => res();
          a.onpause = () => res();
          a.play().catch(() => res());
        });
        if (my !== playSeq) return;
      }
      onDone?.();
      return;
    }
  } catch {
    engineOk = { at: Date.now(), ok: false };
    if (my !== playSeq) return;
  }
  // 內建語音：整串排進佇列；無 speechSynthesis 或無可用語音時立即結束，並加逾時避免卡住
  await new Promise<void>((res) => {
    if (!list.length || !hasSpeechSynthesis()) return res();
    let voices: SpeechSynthesisVoice[];
    try {
      voices = window.speechSynthesis.getVoices();
    } catch {
      return res();
    }
    if (!voices.length) return res();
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
  if (my === playSeq) onDone?.();
}
