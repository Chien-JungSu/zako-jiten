// 聽解多角色語音合成與播放控制：
// - VOICEVOX 啟動時查詢 /speakers 自動分派「旁白／男／女（＋男2／女2）」不同聲線
// - 絕不把漢字送進 VOICEVOX（先取 morph 分詞讀音或純假名 reading，再經 speechKana）
// - VOICEVOX 未開啟或該句沒有純假名讀音時，退回 Web Speech API（微調 pitch 區分角色）
import { api, TtsSpeaker } from "./api";
import type { ExamQuestion, SpeakerRole } from "./examTypes";
import { LocalTok, morphTokenize } from "./lyrics";
import { getSettings } from "./settings";
import { speechKana, stopSpeaking, voicevoxAvailable } from "./tts";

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
    speakerCache = { at: Date.now(), list };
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

const LETTER = /[\p{L}\p{N}]/u;
const toHira = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const kanaOnly = (s: string) => toHira(s).replace(/[^ぁ-ゖー]/g, "");
/** 這個詞的假名讀音；分詞沒有給讀音、原文也不是假名時是空字串。 */
const tokKana = (t: LocalTok) => t.r || (HAS_KANA.test(t.t) && !HAS_KANJI.test(t.t) && !/[\p{N}A-Za-zＡ-Ｚａ-ｚ]/u.test(t.t) ? t.t : "");

/**
 * AI 的整句讀音沒有分詞，照著念助詞は／へ會念錯；分詞知道哪個是助詞，但有些詞沒有讀音（「十分」有兩種念法、未知詞）
 * 或念法和 AI 不同。這裡以 AI 的讀音為準，用分詞逐詞對位，只把助詞改成實際發音。
 */
function withParticleSounds(reading: string, toks: LocalTok[]): string {
  const src = reading.replace(/\s+/g, "");
  const h = toHira(src);
  const keys = toks.map((t) => kanaOnly(tokKana(t)));
  let out = "";
  let pos = 0;
  toks.forEach((t, i) => {
    const key = keys[i];
    if (!key) return;
    let at = pos;
    while (at < h.length && !/[ぁ-ゖー]/.test(h[at])) at++;
    if (!h.startsWith(key, at)) {
      // 對不上（前面有詞的念法不同）：連同下一個詞一起往後找；太短又沒有下一個詞可確認的就不猜
      const next = keys.slice(i + 1).find(Boolean) ?? "";
      at = key.length + next.length >= 2 ? h.indexOf(key + next, pos) : -1;
      if (at < 0) return;
    }
    const end = at + key.length;
    out += src.slice(pos, at) + (t.l ? src.slice(at, end) : speechKana("", [{ text: key, lemma: null, reading: key }]));
    pos = end;
  });
  return speechKana(out + src.slice(pos));
}

/** 取得送給 VOICEVOX 的安全純假名讀音；若含漢字則回傳空字串（絕不送漢字給 VOICEVOX）。 */
export function resolveLineKana(text: string, reading?: string, toks?: LocalTok[]): string {
  // 1) 若 AI 給的 reading 是純假名且無漢字，先用它（通常已含數字正確念法）
  const r = String(reading ?? "").trim();
  if (r && HAS_KANA.test(r) && !HAS_KANJI.test(r) && !/[A-Za-z0-9]/.test(r)) {
    return toks?.length ? withParticleSounds(r, toks) : speechKana(r);
  }
  // 2) 用本機 morph 分詞拼假名；有任何一個詞沒有讀音就不用（那個詞會整個被跳過不念），改由內建語音念原文
  if (toks?.length && toks.every((t) => !LETTER.test(t.t) || tokKana(t))) {
    const joined = speechKana(
      toks.map((t) => tokKana(t) || t.t).join(" "),
      toks.map((t) => ({ text: t.t, lemma: t.l, reading: tokKana(t) })),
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
}

const ROLE_PITCH: Record<SpeakerRole, number> = {
  narrator: 1.0,
  male: 0.85,
  female: 1.15,
  male2: 0.78,
  female2: 1.24,
};

const synthCache = new Map<string, Promise<string>>();

function synthWithSpeaker(speaker: number, kana: string): Promise<string> {
  const s = getSettings();
  const k = `${speaker}|${kana}`;
  let p = synthCache.get(k);
  if (!p) {
    p = api.ttsSpeak(s.voicevoxUrl, speaker, kana, null);
    synthCache.set(k, p);
    p.catch(() => synthCache.delete(k));
  }
  return p;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ExamAudioController {
  private seq = 0;
  private audio: HTMLAudioElement | null = null;
  private rate = 1.0;
  private paused = false;
  private resumeFn: (() => void) | null = null;
  private onState: (st: PlaybackState) => void;
  /** 目前播到哪一句（暫停後繼續時要還原畫面狀態） */
  private last: PlaybackState | null = null;

  constructor(onState: (st: PlaybackState) => void) {
    this.onState = (st) => {
      if (st.status !== "paused") this.last = st;
      onState(st);
    };
  }

  private async whilePaused(my: number) {
    while (this.paused && my === this.seq) {
      await new Promise<void>((res) => (this.resumeFn = res));
    }
  }

  setRate(r: number) {
    this.rate = r;
    if (this.audio) {
      this.audio.playbackRate = r;
      try {
        (this.audio as any).preservesPitch = true;
      } catch {
        /* 忽略 */
      }
    }
  }

  stop() {
    this.seq++;
    this.paused = false;
    this.resumeFn = null;
    if (this.audio) {
      this.audio.pause();
      this.audio = null;
    }
    stopSpeaking();
    try {
      speechSynthesis.resume(); // 暫停中直接停止時要解除暫停，不然下一次播放會沒有聲音
    } catch {
      /* 忽略 */
    }
    this.onState({ status: "idle", role: null, turnIndex: -1, segmentIndex: -1, engine: null });
  }

  pause() {
    this.paused = true;
    if (this.audio) this.audio.pause();
    try {
      speechSynthesis.pause();
    } catch {
      /* 忽略 */
    }
    this.onState({ status: "paused", role: null, turnIndex: -1, segmentIndex: -1, engine: null });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.last) this.onState(this.last);
    if (this.audio) {
      this.audio.play().catch(() => {});
    }
    try {
      speechSynthesis.resume();
    } catch {
      /* 忽略 */
    }
    this.resumeFn?.();
    this.resumeFn = null;
  }

  async playSegments(segs: AudioSegment[], onComplete?: () => void) {
    this.stop();
    const my = this.seq;
    if (!segs.length) {
      onComplete?.();
      return;
    }

    let vvOk = await voicevoxAvailable();
    if (my !== this.seq) return;
    // 引擎剛關掉（可用狀態有 60 秒快取）：查不到聲線就改用內建語音，不能按了沒反應
    const roles = vvOk ? await getRoleSpeakers().catch(() => null) : null;
    if (!roles) vvOk = false;
    if (my !== this.seq) return;

    let usedAnyEngine: "voicevox" | "webspeech" = vvOk ? "voicevox" : "webspeech";

    for (let i = 0; i < segs.length; i++) {
      if (my !== this.seq) return;
      await this.whilePaused(my);
      if (my !== this.seq) return;

      const seg = segs[i];
      const spId = roles?.[seg.role] ?? getSettings().voicevoxStyle;

      // 只有安全純假名才送 VOICEVOX
      if (vvOk && seg.kana) {
        this.onState({ status: "loading", role: seg.role, turnIndex: seg.turnIndex, segmentIndex: i, engine: "voicevox" });
        try {
          const b64 = await synthWithSpeaker(spId, seg.kana);
          // 合成途中按了暫停：等繼續再播
          await this.whilePaused(my);
          if (my !== this.seq) return;
          // 預合成下一句
          const nxt = segs[i + 1];
          if (nxt?.kana && roles) synthWithSpeaker(roles[nxt.role], nxt.kana).catch(() => {});

          usedAnyEngine = "voicevox";
          const a = new Audio(`data:audio/wav;base64,${b64}`);
          a.playbackRate = this.rate;
          try {
            (a as any).preservesPitch = true;
          } catch {
            /* 忽略 */
          }
          this.audio = a;
          this.onState({ status: "playing", role: seg.role, turnIndex: seg.turnIndex, segmentIndex: i, engine: "voicevox" });

          await new Promise<void>((resolve) => {
            a.onended = () => resolve();
            a.onerror = () => resolve();
            // 剛開始播就按暫停也會讓 play() 失敗，這時等「繼續」再播，不能跳過這一句
            a.play().catch(() => {
              if (!this.paused) resolve();
            });
          });
          if (my !== this.seq) return;
          this.audio = null;
        } catch {
          usedAnyEngine = "webspeech";
          await this.playWebSpeech(seg, i, my);
        }
      } else {
        usedAnyEngine = "webspeech";
        await this.playWebSpeech(seg, i, my);
      }

      if (i < segs.length - 1 && my === this.seq) {
        await sleep(380);
      }
    }

    if (my === this.seq) {
      this.onState({ status: "idle", role: null, turnIndex: -1, segmentIndex: -1, engine: usedAnyEngine });
      onComplete?.();
    }
  }

  private async playWebSpeech(seg: AudioSegment, idx: number, my: number) {
    if (my !== this.seq) return;
    this.onState({ status: "playing", role: seg.role, turnIndex: seg.turnIndex, segmentIndex: idx, engine: "webspeech" });
    await new Promise<void>((resolve) => {
      try {
        const u = new SpeechSynthesisUtterance(seg.kana || seg.text);
        u.lang = "ja-JP";
        u.rate = this.rate;
        u.pitch = ROLE_PITCH[seg.role] ?? 1.0;
        const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("ja"));
        if (voices.length) {
          const vIdx = seg.role === "male" || seg.role === "male2" ? 0 : Math.min(1, voices.length - 1);
          u.voice = voices[vIdx];
        }
        const timer = setTimeout(resolve, Math.max(2500, (seg.text.length + 6) * 280));
        u.onend = () => {
          clearTimeout(timer);
          resolve();
        };
        u.onerror = () => {
          clearTimeout(timer);
          resolve();
        };
        speechSynthesis.speak(u);
      } catch {
        resolve();
      }
    });
  }
}
