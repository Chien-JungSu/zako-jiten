// 歌詞跟唱（YouTube 影片＋LRCLIB 時間軸）的純函式：不碰後端與畫面，回歸檢查 npm run check:sync。

/** LRCLIB 同步歌詞的一句；text 空白＝間奏（上一句到這裡結束） */
export interface Cue {
  t: number;
  text: string;
}
export interface Timeline {
  id: number;
  duration: number;
  cues: Cue[];
}
/** 每一行歌詞的 [開始, 結束] 秒數；空行與對不上的行是 null */
export type LineTimes = ([number, number] | null)[];

const ID = /^[A-Za-z0-9_-]{11}$/;

/** 從使用者貼上的文字取出 YouTube 影片代碼（完整網址、youtu.be、Shorts、嵌入網址、YouTube Music，或只有代碼）。 */
export function youTubeId(input: string): string | null {
  const s = input.trim();
  if (ID.test(s)) return s;
  const raw = s.match(/(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\/[^\s"'<>]*/i)?.[0];
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(/^https?:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (!/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(host)) return null;
  const path = u.pathname.split("/").filter(Boolean);
  const id = host.endsWith("youtu.be")
    ? path[0]
    : path[0] === "watch"
      ? u.searchParams.get("v")
      : ["embed", "shorts", "live", "v"].includes(path[0])
        ? path[1]
        : null;
  return id && ID.test(id) ? id : null;
}

const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");

/** 兩句像不像：2＝相同，1＝大致相同（多一段括號、漢字假名寫法不同），0＝不同 */
function alike(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 2;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (s.length >= 3 && l.includes(s) && s.length * 2 >= l.length) return 1;
  // 相鄰兩字的組合有六成以上相同
  const grams = (x: string) => Array.from({ length: x.length - 1 }, (_, i) => x.slice(i, i + 2));
  const [ga, gb] = [grams(a), grams(b)];
  if (ga.length < 3 || gb.length < 3) return 0;
  const left = [...gb];
  let hit = 0;
  for (const g of ga) {
    const i = left.indexOf(g);
    if (i >= 0) {
      left.splice(i, 1);
      hit++;
    }
  }
  return (2 * hit) / (ga.length + gb.length) >= 0.6 ? 1 : 0;
}

/**
 * 把時間軸對到歌詞的每一行（照順序對，重複的副歌各自對到自己那次）。
 * 對得上的行不到七成就回傳 null：可能是別的版本，寧可不跟，也不要標錯行。
 */
export function alignTimes(lines: string[], tl: Timeline): LineTimes | null {
  const cues = [...tl.cues].sort((a, b) => a.t - b.t);
  const L = lines.map(norm);
  const C = cues.map((c) => norm(c.text));
  const [n, m] = [L.length, C.length];
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const sim = L.map((l) => C.map((c) => alike(l, c)));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], sim[i][j] ? sim[i][j] + best[i + 1][j + 1] : 0);
  const out: LineTimes = lines.map(() => null);
  let hit = 0;
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (sim[i][j] && best[i][j] === sim[i][j] + best[i + 1][j + 1]) {
      const start = cues[j].t;
      // 這句到下一個時間點為止（同一時間的重複標記略過）；最後一句到音源結束，不知道長度就抓 8 秒
      const next = cues.slice(j + 1).find((c) => c.t > start)?.t ?? (tl.duration > start ? tl.duration : start + 8);
      out[i] = [start, next];
      hit++;
      i++;
      j++;
    } else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  const total = L.filter(Boolean).length;
  return total && hit >= total * 0.7 ? out : null;
}

/** 好幾份時間軸裡挑對得上最多行的（一樣多時用前面的）。 */
export function fitTimelines(lines: string[], list: Timeline[]): LineTimes | null {
  let best: LineTimes | null = null;
  const count = (x: LineTimes | null) => x?.filter(Boolean).length ?? 0;
  for (const tl of list) {
    const got = alignTimes(lines, tl);
    if (count(got) > count(best)) best = got;
  }
  return best;
}

/** 歌詞時間 t 正在唱第幾行：now＝正在唱的（間奏時 -1），last＝已經開始過的最後一行（上一句／下一句用）。 */
export function lineAt(times: LineTimes, t: number): { now: number; last: number } {
  let last = -1;
  times.forEach((x, i) => {
    if (x && x[0] <= t + 0.05) last = i;
  });
  return { now: last >= 0 && t < times[last]![1] ? last : -1, last };
}

/** 從第 i 行往前（-1）或往後（1）找有時間的行；沒有就 -1 */
export function stepLine(times: LineTimes, i: number, dir: 1 | -1): number {
  for (let k = i + dir; k >= 0 && k < times.length; k += dir) if (times[k]) return k;
  return -1;
}

/** 影片時間＝歌詞時間＋offset；一次最多平移 10 分鐘，記到 0.1 秒 */
export const clampOffset = (s: number) => Math.round(Math.max(-600, Math.min(600, s)) * 10) / 10;
export const offsetText = (s: number) => (s ? `${s > 0 ? "延後" : "提早"} ${Math.abs(s).toFixed(1)} 秒` : "沒有調整");
/** t 秒落在哪一句裡；間奏、前奏回 -1。 */
export const timeToLine = (times: LineTimes, t: number) => times.findIndex((x) => x && t >= x[0] && t < x[1]);
/** 秒數 → 1:05 */
export const clockText = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;
