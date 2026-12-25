import { api, Entry, parseJson, streamAI } from "./api";
import { canResume, Route } from "./fallback";
import { getSettings, tokenLimit } from "./settings";
import {
  CORE_SYSTEM,
  SEARCH_RULES,
  SENTENCE_DETAIL_SYSTEM,
  SENTENCE_SECTIONS,
  WORD_DETAIL_SYSTEM,
  WORD_SECTIONS,
  GRAMMAR_DETAIL_SYSTEM,
  GRAMMAR_SECTIONS,
} from "./prompts";
import { RubyPart } from "./kana";
import { readingFits, Term } from "./furigana";
import { FormatError, isFormatError, parseJsonLines } from "./jsonfix";
import { toJaGlyphs, toTrad } from "./zh";
import { fixJapaneseFields } from "./langfix";
import { normalizeCore } from "./coreShape";


export interface WordCore {
  kind: "word";
  direction: string;
  headword: string;
  reading: string;
  ruby?: RubyPart[];
  accent: number | null;
  pos: string;
  jlpt: string | null;
  meaning: string;
  tags: string[];
  special_note: string | null;
  note_terms?: Term[];
  /** 使用者輸入的日文寫錯時的提醒 */
  input_correction?: string | null;
  /** 作品名稱的中文名稱來源：official 官方、common 中文圈通稱、literal 直譯 */
  title_source?: "official" | "common" | "literal" | null;
  /** 這次生成核心時，AI 是否真的有上網搜尋（由程式記錄，不是 AI 自報） */
  searched?: boolean;
  /** 人名・地名模式：其他可能的讀法 */
  name_readings?: { reading: string; note?: string }[];
  /** 外來語的語源，例如 {lang:"英語", word:"computer"} */
  loan_origin?: { lang?: string; word?: string } | null;
  /** 重音來源：dict＝重音辭典（Kanjium）；ai＝AI 給的、未經查證（由 api.ts 讀取時標上） */
  accent_src?: "dict" | "ai";
  /** 讀音和漢字用程式對不上，但已經請 AI 重新確認過（特殊讀法）：之後打開不再當成錯的重查 */
  reading_checked?: boolean;
}

export interface SentenceToken {
  text: string;
  ruby?: RubyPart[];
  lemma: string | null;
  reading: string;
  /** 本機分詞的詞性（中文，例如「助詞」）；AI 分詞沒有 */
  pos?: string;
  /** 本機分詞的活用說明（寒かった →「過去」），小卡顯示「原形 寒い・過去」 */
  form?: string;
  /** 歌詞：讀音和辭典不同（歌唱讀音），是 AI 標的還是使用者改的；振假名換顏色 */
  yomi?: "ai" | "user";
}

export interface SentenceCore {
  kind: "sentence";
  direction: string;
  japanese: string;
  chinese: string;
  tokens: SentenceToken[];
  reading: string;
  romaji: string;
  alternative: string;
  /** 原文有文法錯誤時的改正 */
  correction?: { corrected: string; reading?: string; note?: string; terms?: Term[] } | null;
  tags: string[];
  special_note: string | null;
  note_terms?: Term[];
}

/** 文法句型（例如「〜てもいい」）。 */
export interface GrammarCore {
  kind: "grammar";
  direction: string;
  /** 句型的標準寫法，用「〜」表示接續的部分 */
  pattern: string;
  /** 句型中日文部分的平假名讀音（不含〜），以空格分詞 */
  reading: string;
  jlpt: string | null;
  meaning: string;
  /** 接續方式，例如「動詞て形＋もいい」 */
  connection: string;
  tags: string[];
  special_note: string | null;
  note_terms?: Term[];
  input_correction?: string | null;
}

export type Core = WordCore | SentenceCore | GrammarCore;
export type Kind = Core["kind"];

/** 句型的比對用寫法：〜／～／~ 統一，去掉前後空白。 */
export function patternKey(p: string): string {
  return p.trim().replace(/[～~]/g, "〜").replace(/\s+/g, "");
}

/** 搜尋模式：自動判斷、指定日→中、指定中→日、人名・地名。 */
export type SearchMode = "auto" | "ja" | "zh" | "work" | "lyrics" | "loan" | "name";
export const SEARCH_MODES: { value: SearchMode; label: string; hint: string; badge?: string }[] = [
  { value: "auto", label: "自動", hint: "AI 判斷中日與單字／句型／句子" },
  { value: "ja", label: "日→中", hint: "輸入當日文查，漢字詞也不會被當成中文" },
  { value: "zh", label: "中→日", hint: "輸入當中文，查對應的日文" },
  { value: "work", label: "作品・流行語", hint: "作品、歌名、遊戲、流行語：直接上網查證" },
  { value: "lyrics", label: "歌詞", badge: "Beta", hint: "輸入歌名（可加演唱者）：上網查原曲，逐句翻譯整首歌詞" },
  { value: "loan", label: "外來語", hint: "輸入英文單字，查對應的日文外來語（片假名詞）" },
  { value: "name", label: "人名・地名", hint: "日本的人名、地名：讀法（可能不只一種）與由來" },
];
/** 人名・地名條目（讀法常不照字面，不檢查讀音與漢字是否對得上） */
const isNameCore = (c: { tags?: string[] }) => !!c.tags?.some((t) => t === "人名" || t === "地名");
/** 只有英文字母（可含空白、連字號、撇號、句點）：英文單字或日語羅馬拼音 */
export const isLatinWord = (s: string) => /^[A-Za-zＡ-Ｚａ-ｚ][A-Za-zＡ-Ｚａ-ｚ\s'’\-.]*$/.test(s) && s.length <= 40;
const allKanji = (s: string) => /^[\p{Script=Han}々〆ヶ]+$/u.test(s);

const inflight = new Map<string, Promise<Entry<Core>>>();

/**
 * 第一階段：取得核心欄位。已查過就直接回傳既有條目；
 * 同時重複送出同一個查詢只會打一次 AI；同一個詞用不同查法查到，會併到同一條目。
 */
export function lookupCore(
  query: string,
  /** true＝一定用單字卡；"grammar"＝一定用句型卡 */
  force: boolean | "grammar" = false,
  onSearch?: (q: string) => void,
  /** 給 AI 的補充（例如收藏句型時的說明），只在第一次生成時用 */
  hint?: string,
  /** 搜尋框的模式；點推薦、近義詞等確定是單字的點擊不用 */
  mode: SearchMode = "auto",
): Promise<Entry<Core>> {
  const forceWord = force === true;
  const forceGrammar = force === "grammar";
  let q = forceGrammar ? patternKey(query) : query.trim();
  // 英文字母一律轉半形小寫（Computer、ＣＯＭＰＵＴＥＲ 都回到同一條目）
  const latin = !forceGrammar && isLatinWord(q);
  if (latin) q = q.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
  const isLoan = !forceGrammar && (mode === "loan" || (mode === "auto" && !force && latin));
  const k = `${forceGrammar ? "g" : forceWord ? "w" : "a"}|${mode}|${q}`;
  let p = inflight.get(k);
  if (!p) {
    p = (async () => {
      const isName = mode === "name" && !forceGrammar;
      // 自動模式：內建辭典（Kanjium）裡有這個詞，就照原文當日文詞查（避免「一輪花」被當成中文查成「一輪」）
      const inDict = mode === "auto" && !force && q.length <= 12 && !/\s/.test(q) ? await api.dictHasWord(q).catch(() => false) : false;
      const asJa = mode === "ja" || inDict;
      // 指定了方向時先找這個方向查過的（同形詞「勉強」當中文和當日文是不同條目，見下面的 dirAlias）
      const dirAlias = !forceGrammar && !isName ? (mode === "zh" ? `中|${q}` : asJa ? `日|${q}` : null) : null;
      let found = dirAlias ? await api.find(dirAlias) : null;
      found ??= await api.find(isName ? `名|${q}` : forceGrammar ? `文法|${q}` : q);
      if (forceGrammar && !found) found = await api.find(q);
      // 指定日→中（或辭典確認是日文詞）時，之前被當成中文查到的條目不用
      if (found && asJa && found.core?.kind === "word" && found.core.direction?.startsWith("中") && found.core.headword !== q) found = null;
      // 指定中→日時反過來：輸入剛好和日文詞同形，之前是當日文查的，不能拿來當答案
      if (found && mode === "zh" && found.core?.kind === "word" && found.core.direction?.startsWith("日") && found.core.headword === q) found = null;
      // 指定了卡片種類：別名剛好撞到另一種條目時不用它
      if (found && ((forceGrammar && found.kind !== "grammar") || (forceWord && found.kind !== "word"))) found = null;
      // 舊條目的讀音和漢字對不上（例如「勉強」存成「きょう」）：重查，收藏狀態保留。
      // 等新的核心查好才刪舊條目，查詢失敗時收藏與內容都還在；
      // 重音辭典裡有這個「詞＋讀音」、或已經請 AI 重新確認過的特殊讀法不算錯，不然每次打開都會重查
      let stale: Entry | null = null;
      if (
        found && found.core?.kind === "word" && !isNameCore(found.core) && !found.core.reading_checked && found.core.accent_src !== "dict" &&
        !readingFits(found.core.headword, found.core.reading)
      ) {
        stale = found;
        found = null;
      }
      if (found) {
        await api.touch(found.id);
        return found as Entry<Core>;
      }
      const isWork = mode === "work" && !forceGrammar;
      // 「作品・流行語」一定上網查（使用者明確選了這個模式，設定裡關掉搜尋也照查）
      const search = getSettings().webSearch || isWork;
      let searched = false;
      // 搜尋從原文開始：中文字形另外給日文字形（「晚餐歌」→「晩餐歌」），不讓 AI 自己加猜測的作者或作品名
      const jq = toJaGlyphs(q);
      const seedHint = search
        ? `\n（若需要搜尋：第一個查詢只用原文「${q}」${jq !== q ? `或日文字形「${jq}」` : ""}，最多加「歌」「曲」「アニメ」「ゲーム」「とは」這類中性詞；不要自己加上猜測的作者、歌手或作品名。查不到就換寫法再試，試過幾種都沒有才說查無。）`
        : "";
      const ask = (extra: string, route: Route) =>
        streamAI({
          route,
          // 換了模型：前一個模型搜尋過不算，要看實際回答的這個有沒有搜尋
          onModel: () => (searched = false),
          system: search ? `${CORE_SYSTEM}\n\n${SEARCH_RULES}` : CORE_SYSTEM,
          json: true,
          search,
          searchSeed: q,
          searchAlts: jq !== q ? [jq] : [],
          forceSearch: isWork,
          onSearch: (s) => {
            searched = true;
            onSearch?.(s);
          },
          maxTokens: tokenLimit("core"),
          label: "core",
          messages: [
            {
              role: "user",
              content:
                (forceGrammar
                  ? `請用句型卡（kind = "grammar"）查這個文法句型：${q}${hint ? `\n（參考：${hint}）` : ""}`
                  : isWork
                    ? `【作品・流行語】輸入是作品名稱（動畫、漫畫、遊戲、歌曲、小說、角色等）或網路流行語，用單字卡（kind = "word"）查。App 已經用原文上網搜尋過，請依搜尋結果判斷是作品名稱還是網路流行用法，tags 一定要有「作品名稱」或「網路流行用法」其中之一，並寫 special_note：${q}`
                  : isName
                    ? `【人名・地名】請用人名・地名模式查（kind = "word"）：${q}`
                    : isLoan
                      ? mode === "loan"
                        ? `【外來語】請用外來語模式查（kind = "word"）：${q}`
                        : `【英文或羅馬拼音】輸入只有英文字母：若是英文單字或片語，用外來語模式查對應的日文外來語（kind = "word"）；若是日語的羅馬拼音（例如 taberu、arigatou），照日文查：${q}`
                    : inDict
                      ? `【日 → 中】這是日文辭典裡的詞，請用單字卡（kind = "word"）查，headword 必須就是「${q}」：${q}`
                      : forceWord
                        ? `請用單字卡（kind = "word"）查：${q}`
                        : mode === "ja"
                          ? `【日 → 中】輸入是日文，請照日文查（單字、句型或句子）：${q}`
                          : mode === "zh"
                            ? `【中 → 日】輸入是中文，請查對應的日文：${q}`
                            : `查詢：${q}`) + seedHint + extra,
            },
          ],
        });
      // 解析並檢查必要欄位；格式不對（不是 JSON、缺欄位）自動重問一次，再不行就丟 FormatError
      const askCore = async (extra = ""): Promise<Core> => {
        // 重問時先換下一個模型（只有一個模型時就再問它一次）
        const route = new Route();
        try {
          return checkCore(parseJson<Core>(await ask(extra, route)));
        } catch (e) {
          if (!isFormatError(e)) throw e;
          return checkCore(parseJson<Core>(await ask(`${extra}\n\n（上一次的回覆${String((e as Error).message).replace(/^AI 回傳的/, "")}。這次只輸出一個完整、合法的 JSON 物件，欄位名稱照規定，不要程式碼圍欄或任何其他文字。）`, route)));
        }
      };
      let core = await askCore();
      if (forceGrammar && core.kind !== "grammar") {
        core = await askCore(`\n\n（這是文法句型，請一定輸出 kind = "grammar" 的 JSON。）`);
      }
      // 輸入是一串漢字、AI 卻只查了其中一段（例如「一輪花」→「一輪」）：要求照完整的詞重查
      if (
        mode !== "zh" && !isName && core.kind === "word" && allKanji(q) &&
        core.headword !== q && core.headword.length < q.length && q.includes(core.headword)
      ) {
        const retry = await askCore(
            `\n\n（「${q}」若本身是日文詞（含複合詞、植物或動物名、專有名詞），headword 必須是「${q}」本身，不能只查「${core.headword}」，方向是「日 → 中」。只有確定日文沒有這個詞時才查最接近的詞，並在 input_correction 說明。）`,
        );
        if (retry.kind === "word") core = retry;
      }
      // 作品名稱、網路流行用法卻沒有搜尋：要求先搜尋再重答一次，避免憑印象編造譯名或來源
      if (search && !searched && core.tags?.some((t) => t === "作品名稱" || t === "網路流行用法")) {
        core = await askCore(
            `\n\n（這是${core.tags.join("、")}。請先用搜尋工具查證，作品名稱要另外查中文譯名；查不到中文名稱就用直譯並把 title_source 設為 "literal"。）`,
        );
      }
      // 讀音和漢字對不上（AI 偶爾漏掉前半，例如「勉強」只給「きょう」）：請 AI 重新確認一次
      // 人名・地名常有特殊讀法（例如「東海林」しょうじ），不做這個檢查
      if (
        core.kind === "word" && !isName && !isNameCore(core) && !readingFits(core.headword, core.reading) &&
        (await api.accentLookup(core.headword, core.reading)) == null
      ) {
        const retry = await askCore(
            `\n\n（上一次給的讀音「${core.reading}」和「${core.headword}」對不上。reading 必須是整個詞從頭到尾完整的讀音，請重新確認。）`,
        );
        if (retry.kind === "word" && readingFits(retry.headword, retry.reading)) core = { ...retry, tags: retry.tags ?? core.tags };
        else core.reading_checked = true;
      }
      if (core.kind === "word") {
        core.searched = searched;
        // 沒有實際搜尋過，就不能宣稱是官方或通行譯名
        if (core.tags?.includes("作品名稱") && !searched && core.title_source !== "literal") core.title_source = null;
      }
      const save = async (a: Parameters<typeof api.saveCore>[0]) => {
        if (stale) {
          // 重讀一次收藏狀態：等 AI 的這段時間可能在生字本改過
          stale.favorite = (await api.get(stale.id))?.favorite ?? false;
          await api.remove(stale.id);
        }
        const saved = (await api.saveCore(a)) as Entry<Core>;
        if (stale?.favorite && !saved.favorite) saved.favorite = await api.toggleFavorite(saved.id, true);
        return saved;
      };
      if (core.kind === "word") {
        // 輸入寫錯的提醒只在這次顯示：不存進條目，也不把錯的寫法當別名（下次打錯還會再提醒）
        const fix = core.input_correction;
        delete core.input_correction;
        // 人名・地名另外存一份（key 與別名加「名|」），不和一般單字條目互相蓋掉
        const nm = isName ? "名|" : "";
        const saved = await save({
          key: `${nm}${core.headword}|${core.reading}`,
          kind: "word",
          title: core.headword,
          summary: `${core.reading}　${toTrad(core.meaning)}`,
          core,
          aliases: (fix ? [core.headword, core.reading] : [q, core.headword, core.reading]).map((a) => nm + a).concat(dirAlias && !fix ? [dirAlias] : []),
        });
        return fix && saved.core.kind === "word" ? { ...saved, core: { ...saved.core, input_correction: fix } } : saved;
      }
      if (core.kind === "grammar") {
        const fix = core.input_correction;
        delete core.input_correction;
        core.pattern = patternKey(core.pattern || q);
        const bare = core.pattern.replace(/〜/g, "");
        const saved = await save({
          key: `文法|${core.pattern}`,
          kind: "grammar",
          title: core.pattern,
          summary: toTrad(core.meaning),
          core,
          aliases: [...(fix ? [] : [q]), `文法|${core.pattern}`, core.pattern, ...(bare.length > 1 ? [bare] : [])],
        });
        return fix && saved.core.kind === "grammar" ? { ...saved, core: { ...saved.core, input_correction: fix } } : saved;
      }
      return save({
        key: core.japanese,
        kind: "sentence",
        title: core.direction.startsWith("中") ? core.chinese : core.japanese,
        summary: core.direction.startsWith("中") ? core.japanese : toTrad(core.chinese),
        core,
        aliases: [q, core.japanese, ...(dirAlias ? [dirAlias] : [])],
      });
    })();
    inflight.set(k, p);
    p.finally(() => inflight.delete(k)).catch(() => {}); // 錯誤由呼叫端處理，這裡只避免未處理的 rejection
  }
  return p;
}

/** 核心 JSON 的必要欄位檢查：缺了就當格式錯誤（可重試）。 */
function checkCore(c: Core): Core {
  const str = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const need: Record<string, string[]> = { word: ["headword", "reading", "meaning"], sentence: ["japanese", "chinese"], grammar: ["pattern", "meaning"] };
  const keys = need[(c as any)?.kind];
  if (!keys) throw new FormatError(`kind 必須是 "word"、"sentence" 或 "grammar"（收到 ${JSON.stringify((c as any)?.kind ?? null)}）`);
  const miss = keys.filter((k) => !str((c as any)[k]));
  if (miss.length) throw new FormatError(`缺少必要欄位 ${miss.join("、")}`);
  return normalizeCore(c);
}

/** 有沒有活用（動詞、形容詞、可加する的名詞）：名詞等不活用的詞不生成也不顯示「形態變化」。 */
export function conjugable(core: Core): boolean {
  // 「感動詞」（はい、ありがとう）字面含「動詞」，但不會活用
  return core.kind !== "word" || /動詞|形容詞|形容動詞|サ[変變]|カ[変變]|する/.test((core.pos ?? "").replace(/感動詞/g, ""));
}

export function sectionsOf(kind: Kind, core?: Core): readonly string[] {
  if (kind === "word") return core && !conjugable(core) ? WORD_SECTIONS.filter((x) => x !== "forms") : WORD_SECTIONS;
  return kind === "grammar" ? GRAMMAR_SECTIONS : SENTENCE_SECTIONS;
}

export interface Section {
  type: string;
  [k: string]: any;
}

/**
 * 解析詳細內容（JSON Lines）。完整的行直接用；最後一行若還在串流中，
 * 用寬鬆解析顯示目前寫出來的部分。
 */
export function parseDetail(text: string): { sections: Map<string, Section>; current: string | null } {
  // 容錯（jsonfix.ts）：物件被排成好幾行、行首有「- 」、夾著圍欄或說明文字、整份包成陣列，都照樣取出
  const sections = new Map<string, Section>();
  const { objects, partial } = parseJsonLines(text);
  for (const obj of objects) if (typeof obj?.type === "string") sections.set(obj.type, obj);
  let current: string | null = null;
  if (partial?.type) {
    current = partial.type;
    sections.set(partial.type, partial);
  }
  return { sections, current };
}

/** 已完成的段落（最後一行若沒換行，可能還沒寫完，不算）。 */
export function completedSections(detail: string, kind: Kind, core?: Core) {
  const { sections, current } = parseDetail(detail);
  return sectionsOf(kind, core).filter((s) => sections.has(s) && s !== current);
}

export function isDetailComplete(e: Entry<Core>) {
  if (!e.detail || e.detail.includes("<!--partial-->")) return false;
  const secs = sectionsOf(e.kind, e.core);
  return completedSections(e.detail, e.kind, e.core).length === secs.length;
}

/** 舊版（Markdown）的詳細內容不相容，重新產生。 */
export function usableDetail(detail: string | null) {
  const d = (detail ?? "").replace("<!--partial-->", "").trim();
  return d.startsWith("{") ? d : "";
}

/**
 * 第二階段：逐 token 串流詳細內容。
 * 若給了 partial（上次中斷的內容），保留已完成的段落，只從中斷那段接著產生。
 */
export async function streamDetail(
  entry: Entry<Core>,
  onText: (full: string) => void,
  partial = "",
  signal?: AbortSignal,
): Promise<string> {
  // 串流正常結束、卻漏了段落或有段落格式壞掉（解析不了）時，自動只補那幾段一次；
  // 還是不完整就存成 partial 並丟 FormatError，畫面顯示紅色中斷框與「從中斷處重試」（使用者 2026-12-20 要求）
  const missing = (t: string) => sectionsOf(entry.kind, entry.core).filter((s) => !completedSections(t, entry.kind, entry.core).includes(s));
  const route = new Route();
  /** 寫到一半失敗時，還有沒試過的模型就馬上從中斷的段落接著寫；都試過才丟出錯誤 */
  const write = async (from: string, extra = "") => {
    let cur = from;
    for (;;) {
      try {
        return await streamDetailOnce(entry, (t) => onText((cur = t)), cur, signal, route, extra);
      } catch (e) {
        if (!canResume(e, route, signal)) throw e;
      }
    }
  };
  let text = await write(partial);
  let miss = missing(text);
  if (miss.length && !signal?.aborted) {
    text = await write(
      text,
      `\n\n上一次的輸出缺少這些段落，或這些段落的 JSON 格式錯誤、無法解析：${miss.join("、")}。請重新輸出它們：每行一個完整、合法的 JSON 物件，物件內不要換行，不要加任何其他文字。`,
    );
    miss = missing(text);
  }
  if (miss.length) {
    if (text.trim()) await api.saveDetail(entry.id, text + "\n<!--partial-->");
    throw new FormatError(`有 ${miss.length} 段沒有照規定的格式輸出（已自動補寫一次仍不完整）`);
  }
  // 中文欄位被寫成日文時，只把那些欄位翻成中文（langfix.ts）
  const fixed = await fixJapaneseFields(text, signal);
  if (fixed !== text) {
    text = fixed;
    onText(text);
  }
  await api.saveDetail(entry.id, text);
  return text;
}

async function streamDetailOnce(
  entry: Entry<Core>,
  onText: (full: string) => void,
  partial: string,
  signal: AbortSignal | undefined,
  route: Route,
  extra: string,
): Promise<string> {
  const kind = entry.kind;
  const { sections } = parseDetail(partial);
  const done = completedSections(partial, kind, entry.core);
  const keep = done.map((d) => JSON.stringify(sections.get(d))).join("\n");
  const remaining = sectionsOf(kind, entry.core).filter((s) => !done.includes(s));
  const c = entry.core;
  const subject =
    c.kind === "word"
      ? `單字：${c.headword}（讀音 ${c.reading}，${c.pos}，意思：${toTrad(c.meaning)}）`
      : c.kind === "grammar"
        ? `文法句型：${c.pattern}（讀音 ${c.reading}，${c.jlpt ?? "JLPT 等級不明"}，意思：${toTrad(c.meaning)}，接續：${c.connection}）`
        : `句子：${c.japanese}\n中文：${c.chinese}` +
        (c.correction?.corrected ? `\n改正後的句子：${c.correction.corrected}（原文的錯誤：${toTrad(c.correction.note ?? "")}）` : "");
  const facts = c.special_note
    ? `\n上方說明框已經顯示了這段背景（詳細內容要與此一致，不要另外編造出處、譯名或開發商，也不要把這段內容再寫一次）：${toTrad(c.special_note)}`
    : "";
  const ask0 = done.length
    ? `${subject}${facts}\n\n前面的段落已完成，這次只輸出這些 type：${remaining.join("、")}（依此順序，每行一個）。`
    : subject + facts + (kind === "word" && !conjugable(c) ? `\n\n這個詞不會活用，不要輸出 forms 這一行，只輸出這些 type：${remaining.join("、")}（依此順序，每行一個）。` : "");
  const ask = ask0 + extra;

  let text = keep ? keep + "\n" : "";
  onText(text);
  try {
    await streamAI({
      system: kind === "word" ? WORD_DETAIL_SYSTEM : kind === "grammar" ? GRAMMAR_DETAIL_SYSTEM : SENTENCE_DETAIL_SYSTEM,
      messages: [{ role: "user", content: ask }],
      maxTokens: tokenLimit("detail"),
      label: "detail",
      signal,
      route,
      onDelta: (d) => {
        text += d;
        onText(text);
      },
    });
  } catch (e) {
    // 已出現的內容保留，下次從中斷段落接著補
    if (text.trim()) await api.saveDetail(entry.id, text + "\n<!--partial-->");
    throw e;
  }
  return text;
}

/**
 * 收集這個條目已知的「日文詞＋讀音」，給說明文字標振假名用：
 * AI 在各段 terms 給的，加上條目本身、近反義詞、搭配、句中片段等（舊條目沒有 terms 時也有底）。
 */
export function knownTerms(core: Core, sections?: Map<string, Section>): Term[] {
  const out: Term[] = [];
  const add = (ja: unknown, reading: unknown) => {
    if (typeof ja === "string" && typeof reading === "string" && ja && reading) out.push({ ja: ja.trim(), reading: reading.replace(/\s+/g, "") });
  };
  const addList = (v: unknown) => Array.isArray(v) && v.forEach((t) => add(t?.ja, t?.reading));
  addList(core.note_terms);
  if (core.kind === "word") add(core.headword, core.reading);
  else if (core.kind === "grammar") add(core.pattern.replace(/〜/g, ""), core.reading);
  else core.tokens?.forEach((t) => add(t.text, t.reading));
  sections?.forEach((s) => {
    addList(s.terms);
    if (Array.isArray(s.items))
      s.items.forEach((it: any) => {
        addList(it?.terms);
        if (s.type === "synonyms" || s.type === "antonyms" || s.type === "related") add(it?.word, it?.reading);
        if (s.type === "similar") add(String(it?.pattern ?? "").replace(/[〜～]/g, ""), it?.reading);
        if (s.type === "formation") add(it?.example, it?.reading);
        if (s.type === "forms") add(it?.ja, it?.reading);
        if (s.type === "collocations" || s.type === "breakdown") add(it?.ja, it?.reading);
      });
  });
  return out;
}
