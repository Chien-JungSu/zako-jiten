// 歌詞模式（使用者 2026-12-15 要求）：
// 1. AI 上網查出歌名原文與演唱者（LYRICS_ID_SYSTEM，一定搜尋）
// 2. 後端向 LRCLIB 取完整歌詞（music.rs）
// 3. 逐行翻譯（每批 12 行，JSON Lines）→ 寓意總結、重點單字、文法
import { invoke } from "@tauri-apps/api/core";
import { api, Entry, parseJson, recordTiming, streamAI } from "./api";
import { LYRICS_ID_SYSTEM, LYRICS_LINES_SYSTEM, LYRICS_NOTES_SYSTEM, SEARCH_RULES } from "./prompts";
import { tokenLimit } from "./settings";
import { parsePartialJson } from "./partialJson";
import { toJaGlyphs, toTrad } from "./zh";
import type { Section } from "./lookup";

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
  tokens: LyricsToken[];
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
}

export interface Preview {
  track: string;
  artist: string;
  album: string;
  preview_url: string;
  store_url: string;
  artwork: string;
}

export const lyricsGet = (track: string, artist: string) => invoke<Lyrics | null>("lyrics_get", { track, artist });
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

/**
 * 歌詞模式的第一階段：查歌名與演唱者、取歌詞、存成條目（kind = "lyrics"）。
 * 條目 key＝「歌|LRCLIB 編號」，別名加「歌|」，不和一般單字條目互蓋。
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
    const t0 = performance.now();
    let searched = false;
    const jq = toJaGlyphs(q);
    const step1 = "步驟 1/3：正在上網查這首歌的原名與演唱者…";
    onStatus?.(step1);
    // 提速：AI 查歌名的同時，先用使用者輸入向 LRCLIB 查（使用者常直接打日文原名），AI 查到的名稱對得上就直接用
    const pre = new Map<string, Promise<Lyrics | null>>();
    const prefetch = (t: string, a: string) => {
      const k = `${t}\u0000${a}`;
      if (!pre.has(k)) pre.set(k, lyricsGet(t, a).catch(() => null));
      return pre.get(k)!;
    };
    [jq, q].forEach((t) => prefetch(t, ""));
    const id = parseJson<{
      title?: string;
      title_reading?: string;
      artist?: string;
      alt_titles?: string[];
      title_zh?: string;
      title_source?: LyricsCore["title_source"];
      note?: string;
      found?: boolean;
    }>(
      await streamAI({
        system: `${LYRICS_ID_SYSTEM}\n\n${SEARCH_RULES}`,
        json: true,
        search: true,
        forceSearch: true,
        searchSeed: q,
        searchAlts: jq !== q ? [jq] : [],
        onSearch: (s) => {
          searched = true;
          if (onStatus) onStatus(s ? `步驟 1/3：正在網路搜尋：${s}` : step1);
          else onSearch?.(s);
        },
        maxTokens: tokenLimit("core"),
        label: "core",
        messages: [
          {
            role: "user",
            content: `【歌詞】請找出這首歌的日文原名與演唱者：${q}\n（搜尋時第一個查詢只用原文「${q}」${jq !== q ? `或日文字形「${jq}」` : ""}，可以加「歌」「歌詞」「曲」這類中性詞；不要自己加上猜測的歌手。查不到就換寫法再試。）`,
          },
        ],
      }),
    );
    const title = (id.title ?? "").trim();
    const artist = (id.artist ?? "").trim();
    if (!title || id.found === false) throw new Error(`找不到「${q}」這首歌。可以試試日文原名，或在歌名後面加上演唱者。`);
    onStatus?.(`步驟 2/3：正在從 LRCLIB 取得歌詞：${title}${artist ? `／${artist}` : ""}`);
    // 依序試：AI 查到的原名、其他寫法、使用者輸入（可能含演唱者，先去掉看看）
    const tries = [title, ...(id.alt_titles ?? []).map((t) => String(t ?? "").trim()), jq, q].filter(
      (t, i, a) => t && a.indexOf(t) === i,
    );
    // AI 查到的原名先查；沒有再把其他寫法同時查（不再一個一個等），照優先順序取第一個有結果的；
    // 先前用輸入預查到、歌名又對得上 AI 查到的名稱時直接用
    const norm = (t: string) => t.toLowerCase().replace(/[\s・･'’"“”「」『』()（）\[\]!！?？.,、。〜~-]/g, "");
    const names = new Set(tries.map(norm));
    const early = (await Promise.all([...pre.values()])).find((l) => l && names.has(norm(l.track)) && (!artist || norm(l.artist).includes(norm(artist)) || norm(artist).includes(norm(l.artist))));
    let lyr: Lyrics | null = early ?? null;
    if (!lyr) lyr = await prefetch(tries[0], artist);
    if (!lyr && tries.length > 1) {
      const all = await Promise.all(tries.slice(1).map((t) => prefetch(t, artist)));
      lyr = all.find((l) => !!l) ?? null;
    }
    if (!lyr) throw new Error(`LRCLIB 沒有收錄「${title}」${artist ? `（${artist}）` : ""}的歌詞。可以試試換個寫法，或加上演唱者。`);
    const core: LyricsCore = {
      kind: "lyrics",
      direction: "日 → 中",
      title: lyr.track || title,
      title_reading: lyr.track === title ? id.title_reading ?? "" : "",
      artist: lyr.artist || artist,
      album: lyr.album,
      duration: lyr.duration,
      title_zh: id.title_zh ? toTrad(id.title_zh) : null,
      // 沒有真的搜尋過，就不能宣稱是官方或通行譯名
      title_source: searched || id.title_source === "literal" ? id.title_source ?? null : null,
      note: id.note ?? null,
      lrclib_id: lyr.id,
      lines: splitLyrics(lyr.plain),
      synced: lyr.synced,
      searched,
      tags: ["歌詞"],
      special_note: null,
    };
    // 找歌（查原名＋取歌詞）的等待時間，設定 › AI 用量顯示平均
    recordTiming("lyrics_find", performance.now() - t0);
    return api.saveCore({
      key: `歌|${lyr.id}`,
      kind: "lyrics",
      title: core.title,
      summary: `${core.artist}${core.title_zh ? `　${core.title_zh}` : ""}`,
      core,
      aliases: [`歌|${q}`, `歌|${title}`, `歌|${core.title}`, `歌|${core.title}|${core.artist}`],
    });
  })();
  inflight.set(q, p);
  p.finally(() => inflight.delete(q)).catch(() => {});
  return p;
}

export interface ParsedLyrics {
  lines: Map<number, LyricsLine>;
  sections: Map<string, Section>;
  /** 最後一行還在串流中的段落或行（"line:3"、"summary"…） */
  current: string | null;
}

/** 解析歌詞的詳細內容（JSON Lines）：逐行翻譯（type = line）與整理（summary、vocab、grammar）。 */
export function parseLyrics(text: string, complete = false): ParsedLyrics {
  const lines = new Map<number, LyricsLine>();
  const sections = new Map<string, Section>();
  let current: string | null = null;
  const rows = text.split("\n");
  rows.forEach((row, n) => {
    const t = row.trim().replace(/^```(json)?/, "").replace(/```$/, "");
    if (!t.startsWith("{")) return;
    let obj: any = null;
    try {
      obj = JSON.parse(t);
    } catch {
      if (complete || n !== rows.length - 1) return;
      obj = parsePartialJson<any>(t);
      if (obj?.type) current = obj.type === "line" ? `line:${obj.i}` : obj.type;
    }
    if (!obj?.type) return;
    if (obj.type === "line" && Number.isInteger(obj.i)) {
      lines.set(obj.i, { type: "line", i: obj.i, zh: String(obj.zh ?? ""), tokens: Array.isArray(obj.tokens) ? obj.tokens.filter((k: any) => k && typeof k.t === "string") : [] });
    } else sections.set(obj.type, obj);
  });
  return { lines, sections, current };
}

export const LYRICS_NOTES = ["summary", "vocab", "grammar"] as const;

/** 要翻的行（空行是段落間隔，不翻）。 */
const lineIndexes = (c: LyricsCore) => c.lines.map((l, i) => (l ? i : -1)).filter((i) => i >= 0);

export function isLyricsComplete(e: Entry): boolean {
  if (!e.detail || e.detail.includes("<!--partial-->")) return false;
  const { sections } = parseLyrics(e.detail, true);
  return LYRICS_NOTES.every((s) => sections.has(s));
}

const BATCH = 12;

/** 完整的那幾行原文（只留 JSON 解析得了的行，串流到一半斷掉的最後一行丟掉）。 */
function keepComplete(text: string): string {
  return text
    .replace("<!--partial-->", "")
    .split("\n")
    .filter((r) => {
      try {
        return !!JSON.parse(r.trim())?.type;
      } catch {
        return false;
      }
    })
    .join("\n");
}

/**
 * 逐行翻譯（每批 12 行，邊串流邊顯示），翻完再寫寓意總結、重點單字與文法。
 * 中斷時已翻好的行保留（存成 partial），重試只補還沒翻的部分。
 */
export interface LyricsProgress {
  /** 已翻好的行數／要翻的行數 */
  done: number;
  total: number;
  /** 寓意、重點單字、文法是否已寫好 */
  notes: boolean;
}

/** 同時翻譯的批數（每批 12 行）。太多容易撞到供應商的速率限制。 */
const PARALLEL = 3;

/**
 * 逐行翻譯（每批 12 行，同時跑 3 批，邊串流邊顯示），寓意總結、重點單字與文法和翻譯同時寫（提速，使用者 2026-12-15 要求）。
 * 中斷時已翻好的行保留（存成 partial），重試只補還沒翻的部分。
 */
export async function streamLyrics(entry: Entry, onText: (full: string) => void, partial = "", signal?: AbortSignal): Promise<string> {
  const c = entry.core as LyricsCore;
  const t0 = performance.now();
  let base = keepComplete(partial);
  if (base) base += "\n";
  // 同時進行的串流各自累積，畫面上依開始順序接在已完成內容後面
  const live = new Map<number, string>();
  let seq = 0;
  const full = () => base + [...live.values()].join("");
  onText(full());
  const numbered = c.lines.map((l, i) => (l ? `${i}: ${l}` : "")).join("\n");
  const head = `歌名：${c.title}（演唱：${c.artist}）`;
  // 存檔排隊，避免同時寫入時舊內容蓋掉新內容
  let saving = Promise.resolve();
  const save = (t: string) => (saving = saving.then(() => api.saveDetail(entry.id, t)).catch(() => {}));
  const run = async (system: string, content: string, feature: "lyrics" | "detail") => {
    const k = seq++;
    live.set(k, "");
    try {
      await streamAI({
        system,
        messages: [{ role: "user", content }],
        maxTokens: tokenLimit(feature),
        label: "lyrics",
        signal,
        onDelta: (d) => {
          live.set(k, live.get(k)! + d);
          onText(full());
        },
      });
    } finally {
      // 完成（或失敗）的部分併進 base；失敗時打到一半的行由 keepComplete 在重試時丟掉
      const out = live.get(k)!;
      live.delete(k);
      base += out.endsWith("\n") || !out ? out : out + "\n";
      onText(full());
    }
    await save(base + "<!--partial-->");
  };
  /** 最多 n 個同時跑 */
  const pool = async (jobs: (() => Promise<void>)[], n: number) => {
    let next = 0;
    let failed: unknown = null;
    const worker = async () => {
      while (next < jobs.length && !failed) {
        const j = jobs[next++];
        try {
          await j();
        } catch (e) {
          failed ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
    if (failed) throw failed;
  };
  const notesJob = async () => {
    const parsed = parseLyrics(base, true);
    const missing = LYRICS_NOTES.filter((s) => !parsed.sections.has(s));
    if (!missing.length) return;
    // 和翻譯同時寫：只用原文（已有翻譯的行附上翻譯）
    const pairs = c.lines.map((l, i) => (l ? `${l}${parsed.lines.get(i)?.zh ? `\n→ ${parsed.lines.get(i)!.zh}` : ""}` : "")).join("\n");
    await run(
      LYRICS_NOTES_SYSTEM,
      `${head}\n\n歌詞${parsed.lines.size ? "與翻譯" : ""}：\n${pairs}${missing.length < LYRICS_NOTES.length ? `\n\n前面的段落已完成，這次只輸出這些 type：${missing.join("、")}。` : ""}`,
      "detail",
    );
  };
  try {
    // 逐行翻譯；AI 漏掉的行再補一輪。寓意等整理在第一輪和翻譯一起開始
    let notes: Promise<void> | null = null;
    for (let round = 0; round < 2; round++) {
      const done = parseLyrics(base, true).lines;
      const todo = lineIndexes(c).filter((i) => !done.has(i));
      if (!todo.length) break;
      const jobs: (() => Promise<void>)[] = [];
      for (let k = 0; k < todo.length; k += BATCH) {
        const batch = todo.slice(k, k + BATCH);
        jobs.push(() =>
          run(
            LYRICS_LINES_SYSTEM,
            `${head}\n\n完整歌詞（行號: 歌詞）：\n${numbered}\n\n這次只翻第 ${batch.join("、")} 行，依行號順序輸出 ${batch.length} 行 JSON。`,
            "lyrics",
          ),
        );
      }
      if (!notes) {
        notes = notesJob();
        notes.catch(() => {}); // 錯誤在下面 await 時才拋出
      }
      await pool(jobs, PARALLEL);
    }
    if (notes) await notes;
    else await notesJob();
    // 整理那一輪如果漏了段落，再補一次
    await notesJob();
  } catch (e) {
    await saving;
    if (base.trim()) await api.saveDetail(entry.id, base + "<!--partial-->");
    throw e;
  }
  await saving;
  await api.saveDetail(entry.id, base);
  // 從頭翻完整首的時間（中斷後接續的不算，避免拉低平均）
  if (!partial.trim()) recordTiming("lyrics_all", performance.now() - t0);
  return base;
}

/** 目前的翻譯進度（給畫面上的進度條）。 */
export function lyricsProgress(c: LyricsCore, text: string): LyricsProgress {
  const { lines, sections } = parseLyrics(text);
  const total = lineIndexes(c).length;
  return { done: lineIndexes(c).filter((i) => lines.has(i)).length, total, notes: LYRICS_NOTES.every((s) => sections.has(s)) };
}

/** 給問ZAKO先生的背景：歌名、演唱者、逐行歌詞與翻譯、寓意總結。 */
export function lyricsContext(entry: Entry): string {
  const c = entry.core as LyricsCore;
  const { lines, sections } = parseLyrics((entry.detail ?? "").replace("<!--partial-->", ""));
  const out = [`歌曲：${c.title}（演唱：${c.artist}${c.title_zh ? `，中文歌名：${c.title_zh}` : ""}）`, "歌詞與翻譯："];
  c.lines.forEach((l, i) => {
    if (l) out.push(lines.get(i)?.zh ? `${l}（${toTrad(lines.get(i)!.zh)}）` : l);
  });
  const s = sections.get("summary");
  if (s?.text) out.push(`寓意：${toTrad(String(s.text))}`);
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
