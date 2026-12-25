//! 本機資料：詞條（單字卡／句子卡）、別名去重、生字本、紀錄、設定與快取。
//! 規則：同一個詞只存一份；用漢字、假名或中文查到同一個詞時，用別名指回同一條目；
//! 核心欄位一旦寫入就不被後續生成覆寫，確保 JLPT 等級與核心意思穩定。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Store {
    conn: Connection,
}

/// 收藏的文法（來自句子卡的「文法重點」）。同一個句型只存一份。
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Grammar {
    #[serde(default)]
    pub id: i64,
    pub pattern: String,
    #[serde(default)]
    pub explain: String,
    #[serde(default = "empty_array")]
    pub terms: serde_json::Value,
    #[serde(default)]
    pub example_ja: String,
    #[serde(default)]
    pub example_reading: String,
    #[serde(default)]
    pub example_zh: String,
    /// 例句的分詞（同句子卡 tokens），文法頁用來標振假名與點單字
    #[serde(default = "empty_array")]
    pub example_tokens: serde_json::Value,
    /// 句型的 JLPT 等級（N5～N1），沒有就空字串
    #[serde(default)]
    pub jlpt: String,
    #[serde(default)]
    pub entry_id: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
}

/// 問ZAKO先生的一段對話。
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Chat {
    #[serde(default)]
    pub id: i64,
    pub title: String,
    #[serde(default)]
    pub context: Option<String>,
    /// 從詞條的浮動按鈕開始的對話，記下詞條 id，下次打開同一詞條接著聊
    #[serde(default)]
    pub entry_id: Option<i64>,
    /// 通用關聯鍵（例如模擬考題目 "exam:<id>:q:<qid>"），下次打開同一題接著聊
    #[serde(default)]
    pub ref_key: Option<String>,
    #[serde(default = "empty_array")]
    pub messages: serde_json::Value,
    /// 釘選的對話固定排在清單最上方（只用 chat_pin 改，存檔不動）
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 一筆 JLPT 模擬考紀錄（含進行中與已完成）。
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Exam {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub seq: i64,
    pub level: String,
    pub mode: String,
    #[serde(default)]
    pub practice: bool,
    #[serde(default)]
    pub instant_check: bool,
    #[serde(default = "default_exam_status")]
    pub status: String,
    pub title: String,
    #[serde(default = "empty_obj")]
    pub config: serde_json::Value,
    #[serde(default = "empty_obj")]
    pub data: serde_json::Value,
    #[serde(default = "empty_obj")]
    pub answers: serde_json::Value,
    #[serde(default)]
    pub elapsed_sec: i64,
    #[serde(default)]
    pub score: Option<serde_json::Value>,
    #[serde(default)]
    pub review: Option<serde_json::Value>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub completed_at: Option<i64>,
}

/// 模擬考紀錄清單的輕量摘要（不含龐大題庫 data）。
#[derive(Debug, Serialize, Clone)]
pub struct ExamSummary {
    pub id: i64,
    pub seq: i64,
    pub level: String,
    pub mode: String,
    pub practice: bool,
    pub instant_check: bool,
    pub status: String,
    pub title: String,
    pub elapsed_sec: i64,
    pub score: Option<serde_json::Value>,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
}

/// 模擬考錯題本項目（以 qkey 去重）。
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ExamMistake {
    #[serde(default)]
    pub id: i64,
    pub qkey: String,
    #[serde(default)]
    pub exam_id: Option<i64>,
    #[serde(default)]
    pub exam_seq: i64,
    #[serde(default)]
    pub qno: i64,
    pub level: String,
    pub section: String,
    pub qtype: String,
    pub question: serde_json::Value,
    #[serde(default)]
    pub user_choice: Option<i64>,
    pub correct_choice: i64,
    #[serde(default)]
    pub mastered: bool,
    #[serde(default = "one_i64")]
    pub wrong_count: i64,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub exam_exists: bool,
    #[serde(default)]
    pub exam_title: Option<String>,
}

fn default_exam_status() -> String {
    "in_progress".into()
}
fn empty_obj() -> serde_json::Value {
    serde_json::json!({})
}
fn one_i64() -> i64 {
    1
}

/// 從考卷 data JSON 的 sections[].questions[] 依序計算全卷 1-based 題號（供舊錯題回補）。
fn find_qno_in_data(data_s: &str, qkey: &str, question_s: &str) -> i64 {
    let Ok(data) = serde_json::from_str::<serde_json::Value>(data_s) else {
        return 0;
    };
    let Some(sections) = data.get("sections").and_then(|v| v.as_array()) else {
        return 0;
    };
    let mq = serde_json::from_str::<serde_json::Value>(question_s).ok();
    let mq_id = mq.as_ref().and_then(|v| v.get("id")).and_then(|v| v.as_str()).filter(|s| !s.is_empty());
    let mq_stem = mq.as_ref().and_then(|v| v.get("stem")).and_then(|v| v.as_str()).filter(|s| !s.is_empty());

    let mut fallback = 0i64;
    let mut no = 0i64;
    for sec in sections {
        let Some(qs) = sec.get("questions").and_then(|v| v.as_array()) else {
            continue;
        };
        for q in qs {
            no += 1;
            if !qkey.is_empty() && q.get("qkey").and_then(|v| v.as_str()) == Some(qkey) {
                return no;
            }
            if fallback == 0 {
                if let (Some(mid), Some(mstem)) = (mq_id, mq_stem) {
                    if q.get("id").and_then(|v| v.as_str()) == Some(mid)
                        && q.get("stem").and_then(|v| v.as_str()) == Some(mstem)
                    {
                        fallback = no;
                    }
                }
            }
        }
    }
    fallback
}

/// 清除資料的細項。
#[derive(Debug, Deserialize, Default)]
pub struct ClearOptions {
    /// AI 生成的詳細內容
    #[serde(default)]
    pub details: bool,
    /// 推薦快取
    #[serde(default)]
    pub reco: bool,
    /// 查詢紀錄（不含生字本）
    #[serde(default)]
    pub history: bool,
    /// 生字本裡的詞
    #[serde(default)]
    pub favorites: bool,
    #[serde(default)]
    pub grammar: bool,
    /// 歌詞條目（含逐句翻譯與整理，收藏的也算）
    #[serde(default)]
    pub lyrics: bool,
    #[serde(default)]
    pub chats: bool,
    /// 模擬考紀錄與錯題本
    #[serde(default)]
    pub exams: bool,
    /// 朗讀音檔（在 lib.rs 處理）
    #[serde(default)]
    pub audio: bool,
}

/// 清除選項各自佔用的空間（位元組）與筆數。詞條的大小不含詳細內容（另列在 details），
/// 所以各項加總不重複計算。audio 在 lib.rs 補上。
#[derive(Debug, Serialize, Default)]
pub struct DataSize {
    pub bytes: u64,
    pub count: u64,
}

#[derive(Debug, Serialize, Default)]
pub struct DataSizes {
    pub details: DataSize,
    pub reco: DataSize,
    pub history: DataSize,
    pub favorites: DataSize,
    pub grammar: DataSize,
    pub lyrics: DataSize,
    pub chats: DataSize,
    pub exams: DataSize,
    pub audio: DataSize,
    pub settings: DataSize,
    /// 資料所在磁碟的可用空間（位元組）；讀不到時 None
    pub free: Option<u64>,
}

/// 匯出資料快照的選項。
#[derive(Debug, Deserialize, Default)]
pub struct ExportSnapshotOptions {
    #[serde(default)]
    pub favorites: bool,
    #[serde(default)]
    pub history: bool,
    #[serde(default)]
    pub grammar: bool,
    #[serde(default)]
    pub lyrics: bool,
    #[serde(default)]
    pub chats: bool,
    #[serde(default)]
    pub exams: bool,
    #[serde(default)]
    pub settings: bool,
    /// 是否包含詞條（生字本、查詢紀錄）的 AI 詳細內容；歌詞一律保留
    #[serde(default)]
    pub include_details: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct ExportEntry {
    pub id: i64,
    pub key: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub core: serde_json::Value,
    pub detail: Option<String>,
    pub favorite: bool,
    pub in_history: bool,
    pub created_at: i64,
    pub last_viewed: i64,
    pub aliases: Vec<String>,
    /// 重音辭典（Kanjium）覆寫值，僅供外部格式匯出使用；備份 JSON 輸出前會移除
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dict_accent: Option<i32>,
}

#[derive(Debug, Serialize, Clone)]
pub struct ExportGrammar {
    pub id: i64,
    pub key: String,
    pub pattern: String,
    pub explain: String,
    pub terms: serde_json::Value,
    pub example_ja: String,
    pub example_reading: String,
    pub example_zh: String,
    pub example_tokens: serde_json::Value,
    pub jlpt: String,
    pub entry_id: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Default)]
pub struct ExportSnapshot {
    pub favorites: Vec<ExportEntry>,
    pub history: Vec<ExportEntry>,
    pub grammar: Vec<ExportGrammar>,
    pub lyrics: Vec<ExportEntry>,
    pub chats: Vec<Chat>,
    pub exams: Vec<Exam>,
    pub exam_mistakes: Vec<ExamMistake>,
    /// 模擬考全域流水號計數器（刪除考卷不回收，所以不能只看現有考卷的最大值）
    pub exam_seq: i64,
    pub settings: Option<serde_json::Value>,
}

#[derive(Debug, Serialize, Default)]
pub struct Cleared {
    pub details: usize,
    pub entries: usize,
    pub grammar: usize,
    pub lyrics: usize,
    pub chats: usize,
    pub exams: usize,
    pub mistakes: usize,
    pub audio_files: usize,
}

fn empty_array() -> serde_json::Value {
    serde_json::Value::Array(vec![])
}

#[derive(Debug, Serialize, Clone)]
pub struct Entry {
    pub id: i64,
    pub key: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub core: serde_json::Value,
    pub detail: Option<String>,
    pub favorite: bool,
    pub created_at: i64,
    pub last_viewed: i64,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 別名正規化：去空白、全形空白、句尾標點，英文轉小寫。
pub fn normalize(s: &str) -> String {
    let t: String = s
        .trim()
        .trim_end_matches(['。', '.', '！', '!', '？', '?', '、', ','])
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '\u{3000}')
        .collect();
    t.to_lowercase()
}

/// 句型的比對鍵：正規化後把「～」「~」統一成「〜」。同一個句型不管從句子卡（AI 可能寫「～てもいい」）
/// 還是句型卡（一律「〜」）收藏都算同一筆。
fn grammar_key(pattern: &str) -> String {
    normalize(pattern).replace(['～', '~'], "〜")
}

/// 資料表裡已存的 grammar.key（舊資料可能是「～」「~」）換成同樣寫法的 SQL。
const GRAMMAR_KEY_SQL: &str = "replace(replace(key, '～', '〜'), '~', '〜')";

const ENTRY_COLS: &str =
    "id, key, kind, title, summary, core, detail, favorite, created_at, last_viewed";
/// 列表用：不帶詳細內容（一筆可能好幾 KB，整本生字本一起送會很慢），打開詞條時再用 get 讀。
const LIST_COLS: &str =
    "id, key, kind, title, summary, core, NULL AS detail, favorite, created_at, last_viewed";

fn row_to_entry(r: &rusqlite::Row) -> rusqlite::Result<Entry> {
    let core: String = r.get(5)?;
    Ok(Entry {
        id: r.get(0)?,
        key: r.get(1)?,
        kind: r.get(2)?,
        title: r.get(3)?,
        summary: r.get(4)?,
        core: serde_json::from_str(&core).unwrap_or(serde_json::Value::Null),
        detail: r.get(6)?,
        favorite: r.get::<_, i64>(7)? != 0,
        created_at: r.get(8)?,
        last_viewed: r.get(9)?,
    })
}

/// 編號只增不減的資料表（見 Store::next_id）。
#[derive(Clone, Copy)]
enum IdTable {
    Entries,
    Chats,
}

impl IdTable {
    /// （kv 的鍵, 目前用到的最大編號；詞條連已刪除、但還被對話或文法指到的編號也算）
    fn sql(self) -> (&'static str, &'static str) {
        match self {
            IdTable::Entries => (
                "entry_id_seq",
                "COALESCE((SELECT MAX(id) FROM entries), 0), COALESCE((SELECT MAX(entry_id) FROM chats), 0), COALESCE((SELECT MAX(entry_id) FROM grammar), 0)",
            ),
            IdTable::Chats => ("chat_id_seq", "COALESCE((SELECT MAX(id) FROM chats), 0)"),
        }
    }
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS entries (
               id INTEGER PRIMARY KEY,
               key TEXT NOT NULL UNIQUE,
               kind TEXT NOT NULL,
               title TEXT NOT NULL,
               summary TEXT NOT NULL DEFAULT '',
               core TEXT NOT NULL,
               detail TEXT,
               favorite INTEGER NOT NULL DEFAULT 0,
               created_at INTEGER NOT NULL,
               last_viewed INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS aliases (
               alias TEXT PRIMARY KEY,
               entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE
             );
             CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS grammar (
               id INTEGER PRIMARY KEY,
               key TEXT NOT NULL UNIQUE,
               pattern TEXT NOT NULL,
               explain TEXT NOT NULL DEFAULT '',
               terms TEXT NOT NULL DEFAULT '[]',
               example_ja TEXT NOT NULL DEFAULT '',
               example_reading TEXT NOT NULL DEFAULT '',
               example_zh TEXT NOT NULL DEFAULT '',
               example_tokens TEXT NOT NULL DEFAULT '[]',
               jlpt TEXT NOT NULL DEFAULT '',
               entry_id INTEGER,
               created_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS chats (
               id INTEGER PRIMARY KEY,
               title TEXT NOT NULL,
               context TEXT,
               entry_id INTEGER,
               messages TEXT NOT NULL DEFAULT '[]',
               created_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS exams (
               id INTEGER PRIMARY KEY,
               seq INTEGER NOT NULL DEFAULT 0,
               level TEXT NOT NULL,
               mode TEXT NOT NULL,
               practice INTEGER NOT NULL DEFAULT 0,
               instant_check INTEGER NOT NULL DEFAULT 0,
               status TEXT NOT NULL DEFAULT 'in_progress',
               title TEXT NOT NULL,
               config TEXT NOT NULL DEFAULT '{}',
               data TEXT NOT NULL DEFAULT '{}',
               answers TEXT NOT NULL DEFAULT '{}',
               elapsed_sec INTEGER NOT NULL DEFAULT 0,
               score TEXT,
               review TEXT,
               created_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL,
               completed_at INTEGER
             );
             CREATE TABLE IF NOT EXISTS exam_mistakes (
               id INTEGER PRIMARY KEY,
               qkey TEXT NOT NULL UNIQUE,
               exam_id INTEGER,
               exam_seq INTEGER NOT NULL DEFAULT 0,
               qno INTEGER NOT NULL DEFAULT 0,
               level TEXT NOT NULL,
               section TEXT NOT NULL,
               qtype TEXT NOT NULL,
               question TEXT NOT NULL,
               user_choice INTEGER,
               correct_choice INTEGER NOT NULL,
               mastered INTEGER NOT NULL DEFAULT 0,
               wrong_count INTEGER NOT NULL DEFAULT 1,
               created_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_aliases_entry ON aliases(entry_id);
             PRAGMA foreign_keys=ON;",
        )?;
        // 舊版資料庫補欄位（已存在時會失敗，忽略）
        let _ = conn.execute("ALTER TABLE grammar ADD COLUMN jlpt TEXT NOT NULL DEFAULT ''", []);
        // 0＝已從「紀錄」移除，但因為收藏在生字本或文法而保留資料
        let _ = conn.execute("ALTER TABLE entries ADD COLUMN in_history INTEGER NOT NULL DEFAULT 1", []);
        let _ = conn.execute("ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE chats ADD COLUMN ref_key TEXT", []);
        // 考卷編號不重用（next_exam_id），但舊版刪過的可能已經重用過；刪除時一併解除題目對話的關聯，不留指向已刪考卷的 ref_key
        conn.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS chats_unlink_exam AFTER DELETE ON exams BEGIN
               UPDATE chats SET ref_key = NULL WHERE ref_key LIKE 'exam:' || OLD.id || ':%';
             END;",
        )?;
        let _ = conn.execute("ALTER TABLE exams ADD COLUMN seq INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE exam_mistakes ADD COLUMN exam_seq INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE exam_mistakes ADD COLUMN qno INTEGER NOT NULL DEFAULT 0", []);
        Self::backfill_exam_numbers(&conn)?;
        // 記下目前用到的最大編號，之後刪掉最後一筆也不會重用（見 next_id）
        for t in [IdTable::Entries, IdTable::Chats] {
            let next = Self::next_id(&conn, t)?;
            Self::remember_id(&conn, t, next - 1)?;
        }
        Ok(Self { conn })
    }

    /// 下一個編號。SQLite 刪掉編號最大的一筆後，下一筆會拿到同一個編號；但對話（entry_id）、文法出處、
    /// 還在背景跑的生成都用編號指回詞條，重用的話新查的詞會接上舊詞的對話、寫進舊詞的內容。
    /// 所以編號只增不減，用過的最大值記在 kv。
    fn next_id(conn: &Connection, t: IdTable) -> rusqlite::Result<i64> {
        let (key, max) = t.sql();
        conn.query_row(
            &format!("SELECT MAX(COALESCE((SELECT CAST(value AS INTEGER) FROM kv WHERE key = ?1), 0), {max}) + 1"),
            params![key],
            |r| r.get(0),
        )
    }

    fn remember_id(conn: &Connection, t: IdTable, id: i64) -> rusqlite::Result<()> {
        conn.execute(
            "INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![t.sql().0, id.to_string()],
        )?;
        Ok(())
    }

    /// 舊版模擬考補編號（依 created_at、id 遞增），並回補既有錯題的考試編號與全卷題號。
    fn backfill_exam_numbers(conn: &Connection) -> rusqlite::Result<()> {
        let kv_val: i64 = conn
            .query_row("SELECT value FROM kv WHERE key = 'exam_seq'", [], |r| r.get::<_, String>(0))
            .optional()?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0)
            .max(0);
        let max_val: i64 = conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM exams", [], |r| r.get(0))?;
        let mut next_seq = kv_val.max(max_val);

        let missing_ids: Vec<i64> = {
            let mut stmt = conn.prepare("SELECT id FROM exams WHERE seq <= 0 ORDER BY created_at ASC, id ASC")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for id in missing_ids {
            next_seq += 1;
            conn.execute("UPDATE exams SET seq = ?2 WHERE id = ?1", params![id, next_seq])?;
        }
        if next_seq > kv_val {
            conn.execute(
                "INSERT INTO kv (key, value) VALUES ('exam_seq', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![next_seq.to_string()],
            )?;
        }

        let missing_mistakes: Vec<(i64, i64, String, String)> = {
            let mut stmt = conn.prepare(
                "SELECT id, exam_id, qkey, question FROM exam_mistakes
                 WHERE (exam_seq <= 0 OR qno <= 0) AND exam_id IS NOT NULL",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (mid, eid, qkey, question_s) in missing_mistakes {
            let exam_info: Option<(i64, String)> = conn
                .query_row("SELECT seq, data FROM exams WHERE id = ?1", params![eid], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let Some((eseq, data_s)) = exam_info else {
                continue;
            };
            let qno = find_qno_in_data(&data_s, &qkey, &question_s);
            conn.execute(
                "UPDATE exam_mistakes SET
                   exam_seq = CASE WHEN exam_seq > 0 THEN exam_seq ELSE ?2 END,
                   qno = CASE WHEN qno > 0 THEN qno ELSE ?3 END
                 WHERE id = ?1",
                params![mid, eseq, qno],
            )?;
        }
        Ok(())
    }

    pub fn find(&self, query: &str) -> rusqlite::Result<Option<Entry>> {
        let q = normalize(query);
        if q.is_empty() {
            return Ok(None);
        }
        self.conn
            .query_row(
                &format!(
                    "SELECT {ENTRY_COLS} FROM entries
                     WHERE id = (SELECT entry_id FROM aliases WHERE alias = ?1)
                        OR key = ?1"
                ),
                params![q],
                row_to_entry,
            )
            .optional()
    }

    pub fn get(&self, id: i64) -> rusqlite::Result<Option<Entry>> {
        self.conn
            .query_row(
                &format!("SELECT {ENTRY_COLS} FROM entries WHERE id = ?1"),
                params![id],
                row_to_entry,
            )
            .optional()
    }

    /// 存核心欄位。若同 key 已存在，只補別名並回傳既有條目（不覆寫核心內容）。
    pub fn save_core(
        &mut self,
        key: &str,
        kind: &str,
        title: &str,
        summary: &str,
        core: &serde_json::Value,
        aliases: &[String],
    ) -> rusqlite::Result<Entry> {
        let key = normalize(key);
        let tx = self.conn.transaction()?;
        let t = now();
        let existing: Option<i64> =
            tx.query_row("SELECT id FROM entries WHERE key = ?1", params![key], |r| r.get(0)).optional()?;
        let id = if let Some(id) = existing {
            tx.execute("UPDATE entries SET last_viewed = ?2, in_history = 1 WHERE id = ?1", params![id, t])?;
            id
        } else {
            let id = Self::next_id(&tx, IdTable::Entries)?;
            tx.execute(
                "INSERT INTO entries (id, key, kind, title, summary, core, created_at, last_viewed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![id, key, kind, title, summary, core.to_string(), t],
            )?;
            Self::remember_id(&tx, IdTable::Entries, id)?;
            id
        };
        for a in aliases.iter().map(|a| normalize(a)).filter(|a| !a.is_empty()) {
            tx.execute(
                "INSERT OR IGNORE INTO aliases (alias, entry_id) VALUES (?1, ?2)",
                params![a, id],
            )?;
        }
        tx.commit()?;
        Ok(self.get(id)?.expect("just inserted"))
    }

    /// 只給歌詞條目背景補欄位用（中文歌名、介紹）；一般詞條的核心存入後不再覆寫。
    pub fn update_core(&self, id: i64, summary: &str, core: &serde_json::Value) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE entries SET summary = ?2, core = ?3 WHERE id = ?1 AND kind = 'lyrics'",
            params![id, summary, core.to_string()],
        )?;
        Ok(())
    }

    pub fn save_detail(&self, id: i64, detail: &str) -> rusqlite::Result<()> {
        self.conn
            .execute("UPDATE entries SET detail = ?2 WHERE id = ?1", params![id, detail])?;
        Ok(())
    }

    pub fn touch(&self, id: i64) -> rusqlite::Result<()> {
        self.conn
            .execute("UPDATE entries SET last_viewed = ?2, in_history = 1 WHERE id = ?1", params![id, now()])?;
        Ok(())
    }

    /// 切換收藏。to 指定目標狀態時直接設成那個狀態（畫面上的愛心過時或連點兩下，也不會變成相反的結果）。
    pub fn toggle_favorite(&self, id: i64, to: Option<bool>) -> rusqlite::Result<bool> {
        self.conn.execute(
            "UPDATE entries SET favorite = COALESCE(?2, 1 - favorite) WHERE id = ?1",
            params![id, to.map(|v| v as i64)],
        )?;
        self.conn
            .query_row("SELECT favorite FROM entries WHERE id = ?1", params![id], |r| {
                r.get::<_, i64>(0)
            })
            .map(|f| f != 0)
    }

    pub fn delete(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM aliases WHERE entry_id = ?1", params![id])?;
        self.conn.execute("DELETE FROM entries WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// 從「紀錄」刪除：收藏在生字本、或被文法頁用到（句型本身或收藏時的出處句子）的條目只移出紀錄、保留資料；
    /// 其他的整筆刪除。回傳是否真的刪除。
    pub fn remove_from_history(&self, id: i64) -> rusqlite::Result<bool> {
        let info: Option<(bool, String, String)> = self
            .conn
            .query_row(
                "SELECT favorite = 1 OR EXISTS (SELECT 1 FROM grammar WHERE entry_id = e.id), kind, title FROM entries e WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let keep = match info {
            Some((true, ..)) => true,
            Some((_, kind, title)) if kind == "grammar" => self.grammar_saved(&[title])?[0],
            _ => false,
        };
        if keep {
            self.conn.execute("UPDATE entries SET in_history = 0 WHERE id = ?1", params![id])?;
            Ok(false)
        } else {
            self.delete(id)?;
            Ok(true)
        }
    }

    /// 列表：紀錄（全部查過的）、生字本（收藏的、歌詞以外）、歌詞（收藏的歌詞）。limit 小於 0＝全部；不帶詳細內容。
    pub fn list(&self, favorites_only: bool, lyrics: bool, limit: i64) -> rusqlite::Result<Vec<Entry>> {
        let cond = if lyrics {
            "WHERE kind = 'lyrics' AND favorite = 1"
        } else if favorites_only {
            "WHERE favorite = 1 AND kind != 'lyrics'"
        } else {
            "WHERE in_history = 1"
        };
        let sql = format!("SELECT {LIST_COLS} FROM entries {cond} ORDER BY last_viewed DESC, id DESC LIMIT ?1");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params![limit], row_to_entry)?;
        rows.collect()
    }

    pub fn kv_get(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row("SELECT value FROM kv WHERE key = ?1", params![key], |r| r.get(0))
            .optional()
    }

    /// 各清除項目目前佔用的空間（文字欄位的位元組數，不含 SQLite 索引與頁面開銷）。
    pub fn sizes(&self) -> rusqlite::Result<DataSizes> {
        let q = |sql: &str| -> rusqlite::Result<DataSize> {
            self.conn.query_row(sql, [], |r| {
                Ok(DataSize {
                    bytes: r.get::<_, Option<i64>>(0)?.unwrap_or(0).max(0) as u64,
                    count: r.get::<_, Option<i64>>(1)?.unwrap_or(0).max(0) as u64,
                })
            })
        };
        let entry_cols = "LENGTH(CAST(key AS BLOB)) + LENGTH(CAST(title AS BLOB)) + LENGTH(CAST(summary AS BLOB)) + LENGTH(CAST(core AS BLOB))
            + IFNULL((SELECT SUM(LENGTH(CAST(alias AS BLOB))) FROM aliases a WHERE a.entry_id = entries.id), 0)";
        Ok(DataSizes {
            // 歌詞的逐句翻譯算在「歌詞」，不算在快取
            details: q("SELECT SUM(LENGTH(CAST(detail AS BLOB))), COUNT(*) FROM entries WHERE detail IS NOT NULL AND kind != 'lyrics'")?,
            reco: q("SELECT SUM(LENGTH(CAST(value AS BLOB))), COUNT(*) FROM kv WHERE key = 'reco'")?,
            history: q(&format!("SELECT SUM({entry_cols}), COUNT(*) FROM entries WHERE favorite = 0 AND kind != 'lyrics'"))?,
            favorites: q(&format!("SELECT SUM({entry_cols}), COUNT(*) FROM entries WHERE favorite = 1 AND kind != 'lyrics'"))?,
            lyrics: q(&format!(
                "SELECT SUM({entry_cols} + IFNULL(LENGTH(CAST(detail AS BLOB)), 0)), COUNT(*) FROM entries WHERE kind = 'lyrics'"
            ))?,
            grammar: q("SELECT SUM(LENGTH(CAST(key AS BLOB)) + LENGTH(CAST(pattern AS BLOB)) + LENGTH(CAST(explain AS BLOB)) + LENGTH(CAST(terms AS BLOB))
                + LENGTH(CAST(example_ja AS BLOB)) + LENGTH(CAST(example_reading AS BLOB)) + LENGTH(CAST(example_zh AS BLOB)) + LENGTH(CAST(example_tokens AS BLOB))), COUNT(*) FROM grammar")?,
            chats: q("SELECT SUM(LENGTH(CAST(title AS BLOB)) + IFNULL(LENGTH(CAST(context AS BLOB)), 0) + LENGTH(CAST(messages AS BLOB))), COUNT(*) FROM chats")?,
            exams: {
                let e = q("SELECT SUM(LENGTH(CAST(title AS BLOB)) + LENGTH(CAST(config AS BLOB)) + LENGTH(CAST(data AS BLOB)) + LENGTH(CAST(answers AS BLOB)) + IFNULL(LENGTH(CAST(score AS BLOB)), 0) + IFNULL(LENGTH(CAST(review AS BLOB)), 0)), COUNT(*) FROM exams")?;
                let m = q("SELECT SUM(LENGTH(CAST(qkey AS BLOB)) + LENGTH(CAST(question AS BLOB))), COUNT(*) FROM exam_mistakes")?;
                DataSize { bytes: e.bytes + m.bytes, count: e.count + m.count }
            },
            audio: DataSize::default(),
            settings: q("SELECT SUM(LENGTH(CAST(value AS BLOB))), COUNT(*) FROM kv WHERE key = 'settings'")?,
            free: None,
        })
    }

    /// 依選項清除資料，回傳各項清掉的筆數。
    pub fn clear(&self, o: &ClearOptions) -> rusqlite::Result<Cleared> {
        let mut c = Cleared::default();
        // 全部成功才算數：中途失敗就整個還原，不會只刪一半
        let tx = self.conn.unchecked_transaction()?;
        if o.details {
            c.details = tx.execute("UPDATE entries SET detail = NULL WHERE detail IS NOT NULL AND kind != 'lyrics'", [])?;
        }
        if o.lyrics {
            tx.execute(
                "DELETE FROM aliases WHERE entry_id IN (SELECT id FROM entries WHERE kind = 'lyrics')",
                [],
            )?;
            c.lyrics = tx.execute("DELETE FROM entries WHERE kind = 'lyrics'", [])?;
        }
        let cond = match (o.history, o.favorites) {
            (true, true) => Some(" WHERE kind != 'lyrics'"),
            (true, false) => Some(" WHERE favorite = 0 AND kind != 'lyrics'"),
            (false, true) => Some(" WHERE favorite = 1 AND kind != 'lyrics'"),
            _ => None,
        };
        if let Some(cond) = cond {
            tx.execute(
                &format!("DELETE FROM aliases WHERE entry_id IN (SELECT id FROM entries{cond})"),
                [],
            )?;
            c.entries = tx.execute(&format!("DELETE FROM entries{cond}"), [])?;
        }
        if o.reco || cond.is_some() {
            tx.execute("DELETE FROM kv WHERE key = 'reco'", [])?;
        }
        if o.grammar {
            c.grammar = tx.execute("DELETE FROM grammar", [])?;
        }
        if o.chats {
            c.chats = tx.execute("DELETE FROM chats", [])?;
        }
        if o.exams {
            c.exams = tx.execute("DELETE FROM exams", [])?;
            c.mistakes = tx.execute("DELETE FROM exam_mistakes", [])?;
            tx.execute("DELETE FROM kv WHERE key = 'exam_seq'", [])?;
        }
        tx.commit()?;
        // SQLite 刪除後檔案不會自己變小；整理一次才真的把空間還給磁碟（失敗不影響刪除結果）
        let _ = self.conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(c)
    }

    // ---------- 對話 ----------

    /// 新增（id = 0）或更新一段對話，回傳 id。
    pub fn chat_save(&self, chat: &Chat) -> rusqlite::Result<i64> {
        let t = now();
        if chat.id > 0 {
            let n = self.conn.execute(
                // 標題只在新增時設定，之後只能用 chat_rename 改（使用者手動改名不會被存檔蓋掉）
                "UPDATE chats SET context = ?2, entry_id = ?3, ref_key = ?4, messages = ?5, updated_at = ?6 WHERE id = ?1",
                params![chat.id, chat.context, chat.entry_id, chat.ref_key, chat.messages.to_string(), t],
            )?;
            if n > 0 {
                return Ok(chat.id);
            }
        }
        let id = Self::next_id(&self.conn, IdTable::Chats)?;
        self.conn.execute(
            "INSERT INTO chats (id, title, context, entry_id, ref_key, messages, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![id, chat.title, chat.context, chat.entry_id, chat.ref_key, chat.messages.to_string(), t],
        )?;
        Self::remember_id(&self.conn, IdTable::Chats, id)?;
        Ok(id)
    }

    fn chat_row(r: &rusqlite::Row) -> rusqlite::Result<Chat> {
        let m: String = r.get(4)?;
        Ok(Chat {
            id: r.get(0)?,
            title: r.get(1)?,
            context: r.get(2)?,
            entry_id: r.get(3)?,
            messages: serde_json::from_str(&m).unwrap_or_else(|_| empty_array()),
            created_at: r.get(5)?,
            updated_at: r.get(6)?,
            pinned: r.get::<_, i64>(7)? != 0,
            ref_key: r.get(8)?,
        })
    }

    /// 對話清單（新到舊）。清單不帶訊息內容。
    pub fn chat_list(&self) -> rusqlite::Result<Vec<Chat>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, context, entry_id, '[]', created_at, updated_at, pinned, ref_key FROM chats ORDER BY pinned DESC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], Self::chat_row)?;
        rows.collect()
    }

    pub fn chat_get(&self, id: i64) -> rusqlite::Result<Option<Chat>> {
        self.conn
            .query_row(
                "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned, ref_key FROM chats WHERE id = ?1",
                params![id],
                Self::chat_row,
            )
            .optional()
    }

    /// 某個詞條最近一次的浮動對話。
    pub fn chat_for_entry(&self, entry_id: i64) -> rusqlite::Result<Option<Chat>> {
        self.conn
            .query_row(
                "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned, ref_key FROM chats
                 WHERE entry_id = ?1 ORDER BY updated_at DESC LIMIT 1",
                params![entry_id],
                Self::chat_row,
            )
            .optional()
    }

    /// 某個關聯鍵（如模擬考題目）最近一次的浮動對話。
    pub fn chat_for_ref(&self, ref_key: &str) -> rusqlite::Result<Option<Chat>> {
        self.conn
            .query_row(
                "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned, ref_key FROM chats
                 WHERE ref_key = ?1 ORDER BY updated_at DESC LIMIT 1",
                params![ref_key],
                Self::chat_row,
            )
            .optional()
    }

    /// 所有對話（含訊息），給對話紀錄搜尋用。
    pub fn chat_all(&self) -> rusqlite::Result<Vec<Chat>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned, ref_key FROM chats ORDER BY pinned DESC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], Self::chat_row)?;
        rows.collect()
    }

    /// 手動改對話名稱：只改標題，不動 entry_id 與排序時間。
    pub fn chat_rename(&self, id: i64, title: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE chats SET title = ?2 WHERE id = ?1", params![id, title])?;
        Ok(())
    }

    /// 釘選或取消釘選：不動排序時間，取消後回到原本的位置。
    pub fn chat_pin(&self, id: i64, pinned: bool) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE chats SET pinned = ?2 WHERE id = ?1", params![id, pinned as i64])?;
        Ok(())
    }

    pub fn chat_delete(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM chats WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ---------- 模擬考 ----------

    /// 取得並遞增全域模擬考流水號（刪除單筆不回收；清空全部模擬考紀錄才歸零）。
    fn next_exam_seq(&self) -> rusqlite::Result<i64> {
        let kv_val: i64 = self
            .kv_get("exam_seq")?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0)
            .max(0);
        let max_val: i64 = self
            .conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM exams", [], |r| r.get(0))?;
        let next = kv_val.max(max_val) + 1;
        self.kv_set("exam_seq", &next.to_string())?;
        Ok(next)
    }

    /// 下一個考卷 id。SQLite 預設會重用刪掉的最後一個 id，但錯題本（exam_id）和「問ZAKO先生這題」的對話
    /// （ref_key "exam:<id>:q:…"）都靠 id 對應，重用會連到不相干的新考卷，所以用過的一律跳過。
    fn next_exam_id(&self) -> rusqlite::Result<i64> {
        let last: i64 = self.kv_get("exam_last_id")?.and_then(|s| s.trim().parse().ok()).unwrap_or(0);
        let used: i64 = self.conn.query_row(
            "SELECT MAX(
               (SELECT COALESCE(MAX(id), 0) FROM exams),
               (SELECT COALESCE(MAX(exam_id), 0) FROM exam_mistakes),
               (SELECT COALESCE(MAX(CAST(SUBSTR(ref_key, 6) AS INTEGER)), 0) FROM chats WHERE ref_key LIKE 'exam:%'))",
            [],
            |r| r.get(0),
        )?;
        let next = last.max(used) + 1;
        self.kv_set("exam_last_id", &next.to_string())?;
        Ok(next)
    }

    fn exam_row(r: &rusqlite::Row) -> rusqlite::Result<Exam> {
        let parse = |s: String| serde_json::from_str(&s).unwrap_or_else(|_| empty_obj());
        let parse_opt = |s: Option<String>| s.and_then(|x| serde_json::from_str(&x).ok());
        Ok(Exam {
            id: r.get(0)?,
            seq: r.get(1)?,
            level: r.get(2)?,
            mode: r.get(3)?,
            practice: r.get::<_, i64>(4)? != 0,
            instant_check: r.get::<_, i64>(5)? != 0,
            status: r.get(6)?,
            title: r.get(7)?,
            config: parse(r.get(8)?),
            data: parse(r.get(9)?),
            answers: parse(r.get(10)?),
            elapsed_sec: r.get(11)?,
            score: parse_opt(r.get(12)?),
            review: parse_opt(r.get(13)?),
            created_at: r.get(14)?,
            updated_at: r.get(15)?,
            completed_at: r.get(16)?,
        })
    }

    pub fn exam_save(&self, exam: &Exam) -> rusqlite::Result<i64> {
        let t = now();
        let score_s = exam.score.as_ref().map(|v| v.to_string());
        let review_s = exam.review.as_ref().map(|v| v.to_string());
        let completed = if exam.status == "completed" {
            exam.completed_at.or(Some(t))
        } else {
            exam.completed_at
        };
        if exam.id > 0 {
            let n = self.conn.execute(
                // 標題與編號只在新增時設定；更新進度或背景寫檔不可覆寫使用者改名（改名請用 exam_rename）
                "UPDATE exams SET level = ?2, mode = ?3, practice = ?4, instant_check = ?5, status = ?6,
                 config = ?7, data = ?8, answers = ?9, elapsed_sec = ?10, score = ?11, review = ?12,
                 updated_at = ?13, completed_at = ?14 WHERE id = ?1",
                params![
                    exam.id,
                    exam.level,
                    exam.mode,
                    exam.practice as i64,
                    exam.instant_check as i64,
                    exam.status,
                    exam.config.to_string(),
                    exam.data.to_string(),
                    exam.answers.to_string(),
                    exam.elapsed_sec,
                    score_s,
                    review_s,
                    t,
                    completed,
                ],
            )?;
            // 更新 0 筆＝這份考卷已經被刪除（背景出題或總評晚到），不可以重新建立一份
            return Ok(if n > 0 { exam.id } else { 0 });
        }
        let seq = self.next_exam_seq()?;
        let id = self.next_exam_id()?;
        self.conn.execute(
            "INSERT INTO exams (id, seq, level, mode, practice, instant_check, status, title, config, data, answers, elapsed_sec, score, review, created_at, updated_at, completed_at)
             VALUES (?16, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15)",
            params![
                seq,
                exam.level,
                exam.mode,
                exam.practice as i64,
                exam.instant_check as i64,
                exam.status,
                exam.title,
                exam.config.to_string(),
                exam.data.to_string(),
                exam.answers.to_string(),
                exam.elapsed_sec,
                score_s,
                review_s,
                t,
                completed,
                id,
            ],
        )?;
        Ok(id)
    }

    /// 背景出題存檔：只更新題目，而且只更新進行中的考卷。作答、用時與狀態由考場存，
    /// 分開寫才不會互相蓋掉（先讀再整筆寫回時，中間交卷會被改回進行中）。
    pub fn exam_save_sections(&self, id: i64, data: &serde_json::Value) -> rusqlite::Result<bool> {
        let n = self.conn.execute(
            "UPDATE exams SET data = ?2, updated_at = ?3 WHERE id = ?1 AND status = 'in_progress'",
            params![id, data.to_string(), now()],
        )?;
        Ok(n > 0)
    }

    /// 手動修改模擬考標題／備註：只改標題，不動編號與 updated_at 排序時間。
    pub fn exam_rename(&self, id: i64, title: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE exams SET title = ?2 WHERE id = ?1", params![id, title])?;
        Ok(())
    }

    pub fn exam_get(&self, id: i64) -> rusqlite::Result<Option<Exam>> {
        self.conn
            .query_row(
                "SELECT id, seq, level, mode, practice, instant_check, status, title, config, data, answers, elapsed_sec, score, review, created_at, updated_at, completed_at
                 FROM exams WHERE id = ?1",
                params![id],
                Self::exam_row,
            )
            .optional()
    }

    /// 模擬考紀錄清單：進行中（in_progress）排最前，其餘依 updated_at 由新到舊。
    pub fn exam_list(&self, limit: i64) -> rusqlite::Result<Vec<ExamSummary>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, seq, level, mode, practice, instant_check, status, title, elapsed_sec, score, created_at, updated_at, completed_at
             FROM exams ORDER BY (CASE WHEN status = 'in_progress' THEN 0 ELSE 1 END) ASC, updated_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |r| {
            let score: Option<String> = r.get(9)?;
            Ok(ExamSummary {
                id: r.get(0)?,
                seq: r.get(1)?,
                level: r.get(2)?,
                mode: r.get(3)?,
                practice: r.get::<_, i64>(4)? != 0,
                instant_check: r.get::<_, i64>(5)? != 0,
                status: r.get(6)?,
                title: r.get(7)?,
                elapsed_sec: r.get(8)?,
                score: score.and_then(|s| serde_json::from_str(&s).ok()),
                created_at: r.get(10)?,
                updated_at: r.get(11)?,
                completed_at: r.get(12)?,
            })
        })?;
        rows.collect()
    }

    pub fn exam_delete(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM exams WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn exam_mistake_upsert(&self, m: &ExamMistake) -> rusqlite::Result<i64> {
        let t = now();
        self.conn.execute(
            // 同 qkey 再次答錯時永久保留第一次答錯的原始考卷編號與題號（舊資料尚未補號時才允許回填）
            "INSERT INTO exam_mistakes (qkey, exam_id, exam_seq, qno, level, section, qtype, question, user_choice, correct_choice, mastered, wrong_count, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 1, ?11, ?11)
             ON CONFLICT(qkey) DO UPDATE SET
               exam_id = CASE WHEN exam_mistakes.exam_seq > 0 THEN exam_mistakes.exam_id ELSE excluded.exam_id END,
               exam_seq = CASE WHEN exam_mistakes.exam_seq > 0 THEN exam_mistakes.exam_seq ELSE excluded.exam_seq END,
               qno = CASE WHEN exam_mistakes.qno > 0 THEN exam_mistakes.qno ELSE excluded.qno END,
               level = excluded.level,
               section = excluded.section,
               qtype = excluded.qtype,
               question = excluded.question,
               user_choice = excluded.user_choice,
               correct_choice = excluded.correct_choice,
               mastered = 0,
               wrong_count = wrong_count + 1,
               updated_at = excluded.updated_at",
            params![
                m.qkey,
                m.exam_id,
                m.exam_seq,
                m.qno,
                m.level,
                m.section,
                m.qtype,
                m.question.to_string(),
                m.user_choice,
                m.correct_choice,
                t,
            ],
        )?;
        self.conn.query_row("SELECT id FROM exam_mistakes WHERE qkey = ?1", params![m.qkey], |r| r.get(0))
    }

    pub fn exam_mistake_list(
        &self,
        level: Option<&str>,
        section: Option<&str>,
        include_mastered: bool,
    ) -> rusqlite::Result<Vec<ExamMistake>> {
        let mut conds: Vec<String> = Vec::new();
        let mut vals: Vec<String> = Vec::new();
        if let Some(lv) = level.filter(|s| !s.is_empty()) {
            vals.push(lv.to_string());
            conds.push(format!("m.level = ?{}", vals.len()));
        }
        if let Some(sec) = section.filter(|s| !s.is_empty()) {
            vals.push(sec.to_string());
            conds.push(format!("m.section = ?{}", vals.len()));
        }
        if !include_mastered {
            conds.push("m.mastered = 0".into());
        }
        let where_sql = if conds.is_empty() { String::new() } else { format!("WHERE {}", conds.join(" AND ")) };
        let sql = format!(
            "SELECT m.id, m.qkey, m.exam_id, m.exam_seq, m.qno, m.level, m.section, m.qtype, m.question,
                    m.user_choice, m.correct_choice, m.mastered, m.wrong_count, m.created_at, m.updated_at,
                    (e.id IS NOT NULL) AS exam_exists, e.title AS exam_title
             FROM exam_mistakes m
             LEFT JOIN exams e ON e.id = m.exam_id AND (m.exam_seq <= 0 OR e.seq = m.exam_seq)
             {where_sql}
             ORDER BY m.mastered ASC, m.updated_at DESC"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(vals.iter()), |r| {
            let q: String = r.get(8)?;
            Ok(ExamMistake {
                id: r.get(0)?,
                qkey: r.get(1)?,
                exam_id: r.get(2)?,
                exam_seq: r.get(3)?,
                qno: r.get(4)?,
                level: r.get(5)?,
                section: r.get(6)?,
                qtype: r.get(7)?,
                question: serde_json::from_str(&q).unwrap_or_else(|_| empty_obj()),
                user_choice: r.get(9)?,
                correct_choice: r.get(10)?,
                mastered: r.get::<_, i64>(11)? != 0,
                wrong_count: r.get(12)?,
                created_at: r.get(13)?,
                updated_at: r.get(14)?,
                exam_exists: r.get::<_, i64>(15)? != 0,
                exam_title: r.get(16)?,
            })
        })?;
        rows.collect()
    }

    pub fn exam_mistake_set_mastered(&self, id: i64, mastered: bool) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE exam_mistakes SET mastered = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, mastered as i64, now()],
        )?;
        Ok(())
    }

    pub fn exam_mistake_delete(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM exam_mistakes WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// 收藏或取消收藏一個文法句型；回傳收藏後的狀態。to 指定目標狀態時：要收藏、已經收藏過就原樣保留
    /// （不蓋掉收藏時的說明與出處句子）；要取消就刪除。
    pub fn grammar_toggle(&self, g: &Grammar, to: Option<bool>) -> rusqlite::Result<bool> {
        let key = grammar_key(&g.pattern);
        let saved = self.grammar_saved(std::slice::from_ref(&g.pattern))?[0];
        if to.unwrap_or(!saved) == saved {
            return Ok(saved);
        }
        if saved {
            self.conn.execute(&format!("DELETE FROM grammar WHERE {GRAMMAR_KEY_SQL} = ?1"), params![key])?;
            return Ok(false);
        }
        self.conn.execute(
            "INSERT INTO grammar (key, pattern, explain, terms, example_ja, example_reading, example_zh, example_tokens, jlpt, entry_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                key,
                g.pattern.trim(),
                g.explain,
                g.terms.to_string(),
                g.example_ja,
                g.example_reading,
                g.example_zh,
                g.example_tokens.to_string(),
                g.jlpt,
                g.entry_id,
                now()
            ],
        )?;
        Ok(true)
    }

    /// 收藏句型時例句還沒生成：之後補上。已經有例句、或從句子收藏的不動，回傳有沒有補到。
    pub fn grammar_fill_example(
        &self,
        pattern: &str,
        ja: &str,
        reading: &str,
        zh: &str,
        tokens: &serde_json::Value,
    ) -> rusqlite::Result<bool> {
        let n = self.conn.execute(
            &format!(
                "UPDATE grammar SET example_ja = ?2, example_reading = ?3, example_zh = ?4, example_tokens = ?5
                 WHERE {GRAMMAR_KEY_SQL} = ?1 AND example_ja = '' AND entry_id IS NULL"
            ),
            params![grammar_key(pattern), ja, reading, zh, tokens.to_string()],
        )?;
        Ok(n > 0)
    }

    /// 這些句型各自是否已收藏。
    pub fn grammar_saved(&self, patterns: &[String]) -> rusqlite::Result<Vec<bool>> {
        let mut stmt = self.conn.prepare(&format!("SELECT 1 FROM grammar WHERE {GRAMMAR_KEY_SQL} = ?1"))?;
        patterns
            .iter()
            .map(|p| stmt.exists(params![grammar_key(p)]))
            .collect()
    }

    pub fn grammar_list(&self) -> rusqlite::Result<Vec<Grammar>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, pattern, explain, terms, example_ja, example_reading, example_zh, example_tokens, entry_id, created_at, jlpt
             FROM grammar ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let terms: String = r.get(3)?;
            Ok(Grammar {
                id: r.get(0)?,
                pattern: r.get(1)?,
                explain: r.get(2)?,
                terms: serde_json::from_str(&terms).unwrap_or_else(|_| empty_array()),
                example_ja: r.get(4)?,
                example_reading: r.get(5)?,
                example_zh: r.get(6)?,
                example_tokens: r
                    .get::<_, String>(7)
                    .ok()
                    .and_then(|t| serde_json::from_str(&t).ok())
                    .unwrap_or_else(empty_array),
                entry_id: r.get(8)?,
                created_at: r.get(9)?,
                jlpt: r.get(10)?,
            })
        })?;
        rows.collect()
    }

    pub fn grammar_delete(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM grammar WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn kv_set(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO kv (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    fn load_export_entries(
        &self,
        cond: &str,
        include_detail: bool,
        aliases: &std::collections::HashMap<i64, Vec<String>>,
    ) -> rusqlite::Result<Vec<ExportEntry>> {
        let sql = format!(
            "SELECT id, key, kind, title, summary, core, detail, favorite, in_history, created_at, last_viewed
             FROM entries WHERE {cond} ORDER BY last_viewed DESC"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let id: i64 = r.get(0)?;
            let core: String = r.get(5)?;
            let detail: Option<String> = if include_detail { r.get(6)? } else { None };
            Ok(ExportEntry {
                id,
                key: r.get(1)?,
                kind: r.get(2)?,
                title: r.get(3)?,
                summary: r.get(4)?,
                core: serde_json::from_str(&core).unwrap_or(serde_json::Value::Null),
                detail,
                favorite: r.get::<_, i64>(7)? != 0,
                in_history: r.get::<_, i64>(8)? != 0,
                created_at: r.get(9)?,
                last_viewed: r.get(10)?,
                aliases: aliases.get(&id).cloned().unwrap_or_default(),
                dict_accent: None,
            })
        })?;
        rows.collect()
    }

    /// 依選項匯出資料快照。詞條條件與 sizes()／clear() 一致；歌詞一律保留詳細內容（逐句翻譯與整理）。
    pub fn export_snapshot(&self, opts: &ExportSnapshotOptions) -> rusqlite::Result<ExportSnapshot> {
        let mut snap = ExportSnapshot::default();
        if opts.favorites || opts.history || opts.lyrics {
            let mut aliases: std::collections::HashMap<i64, Vec<String>> = std::collections::HashMap::new();
            let mut stmt = self.conn.prepare("SELECT entry_id, alias FROM aliases ORDER BY alias ASC")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (entry_id, alias) = row?;
                aliases.entry(entry_id).or_default().push(alias);
            }
            if opts.favorites {
                snap.favorites = self.load_export_entries(
                    "favorite = 1 AND kind != 'lyrics'",
                    opts.include_details,
                    &aliases,
                )?;
            }
            if opts.history {
                snap.history = self.load_export_entries(
                    "favorite = 0 AND kind != 'lyrics'",
                    opts.include_details,
                    &aliases,
                )?;
            }
            if opts.lyrics {
                snap.lyrics = self.load_export_entries("kind = 'lyrics'", true, &aliases)?;
            }
        }
        if opts.grammar {
            let mut stmt = self.conn.prepare(
                "SELECT id, key, pattern, explain, terms, example_ja, example_reading, example_zh, example_tokens, jlpt, entry_id, created_at
                 FROM grammar ORDER BY created_at DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                let terms: String = r.get(4)?;
                let tokens: String = r.get(8)?;
                Ok(ExportGrammar {
                    id: r.get(0)?,
                    key: r.get(1)?,
                    pattern: r.get(2)?,
                    explain: r.get(3)?,
                    terms: serde_json::from_str(&terms).unwrap_or_else(|_| empty_array()),
                    example_ja: r.get(5)?,
                    example_reading: r.get(6)?,
                    example_zh: r.get(7)?,
                    example_tokens: serde_json::from_str(&tokens).unwrap_or_else(|_| empty_array()),
                    jlpt: r.get(9)?,
                    entry_id: r.get(10)?,
                    created_at: r.get(11)?,
                })
            })?;
            snap.grammar = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        }
        if opts.chats {
            snap.chats = self.chat_all()?;
        }
        if opts.exams {
            let mut stmt = self.conn.prepare(
                "SELECT id, seq, level, mode, practice, instant_check, status, title, config, data, answers, elapsed_sec, score, review, created_at, updated_at, completed_at
                 FROM exams ORDER BY seq ASC, id ASC",
            )?;
            snap.exams = stmt.query_map([], Self::exam_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
            snap.exam_mistakes = self.exam_mistake_list(None, None, true)?;
            let max = snap.exams.iter().map(|e| e.seq).max().unwrap_or(0);
            snap.exam_seq = self.kv_get("exam_seq")?.and_then(|v| v.trim().parse().ok()).unwrap_or(0).max(max);
        }
        if opts.settings {
            snap.settings = self
                .kv_get("settings")?
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
        }
        Ok(snap)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_remove_keeps_saved_entries() {
        let dir = std::env::temp_dir().join(format!("zako-hist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(dir.join("t.db"));
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        let v = serde_json::json!({});
        let fav = s.save_core("a|あ", "word", "a", "", &v, &[]).unwrap();
        let plain = s.save_core("b|び", "word", "b", "", &v, &[]).unwrap();
        let sent = s.save_core("私は日本語を勉強します", "sentence", "私は日本語を勉強します", "", &v, &[]).unwrap();
        let pat = s.save_core("文法|〜てもいい", "grammar", "〜てもいい", "", &v, &[]).unwrap();
        s.toggle_favorite(fav.id, None).unwrap();
        let g = |p: &str, id: Option<i64>| Grammar {
            id: 0, pattern: p.into(), explain: String::new(), terms: serde_json::json!([]), example_ja: String::new(),
            example_reading: String::new(), example_zh: String::new(), example_tokens: serde_json::json!([]),
            jlpt: String::new(), entry_id: id, created_at: 0,
        };
        s.grammar_toggle(&g("〜を勉強する", Some(sent.id)), None).unwrap();
        s.grammar_toggle(&g("～てもいい", None), None).unwrap();
        assert!(!s.remove_from_history(fav.id).unwrap());
        assert!(!s.remove_from_history(sent.id).unwrap());
        assert!(!s.remove_from_history(pat.id).unwrap());
        assert!(s.remove_from_history(plain.id).unwrap());
        assert!(s.list(false, false, 50).unwrap().is_empty());
        assert_eq!(s.list(true, false, 50).unwrap().len(), 1);
        assert!(s.get(sent.id).unwrap().is_some() && s.get(pat.id).unwrap().is_some() && s.get(plain.id).unwrap().is_none());
        s.touch(sent.id).unwrap();
        assert_eq!(s.list(false, false, 50).unwrap().len(), 1);
    }

    fn temp_store(tag: &str) -> (std::path::PathBuf, Store) {
        let dir = std::env::temp_dir().join(format!("zako-{tag}-{}-{}", std::process::id(), now()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Store::open(&dir.join("t.db")).unwrap();
        (dir, s)
    }

    fn grammar(pattern: &str, example: &str, entry_id: Option<i64>) -> Grammar {
        serde_json::from_value(serde_json::json!({ "pattern": pattern, "example_ja": example, "entry_id": entry_id })).unwrap()
    }

    /// 刪掉最後一筆再查新詞，不能拿到同一個編號（否則會接上舊詞的對話、背景生成也會寫錯詞條）
    #[test]
    fn ids_are_never_reused() {
        let (dir, mut s) = temp_store("ids");
        let v = serde_json::json!({});
        let chat = |entry: i64| -> Chat { serde_json::from_value(serde_json::json!({ "title": "t", "entry_id": entry })).unwrap() };
        let a = s.save_core("猫|ねこ", "word", "猫", "", &v, &["猫".into()]).unwrap();
        let c = s.chat_save(&chat(a.id)).unwrap();
        s.delete(a.id).unwrap();
        let b = s.save_core("犬|いぬ", "word", "犬", "", &v, &[]).unwrap();
        assert_ne!(a.id, b.id);
        assert!(s.chat_for_entry(b.id).unwrap().is_none(), "新詞不能接上舊詞的對話");
        s.save_detail(a.id, "舊詞的背景生成").unwrap();
        assert!(s.get(b.id).unwrap().unwrap().detail.is_none());
        s.chat_delete(c).unwrap();
        assert_ne!(s.chat_save(&chat(b.id)).unwrap(), c);
        // 全部清除、重開 App 之後也一樣；同一個詞重查仍是同一筆
        s.clear(&ClearOptions { history: true, chats: true, ..Default::default() }).unwrap();
        drop(s);
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        let d = s.save_core("鳥|とり", "word", "鳥", "", &v, &[]).unwrap();
        assert!(d.id > b.id);
        assert_eq!(s.save_core("鳥|とり", "word", "鳥", "", &v, &[]).unwrap().id, d.id);
        // 升級前的資料庫（沒有記錄最大編號）：打開後刪掉最後一筆也不重用
        s.conn.execute("DELETE FROM kv", []).unwrap();
        drop(s);
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        s.delete(d.id).unwrap();
        assert!(s.save_core("魚|さかな", "word", "魚", "", &v, &[]).unwrap().id > d.id);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 「～」「〜」「~」是同一個句型；指定目標狀態時不會因為畫面過時而刪掉已收藏的內容
    #[test]
    fn grammar_wave_dash_and_target_state() {
        let (dir, s) = temp_store("wave");
        assert!(s.grammar_toggle(&grammar("～てもいい", "見てもいい", Some(3)), None).unwrap());
        assert_eq!(s.grammar_saved(&["〜てもいい".into(), "~てもいい".into()]).unwrap(), vec![true, true]);
        assert!(s.grammar_toggle(&grammar("〜てもいい", "", None), Some(true)).unwrap());
        let l = s.grammar_list().unwrap();
        assert_eq!((l.len(), l[0].example_ja.as_str(), l[0].entry_id), (1, "見てもいい", Some(3)));
        assert!(!s.grammar_toggle(&grammar("〜てもいい", "", None), None).unwrap());
        assert!(!s.grammar_toggle(&grammar("〜てもいい", "", None), Some(false)).unwrap());
        assert!(s.grammar_list().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 例句還沒生成就收藏：之後補上，已有例句的不覆寫
    #[test]
    fn grammar_example_filled_later() {
        let (dir, s) = temp_store("gfill");
        let toks = serde_json::json!([{ "text": "食べて" }]);
        let fill = |ja: &str| s.grammar_fill_example("～てもいい", ja, "たべてもいい", "可以吃", &toks).unwrap();
        assert!(!fill("食べてもいい"), "沒收藏時不新增");
        s.grammar_toggle(&grammar("〜てもいい", "", None), Some(true)).unwrap();
        assert!(fill("食べてもいい"));
        assert!(!fill("見てもいい"));
        let l = s.grammar_list().unwrap();
        assert_eq!((l.len(), l[0].example_ja.as_str(), &l[0].example_tokens), (1, "食べてもいい", &toks));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn favorite_target_state_and_full_list() {
        let (dir, mut s) = temp_store("favto");
        let v = serde_json::json!({});
        for i in 0..620 {
            let e = s.save_core(&format!("詞{i}|し"), "word", &format!("詞{i}"), "", &v, &[]).unwrap();
            assert!(s.toggle_favorite(e.id, Some(true)).unwrap());
            assert!(s.toggle_favorite(e.id, Some(true)).unwrap(), "再按一次同樣的目標不會變成取消");
            s.save_detail(e.id, "{}").unwrap();
        }
        let all = s.list(true, false, -1).unwrap();
        assert_eq!(all.len(), 620);
        assert!(all.iter().all(|e| e.detail.is_none()), "清單不帶詳細內容");
        assert_eq!(s.list(true, false, 500).unwrap().len(), 500);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_gives_space_back() {
        let (dir, mut s) = temp_store("vacuum");
        let e = s.save_core("大|だい", "word", "大", "", &serde_json::json!({}), &[]).unwrap();
        s.save_detail(e.id, &"x".repeat(3_000_000)).unwrap();
        s.clear(&ClearOptions { details: true, ..Default::default() }).unwrap();
        let used: u64 = std::fs::read_dir(&dir).unwrap().flatten().map(|f| f.metadata().unwrap().len()).sum();
        assert!(used < 500_000, "清除後檔案要變小（{used}）");
        assert!(s.get(e.id).unwrap().is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sizes_track_each_item_and_clear() {
        let dir = std::env::temp_dir().join(format!("zako-size-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(dir.join("t.db"));
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        let v = serde_json::json!({"meaning":"放入"});
        let a = s.save_core("入れる|いれる", "word", "入れる", "放入", &v, &["いれる".into()]).unwrap();
        s.save_core("本|ほん", "word", "本", "書", &v, &[]).unwrap();
        s.toggle_favorite(a.id, None).unwrap();
        s.kv_set("reco", "[\"猫\"]").unwrap();
        let z = s.sizes().unwrap();
        assert_eq!((z.history.count, z.favorites.count, z.reco.count, z.details.count), (1, 1, 1, 0));
        assert!(z.favorites.bytes > z.history.bytes && z.history.bytes > 0);
        assert_eq!(z.reco.bytes, "[\"猫\"]".len() as u64);
        s.clear(&ClearOptions { history: true, ..Default::default() }).unwrap();
        let z = s.sizes().unwrap();
        assert_eq!((z.history.bytes, z.history.count, z.favorites.count, z.reco.count), (0, 0, 1, 0));
    }

    #[test]
    fn lyrics_are_separate() {
        let dir = std::env::temp_dir().join(format!("jpdict-lyr-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        let core = serde_json::json!({"meaning":"x"});
        let w = s.save_core("入れる|いれる", "word", "入れる", "放入", &core, &[]).unwrap();
        let l = s.save_core("歌|42", "lyrics", "星の歌", "歌手", &core, &["歌|星之歌".into()]).unwrap();
        s.save_detail(w.id, "{}").unwrap();
        s.save_detail(l.id, "{\"type\":\"line\"}").unwrap();
        s.toggle_favorite(w.id, None).unwrap();
        s.toggle_favorite(l.id, None).unwrap();
        // 生字本不含歌詞；歌詞頁只有歌詞；紀錄兩者都有
        assert_eq!(s.list(true, false, 10).unwrap().iter().map(|e| e.id).collect::<Vec<_>>(), vec![w.id]);
        assert_eq!(s.list(false, true, 10).unwrap().iter().map(|e| e.id).collect::<Vec<_>>(), vec![l.id]);
        assert_eq!(s.list(false, false, 10).unwrap().len(), 2);
        let z = s.sizes().unwrap();
        assert_eq!((z.favorites.count, z.lyrics.count, z.details.count), (1, 1, 1));
        assert!(z.lyrics.bytes > 0);
        // 清快取、生字本不動歌詞；清歌詞只刪歌詞
        s.clear(&ClearOptions { details: true, favorites: true, history: true, ..Default::default() }).unwrap();
        assert!(s.get(l.id).unwrap().unwrap().detail.is_some());
        assert!(s.get(w.id).unwrap().is_none());
        let r = s.clear(&ClearOptions { lyrics: true, ..Default::default() }).unwrap();
        assert_eq!(r.lyrics, 1);
        assert!(s.get(l.id).unwrap().is_none());
        assert!(s.find("歌|星之歌").unwrap().is_none());
    }

    #[test]
    fn dedupes_by_key_and_alias() {
        let dir = std::env::temp_dir().join(format!("jpdict-test-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        let core = serde_json::json!({"jlpt":"N5","meaning":"放入"});
        let a = s
            .save_core("入れる|いれる", "word", "入れる", "放入", &core, &["入れる".into()])
            .unwrap();
        // 用不同的查法得到同一個詞：不新增條目、不覆寫核心
        let other = serde_json::json!({"jlpt":"N4","meaning":"別的"});
        let b = s
            .save_core("入れる|いれる", "word", "入れる", "別的", &other, &["放進去".into(), "いれる".into()])
            .unwrap();
        assert_eq!(a.id, b.id);
        assert_eq!(b.core["jlpt"], "N5");
        assert_eq!(s.find("放進去").unwrap().unwrap().id, a.id);
        assert_eq!(s.find(" いれる ").unwrap().unwrap().id, a.id);
        assert_eq!(s.list(false, false, 10).unwrap().len(), 1);
        assert!(s.toggle_favorite(a.id, None).unwrap());
        assert_eq!(s.list(true, false, 10).unwrap().len(), 1);

        // 清除：詳細內容只清快取；紀錄不含生字本；生字本可單獨清
        s.save_detail(a.id, "{}").unwrap();
        let c = s.save_core("約束|やくそく", "word", "約束", "約定", &core, &["約束".into()]).unwrap();
        let r = s.clear(&ClearOptions { details: true, ..Default::default() }).unwrap();
        assert_eq!(r.details, 1);
        assert!(s.get(a.id).unwrap().unwrap().detail.is_none());
        let r = s.clear(&ClearOptions { history: true, ..Default::default() }).unwrap();
        assert_eq!(r.entries, 1);
        assert!(s.find("約束").unwrap().is_none());
        assert!(s.get(c.id).unwrap().is_none());
        assert_eq!(s.find("放進去").unwrap().unwrap().id, a.id);
        let r = s.clear(&ClearOptions { favorites: true, ..Default::default() }).unwrap();
        assert_eq!(r.entries, 1);
        assert!(s.find("放進去").unwrap().is_none());
    }

    #[test]
    fn grammar_favorites() {
        let dir = std::env::temp_dir().join(format!("jpdict-gtest-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Store::open(&dir.join("t.db")).unwrap();
        let g: Grammar = serde_json::from_value(serde_json::json!({
            "pattern": "〜てください", "explain": "請求對方做某事", "example_ja": "見てください"
        }))
        .unwrap();
        assert!(s.grammar_toggle(&g, None).unwrap());
        assert_eq!(s.grammar_saved(&[" 〜てください".into(), "〜たい".into()]).unwrap(), vec![true, false]);
        let list = s.grammar_list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].example_ja, "見てください");
        // 同一個句型再按一次就是取消收藏
        assert!(!s.grammar_toggle(&g, None).unwrap());
        assert!(s.grammar_list().unwrap().is_empty());
        s.grammar_toggle(&g, None).unwrap();
        s.clear(&ClearOptions { history: true, favorites: true, ..Default::default() }).unwrap();
        assert_eq!(s.grammar_list().unwrap().len(), 1);
        s.clear(&ClearOptions { grammar: true, ..Default::default() }).unwrap();
        assert!(s.grammar_list().unwrap().is_empty());
    }

    #[test]
    fn chats_saved_and_listed() {
        let dir = std::env::temp_dir().join(format!("jpdict-ctest-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Store::open(&dir.join("t.db")).unwrap();
        let mut c: Chat = serde_json::from_value(serde_json::json!({
            "title": "入れる", "entry_id": 7,
            "messages": [{"role":"user","content":"入れる和入る差在哪？"}]
        }))
        .unwrap();
        c.id = s.chat_save(&c).unwrap();
        let other: Chat = serde_json::from_value(serde_json::json!({"title": "一般問題"})).unwrap();
        let o = s.chat_save(&other).unwrap();
        c.messages = serde_json::json!([{"role":"user","content":"a"},{"role":"assistant","content":"b"}]);
        assert_eq!(s.chat_save(&c).unwrap(), c.id, "同一段對話更新，不新增");
        let list = s.chat_list().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, c.id, "最近更新的在前");
        assert_eq!(s.chat_for_entry(7).unwrap().unwrap().messages.as_array().unwrap().len(), 2);
        s.chat_rename(c.id, "改過的名字").unwrap();
        c.title = "舊標題".into();
        s.chat_save(&c).unwrap();
        let got = s.chat_for_entry(7).unwrap().unwrap();
        assert_eq!(got.title, "改過的名字", "存檔不會蓋掉手動改的名稱");
        assert_eq!(got.entry_id, Some(7), "改名後仍屬於同一個詞條");
        assert_eq!(s.chat_all().unwrap().len(), 2);
        s.chat_pin(o, true).unwrap();
        let l = s.chat_list().unwrap();
        assert_eq!((l[0].id, l[0].pinned), (o, true), "釘選的排最上面");
        s.chat_save(&c).unwrap();
        assert_eq!(s.chat_list().unwrap()[0].id, o, "其他對話更新也不會超過釘選的");
        s.chat_pin(o, false).unwrap();
        assert_eq!(s.chat_list().unwrap()[0].id, c.id);
        s.chat_delete(o).unwrap();
        assert_eq!(s.chat_list().unwrap().len(), 1);
        assert_eq!(s.clear(&ClearOptions { chats: true, ..Default::default() }).unwrap().chats, 1);
    }

    #[test]
    fn deleted_exam_unlinks_question_chats() {
        let dir = std::env::temp_dir().join(format!("jpdict-unlink-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Store::open(&dir.join("t.db")).unwrap();
        let chat = |v: serde_json::Value| -> Chat { serde_json::from_value(v).unwrap() };
        s.conn
            .execute("INSERT INTO exams (id, level, mode, title, created_at, updated_at) VALUES (1, 'N5', 'quick', '卷', 1, 1)", [])
            .unwrap();
        let c = s.chat_save(&chat(serde_json::json!({"title": "題", "ref_key": "exam:1:q:v1"}))).unwrap();
        s.chat_save(&chat(serde_json::json!({"title": "別卷", "ref_key": "exam:12:q:v1"}))).unwrap();
        s.conn.execute("DELETE FROM exams WHERE id = 1", []).unwrap();
        assert!(s.chat_for_ref("exam:1:q:v1").unwrap().is_none());
        assert!(s.chat_get(c).unwrap().is_some(), "對話本身保留");
        assert!(s.chat_for_ref("exam:12:q:v1").unwrap().is_some(), "別的考卷不受影響");
    }

    #[test]
    fn chat_for_ref_works() {
        let dir = std::env::temp_dir().join(format!("jpdict-cref-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Store::open(&dir.join("t.db")).unwrap();
        let mut c: Chat = serde_json::from_value(serde_json::json!({
            "title": "N5 語彙第1題",
            "ref_key": "exam:12:q:v1",
            "messages": [{"role":"user","content":"為什麼選這個？"}]
        }))
        .unwrap();
        c.id = s.chat_save(&c).unwrap();
        let got = s.chat_for_ref("exam:12:q:v1").unwrap().unwrap();
        assert_eq!(got.id, c.id);
        assert_eq!(got.ref_key.as_deref(), Some("exam:12:q:v1"));
        assert!(s.chat_for_ref("exam:12:q:other").unwrap().is_none());
    }

    #[test]
    fn exams_and_mistakes_crud_and_clear() {
        let dir = std::env::temp_dir().join(format!("jpdict-exam-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Store::open(&dir.join("t.db")).unwrap();
        let mut ex: Exam = serde_json::from_value(serde_json::json!({
            "level": "N5",
            "mode": "full",
            "title": "N5 完整模擬考",
            "status": "in_progress",
            "config": {"personalize": true},
            "data": {"sections": []},
            "answers": {"v1": 1}
        }))
        .unwrap();
        ex.id = s.exam_save(&ex).unwrap();
        assert_eq!(s.exam_list(20).unwrap().len(), 1);
        ex.status = "completed".into();
        ex.score = Some(serde_json::json!({"total": 120, "passed": true}));
        s.exam_save(&ex).unwrap();
        let loaded = s.exam_get(ex.id).unwrap().unwrap();
        assert_eq!(loaded.status, "completed");
        assert!(loaded.completed_at.is_some());

        // in_progress 排在 completed 前面
        let mut ex2 = ex.clone();
        ex2.id = 0;
        ex2.status = "in_progress".into();
        ex2.title = "N4 進行中".into();
        ex2.completed_at = None;
        ex2.id = s.exam_save(&ex2).unwrap();
        let list = s.exam_list(20).unwrap();
        assert_eq!(list[0].id, ex2.id);

        let m = ExamMistake {
            id: 0,
            qkey: "N5|kanji_reading|食べる".into(),
            exam_id: Some(ex.id),
            exam_seq: loaded.seq,
            qno: 1,
            level: "N5".into(),
            section: "vocab".into(),
            qtype: "kanji_reading".into(),
            question: serde_json::json!({"stem": "【食べる】"}),
            user_choice: Some(0),
            correct_choice: 2,
            mastered: false,
            wrong_count: 1,
            created_at: 0,
            updated_at: 0,
            exam_exists: false,
            exam_title: None,
        };
        let mid = s.exam_mistake_upsert(&m).unwrap();
        s.exam_mistake_set_mastered(mid, true).unwrap();
        assert!(s.exam_mistake_list(Some("N5"), Some("vocab"), false).unwrap().is_empty());
        assert_eq!(s.exam_mistake_list(Some("N5"), Some("vocab"), true).unwrap().len(), 1);
        // 再次答錯會重設 mastered=0 並累加 wrong_count
        s.exam_mistake_upsert(&m).unwrap();
        let ms = s.exam_mistake_list(Some("N5"), None, false).unwrap();
        assert_eq!(ms.len(), 1);
        assert_eq!(ms[0].wrong_count, 2);
        assert!(!ms[0].mastered);
        assert_eq!(ms[0].exam_seq, 1);
        assert_eq!(ms[0].qno, 1);
        assert!(ms[0].exam_exists);
        assert_eq!(ms[0].exam_title.as_deref(), Some("N5 完整模擬考"));

        // 完整備份：全部考卷（含作答、進行中）、已掌握的錯題與流水號計數器都要在
        let mid2 = s.exam_mistake_list(None, None, true).unwrap()[0].id;
        s.exam_mistake_set_mastered(mid2, true).unwrap();
        let mut tmp = ex.clone();
        tmp.id = 0;
        let last = s.exam_save(&tmp).unwrap();
        s.exam_delete(last).unwrap();
        let snap = s.export_snapshot(&ExportSnapshotOptions { exams: true, ..Default::default() }).unwrap();
        assert_eq!(snap.exams.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(snap.exams[0].answers["v1"], 1);
        assert_eq!(snap.exams[0].score.as_ref().unwrap()["total"], 120);
        assert_eq!(snap.exams[1].status, "in_progress");
        assert_eq!((snap.exam_mistakes.len(), snap.exam_mistakes[0].mastered, snap.exam_seq), (1, true, 3));
        let none = s.export_snapshot(&ExportSnapshotOptions::default()).unwrap();
        assert!(none.exams.is_empty() && none.exam_mistakes.is_empty());

        let sz = s.sizes().unwrap();
        assert_eq!(sz.exams.count, 3);
        assert!(sz.exams.bytes > 0);
        let cleared = s.clear(&ClearOptions { exams: true, ..Default::default() }).unwrap();
        assert_eq!((cleared.exams, cleared.mistakes), (2, 1));
        assert!(s.exam_list(20).unwrap().is_empty());
        assert!(s.exam_mistake_list(None, None, true).unwrap().is_empty());
        assert!(s.kv_get("exam_seq").unwrap().is_none());
    }

    #[test]
    fn exam_numbering_rename_and_migration() {
        let dir = std::env::temp_dir().join(format!("jpdict-exnum-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("t.db");
        let s = Store::open(&db_path).unwrap();

        let mk = |title: &str| -> Exam {
            serde_json::from_value(serde_json::json!({
                "level": "N4",
                "mode": "quick",
                "title": title,
                "status": "in_progress",
                "data": {"sections": []}
            }))
            .unwrap()
        };

        let mut e1 = mk("第一次");
        e1.id = s.exam_save(&e1).unwrap();
        let e1 = s.exam_get(e1.id).unwrap().unwrap();
        assert_eq!(e1.seq, 1);

        let mut e2 = mk("第二次");
        e2.id = s.exam_save(&e2).unwrap();
        let e2 = s.exam_get(e2.id).unwrap().unwrap();
        assert_eq!(e2.seq, 2);

        // 刪除 #002 不回收編號，下一份是 #003
        s.exam_delete(e2.id).unwrap();
        let mut e3 = mk("第三次");
        e3.id = s.exam_save(&e3).unwrap();
        let e3 = s.exam_get(e3.id).unwrap().unwrap();
        assert_eq!(e3.seq, 3);

        // exam_rename 只改標題，不動 seq 與 updated_at；後續 exam_save 不可覆寫標題
        let orig_updated = e1.updated_at;
        s.exam_rename(e1.id, "考前衝刺備註").unwrap();
        let renamed = s.exam_get(e1.id).unwrap().unwrap();
        assert_eq!(renamed.title, "考前衝刺備註");
        assert_eq!(renamed.seq, 1);
        assert_eq!(renamed.updated_at, orig_updated);

        let mut stale = renamed.clone();
        stale.title = "舊標題".into();
        stale.seq = 999;
        stale.elapsed_sec = 42;
        s.exam_save(&stale).unwrap();
        let after_save = s.exam_get(e1.id).unwrap().unwrap();
        assert_eq!(after_save.title, "考前衝刺備註", "exam_save 不可覆寫手動改名");
        assert_eq!(after_save.seq, 1, "exam_save 不可覆寫 seq");
        assert_eq!(after_save.elapsed_sec, 42);

        // 錯題第一次答錯來自 #001 Q14，從 #003 Q2 再答錯保留 #001 Q14 並累計次數
        let m1 = ExamMistake {
            id: 0,
            qkey: "N4|context|約束".into(),
            exam_id: Some(e1.id),
            exam_seq: e1.seq,
            qno: 14,
            level: "N4".into(),
            section: "vocab".into(),
            qtype: "context".into(),
            question: serde_json::json!({"id": "v1", "stem": "約束"}),
            user_choice: Some(1),
            correct_choice: 0,
            mastered: false,
            wrong_count: 1,
            created_at: 0,
            updated_at: 0,
            exam_exists: false,
            exam_title: None,
        };
        s.exam_mistake_upsert(&m1).unwrap();
        let mut m2 = m1.clone();
        m2.exam_id = Some(e3.id);
        m2.exam_seq = e3.seq;
        m2.qno = 2;
        m2.user_choice = Some(3);
        s.exam_mistake_upsert(&m2).unwrap();
        let ms = s.exam_mistake_list(None, None, true).unwrap();
        assert_eq!(ms.len(), 1);
        assert_eq!(ms[0].exam_id, Some(e1.id));
        assert_eq!(ms[0].exam_seq, 1);
        assert_eq!(ms[0].qno, 14);
        assert_eq!(ms[0].wrong_count, 2);
        assert_eq!(ms[0].user_choice, Some(3));
        assert!(ms[0].exam_exists);
        assert_eq!(ms[0].exam_title.as_deref(), Some("考前衝刺備註"));

        // 背景出題存檔：不動作答；交卷後不可以再寫，也不可以把狀態改回進行中
        let mut e3b = s.exam_get(e3.id).unwrap().unwrap();
        e3b.answers = serde_json::json!({ "v1": { "choice": 2 } });
        s.exam_save(&e3b).unwrap();
        assert!(s.exam_save_sections(e3.id, &serde_json::json!({ "sections": [1] })).unwrap());
        let got = s.exam_get(e3.id).unwrap().unwrap();
        assert_eq!((got.answers["v1"]["choice"].as_i64(), got.data["sections"][0].as_i64()), (Some(2), Some(1)));
        e3b.status = "completed".into();
        s.exam_save(&e3b).unwrap();
        assert!(!s.exam_save_sections(e3.id, &serde_json::json!({ "sections": [9] })).unwrap());
        assert_eq!(s.exam_get(e3.id).unwrap().unwrap().status, "completed");

        // 刪除最後一份後，新考卷不可以重用它的 id（錯題出處、問ZAKO先生的對話都靠 id 對應）
        let mut gone = mk("會被刪掉");
        gone.id = s.exam_save(&gone).unwrap();
        s.exam_delete(gone.id).unwrap();
        // 刪掉之後才寫完的總評不可以讓考卷復活
        let before = s.exam_list(20).unwrap().len();
        assert_eq!(s.exam_save(&gone).unwrap(), 0);
        assert_eq!(s.exam_list(20).unwrap().len(), before);
        assert!(s.exam_save(&mk("新的")).unwrap() > gone.id);

        // 刪除 #001 後錯題仍保留 #001 - Q14，但 exam_exists=false
        s.exam_delete(e1.id).unwrap();
        let ms_after = s.exam_mistake_list(None, None, true).unwrap();
        assert_eq!(ms_after[0].exam_seq, 1);
        assert_eq!(ms_after[0].qno, 14);
        assert!(!ms_after[0].exam_exists);
        assert!(ms_after[0].exam_title.is_none());

        // 清空模擬考資料後，編號重置回 #001
        s.clear(&ClearOptions { exams: true, ..Default::default() }).unwrap();
        let mut e_reset = mk("重置後");
        e_reset.id = s.exam_save(&e_reset).unwrap();
        assert_eq!(s.exam_get(e_reset.id).unwrap().unwrap().seq, 1);
        drop(s);

        // 舊版資料庫遷移測試（不含 seq / exam_seq / qno）
        let legacy_path = dir.join("legacy.db");
        {
            let conn = Connection::open(&legacy_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE exams (
                   id INTEGER PRIMARY KEY,
                   level TEXT NOT NULL,
                   mode TEXT NOT NULL,
                   practice INTEGER NOT NULL DEFAULT 0,
                   instant_check INTEGER NOT NULL DEFAULT 0,
                   status TEXT NOT NULL DEFAULT 'completed',
                   title TEXT NOT NULL,
                   config TEXT NOT NULL DEFAULT '{}',
                   data TEXT NOT NULL DEFAULT '{}',
                   answers TEXT NOT NULL DEFAULT '{}',
                   elapsed_sec INTEGER NOT NULL DEFAULT 0,
                   score TEXT,
                   review TEXT,
                   created_at INTEGER NOT NULL,
                   updated_at INTEGER NOT NULL,
                   completed_at INTEGER
                 );
                 CREATE TABLE exam_mistakes (
                   id INTEGER PRIMARY KEY,
                   qkey TEXT NOT NULL UNIQUE,
                   exam_id INTEGER,
                   level TEXT NOT NULL,
                   section TEXT NOT NULL,
                   qtype TEXT NOT NULL,
                   question TEXT NOT NULL,
                   user_choice INTEGER,
                   correct_choice INTEGER NOT NULL,
                   mastered INTEGER NOT NULL DEFAULT 0,
                   wrong_count INTEGER NOT NULL DEFAULT 1,
                   created_at INTEGER NOT NULL,
                   updated_at INTEGER NOT NULL
                 );",
            )
            .unwrap();
            let data1 = serde_json::json!({
                "sections": [
                    {"id": "vocab", "questions": [{"id": "v1", "qkey": "k1", "stem": "S1"}, {"id": "v2", "qkey": "k2", "stem": "S2"}]},
                    {"id": "grammar", "questions": [{"id": "g1", "qkey": "k3", "stem": "S3"}]}
                ]
            })
            .to_string();
            conn.execute(
                "INSERT INTO exams (id, level, mode, title, data, created_at, updated_at) VALUES (10, 'N5', 'quick', '舊卷A', ?1, 100, 100)",
                params![data1],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO exams (id, level, mode, title, data, created_at, updated_at) VALUES (11, 'N4', 'quick', '舊卷B', '{}', 200, 200)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO exam_mistakes (qkey, exam_id, level, section, qtype, question, correct_choice, created_at, updated_at)
                 VALUES ('k3', 10, 'N5', 'grammar', 'grammar_form', '{\"id\":\"g1\",\"stem\":\"S3\"}', 0, 101, 101)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO exam_mistakes (qkey, exam_id, level, section, qtype, question, correct_choice, created_at, updated_at)
                 VALUES ('missing_k', 10, 'N5', 'vocab', 'context', '{\"id\":\"v2\",\"stem\":\"S2\"}', 1, 102, 102)",
                [],
            )
            .unwrap();
        }
        let s_leg = Store::open(&legacy_path).unwrap();
        assert_eq!(s_leg.exam_get(10).unwrap().unwrap().seq, 1);
        assert_eq!(s_leg.exam_get(11).unwrap().unwrap().seq, 2);
        let lms = s_leg.exam_mistake_list(None, None, true).unwrap();
        let m_k3 = lms.iter().find(|x| x.qkey == "k3").unwrap();
        assert_eq!((m_k3.exam_seq, m_k3.qno, m_k3.exam_exists), (1, 3, true));
        let m_fb = lms.iter().find(|x| x.qkey == "missing_k").unwrap();
        assert_eq!((m_fb.exam_seq, m_fb.qno), (1, 2));
        // 遷移後新開的考卷接續 #003
        let mut e_new = mk("遷移後新卷");
        e_new.id = s_leg.exam_save(&e_new).unwrap();
        assert_eq!(s_leg.exam_get(e_new.id).unwrap().unwrap().seq, 3);
    }

    #[test]
    fn export_snapshot_and_settings_size() {
        let dir = std::env::temp_dir().join(format!("zako-export-store-{}-{}", std::process::id(), now()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("t.db");
        let _ = std::fs::remove_file(&db);
        let mut s = Store::open(&db).unwrap();

        let fav = s
            .save_core("入れる|いれる", "word", "入れる", "放入", &serde_json::json!({"kind":"word","headword":"入れる","reading":"いれる","pos":"一段動詞","meaning":"放入"}), &["いれる".into(), "放進去".into()])
            .unwrap();
        s.save_detail(fav.id, "{\"type\":\"explanation\",\"text\":\"說明\"}").unwrap();
        s.toggle_favorite(fav.id, None).unwrap();
        // 移除出紀錄但保留在生字本：in_history = false 仍需匯出
        assert!(!s.remove_from_history(fav.id).unwrap());

        let hist = s
            .save_core("本|ほん", "word", "本", "書", &serde_json::json!({"kind":"word","headword":"本","reading":"ほん","pos":"名詞","meaning":"書"}), &["ほん".into()])
            .unwrap();
        s.save_detail(hist.id, "{\"type\":\"explanation\",\"text\":\"歷史說明\"}").unwrap();

        let lyr = s
            .save_core("歌|99", "lyrics", "星の歌", "歌手", &serde_json::json!({"kind":"lyrics","title":"星の歌","artist":"歌手","lines":["星を見る"]}), &["歌|星之歌".into()])
            .unwrap();
        s.save_detail(lyr.id, "{\"type\":\"line\",\"i\":0,\"zh\":\"看著星星\"}").unwrap();

        let g = Grammar {
            id: 0,
            pattern: "〜てもいい".into(),
            explain: "可以".into(),
            terms: serde_json::json!([{"ja":"良い","reading":"よい"}]),
            example_ja: "見てもいい".into(),
            example_reading: "みてもいい".into(),
            example_zh: "可以看".into(),
            example_tokens: serde_json::json!([]),
            jlpt: "N5".into(),
            entry_id: Some(hist.id),
            created_at: 0,
        };
        s.grammar_toggle(&g, None).unwrap();

        let chat = Chat {
            id: 0,
            title: "關於入れる".into(),
            context: Some("ctx".into()),
            entry_id: Some(fav.id),
            ref_key: None,
            messages: serde_json::json!([{"role":"user","content":"差別？"}]),
            pinned: false,
            created_at: 0,
            updated_at: 0,
        };
        let cid = s.chat_save(&chat).unwrap();
        s.chat_pin(cid, true).unwrap();

        let settings_json = r#"{"theme":"dark","autoUpdate":true}"#;
        s.kv_set("settings", settings_json).unwrap();
        let z = s.sizes().unwrap();
        assert_eq!(z.settings.count, 1);
        assert_eq!(z.settings.bytes, settings_json.len() as u64);

        let snap = s
            .export_snapshot(&ExportSnapshotOptions {
                favorites: true,
                history: true,
                grammar: true,
                lyrics: true,
                chats: true,
                exams: true,
                settings: true,
                include_details: false,
            })
            .unwrap();
        assert_eq!(snap.favorites.len(), 1);
        assert!(!snap.favorites[0].in_history);
        assert_eq!(snap.favorites[0].aliases, vec!["いれる", "放進去"]);
        assert!(snap.favorites[0].detail.is_none());

        assert_eq!(snap.history.len(), 1);
        assert!(snap.history[0].detail.is_none());

        assert_eq!(snap.lyrics.len(), 1);
        assert!(!snap.lyrics[0].favorite);
        assert!(snap.lyrics[0].detail.as_deref().unwrap().contains("看著星星"), "lyrics detail must always be kept");

        assert_eq!(snap.grammar.len(), 1);
        assert_eq!(snap.grammar[0].key, "〜てもいい");
        assert_eq!(snap.grammar[0].jlpt, "N5");

        assert_eq!(snap.chats.len(), 1);
        assert!(snap.chats[0].pinned);

        assert_eq!(snap.settings.unwrap()["theme"], "dark");

        let with_det = s
            .export_snapshot(&ExportSnapshotOptions {
                favorites: true,
                include_details: true,
                ..Default::default()
            })
            .unwrap();
        assert!(with_det.favorites[0].detail.is_some());
        assert!(with_det.history.is_empty());
        assert!(with_det.lyrics.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
