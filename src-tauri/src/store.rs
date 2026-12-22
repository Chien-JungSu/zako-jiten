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
    pub settings: Option<serde_json::Value>,
}

#[derive(Debug, Serialize, Default)]
pub struct Cleared {
    pub details: usize,
    pub entries: usize,
    pub grammar: usize,
    pub lyrics: usize,
    pub chats: usize,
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

const ENTRY_COLS: &str =
    "id, key, kind, title, summary, core, detail, favorite, created_at, last_viewed";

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
             PRAGMA foreign_keys=ON;",
        )?;
        // 舊版資料庫補欄位（已存在時會失敗，忽略）
        let _ = conn.execute("ALTER TABLE grammar ADD COLUMN jlpt TEXT NOT NULL DEFAULT ''", []);
        // 0＝已從「紀錄」移除，但因為收藏在生字本或文法而保留資料
        let _ = conn.execute("ALTER TABLE entries ADD COLUMN in_history INTEGER NOT NULL DEFAULT 1", []);
        let _ = conn.execute("ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0", []);
        Ok(Self { conn })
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
        tx.execute(
            "INSERT INTO entries (key, kind, title, summary, core, created_at, last_viewed)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
             ON CONFLICT(key) DO UPDATE SET last_viewed = excluded.last_viewed, in_history = 1",
            params![key, kind, title, summary, core.to_string(), t],
        )?;
        let id: i64 =
            tx.query_row("SELECT id FROM entries WHERE key = ?1", params![key], |r| r.get(0))?;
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

    pub fn toggle_favorite(&self, id: i64) -> rusqlite::Result<bool> {
        self.conn.execute(
            "UPDATE entries SET favorite = 1 - favorite WHERE id = ?1",
            params![id],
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
        let keep: bool = self.conn.query_row(
            "SELECT favorite = 1
                 OR EXISTS (SELECT 1 FROM grammar WHERE entry_id = e.id)
                 OR (e.kind = 'grammar' AND EXISTS (SELECT 1 FROM grammar g
                       WHERE replace(replace(g.key, '～', '〜'), '~', '〜') = replace(replace(lower(replace(e.title, ' ', '')), '～', '〜'), '~', '〜')))
             FROM entries e WHERE e.id = ?1",
            params![id],
            |r| r.get(0),
        ).optional()?.unwrap_or(false);
        if keep {
            self.conn.execute("UPDATE entries SET in_history = 0 WHERE id = ?1", params![id])?;
            Ok(false)
        } else {
            self.delete(id)?;
            Ok(true)
        }
    }

    /// 列表：紀錄（全部查過的）、生字本（收藏的、歌詞以外）、歌詞（收藏的歌詞）。
    pub fn list(&self, favorites_only: bool, lyrics: bool, limit: i64) -> rusqlite::Result<Vec<Entry>> {
        let cond = if lyrics {
            "WHERE kind = 'lyrics' AND favorite = 1"
        } else if favorites_only {
            "WHERE favorite = 1 AND kind != 'lyrics'"
        } else {
            "WHERE in_history = 1"
        };
        let sql = format!("SELECT {ENTRY_COLS} FROM entries {cond} ORDER BY last_viewed DESC LIMIT ?1");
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
            audio: DataSize::default(),
            settings: q("SELECT SUM(LENGTH(CAST(value AS BLOB))), COUNT(*) FROM kv WHERE key = 'settings'")?,
            free: None,
        })
    }

    /// 依選項清除資料，回傳各項清掉的筆數。
    pub fn clear(&self, o: &ClearOptions) -> rusqlite::Result<Cleared> {
        let mut c = Cleared::default();
        if o.details {
            c.details = self.conn.execute("UPDATE entries SET detail = NULL WHERE detail IS NOT NULL AND kind != 'lyrics'", [])?;
        }
        if o.lyrics {
            self.conn.execute(
                "DELETE FROM aliases WHERE entry_id IN (SELECT id FROM entries WHERE kind = 'lyrics')",
                [],
            )?;
            c.lyrics = self.conn.execute("DELETE FROM entries WHERE kind = 'lyrics'", [])?;
        }
        let cond = match (o.history, o.favorites) {
            (true, true) => Some(" WHERE kind != 'lyrics'"),
            (true, false) => Some(" WHERE favorite = 0 AND kind != 'lyrics'"),
            (false, true) => Some(" WHERE favorite = 1 AND kind != 'lyrics'"),
            _ => None,
        };
        if let Some(cond) = cond {
            self.conn.execute(
                &format!("DELETE FROM aliases WHERE entry_id IN (SELECT id FROM entries{cond})"),
                [],
            )?;
            c.entries = self.conn.execute(&format!("DELETE FROM entries{cond}"), [])?;
        }
        if o.reco || cond.is_some() {
            self.conn.execute("DELETE FROM kv WHERE key = 'reco'", [])?;
        }
        if o.grammar {
            c.grammar = self.conn.execute("DELETE FROM grammar", [])?;
        }
        if o.chats {
            c.chats = self.conn.execute("DELETE FROM chats", [])?;
        }
        Ok(c)
    }

    // ---------- 對話 ----------

    /// 新增（id = 0）或更新一段對話，回傳 id。
    pub fn chat_save(&self, chat: &Chat) -> rusqlite::Result<i64> {
        let t = now();
        if chat.id > 0 {
            let n = self.conn.execute(
                // 標題只在新增時設定，之後只能用 chat_rename 改（使用者手動改名不會被存檔蓋掉）
                "UPDATE chats SET context = ?2, entry_id = ?3, messages = ?4, updated_at = ?5 WHERE id = ?1",
                params![chat.id, chat.context, chat.entry_id, chat.messages.to_string(), t],
            )?;
            if n > 0 {
                return Ok(chat.id);
            }
        }
        self.conn.execute(
            "INSERT INTO chats (title, context, entry_id, messages, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![chat.title, chat.context, chat.entry_id, chat.messages.to_string(), t],
        )?;
        Ok(self.conn.last_insert_rowid())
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
        })
    }

    /// 對話清單（新到舊）。清單不帶訊息內容。
    pub fn chat_list(&self) -> rusqlite::Result<Vec<Chat>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, context, entry_id, '[]', created_at, updated_at, pinned FROM chats ORDER BY pinned DESC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], Self::chat_row)?;
        rows.collect()
    }

    pub fn chat_get(&self, id: i64) -> rusqlite::Result<Option<Chat>> {
        self.conn
            .query_row(
                "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned FROM chats WHERE id = ?1",
                params![id],
                Self::chat_row,
            )
            .optional()
    }

    /// 某個詞條最近一次的浮動對話。
    pub fn chat_for_entry(&self, entry_id: i64) -> rusqlite::Result<Option<Chat>> {
        self.conn
            .query_row(
                "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned FROM chats
                 WHERE entry_id = ?1 ORDER BY updated_at DESC LIMIT 1",
                params![entry_id],
                Self::chat_row,
            )
            .optional()
    }

    /// 所有對話（含訊息），給對話紀錄搜尋用。
    pub fn chat_all(&self) -> rusqlite::Result<Vec<Chat>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, context, entry_id, messages, created_at, updated_at, pinned FROM chats ORDER BY pinned DESC, updated_at DESC",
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

    /// 收藏或取消收藏一個文法句型；回傳收藏後的狀態。
    pub fn grammar_toggle(&self, g: &Grammar) -> rusqlite::Result<bool> {
        let key = normalize(&g.pattern);
        let removed = self.conn.execute("DELETE FROM grammar WHERE key = ?1", params![key])?;
        if removed > 0 {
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

    /// 這些句型各自是否已收藏。
    pub fn grammar_saved(&self, patterns: &[String]) -> rusqlite::Result<Vec<bool>> {
        let mut stmt = self.conn.prepare("SELECT 1 FROM grammar WHERE key = ?1")?;
        patterns
            .iter()
            .map(|p| stmt.exists(params![normalize(p)]))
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
        s.toggle_favorite(fav.id).unwrap();
        let g = |p: &str, id: Option<i64>| Grammar {
            id: 0, pattern: p.into(), explain: String::new(), terms: serde_json::json!([]), example_ja: String::new(),
            example_reading: String::new(), example_zh: String::new(), example_tokens: serde_json::json!([]),
            jlpt: String::new(), entry_id: id, created_at: 0,
        };
        s.grammar_toggle(&g("〜を勉強する", Some(sent.id))).unwrap();
        s.grammar_toggle(&g("～てもいい", None)).unwrap();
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

    #[test]
    fn sizes_track_each_item_and_clear() {
        let dir = std::env::temp_dir().join(format!("zako-size-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(dir.join("t.db"));
        let mut s = Store::open(&dir.join("t.db")).unwrap();
        let v = serde_json::json!({"meaning":"放入"});
        let a = s.save_core("入れる|いれる", "word", "入れる", "放入", &v, &["いれる".into()]).unwrap();
        s.save_core("本|ほん", "word", "本", "書", &v, &[]).unwrap();
        s.toggle_favorite(a.id).unwrap();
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
        s.toggle_favorite(w.id).unwrap();
        s.toggle_favorite(l.id).unwrap();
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
        assert!(s.toggle_favorite(a.id).unwrap());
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
        assert!(s.grammar_toggle(&g).unwrap());
        assert_eq!(s.grammar_saved(&[" 〜てください".into(), "〜たい".into()]).unwrap(), vec![true, false]);
        let list = s.grammar_list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].example_ja, "見てください");
        // 同一個句型再按一次就是取消收藏
        assert!(!s.grammar_toggle(&g).unwrap());
        assert!(s.grammar_list().unwrap().is_empty());
        s.grammar_toggle(&g).unwrap();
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
        s.toggle_favorite(fav.id).unwrap();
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
        s.grammar_toggle(&g).unwrap();

        let chat = Chat {
            id: 0,
            title: "關於入れる".into(),
            context: Some("ctx".into()),
            entry_id: Some(fav.id),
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
