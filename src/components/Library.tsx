import { useCallback, useEffect, useMemo, useState } from "react";
import { api, Entry, Grammar, onDataChanged, onFavoritesChanged, onHistoryChanged } from "../lib/api";
import { haystack, matches } from "../lib/search";
import { EntryList } from "./Home";
import { Dropdown } from "./Dropdown";
import { rowKeys } from "../lib/modal";
import { Icon } from "./Icons";
import { zh } from "./Detail";

/** 即時篩選的搜尋框。 */
function FilterBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="filter-box">
      <Icon name="search" size={17} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {value && (
        <button className="icon-btn" title="清除" onClick={() => onChange("")}>
          <Icon name="x" size={16} />
        </button>
      )}
    </div>
  );
}

/** 詞性分類：AI 給的詞性是自由文字（例如「一段動詞（他動詞）」），歸成幾大類方便篩選。 */
export function posGroup(e: Entry): string {
  if (e.kind === "sentence") return "句子";
  if (e.kind === "grammar") return "句型";
  if ((e.kind as string) === "lyrics") return "歌詞";
  const c: any = e.core ?? {};
  // 助動詞、感動詞的「動詞」不是動詞（補助動詞仍算動詞）
  const p = String(c.pos ?? "").replace(/(?<!補)助動詞/g, "助詞").replace(/感[動嘆]詞/g, "感嘆詞");
  if ((c.tags ?? []).includes("作品名稱") || /作品/.test(p)) return "作品名稱";
  // 可加する的名詞（「名詞・サ變動詞（する）」）是名詞
  if (/^名詞/.test(p) && /サ[変變]|する/.test(p) && !/[自他]動詞/.test(p)) return "名詞";
  if (/動詞/.test(p) && !/形容動詞/.test(p)) {
    const t = /他動詞/.test(p), i = /自動詞/.test(p);
    return t && !i ? "他動詞" : i && !t ? "自動詞" : "動詞（自他兩用・其他）";
  }
  if (/な形容詞|形容動詞/.test(p)) return "な形容詞";
  if (/形容詞/.test(p)) return "い形容詞";
  if (/副詞/.test(p)) return "副詞";
  if (/助詞|助動詞/.test(p)) return "助詞・助動詞";
  if (/名詞|代名詞/.test(p)) return "名詞";
  if (/連語|慣用|句|表現/.test(p)) return "片語・慣用句";
  return "其他";
}

const POS_ORDER = ["名詞", "他動詞", "自動詞", "動詞（自他兩用・其他）", "い形容詞", "な形容詞", "副詞", "助詞・助動詞", "片語・慣用句", "作品名稱", "其他", "句型", "歌詞", "句子"];
const LEVELS = ["N5", "N4", "N3", "N2", "N1"];

function levelOf(v: unknown): string {
  const m = typeof v === "string" ? v.match(/N[1-5]/i) : null;
  return m ? m[0].toUpperCase() : "";
}

/** 下拉篩選。只列出資料裡有的選項。 */
function Select({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <Dropdown
      className="filter-dd"
      label={label}
      value={value}
      options={[{ value: "", label: "全部" }, ...options.map((o) => ({ value: o, label: o === "-" ? "無等級" : o }))]}
      onChange={onChange}
    />
  );
}

function levelOptions(values: string[]): string[] {
  const have = new Set(values.map((v) => v || "-"));
  return [...LEVELS, "-"].filter((l) => have.has(l));
}

function entryHay(e: Entry): string {
  const c: any = e.core ?? {};
  return haystack(
    [e.title, e.summary, c.headword, c.pattern, c.reading, c.meaning, c.connection, c.japanese, c.chinese, c.alternative],
    [c.reading],
  ) + " " + haystack([c.artist, c.album, c.title_zh, ...(c.alt_titles ?? [])], [c.title_reading]);
}

const LIB_TEXT = {
  words: { title: "生字本", noun: "生字", empty: "還沒有收藏的生字。在單字卡按愛心就會加進來。", placeholder: "輸入單字、讀音或中文意思，不用打完整" },
  history: { title: "紀錄", noun: "紀錄", empty: undefined, placeholder: "輸入單字、讀音或中文意思，不用打完整" },
  lyrics: { title: "歌詞", noun: "歌詞", empty: "還沒有收藏的歌詞。用「歌詞」模式查一首歌，在歌詞卡按愛心就會收進這裡。", placeholder: "輸入歌名、演唱者或中文歌名，不用打完整" },
};

/** 生字本、紀錄與歌詞（收藏的歌詞翻譯）共用的清單頁。 */
export function Library({ mode, onOpen }: { mode: "words" | "history" | "lyrics"; onOpen: (e: Entry) => void }) {
  const favorites = mode !== "history";
  const lyrics = mode === "lyrics";
  const T = LIB_TEXT[mode];
  const [list, setList] = useState<Entry[]>([]);
  const [q, setQ] = useState("");
  const [posPick, setPos] = useState("");
  const [levelPick, setLevel] = useState("");
  const refresh = useCallback(() => {
    api.list(favorites, -1, lyrics).then(setList);
  }, [favorites, lyrics]);
  useEffect(refresh, [refresh]);
  useEffect(() => onDataChanged(refresh), [refresh]);
  useEffect(() => onHistoryChanged(refresh), [refresh]);
  const indexed = useMemo(
    () => list.map((e) => ({ e, hay: entryHay(e), pos: posGroup(e), level: levelOf((e.core as any)?.jlpt) })),
    [list],
  );
  const posOptions = POS_ORDER.filter((p) => indexed.some((x) => x.pos === p));
  const levels = levelOptions(indexed.map((x) => x.level));
  // 選的詞性或等級已經沒有資料（例如取消收藏最後一筆副詞）：當作「全部」，不要停在空的清單
  const pos = posOptions.includes(posPick) ? posPick : "";
  const level = levels.includes(levelPick) ? levelPick : "";
  const shown = indexed
    .filter((x) => matches(x.hay, q) && (!pos || x.pos === pos) && (!level || (x.level || "-") === level))
    .map((x) => x.e);
  const filtering = !!(q || pos || level);
  return (
    <div className="library">
      <h2>{T.title}</h2>
      {list.length > 0 && (
        <div className="filter-bar">
          <FilterBox value={q} onChange={setQ} placeholder={T.placeholder} />
          {!lyrics && <Select label="詞性" value={pos} options={posOptions} onChange={setPos} />}
          {!lyrics && <Select label="JLPT" value={level} options={levels} onChange={setLevel} />}
          {filtering && (
            <span className="muted small filter-count">{shown.length} / {list.length}</span>
          )}
        </div>
      )}
      {filtering && list.length > 0 && !shown.length ? (
        <p className="muted">找不到符合條件的{T.noun}。</p>
      ) : (
        <EntryList
          entries={shown}
          onOpen={onOpen}
          onChanged={refresh}
          allowDelete={!favorites}
          empty={T.empty}
        />
      )}
    </div>
  );
}

export function GrammarPage({ onOpenGrammar }: { onOpenGrammar: (g: Grammar) => void }) {
  const [list, setList] = useState<Grammar[]>([]);
  const [q, setQ] = useState("");
  const [levelPick, setLevel] = useState("");
  const refresh = useCallback(() => {
    api.grammarList().then(setList);
  }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => onDataChanged(refresh), [refresh]);
  // 背景生成的例句補進收藏時，清單和篩選也要跟著更新
  useEffect(() => onFavoritesChanged(refresh), [refresh]);
  const indexed = useMemo(
    () => list.map((g) => [g, haystack([g.pattern, g.explain, g.example_ja, g.example_zh], [g.example_reading])] as const),
    [list],
  );
  const levels = levelOptions(list.map((g) => levelOf(g.jlpt)));
  const level = levels.includes(levelPick) ? levelPick : "";
  const shown = indexed
    .filter(([g, h]) => matches(h, q) && (!level || (levelOf(g.jlpt) || "-") === level))
    .map(([g]) => g);
  const filtering = !!(q || level);
  return (
    <div className="library">
      <h2>文法</h2>
      {list.length === 0 ? (
        <p className="muted">還沒有收藏的文法。在句型卡或句子卡的「文法重點」按愛心就會收進這裡；也可以直接在查辭典輸入句型，例如「〜てもいい」。</p>
      ) : (
        <>
          <div className="filter-bar">
            <FilterBox value={q} onChange={setQ} placeholder="輸入句型、說明或例句，不用打完整" />
            <Select label="JLPT" value={level} options={levels} onChange={setLevel} />
            {filtering && <span className="muted small filter-count">{shown.length} / {list.length}</span>}
          </div>
          {filtering && !shown.length && <p className="muted">找不到符合條件的文法。</p>}
          {!(filtering && !shown.length) && (
            <ul className="entry-list">
              {shown.map((g) => (
                <li key={g.id} onClick={() => onOpenGrammar(g)} {...rowKeys(() => onOpenGrammar(g))} title="打開句型解說">
                  <span className="jlpt-slot">{levelOf(g.jlpt) && <span className="jlpt-mini">{levelOf(g.jlpt)}</span>}</span>
                  <div className="entry-main">
                    <span className="entry-title-row">
                      <span className="entry-title">{g.pattern}</span>
                    </span>
                    {g.explain && <span className="entry-sub">{zh(g.explain)}</span>}
                  </div>
                  <span className="tag kind grammar">句型</span>
                  <button
                    className="icon-btn fav"
                    title="取消收藏"
                    onClick={async (ev) => {
                      ev.stopPropagation();
                      await api.grammarDelete(g.id);
                      refresh();
                    }}
                  >
                    <Icon name="heart" size={18} filled />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
