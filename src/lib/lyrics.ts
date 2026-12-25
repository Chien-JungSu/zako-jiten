// 歌詞模式（使用者 2026-12-15 要求；同日「歌詞提速」規格改寫）：
// 1. 找歌：先不經 AI，用輸入直接查 LRCLIB 與 iTunes（歌名對得上就採用）；都對不上才請 AI 上網查原名（只搜一輪）
// 2. 後端向 LRCLIB 取完整歌詞（music.rs）；原文一到就用本機形態素解析標振假名（morph.rs）
// 3. 逐行翻譯只翻中文（每批 16 行、同時 4 批、重複的行只翻一次，英文狀聲詞行不送），翻完歌詞卡就算完成；
//    寓意、學習重點、重點單字、文法由 lyricsNotes.ts 在背景分四段生成；
//    逐詞對照（滑鼠停留標底色）等使用者點那一行時才產生
import { invoke } from "@tauri-apps/api/core";
import { api, askJson, Entry, parseJson, recordTiming, streamAI } from "./api";
import { canResume, Route } from "./fallback";
import { LYRICS_ALIGN_SYSTEM, LYRICS_ID_SYSTEM, LYRICS_LINES_SYSTEM, SEARCH_RULES } from "./prompts";
import { lyricsPrefer, tokenLimit } from "./settings";
import { FormatError, parseJsonLines } from "./jsonfix";
import { dropJob } from "./jobs";
import { dropNotes } from "./lyricsNotes";
import { toJaGlyphs, toTrad } from "./zh";
import type { Section } from "./lookup";
import type { LineTimes, Timeline } from "./lyricsSync";

export interface LyricsToken {
  /** 原文片段 */
  t: string;
  /** 平假名讀音（標點、空白為空字串） */
  r: string;
  /** 辭書形；助詞、標點等為 null（不能點） */
  l: string | null;
  /** 在這行中文翻譯裡對應的片段（滑鼠停留時標底色） */
  zh: string | null;
}

export interface LyricsLine {
  type: "line";
  i: number;
  zh: string;
  /** 舊條目：AI 切的詞（含逐詞對應）。新條目沒有，改用本機分詞 */
  tokens: LyricsToken[];
  /** 特殊念法（当て字）：AI 翻譯時回報，蓋掉本機讀音 */
  yomi?: { t: string; r: string }[];
}

/**
 * 使用者自己改的讀音（使用者 2026-12-20 要求：點振假名手動改，存在這首歌）。
 * ln 有值＝只套用在這一行（以原文比對，重複的副歌一起套；歌詞換版本後原文對不上就不套）；沒有＝整首歌的這個詞都套。
 * r 是空字串＝還原（拿掉之前改的讀音）。存在詳細內容裡，同一個詞與範圍以最後一筆為準。
 */
export interface UserYomi {
  type: "uyomi";
  t: string;
  r: string;
  ln?: string;
}
/** 讀音只能是假名（平假名、片假名、長音） */
export const isKanaReading = (r: string) => /^[ぁ-ゖァ-ヺー]+$/.test(r);
/** 比對行用的原文（和 canonIndex 一樣把空白正規化） */
export const lineKey = (l: string) => l.replace(/\s+/g, " ").trim();
const uyKey = (u: { t: string; ln?: string }) => `${u.t}\u0000${u.ln ?? ""}`;
/** 同一個詞與範圍只留最後一筆，拿掉還原（r 空白）的 */
export function mergeUserYomi(list: UserYomi[]): UserYomi[] {
  const m = new Map<string, UserYomi>();
  for (const u of list) {
    m.delete(uyKey(u));
    m.set(uyKey(u), u);
  }
  return [...m.values()].filter((u) => u.r);
}

/** 本機形態素解析的詞（後端 morph_tokenize）。 */
export interface LocalTok {
  t: string;
  r: string;
  l: string | null;
  /** 詞性（中文） */
  p: string;
  /** 活用說明（過去、て形・正在／狀態（ている）…），原形和寫法相同時沒有 */
  f?: string;
  /** 合併成這個顯示詞的形態素（套 AI 回報的特殊念法用） */
  m?: { t: string; r: string }[];
}

/** 逐詞對照：這行每個詞在譯文裡的對應片段（使用者點那一行時才產生）。 */
export interface LyricsAlign {
  type: "align";
  i: number;
  map: { t: string; zh: string | null }[];
}

export interface LyricsCore {
  kind: "lyrics";
  direction: string;
  title: string;
  title_reading?: string;
  artist: string;
  album?: string;
  duration?: number;
  title_zh?: string | null;
  title_source?: "official" | "common" | "literal" | null;
  note?: string | null;
  lrclib_id: number;
  /** 歌詞原文，一行一項；空字串是段落間隔 */
  lines: string[];
  synced?: boolean;
  /** 使用者貼的 YouTube 影片；offset＝影片時間比 LRCLIB 時間軸晚幾秒（負數＝早） */
  video?: { id: string; offset: number } | null;
  /** 每一行的時間（和 lines 同樣長度）；沒有＝還沒查到時間軸 */
  times?: LineTimes | null;
  searched?: boolean;
  tags: string[];
  special_note: null;
  note_terms?: never[];
}

export interface Lyrics {
  id: number;
  track: string;
  artist: string;
  album: string;
  duration: number;
  plain: string;
  synced: boolean;
  /** 文字系統：只有 ja 有歌詞內容；romaji／other＝LRCLIB 只找到羅馬拼音或英文等版本（plain 空白） */
  script: LyricsScript;
  /** 日文歌詞的來源（plain／synced／mixed／lyricsfile） */
  from: string;
}

export type LyricsScript = "ja" | "mixed" | "romaji" | "other";
/** 後端的歌詞文字系統判定（music::classify）；判定不了當作日文，不擋歌詞 */
export const lyricsScript = (text: string) => invoke<LyricsScript>("lyrics_script", { text }).catch(() => "ja" as LyricsScript);
const isJa = (l: Lyrics | null | undefined): l is Lyrics => !!l && (l.script ?? "ja") === "ja" && !!l.plain.trim();

export interface Preview {
  track: string;
  artist: string;
  album: string;
  preview_url: string;
  store_url: string;
  artwork: string;
}

export const lyricsGet = (track: string, artist: string) => invoke<Lyrics | null>("lyrics_get", { track, artist });
/** 不經 AI：用使用者輸入直接搜 LRCLIB，歌名（或歌名＋演唱者）對得上才回傳 */
export const lyricsQuick = (inputs: string[]) => invoke<Lyrics | null>("lyrics_quick", { inputs });
/** iTunes：輸入對得上的正式歌名與演唱者 */
export const musicIdentify = (input: string) => invoke<{ track: string; artist: string; album: string } | null>("music_identify", { input });
/** 本機分詞與讀音；辭典不能用時回傳 null（前端改用辭典逐詞補標） */
export const morphTokenize = (lines: string[]) => invoke<LocalTok[][] | null>("morph_tokenize", { lines }).catch(() => null);

/** 歌名比對（和後端 music::norm 相同規則）。 */
export const normTitle = (t: string) =>
  t
    .toLowerCase()
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s!?！？・･.,、。'"’“”「」『』()（）\[\]［］\-‐–—~〜～/／:：;；&＆*＊#＃♪☆★♡]/g, "");

// 查過但 LRCLIB 沒收錄：24 小時內同樣的輸入直接回報，不再重查（使用者 2026-12-15 規格 A4）
const MISS_KEY = "lyricsMiss";
const MISS_TTL = 24 * 3600 * 1000;
function missGet(q: string): string | null {
  try {
    const m = JSON.parse(localStorage.getItem(MISS_KEY) ?? "{}");
    const v = m[q];
    return v && Date.now() - v.at < MISS_TTL ? v.msg : null;
  } catch {
    return null;
  }
}
function missSet(q: string, msg: string) {
  try {
    const m = JSON.parse(localStorage.getItem(MISS_KEY) ?? "{}");
    for (const k of Object.keys(m)) if (Date.now() - m[k].at >= MISS_TTL) delete m[k];
    m[q] = { at: Date.now(), msg };
    localStorage.setItem(MISS_KEY, JSON.stringify(m));
  } catch {
    /* 存不了就算了 */
  }
}
/** 清除負快取（設定清除歌詞時） */
export const clearLyricsMiss = () => localStorage.removeItem(MISS_KEY);

/** 歌名的平假名讀音：用本機分詞，每個含漢字的詞都有讀音才算。 */
async function localReading(title: string): Promise<string> {
  const t = (await morphTokenize([title]))?.[0];
  if (!t?.length) return "";
  if (t.some((k) => /\p{Script=Han}/u.test(k.t) && !k.r)) return "";
  // 英數與符號的部分沒有讀音：整個歌名有英文時不給讀音（避免對齊錯）
  if (t.some((k) => /[A-Za-z0-9]/.test(k.t))) return "";
  return t.map((k) => k.r || (/^[ぁ-ゖァ-ヺー]+$/.test(k.t) ? k.t : "")).join("");
}
/** iTunes 的 30 秒試聽（只串流播放，不存檔） */
export const musicPreview = (track: string, artist: string) => invoke<Preview | null>("music_preview", { track, artist });

/** 歌詞整理成一行一項：去掉前後空白，連續空行只留一個（段落間隔），頭尾不留空行。 */
export function splitLyrics(plain: string): string[] {
  const out: string[] = [];
  for (const raw of plain.replace(/\r/g, "").split("\n")) {
    const l = raw.trim();
    if (!l && (!out.length || out[out.length - 1] === "")) continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}

const inflight = new Map<string, Promise<Entry>>();

type IdResult = {
  title?: string;
  title_reading?: string;
  artist?: string;
  alt_titles?: string[];
  /** 演唱者的其他寫法（官方英文、羅馬拼音名）：LRCLIB 常用英文名收錄 */
  artist_alts?: string[];
  title_zh?: string;
  title_source?: LyricsCore["title_source"];
  note?: string;
  found?: boolean;
};

/** AI 上網查歌名原文、演唱者、中文歌名（一定搜尋；App 搜尋有結果就不再讓 AI 自己補查）。 */
async function aiIdentify(q: string, onSearch: (s: string) => void, signal?: AbortSignal): Promise<IdResult> {
  const jq = toJaGlyphs(q);
  return askJson(
    {
      system: `${LYRICS_ID_SYSTEM}\n\n${SEARCH_RULES}`,
      json: true,
      search: true,
      forceSearch: true,
      searchSeed: q,
      searchAlts: jq !== q ? [jq] : [],
      onSearch,
      signal,
      maxTokens: tokenLimit("core"),
      label: "core",
      messages: [
        {
          role: "user",
          content: `【歌詞】請找出這首歌的日文原名與演唱者：${q}\n（搜尋時第一個查詢只用原文「${q}」${jq !== q ? `或日文字形「${jq}」` : ""}，可以加「歌」「歌詞」「曲」這類中性詞；不要自己加上猜測的歌手。查不到就換寫法再試。）`,
        },
      ],
    },
    (t) => parseJson<IdResult>(t),
  );
}

/** 改歌詞條目的核心（背景補齊、影片與時間軸）：排隊、每次讀最新內容再改，才不會互相蓋掉。條目已經換成別的歌就不寫。 */
let corePatching: Promise<unknown> = Promise.resolve();
export function patchCore(entry: Entry, fn: (cur: LyricsCore) => LyricsCore): Promise<void> {
  const next = corePatching
    .catch(() => {})
    .then(async () => {
      const fresh = await api.get(entry.id);
      if (!sameEntry(entry, fresh)) return;
      const core = fn(fresh!.core as unknown as LyricsCore);
      await invoke("entry_update_core", { id: entry.id, summary: `${core.artist}${core.title_zh ? `　${core.title_zh}` : ""}`, core });
      window.dispatchEvent(new CustomEvent("lyrics-core-updated", { detail: { id: entry.id, core } }));
    });
  corePatching = next;
  return next;
}
/** 這首歌在 LRCLIB 上的同步歌詞（跟唱用） */
export const lyricsTimelines = (c: LyricsCore) =>
  invoke<Timeline[]>("lyrics_timelines", { id: c.lrclib_id, track: c.title, artist: c.artist, duration: c.duration ?? 0 });

/** 背景補齊（不擋畫面）：不經 AI 找到歌時，中文歌名、介紹與歌名讀音由 AI 上網查好再寫回條目。 */
async function fillInfo(entry: Entry) {
  const c = entry.core as LyricsCore;
  let searched = false;
  try {
    const id = await aiIdentify(`${c.title} ${c.artist}`.trim(), () => (searched = true));
    // 查到的是別首歌就不採用
    if (!id.title || id.found === false || normTitle(id.title) !== normTitle(c.title)) return;
    await patchCore(entry, (cur) => ({
      ...cur,
      title_reading: cur.title_reading || id.title_reading || "",
      title_zh: cur.title_zh ?? (id.title_zh ? toTrad(id.title_zh) : null),
      title_source: cur.title_source ?? (searched || id.title_source === "literal" ? id.title_source ?? null : null),
      note: cur.note ?? id.note ?? null,
      searched: cur.searched || searched,
    }));
  } catch {
    /* 背景補齊失敗不影響歌詞 */
  }
}

/**
 * 歌詞模式的第一階段：查歌名與演唱者、取歌詞、存成條目（kind = "lyrics"）。
 * 條目 key＝「歌|LRCLIB 編號」，別名加「歌|」，不和一般單字條目互蓋。
 * 提速（使用者 2026-12-15 規格 A）：先用輸入直接查 LRCLIB 全文搜尋與 iTunes，歌名對得上就不問 AI（約 1 秒），
 * 中文歌名與介紹在背景補；都對不上（中文譯名、羅馬拼音…）才請 AI 上網查原名。
 */
export function lookupLyrics(query: string, onSearch?: (q: string) => void, onStatus?: (s: string) => void): Promise<Entry> {
  const q = query.trim().replace(/\s+/g, " ");
  let p = inflight.get(q);
  if (p) return p;
  p = (async () => {
    const found = await api.find(`歌|${q}`);
    if (found && (found.kind as string) === "lyrics") {
      await api.touch(found.id);
      return found;
    }
    const miss = missGet(q);
    if (miss) throw new Error(`${miss}（24 小時內查過；換個寫法或加上演唱者可以再查一次）`);
    const t0 = performance.now();
    const jq = toJaGlyphs(q);
    const inputs = [q, jq].filter((t, i, a) => t && a.indexOf(t) === i);
    onStatus?.("步驟 1/3：正在 LRCLIB 與 iTunes 找這首歌…");
    // 同時：LRCLIB 全文搜尋（輸入就是歌名或「歌名 演唱者」時直接命中）、iTunes 找正式歌名
    const quickP = lyricsQuick(inputs).catch(() => null);
    const itunesP = Promise.all(inputs.map((t) => musicIdentify(t).catch(() => null))).then((r) => r.find((x) => !!x) ?? null);
    const save = (lyr: Lyrics, info: IdResult, searched: boolean, fast: boolean, reading: string) => {
      const core: LyricsCore = {
        kind: "lyrics",
        direction: "日 → 中",
        title: lyr.track || info.title || q,
        title_reading: reading,
        artist: lyr.artist || info.artist || "",
        album: lyr.album,
        duration: lyr.duration,
        title_zh: info.title_zh ? toTrad(info.title_zh) : null,
        // 沒有真的搜尋過，就不能宣稱是官方或通行譯名
        title_source: searched || info.title_source === "literal" ? info.title_source ?? null : null,
        note: info.note ?? null,
        lrclib_id: lyr.id,
        lines: splitLyrics(lyr.plain),
        synced: lyr.synced,
        searched,
        tags: ["歌詞"],
        special_note: null,
      };
      // 找歌（查原名＋取歌詞）的等待時間，設定 › AI 用量顯示平均
      recordTiming("lyrics_find", performance.now() - t0);
      const title = info.title?.trim();
      return api
        .saveCore({
          key: `歌|${lyr.id}`,
          kind: "lyrics",
          title: core.title,
          summary: `${core.artist}${core.title_zh ? `　${core.title_zh}` : ""}`,
          core,
          aliases: [`歌|${q}`, ...(title ? [`歌|${title}`] : []), `歌|${core.title}`, `歌|${core.title}|${core.artist}`],
        })
        .then((e) => {
          if (fast) fillInfo(e);
          return e;
        });
    };
    // LRCLIB 上對得上歌名、卻只有羅馬拼音或英文版（使用者 2026-12-15 規格：不默默採用，找不到日文版要說明）
    let nonJa = null as LyricsScript | null;
    // 連線失敗不等於沒有收錄：記下來，最後不能說「沒有收錄」，也不能記進負快取
    let netErr = null as string | null;
    const fetchLyrics = (track: string, artist: string) =>
      lyricsGet(track, artist).catch((e) => {
        netErr = String(e?.message ?? e);
        return null;
      });
    const note = (l: Lyrics | null) => {
      if (l && (l.script ?? "ja") !== "ja" && !nonJa) nonJa = l.script;
    };
    const quick = await quickP;
    note(quick);
    if (isJa(quick)) return save(quick, {}, false, true, await localReading(quick.track));
    const it = await itunesP;
    if (it) {
      onStatus?.(`步驟 2/3：正在從 LRCLIB 取得歌詞：${it.track}／${it.artist}`);
      const lyr = await fetchLyrics(it.track, it.artist);
      if (lyr && normTitle(lyr.track) === normTitle(it.track)) {
        note(lyr);
        if (isJa(lyr)) return save(lyr, {}, false, true, await localReading(lyr.track));
      }
    }

    // 輸入對不上任何歌名（中文譯名、羅馬拼音、打錯字…）：請 AI 上網查原名
    let searched = false;
    const step1 = "步驟 1/3：正在上網查這首歌的原名與演唱者…";
    onStatus?.(step1);
    const id = await aiIdentify(q, (s) => {
      searched = true;
      if (onStatus) onStatus(s ? `步驟 1/3：正在網路搜尋：${s}` : step1);
      else onSearch?.(s);
    });
    const title = (id.title ?? "").trim();
    const artist = (id.artist ?? "").trim();
    if (!title || id.found === false) throw new Error(`找不到「${q}」這首歌。可以試試日文原名，或在歌名後面加上演唱者。`);
    onStatus?.(`步驟 2/3：正在從 LRCLIB 取得歌詞：${title}${artist ? `／${artist}` : ""}`);
    // AI 查到的原名先查；沒有再把其他寫法同時查，照優先順序取第一個有結果的
    const strs = (v: unknown) => (Array.isArray(v) ? v : []).map((t) => String(t ?? "").trim());
    const tries = [title, ...strs(id.alt_titles), jq, q].filter((t, i, a) => t && a.indexOf(t) === i);
    const artistAlts = artist ? strs(id.artist_alts).filter((t, i, a) => t && t !== artist && a.indexOf(t) === i).slice(0, 2) : [];
    // 前面 iTunes 那次連線失敗不影響這裡的結論（這裡會重查）
    netErr = null;
    let lyr: Lyrics | null = await fetchLyrics(tries[0], artist);
    note(lyr);
    const rest: [string, string][] = [...artistAlts.map((a): [string, string] => [title, a]), ...tries.slice(1).map((t): [string, string] => [t, artist])];
    if (!isJa(lyr) && rest.length) {
      const all = await Promise.all(rest.map(([t, a]) => fetchLyrics(t, a)));
      all.forEach(note);
      lyr = all.find(isJa) ?? null;
    }
    if (!isJa(lyr)) {
      const who = `「${title}」${artist ? `（${artist}）` : ""}`;
      if (netErr) throw new Error(`連不上歌詞資料庫 LRCLIB，沒辦法確認有沒有收錄${who}的歌詞。請確認網路連線，過一下再試一次。\n（原始訊息：${netErr}）`);
      const msg = nonJa
        ? `LRCLIB 上${who}只有${nonJa === "romaji" ? "羅馬拼音" : "英文或其他語言"}版本，找不到日文原文歌詞。羅馬拼音沒辦法標振假名、分詞與查單字，所以不顯示。`
        : `LRCLIB 沒有收錄${who}的歌詞。可以試試換個寫法，或加上演唱者。`;
      missSet(q, msg);
      throw new Error(msg);
    }
    return save(lyr, { ...id, title }, searched, false, lyr.track === title ? id.title_reading ?? "" : await localReading(lyr.track));
  })();
  inflight.set(q, p);
  p.finally(() => inflight.delete(q)).catch(() => {});
  return p;
}

/**
 * 舊快取（使用者 2026-12-15 規格「避免羅馬拼音歌詞」7）：之前存的歌詞若是羅馬拼音版，打開時重新查日文版。
 * 查到就換掉歌詞與 LRCLIB 編號，清掉舊的翻譯、對照與整理（重新翻譯）；查不到回傳說明，不顯示羅馬拼音。
 * 回傳 null＝這份歌詞是日文，照常顯示。
 */
const CHECKED = new Set<number>();

/**
 * 這次開 App 期間，每個條目編號是哪一份歌詞（建立時間＋LRCLIB 編號）。刪掉紀錄後資料庫會重用編號，
 * 以編號為鍵的背景工作、改過的讀音、逐詞對照都可能是舊歌的：不是同一份就全部丟掉。
 */
const OWNER = new Map<number, string>();
const ownerOf = (e: Entry) => `${e.created_at}:${(e.core as LyricsCore | null)?.lrclib_id}`;
function claimEntry(entry: Entry) {
  const o = ownerOf(entry);
  const old = OWNER.get(entry.id);
  OWNER.set(entry.id, o);
  if (old !== undefined && old !== o) forget(entry.id);
}
/** 丟掉這個編號在記憶體裡的一切：背景工作、改過的讀音、逐詞對照 */
function forget(id: number) {
  USER_YOMI.delete(id);
  EXTRA.delete(id);
  ALIGNED.delete(id);
  for (const k of aligning.keys()) if (k.startsWith(`${id}:`)) aligning.delete(k);
  CHECKED.delete(id);
  dropJob(`lyrics:${id}`);
  dropNotes(id);
}
/** 資料庫裡這個編號還是不是同一份歌詞（被刪掉、編號被別的條目用掉、或歌詞換了版本就不是） */
const sameEntry = (entry: Entry, fresh: Entry | null) => !!fresh && (fresh.kind as string) === "lyrics" && ownerOf(fresh) === ownerOf(entry);

export async function fixRomajiEntry(entry: Entry): Promise<{ entry: Entry } | { error: string } | null> {
  const c = entry.core as LyricsCore;
  claimEntry(entry);
  if (CHECKED.has(entry.id)) return null;
  const script = await lyricsScript(c.lines.join("\n"));
  if (script === "ja") {
    CHECKED.add(entry.id);
    return null;
  }
  let netErr = null as string | null;
  const lyr = await lyricsGet(c.title, c.artist).catch((e) => {
    netErr = String(e?.message ?? e);
    return null;
  });
  if (netErr) return { error: `這份歌詞不是日文原文（之前查詢時存下的），要重新向 LRCLIB 查日文版，但是現在連不上。請確認網路連線後按「重新查詢」。\n（原始訊息：${netErr}）` };
  if (!isJa(lyr)) {
    return {
      error: `這份歌詞是${script === "romaji" || script === "mixed" ? "羅馬拼音" : "英文或其他語言"}版本（之前查詢時存下的）。LRCLIB 目前找不到「${c.title}」的日文原文歌詞，羅馬拼音沒辦法標振假名、分詞與查單字，所以不顯示。`,
    };
  }
  const next: LyricsCore = { ...c, times: null, lines: splitLyrics(lyr.plain), lrclib_id: lyr.id, synced: lyr.synced, album: c.album || lyr.album };
  await invoke("entry_update_core", { id: entry.id, summary: entry.summary, core: next });
  await api.saveDetail(entry.id, "");
  forget(entry.id);
  claimEntry({ ...entry, core: next });
  CHECKED.add(entry.id);
  const fresh = await api.get(entry.id);
  return fresh ? { entry: fresh } : null;
}

export interface ParsedLyrics {
  lines: Map<number, LyricsLine>;
  sections: Map<string, Section>;
  /** 逐詞對照（行號 → 每個詞的對應片段） */
  aligns: Map<number, LyricsAlign>;
  /** 使用者改的讀音（已合併，最後一筆為準） */
  uyomi: UserYomi[];
  /** 最後一行還在串流中的段落或行（"line:3"、"summary"…） */
  current: string | null;
}

/**
 * 歌詞內容逐行解析：多批同時翻譯時，某一批可能停在寫到一半的行，後面接著別批的完整內容；
 * 整份一起掃描括號會被那一行帶歪，後面全部讀不到。所以能單獨解析的行直接採用，剩下的（多行物件、圍欄…）
 * 才交給容錯解析，而且只取兩個完整行之間的那一段。partial 只看最後一段。
 */
function parseRows(text: string, complete: boolean): { objects: any[]; partial: any | null } {
  const objects: any[] = [];
  let buf: string[] = [];
  const flush = (last: boolean) => {
    const src = buf.join("\n");
    buf = [];
    if (!src.includes("{")) return null;
    const r = parseJsonLines(src, complete || !last);
    objects.push(...r.objects);
    return r.partial;
  };
  for (const row of text.replace("<!--partial-->", "").split("\n")) {
    // 包成陣列時每行前後的括號與逗號不影響
    const t = row.trim().replace(/^\[\s*(?=\{)/, "").replace(/(\})\s*[,\]]\s*$/, "$1");
    let o: any = null;
    if (t.startsWith("{") && t.endsWith("}")) {
      try {
        o = JSON.parse(t);
      } catch {
        /* 交給容錯解析 */
      }
    }
    if (o?.type) {
      flush(false);
      objects.push(o);
    } else buf.push(row);
  }
  return { objects, partial: flush(true) };
}

/** 解析歌詞的詳細內容（JSON Lines）：逐行翻譯（type = line）、逐詞對照（align）與整理（summary、vocab、grammar）。 */
export function parseLyrics(text: string, complete = false): ParsedLyrics {
  const lines = new Map<number, LyricsLine>();
  const sections = new Map<string, Section>();
  const aligns = new Map<number, LyricsAlign>();
  const uy: UserYomi[] = [];
  let current: string | null = null;
  // 容錯解析（jsonfix.ts）：多行物件、圍欄、說明文字、包成陣列都照樣取出；最後寫到一半的物件寬鬆解析
  const { objects, partial } = parseRows(text, complete);
  if (partial?.type) current = partial.type === "line" ? `line:${partial.i}` : partial.type;
  for (const obj of partial ? [...objects, partial] : objects) {
    if (!obj?.type) continue;
    // 行號偶爾被寫成字串（"i":"3"）
    if (typeof obj.i === "string" && /^\d+$/.test(obj.i.trim())) obj.i = Number(obj.i);
    if (obj.type === "line" && Number.isInteger(obj.i)) {
      lines.set(obj.i, {
        type: "line",
        i: obj.i,
        zh: String(obj.zh ?? ""),
        tokens: Array.isArray(obj.tokens) ? obj.tokens.filter((k: any) => k && typeof k.t === "string") : [],
        yomi: Array.isArray(obj.yomi) ? obj.yomi.filter((y: any) => y && typeof y.t === "string" && typeof y.r === "string" && y.t && y.r) : undefined,
      });
    } else if (obj.type === "align" && Number.isInteger(obj.i) && Array.isArray(obj.map)) {
      aligns.set(obj.i, obj as LyricsAlign);
    } else if (obj.type === "uyomi") {
      if (typeof obj.t === "string" && obj.t && typeof obj.r === "string" && (!obj.r || isKanaReading(obj.r)))
        uy.push({ type: "uyomi", t: obj.t, r: obj.r, ...(typeof obj.ln === "string" && obj.ln ? { ln: obj.ln } : {}) });
    } else sections.set(obj.type, obj);
  }
  return { lines, sections, aligns, uyomi: mergeUserYomi(uy), current };
}

/**
 * 英文狀聲詞（使用者 2026-12-15 規格 8）：Oh、Ohh、Ah、Yeah、Wow、Whoa、La la la、Na na na…這類沒有實際意思的哼唱，
 * 不翻譯、不做小卡、不標讀音。連續重複的字母先合併（Ohhh→oh、Yeahhh→yeah），再看是不是由這些音節組成。
 */
const INTERJ_SYL = /^(?:la|na|da|ba|pa|ra|lu|oh|o|ah|a|ha|wo|whoa|wow|yeah|yea|ye|ya|hey|ho|uh|huh|hm|m|ooh|oo|wa|woah)+$/;
export function isInterjectionWord(w: string): boolean {
  const k = w.toLowerCase().replace(/[^a-z]/g, "");
  if (!k || !/^[a-zA-Z'’!?,.~\-]+$/.test(w)) return false;
  return INTERJ_SYL.test(k.replace(/(.)\1+/g, "$1"));
}
/** 整行都是英文狀聲詞（沒有日文、沒有其他英文詞）：不翻譯，譯文顯示原文。 */
export function isInterjectionLine(line: string): boolean {
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(line)) return false;
  const words = line.split(/[\s,，、.。!！?？~〜～…\-‐–—()（）"“”'‘’]+/).filter(Boolean);
  return words.length > 0 && words.every(isInterjectionWord);
}

/** 詳細內容的寫入排隊（同一首歌的整理各段、逐詞對照可能同時存檔）：每次讀最新內容再改。 */
const PATCHING = new Map<number, Promise<unknown>>();
export function patchDetail(entryId: number, fn: (raw: string, fresh: Entry | null) => string | null): Promise<void> {
  const prev = PATCHING.get(entryId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const fresh = await api.get(entryId);
      // fn 回傳 null＝不寫入（例如整理結果已經過期）
      const out = fn(fresh?.detail ?? "", fresh);
      if (out != null) await api.saveDetail(entryId, out);
    });
  PATCHING.set(entryId, next);
  return next;
}

/** 要翻的行（空行是段落間隔，不翻）。 */
const lineIndexes = (c: LyricsCore) => c.lines.map((l, i) => (l ? i : -1)).filter((i) => i >= 0);

/** 重複的行（副歌）對到第一次出現的行號，只翻一次（使用者 2026-12-15 規格 B2）。 */
export function canonIndex(c: LyricsCore): number[] {
  const first = new Map<string, number>();
  return c.lines.map((l, i) => {
    const k = l.replace(/\s+/g, " ").trim();
    if (!k) return i;
    if (!first.has(k)) first.set(k, i);
    return first.get(k)!;
  });
}

/** 每一行的翻譯：重複的行用第一次出現那行的翻譯與對照。 */
export function resolveLines(c: LyricsCore, p: ParsedLyrics): { lines: Map<number, LyricsLine>; aligns: Map<number, LyricsAlign> } {
  const canon = canonIndex(c);
  const lines = new Map<number, LyricsLine>();
  const aligns = new Map<number, LyricsAlign>();
  c.lines.forEach((l, i) => {
    if (!l) return;
    const ln = p.lines.get(i) ?? p.lines.get(canon[i]);
    if (ln) lines.set(i, ln.i === i ? ln : { ...ln, i });
    const al = p.aligns.get(i) ?? p.aligns.get(canon[i]);
    if (al) aligns.set(i, al);
  });
  return { lines, aligns };
}

/** 檢查過錯位譯文的標記（重翻過一次仍一樣就接受，不再每次打開都重翻） */
const DUP_CHECKED = "<!--dupchecked-->";

/**
 * 相鄰兩行原文不同、譯文卻一樣（使用者 2026-12-16 反映：「あたりまえにある奇跡を／決して忘れはしないように」
 * 兩行都翻成「為了絕不忘記」）：日文和中文語序相反時，AI 把下一行的意思搬到上一行。回傳要重翻的行（以第一次出現的行號）。
 */
export function misplacedLines(c: LyricsCore, text: string): number[] {
  const { lines } = resolveLines(c, parseLyrics(text, true));
  const canon = canonIndex(c);
  const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "");
  const rows = lineIndexes(c);
  const out = new Set<number>();
  for (let k = 0; k + 1 < rows.length; k++) {
    const a = rows[k];
    const b = rows[k + 1];
    if (canon[a] === canon[b] || isInterjectionLine(c.lines[a]) || isInterjectionLine(c.lines[b])) continue;
    const za = norm(String(lines.get(a)?.zh ?? ""));
    if (za && za === norm(String(lines.get(b)?.zh ?? ""))) {
      out.add(canon[a]);
      out.add(canon[b]);
    }
  }
  return [...out].sort((x, y) => x - y);
}

/** 逐行翻譯完成（不含整理；整理在背景另外生成，不擋歌詞卡）。 */
export function isLyricsComplete(e: Entry): boolean {
  if (!e.detail || e.detail.includes("<!--partial-->")) return false;
  const c = e.core as LyricsCore;
  if (untranslated(c, e.detail).length) return false;
  // 舊條目有錯位的譯文：打開時重翻那幾行一次
  return e.detail.includes(DUP_CHECKED) || misplacedLines(c, e.detail).length === 0;
}

/** 還沒有譯文的行（譯文空白也算沒翻）：只看完整的行，串流中寫到一半的不算。 */
export function untranslated(c: LyricsCore, text: string): number[] {
  const { lines } = resolveLines(c, parseLyrics(text, true));
  return lineIndexes(c).filter((i) => !String(lines.get(i)?.zh ?? "").trim());
}

/** 每批行數：只翻中文以後輸出變小，一批 16 行。 */
const BATCH = 16;
/** 同時翻譯的批數；遇到速率限制時自動降低。 */
const PARALLEL = 4;
/** 每批附上前後各 2 行當上下文（不再送整首歌詞）。 */
const CONTEXT = 2;

/** 只留完整的物件、整理成一行一個（串流到一半斷掉的那行丟掉，多行或包成陣列的攤平）。 */
export function keepComplete(text: string): string {
  return parseRows(text, true)
    .objects.filter((o) => o?.type)
    .map((o) => JSON.stringify(o))
    .join("\n");
}

export interface LyricsProgress {
  /** 已翻好的行數／要翻的行數 */
  done: number;
  total: number;
}

/** 等一下再送就可能成功的錯誤：速率限制、伺服器忙或過載 */
const isBusy = (e: any) => /速率限制|太頻繁|429|rate.?limit|too many requests|過載|忙碌|overload|529|503|high demand|unavailable/i.test(String(e?.message ?? e));
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      rej(new DOMException("已取消", "AbortError"));
    });
  });

/**
 * 逐行翻譯（每批 16 行、最多同時 4 批，邊串流邊顯示）。整理（寓意等）不在這裡，見 lyricsNotes.ts。
 * 重複的行只翻一次；遇到速率限制或伺服器忙時降低同時批數、等一下再重試那一批，不讓整首失敗。
 * 中斷時已翻好的行保留（存成 partial），重試只補還沒翻的部分。
 */
/** 正在翻譯的歌詞條目；逐詞對照在翻譯途中產生時先放 EXTRA，由翻譯流程併進內容一起存（避免互相覆蓋） */
const RUNNING = new Set<number>();
const EXTRA = new Map<number, string[]>();

export async function streamLyrics(entry: Entry, onText: (full: string) => void, partial = "", signal?: AbortSignal): Promise<string> {
  RUNNING.add(entry.id);
  try {
    return await streamLyricsInner(entry, onText, partial, signal);
  } finally {
    RUNNING.delete(entry.id);
    // 最後一次存檔途中才改的讀音、才產生的對照：翻譯流程不會再存了，直接寫進資料庫
    const late = EXTRA.get(entry.id);
    EXTRA.delete(entry.id);
    if (late?.length)
      await patchDetail(entry.id, (raw, fresh) => {
        if (!sameEntry(entry, fresh)) return null;
        const mark = raw.includes("<!--partial-->") ? "<!--partial-->" : "";
        return `${raw.replace("<!--partial-->", "").replace(/\n*$/, "\n")}${late.join("\n")}\n${mark}`;
      }).catch(() => {});
  }
}

async function streamLyricsInner(entry: Entry, onText: (full: string) => void, partial: string, signal?: AbortSignal): Promise<string> {
  const c = entry.core as LyricsCore;
  const t0 = performance.now();
  let base = keepComplete(partial);
  if (base) base += "\n";
  // 翻譯中斷後才存的讀音修改與逐詞對照（直接寫進資料庫，不在 partial 裡）：接回來，重試存檔時才不會蓋掉。
  // 讀音修改以資料庫為準（還原過的不能從 partial 裡復活）
  {
    const saved = await api.get(entry.id).catch(() => null);
    if (saved) {
      const isUy = (r: string) => /"type"\s*:\s*"uyomi"/.test(r);
      const rows = keepComplete(saved.detail ?? "").split("\n");
      const extra = rows.filter((r) => isUy(r) || (/"type"\s*:\s*"align"/.test(r) && !base.includes(r)));
      base = base.split("\n").filter((r) => !isUy(r)).join("\n");
      if (extra.length) base += extra.join("\n") + "\n";
    }
  }
  // 同時進行的串流各自累積，畫面上依開始順序接在已完成內容後面
  const live = new Map<number, string>();
  let seq = 0;
  const full = () => base + [...live.values()].join("\n");
  // 翻譯途中條目可能被刪掉、編號被別的詞條用掉，或歌詞換了版本：不是同一份就不寫
  const store = async (text: string) => {
    if (sameEntry(entry, await api.get(entry.id))) await api.saveDetail(entry.id, text);
  };
  onText(full());
  const head = `歌名：${c.title}（演唱：${c.artist}）`;
  // 存檔排隊，避免同時寫入時舊內容蓋掉新內容
  let saving = Promise.resolve();
  const drain = () => {
    const x = EXTRA.get(entry.id);
    if (x?.length) {
      base += x.join("\n") + "\n";
      EXTRA.delete(entry.id);
    }
  };
  const savePartial = () => {
    drain();
    const text = base + "<!--partial-->";
    return (saving = saving.then(() => store(text)).catch(() => {}));
  };
  const prefer = lyricsPrefer();
  const run = async (system: string, content: string, maxTokens: number, fast: boolean, route: Route) => {
    const k = seq++;
    live.set(k, "");
    try {
      await streamAI({
        system,
        messages: [{ role: "user", content }],
        maxTokens,
        label: "lyrics",
        signal,
        prefer: fast ? prefer : null,
        route,
        onDelta: (d) => {
          live.set(k, live.get(k)! + d);
          onText(full());
        },
      });
    } finally {
      // 完成（或失敗）的部分併進 base；失敗時打到一半的行丟掉，不能夾在中間影響後面的內容
      const out = keepComplete(live.get(k)!);
      live.delete(k);
      if (out) base += out + "\n";
      onText(full());
    }
    await savePartial();
  };
  /** 最多 limit 個同時跑；速率限制或伺服器忙時降一個、等 2、4、8 秒重排那一批（每批最多重試 3 次） */
  const pool = async (jobs: { route: Route; run: () => Promise<void> }[]) => {
    let limit = Math.min(PARALLEL, jobs.length);
    let active = 0;
    let failed: unknown = null;
    const queue = jobs.map((j) => ({ ...j, tries: 0 }));
    await new Promise<void>((resolve) => {
      const kick = () => {
        if (failed && !active) return resolve();
        if (!queue.length && !active) return resolve();
        while (!failed && active < limit && queue.length) {
          const job = queue.shift()!;
          active++;
          job
            .run()
            .catch(async (e) => {
              // 還有沒試過的模型：馬上換過去補這一批沒翻的行，不必等
              if (canResume(e, job.route, signal)) return void queue.unshift(job);
              if (e?.name !== "AbortError" && isBusy(e) && job.tries < 3) {
                const wait = 2000 * 2 ** job.tries++;
                limit = Math.max(1, limit - 1);
                await sleep(wait, signal).catch(() => {});
                if (!signal?.aborted) queue.unshift(job);
                else failed ??= e;
              } else failed ??= e;
            })
            .finally(() => {
              active--;
              kick();
            });
        }
      };
      kick();
    });
    if (failed) throw failed;
  };
  const canon = canonIndex(c);
  const unique = lineIndexes(c).filter((i) => canon[i] === i);
  /** 這一輪因為譯文錯位而重翻的行 */
  let redo = new Set<number>();
  /** 一批要翻的行＋前後各 2 行上下文（標 * 的是要翻的） */
  const batchText = (batch: number[]) => {
    const want = new Set(batch);
    const show = new Set<number>();
    for (const i of batch) for (let d = -CONTEXT; d <= CONTEXT; d++) if (c.lines[i + d]) show.add(i + d);
    const rows: string[] = [];
    let last = -2;
    for (const i of [...show].sort((a, b) => a - b)) {
      if (i !== last + 1 && rows.length) rows.push("…");
      rows.push(`${want.has(i) ? "*" : " "}${i}: ${c.lines[i]}`);
      last = i;
    }
    const again = batch.filter((i) => redo.has(i));
    const note = again.length ? `\n第 ${again.join("、")} 行上次的譯文和相鄰的行一模一樣（把別行的意思搬過來了），這次每行只翻它自己那行的內容，不要和其他行重複。` : "";
    return `${head}\n\n${rows.join("\n")}\n\n這次只翻標 * 的第 ${batch.join("、")} 行，依行號順序輸出 ${batch.length} 行 JSON。${note}`;
  };
  // 整行只有英文狀聲詞的行不送翻譯，譯文就是原文
  {
    const done = parseLyrics(base, true).lines;
    const pre = unique.filter((i) => !done.has(i) && isInterjectionLine(c.lines[i]));
    if (pre.length) {
      base += pre.map((i) => JSON.stringify({ type: "line", i, zh: c.lines[i].trim() })).join("\n") + "\n";
      onText(full());
    }
  }
  try {
    // 逐行翻譯；AI 漏掉的行再補一輪。第一批是歌詞開頭，最先排程
    // 上一輪漏翻或譯文錯位時用的模型：補翻先換別的
    let used: string[] = [];
    for (let round = 0; round < 2; round++) {
      const done = parseLyrics(base, true).lines;
      redo = new Set(misplacedLines(c, base));
      const todo = unique.filter((i) => !String(done.get(i)?.zh ?? "").trim() || redo.has(i));
      if (!todo.length) break;
      const jobs: { route: Route; run: () => Promise<void> }[] = [];
      for (let k = 0; k < todo.length; k += BATCH) {
        const batch = todo.slice(k, k + BATCH);
        const route = new Route(used);
        jobs.push({
          route,
          run: async () => {
            // 重試時前一個模型已經翻好的行不再送
            const now = parseLyrics(base, true).lines;
            const left = batch.filter((i) => redo.has(i) || !String(now.get(i)?.zh ?? "").trim());
            if (!left.length) return;
            // 上限依行數計算（每行約 120 tokens，另留思考與格式的空間），避免單批失控拖住整首
            const max = Math.min(tokenLimit("lyrics"), left.length * 120 + 1500);
            await run(LYRICS_LINES_SYSTEM, batchText(left), max, true, route);
          },
        });
      }
      await pool(jobs);
      used = jobs.flatMap((j) => j.route.current ?? []);
    }
    // 補了一輪仍有行沒翻（AI 漏掉、譯文空白）：當成中斷，不能存成「已完成」讓進度條跳過這些行
    const left = untranslated(c, base);
    if (left.length) throw new Error(`有 ${left.length} 行 AI 一直沒有翻出來（第 ${left.slice(0, 5).map((i) => i + 1).join("、")}${left.length > 5 ? "…" : ""} 行）。`);
  } catch (e) {
    await saving;
    drain();
    if (base.trim()) await store(base + "<!--partial-->");
    throw e;
  }
  await saving;
  drain();
  // 錯位的行最多重翻兩輪；仍一樣就接受（標記起來，打開時不再重翻）
  base = base.replace(DUP_CHECKED, "").replace(/\n*$/, "\n") + DUP_CHECKED;
  await store(base);
  // 從頭翻完整首的時間（中斷後接續的不算，避免拉低平均）；整理另記 lyrics_notes
  if (!partial.trim()) recordTiming("lyrics_all", performance.now() - t0);
  return base;
}

/** 目前的翻譯進度（給畫面上的進度條）：重複的行算翻好了。 */
export function lyricsProgress(c: LyricsCore, text: string): LyricsProgress {
  // 只算譯文完整、不是空白的行：寫到一半或出錯沒翻的行不算已翻
  const total = lineIndexes(c).length;
  return { done: total - untranslated(c, text).length, total };
}

/**
 * 逐詞對照（使用者點那一行時才產生，存進詳細內容，第二次不再呼叫 AI）。
 * 回傳每個詞在譯文裡的對應片段；存檔時以第一次出現的行號存，重複的行共用。
 */
const aligning = new Map<string, Promise<LyricsAlign>>();
/** 這次開 App 之後產生的逐詞對照（已完成的翻譯工作保留的是舊內容，離開再回來要從這裡補） */
const ALIGNED = new Map<number, Map<number, LyricsAlign>>();
export const newAligns = (entryId: number): ReadonlyMap<number, LyricsAlign> => ALIGNED.get(entryId) ?? new Map();
/** 對照是不是這句譯文的：重新翻譯後，舊對照的片段在新譯文裡找不到，就當作沒有對照（可以再按一次） */
export const alignFits = (a: LyricsAlign | undefined, zh: string): a is LyricsAlign => !!a && a.map.every((m) => !m.zh || !!highlightRange(toTrad(zh), m.zh));
export function alignLine(entry: Entry, i: number, tokens: { t: string }[], zh: string): Promise<LyricsAlign> {
  const c = entry.core as LyricsCore;
  const at = canonIndex(c)[i];
  const key = `${entry.id}:${at}:${zh}`;
  let p = aligning.get(key);
  if (p) return p;
  p = (async () => {
    const list = tokens.map((t, n) => `${n}: ${t.t}`).join("\n");
    const arr = await askJson(
      {
        system: LYRICS_ALIGN_SYSTEM,
        json: true,
        label: "lyrics",
        prefer: lyricsPrefer(),
        maxTokens: Math.min(tokenLimit("lyrics"), tokens.length * 30 + 1200),
        messages: [{ role: "user", content: `歌詞：${c.lines[i]}\n翻譯：${zh}\n詞（編號: 詞）：\n${list}` }],
      },
      (t) => {
        const out = parseJson<{ zh?: (string | null)[] }>(t);
        if (!Array.isArray(out.zh)) throw new FormatError("缺少 zh 陣列");
        return out.zh;
      },
    );
    const al: LyricsAlign = {
      type: "align",
      i: at,
      // 不是譯文裡真的出現的片段就丟掉（找不到就不標底色）
      map: tokens.map((t, n) => {
        const z = typeof arr[n] === "string" ? arr[n]!.trim() : "";
        return { t: t.t, zh: z && highlightRange(toTrad(zh), z) ? z : null };
      }),
    };
    if (!ALIGNED.has(entry.id)) ALIGNED.set(entry.id, new Map());
    ALIGNED.get(entry.id)!.set(at, al);
    if (RUNNING.has(entry.id)) {
      // 翻譯還在跑：交給翻譯流程下次存檔時一起存
      EXTRA.set(entry.id, [...(EXTRA.get(entry.id) ?? []), JSON.stringify(al)]);
    } else {
      await patchDetail(entry.id, (raw, fresh) => {
        if (!sameEntry(entry, fresh)) return null;
        const partialMark = raw.includes("<!--partial-->");
        const body = raw.replace("<!--partial-->", "").replace(/\n*$/, "\n");
        return `${body}${JSON.stringify(al)}\n${partialMark ? "<!--partial-->" : ""}`;
      });
    }
    return al;
  })();
  aligning.set(key, p);
  p.catch(() => aligning.delete(key));
  return p;
}

/**
 * 存使用者改的讀音（r 空字串＝還原）。翻譯還在跑時交給翻譯流程一起存；否則讀最新內容、拿掉同一個詞與範圍的舊紀錄再加上新的。
 */
const USER_YOMI = new Map<number, UserYomi[]>();
/** 這次開 App 之後改過的讀音（已完成的翻譯工作保留的是舊內容，所以另外記；重開 App 時從資料庫讀） */
export const editedYomi = (entryId: number): UserYomi[] => USER_YOMI.get(entryId) ?? [];
export function saveUserYomi(entryId: number, u: UserYomi): Promise<void> {
  USER_YOMI.set(entryId, [...editedYomi(entryId), u]);
  const line = JSON.stringify(u);
  if (RUNNING.has(entryId)) {
    EXTRA.set(entryId, [...(EXTRA.get(entryId) ?? []), line]);
    return Promise.resolve();
  }
  return patchDetail(entryId, (raw) => {
    const partialMark = raw.includes("<!--partial-->");
    const kept = raw
      .replace("<!--partial-->", "")
      .split("\n")
      .filter((r) => {
        if (!r.includes('"uyomi"')) return true;
        try {
          const o = JSON.parse(r.trim());
          return !(o?.type === "uyomi" && uyKey(o) === uyKey(u));
        } catch {
          return true;
        }
      })
      .join("\n")
      .replace(/\n*$/, "\n");
    // 還原時不必留紀錄（舊紀錄已拿掉）
    return `${kept}${u.r ? line + "\n" : ""}${partialMark ? "<!--partial-->" : ""}`;
  });
}

/** 給問ZAKO先生的背景：歌名、演唱者、逐行歌詞與翻譯、寓意總結。 */
export function lyricsContext(entry: Entry): string {
  const c = entry.core as LyricsCore;
  const parsed = parseLyrics((entry.detail ?? "").replace("<!--partial-->", ""));
  const { sections } = parsed;
  const { lines } = resolveLines(c, parsed);
  const out = [`歌曲：${c.title}（演唱：${c.artist}${c.title_zh ? `，中文歌名：${c.title_zh}` : ""}）`];
  // 寓意放前面：歌詞長時後面會被截掉
  const s = sections.get("summary");
  if (s?.text) out.push(`寓意：${toTrad(String(s.text))}`);
  out.push("歌詞與翻譯：");
  c.lines.forEach((l, i) => {
    if (l) out.push(lines.get(i)?.zh ? `${l}（${toTrad(lines.get(i)!.zh)}）` : l);
  });
  const text = out.join("\n");
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

/** 這行中文翻譯裡，哪一段對應到滑鼠停留的詞（找不到回傳 null）。 */
export function highlightRange(zh: string, part: string | null | undefined): [number, number] | null {
  const p = (part ?? "").trim();
  if (!p) return null;
  let at = zh.indexOf(p);
  if (at < 0) {
    const t = toTrad(p);
    at = zh.indexOf(t);
    if (at >= 0) return [at, at + t.length];
    return null;
  }
  return [at, at + p.length];
}
