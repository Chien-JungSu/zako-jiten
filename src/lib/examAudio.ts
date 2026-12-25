// 聽解多角色語音合成與播放控制：
// - VOICEVOX 啟動時查詢 /speakers 自動分派「旁白／男／女（＋男2／女2）」不同聲線
// - 絕不把漢字送進 VOICEVOX（先取 morph 分詞讀音或純假名 reading，再經 speechKana）
// - VOICEVOX 未開啟或該句沒有純假名讀音時，退回 Web Speech API（微調 pitch 區分角色）
import { api, TtsSpeaker } from "./api";
import type { ExamQuestion, SpeakerRole } from "./examTypes";
import { LocalTok, morphTokenize } from "./lyrics";
import { getSettings } from "./settings";
import { alignParticles, claimPlayback, releasePlayback, speechKana, synth, systemVoices, voicevoxAvailable } from "./tts";

export const ROLE_LABEL: Record<SpeakerRole, string> = {
  narrator: "旁白",
  male: "男性",
  female: "女性",
  male2: "男性 2",
  female2: "女性 2",
};

const HAS_KANJI = /[一-鿿々〆ヶ]/;
const HAS_KANA = /[ぁ-ゖァ-ヺー]/;

let speakerCache: { at: number; list: TtsSpeaker[] } | null = null;
let roleMapCache: { at: number; map: Record<SpeakerRole, number> } | null = null;

const pickStyle = (speakers: TtsSpeaker[], preferredNames: string[], used: Set<number>): number | null => {
  for (const name of preferredNames) {
    const sp = speakers.find((s) => s.name.includes(name));
    const st = sp?.styles?.find((x) => x.name.includes("ノーマル")) ?? sp?.styles?.[0];
    if (st && !used.has(st.id)) {
      used.add(st.id);
      return st.id;
    }
  }
  return null;
};

/** 依本機 VOICEVOX 可用聲線自動指派五種聽解角色。 */
export async function getRoleSpeakers(): Promise<Record<SpeakerRole, number>> {
  const s = getSettings();
  const fallback = s.voicevoxStyle;
  if (roleMapCache && Date.now() - roleMapCache.at < 60_000) return roleMapCache.map;

  let list: TtsSpeaker[] = [];
  if (speakerCache && Date.now() - speakerCache.at < 60_000) {
    list = speakerCache.list;
  } else {
    list = await api.ttsSpeakers(s.voicevoxUrl);
    if (list.length) speakerCache = { at: Date.now(), list };
  }

  if (!list.length) {
    return { narrator: fallback, male: fallback, female: fallback, male2: fallback, female2: fallback };
  }

  const used = new Set<number>();
  const allStyles = list.flatMap((sp) => sp.styles.map((st) => ({ id: st.id, sp: sp.name, st: st.name })));
  const pickAny = () => {
    const normal = allStyles.find((x) => x.st.includes("ノーマル") && !used.has(x.id));
    const any = normal ?? allStyles.find((x) => !used.has(x.id));
    if (any) {
      used.add(any.id);
      return any.id;
    }
    return fallback;
  };

  const narrator = pickStyle(list, ["冥鳴ひまり", "九州そら", "波音リツ", "四国めたん"], used) ?? fallback;
  used.add(narrator);
  const female = pickStyle(list, ["春日部つむぎ", "四国めたん", "雨晴はう", "ずんだもん"], used) ?? pickAny();
  const male = pickStyle(list, ["玄野武宏", "青山龍星", "剣崎雌雄", "白上虎太郎", "ちび式じい"], used) ?? pickAny();
  const female2 = pickStyle(list, ["四国めたん", "雨晴はう", "ナースロボ", "櫻歌ミコ", "春日部つむぎ"], used) ?? female;
  const male2 = pickStyle(list, ["青山龍星", "剣崎雌雄", "麒ヶ島宗麟", "白上虎太郎", "玄野武宏"], used) ?? male;

  const map: Record<SpeakerRole, number> = { narrator, male, female, male2, female2 };
  roleMapCache = { at: Date.now(), map };
  return map;
}

/** 取得送給 VOICEVOX 的安全純假名讀音；若含漢字則回傳空字串（絕不送漢字給 VOICEVOX）。 */
export function resolveLineKana(text: string, reading?: string, toks?: LocalTok[]): string {
  // 1) 若 AI 給的 reading 是純假名且無漢字，先用它（通常已含數字正確念法）
  const r = String(reading ?? "").trim();
  if (r && HAS_KANA.test(r) && !HAS_KANJI.test(r) && !/[A-Za-z0-9]/.test(r)) {
    // 分詞只用來找助詞は／へ：讀音以 AI 給的為準，不然分詞沒讀音的詞（人名、十分…）會整個沒念出來
    const aligned = toks?.length ? alignParticles(r, toks.map((t) => ({ text: t.t, lemma: t.l, reading: t.r }))) : null;
    return speechKana(aligned ?? r);
  }
  // 2) 用本機 morph 分詞拼假名
  // 有漢字、數字或英文的詞查不到讀音就不用這條路：少念一個詞比改用內建語音更糟
  if (toks?.length && !toks.some((t) => /[\p{Script=Han}\p{N}A-Za-zＡ-Ｚａ-ｚ]/u.test(t.t) && !HAS_KANA.test(t.r))) {
    const joined = speechKana(
      toks.map((t) => t.r || t.t).join(" "),
      toks.map((t) => ({ text: t.t, lemma: t.l, reading: t.r })),
    );
    if (joined && HAS_KANA.test(joined) && !HAS_KANJI.test(joined)) return joined;
  }
  // 3) 原文本身就沒漢字
  if (text && HAS_KANA.test(text) && !HAS_KANJI.test(text)) {
    return speechKana(text);
  }
  return "";
}

export interface AudioSegment {
  role: SpeakerRole;
  text: string;
  kana: string;
  /** 對應 dialogue 陣列的索引（用於高亮逐字稿），非對話句為 -1 */
  turnIndex: number;
}

/**
 * 補上這題還沒有的本機分詞：題目剛串流出來（整科還沒出完）時沒有分詞，情境說明則一直都沒有。
 * 沒有分詞時助詞は會念成「は」，情境說明含漢字、沒有讀音，會單獨變成內建語音。
 */
export async function ensureQuestionToks(q: ExamQuestion): Promise<ExamQuestion> {
  const out: ExamQuestion = {
    ...q,
    dialogue: q.dialogue?.map((d) => ({ ...d })),
    spoken_question: q.spoken_question ? { ...q.spoken_question } : q.spoken_question,
    voice_options: q.voice_options?.map((v) => ({ ...v })),
  };
  const jobs: { text: string; set: (t: LocalTok[]) => void }[] = [];
  if (out.situation && !out.situationToks) jobs.push({ text: out.situation, set: (t) => (out.situationToks = t) });
  for (const x of [...(out.dialogue ?? []), ...(out.spoken_question ? [out.spoken_question] : []), ...(out.voice_options ?? [])])
    if (x.text && !x.toks?.length) jobs.push({ text: x.text, set: (t) => (x.toks = t) });
  const res = jobs.length ? await morphTokenize(jobs.map((j) => j.text)) : null;
  res?.forEach((t, i) => jobs[i]?.set(t));
  return out;
}

export function buildQuestionSegments(q: ExamQuestion): AudioSegment[] {
  const segs: AudioSegment[] = [];
  if (q.situation) {
    segs.push({
      role: "narrator",
      text: q.situation,
      kana: resolveLineKana(q.situation, q.situation_reading, q.situationToks),
      turnIndex: -1,
    });
  }
  q.dialogue?.forEach((d, idx) => {
    segs.push({
      role: d.speaker,
      text: d.text,
      kana: resolveLineKana(d.text, d.reading, d.toks),
      turnIndex: idx,
    });
  });
  if (q.spoken_question?.text) {
    segs.push({
      role: "narrator",
      text: q.spoken_question.text,
      kana: resolveLineKana(q.spoken_question.text, q.spoken_question.reading, q.spoken_question.toks),
      turnIndex: -1,
    });
  }
  if (q.qtype === "listen_quick" && q.voice_options?.length) {
    const nums = ["いちばん。", "にばん。", "さんばん。"];
    q.voice_options.forEach((v, i) => {
      const baseKana = resolveLineKana(v.text, v.reading, v.toks);
      segs.push({
        role: i % 2 === 0 ? "male" : "female",
        text: `${nums[i] ?? `${i + 1}。`} ${v.text}`,
        kana: baseKana ? `${nums[i] ?? ""}${baseKana}` : "",
        turnIndex: -1,
      });
    });
  }
  return segs;
}

export interface PlaybackState {
  status: "idle" | "loading" | "playing" | "paused";
  role: SpeakerRole | null;
  turnIndex: number;
  segmentIndex: number;
  engine: "voicevox" | "webspeech" | null;
  /** 沒有任何可用的語音，這次沒有播出來（不算播放過） */
  error?: string;
}

const IDLE: PlaybackState = { status: "idle", role: null, turnIndex: -1, segmentIndex: -1, engine: null };
export const NO_VOICE = "這台電腦沒有可用的日文語音，沒有播出聲音（不計入播放次數）。請到「設定 › 朗讀」安裝或啟動 VOICEVOX 後再播放。";
const CUT_SHORT = "後面的句子無法合成，這台電腦也沒有日文語音可以代替，所以播到一半就停了。請到「設定 › 朗讀」確認 VOICEVOX。";

const ROLE_PITCH: Record<SpeakerRole, number> = {
  narrator: 1.0,
  male: 0.85,
  female: 1.15,
  male2: 0.78,
  female2: 1.24,
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ExamAudioController {
  private seq = 0;
  private audio: HTMLAudioElement | null = null;
  private rate = 1.0;
  private paused = false;
  private resumeFn: (() => void) | null = null;
  private last: PlaybackState = IDLE;
  private onState: (st: PlaybackState) => void;

  constructor(onState: (st: PlaybackState) => void) {
    this.onState = onState;
  }

  /** 播放狀態；暫停中先記下來，繼續播放時才顯示。 */
  private emit(st: PlaybackState) {
    this.last = st;
    if (!this.paused) this.onState(st);
  }

  private applyRate(a: HTMLAudioElement) {
    a.playbackRate = this.rate;
    try {
      (a as any).preservesPitch = true;
    } catch {
      /* 忽略 */
    }
  }

  setRate(r: number) {
    this.rate = r;
    if (this.audio) this.applyRate(this.audio);
  }

  /** 停掉自己的聲音，不動畫面狀態。 */
  private silence() {
    this.seq++;
    if (this.paused) cancelWebSpeech();
    this.paused = false;
    this.audio?.pause();
    this.audio = null;
    const wake = this.resumeFn;
    this.resumeFn = null;
    wake?.();
  }

  /** 別的朗讀開始了（例如點單字小卡的喇叭）：讓出播放。 */
  private interrupted = () => {
    this.silence();
    this.emit(IDLE);
  };

  stop() {
    const active = this.last.status !== "idle" || this.paused;
    this.silence();
    releasePlayback(this.interrupted);
    if (active) cancelWebSpeech();
    this.emit(IDLE);
  }

  pause() {
    if (this.paused || this.last.status === "idle") return;
    this.paused = true;
    this.audio?.pause();
    try {
      speechSynthesis.pause();
    } catch {
      /* 忽略 */
    }
    this.onState({ ...this.last, status: "paused" });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.audio?.play().catch(() => {});
    try {
      speechSynthesis.resume();
    } catch {
      /* 忽略 */
    }
    this.onState(this.last);
    const wake = this.resumeFn;
    this.resumeFn = null;
    wake?.();
  }

  /** 暫停中就等到繼續（或停止）。 */
  private async whilePaused(my: number) {
    while (this.paused && my === this.seq) {
      await new Promise<void>((res) => (this.resumeFn = res));
    }
  }

  /** onStart 在第一次真的出聲時呼叫一次；合成或播放失敗、還沒出聲就停止都不會呼叫。 */
  async playSegments(segs: AudioSegment[], onComplete?: () => void, onStart?: () => void) {
    this.silence();
    claimPlayback(this.interrupted);
    const my = this.seq;
    let sounded = false;
    const started = () => {
      if (sounded || my !== this.seq) return;
      sounded = true;
      onStart?.();
    };
    if (!segs.length) {
      releasePlayback(this.interrupted);
      this.emit(IDLE);
      onComplete?.();
      return;
    }
    // 馬上顯示「合成中」：確認引擎要一點時間，不然看起來像沒按到
    this.emit({ status: "loading", role: segs[0].role, turnIndex: segs[0].turnIndex, segmentIndex: 0, engine: null });

    const vvOk = await voicevoxAvailable();
    if (my !== this.seq) return;
    const roles = vvOk ? await getRoleSpeakers() : null;
    if (my !== this.seq) return;

    let engine: "voicevox" | "webspeech" = vvOk ? "voicevox" : "webspeech";

    for (let i = 0; i < segs.length; i++) {
      await this.whilePaused(my);
      if (my !== this.seq) return;

      const seg = segs[i];
      const at = { role: seg.role, turnIndex: seg.turnIndex, segmentIndex: i };
      let b64: string | null = null;

      // 只有安全純假名才送 VOICEVOX
      if (roles && seg.kana) {
        this.emit({ status: "loading", ...at, engine: "voicevox" });
        b64 = await synth(seg.kana, null, roles[seg.role]).catch(() => null);
        if (my !== this.seq) return;
        // 預合成下一句
        const nxt = segs[i + 1];
        if (b64 !== null && nxt?.kana) synth(nxt.kana, null, roles[nxt.role]).catch(() => {});
        // 合成途中按了暫停：等按「繼續播放」才出聲
        await this.whilePaused(my);
        if (my !== this.seq) return;
      }

      if (b64 !== null) {
        engine = "voicevox";
        const a = new Audio(`data:audio/wav;base64,${b64}`);
        this.applyRate(a);
        this.audio = a;
        this.emit({ status: "playing", ...at, engine });
        await new Promise<void>((resolve) => {
          a.onplaying = started;
          a.onended = () => resolve();
          a.onerror = () => resolve();
          // 剛開始播就按暫停也會走到這裡，那時要留著等「繼續播放」
          a.play().catch(() => {
            if (!this.paused) resolve();
          });
        });
        if (my !== this.seq) return;
        this.audio = null;
      } else {
        engine = "webspeech";
        const ok = await this.playWebSpeech(seg, i, my, started);
        if (my !== this.seq) return;
        if (!ok) {
          releasePlayback(this.interrupted);
          this.silence();
          this.emit({ ...IDLE, error: sounded ? CUT_SHORT : NO_VOICE });
          return;
        }
      }

      if (i < segs.length - 1) {
        await sleep(380);
        if (my !== this.seq) return;
      }
    }

    releasePlayback(this.interrupted);
    this.paused = false;
    this.emit({ ...IDLE, engine });
    onComplete?.();
  }

  /** 用系統內建語音念一句；沒有日文語音時回傳 false。 */
  private async playWebSpeech(seg: AudioSegment, idx: number, my: number, started: () => void): Promise<boolean> {
    const voices = (await systemVoices()).filter((v) => v.lang.startsWith("ja"));
    await this.whilePaused(my);
    if (my !== this.seq) return true;
    if (!voices.length) return false;
    this.emit({ status: "playing", role: seg.role, turnIndex: seg.turnIndex, segmentIndex: idx, engine: "webspeech" });
    await new Promise<void>((resolve) => {
      try {
        const u = new SpeechSynthesisUtterance(seg.kana || seg.text);
        u.lang = "ja-JP";
        u.rate = this.rate;
        u.pitch = ROLE_PITCH[seg.role] ?? 1.0;
        const vIdx = seg.role === "male" || seg.role === "male2" ? 0 : Math.min(1, voices.length - 1);
        u.voice = voices[vIdx];
        // 有些語音念完不會通知：估一個寬鬆的上限（漢字一字約兩拍），暫停的時間不算
        let left = Math.max(4000, ((Math.max(seg.kana.length, seg.text.length * 2) + 8) * 280) / this.rate);
        const finish = () => {
          clearInterval(timer);
          resolve();
        };
        const timer = setInterval(() => {
          if (my !== this.seq) return finish();
          if (this.paused) return;
          left -= 250;
          if (left <= 0) {
            cancelWebSpeech();
            finish();
          }
        }, 250);
        u.onstart = started;
        u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
      } catch {
        resolve();
      }
    });
    return true;
  }
}

function cancelWebSpeech() {
  try {
    // 暫停中的佇列要先恢復，否則之後的朗讀也會停著不出聲
    speechSynthesis.cancel();
    speechSynthesis.resume();
  } catch {
    /* 忽略 */
  }
}
