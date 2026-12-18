use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

static UUID_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn new_uuid() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = UUID_SEQ.fetch_add(1, Ordering::Relaxed) as u128;
    let pid = std::process::id() as u128;
    let mixed = nanos ^ (seq << 32) ^ (pid << 48);
    format!("{:016x}{:08x}", mixed as u64, (nanos >> 64) as u32 ^ seq as u32)
}

pub struct DbState {
    pub conn: Mutex<Connection>,
    pub db_path: PathBuf,
    pub uploads_dir: PathBuf,
    pub vault_dir: PathBuf,
    pub dirty_vault: Mutex<HashSet<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowBoundsState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

pub struct WindowTrackState {
    pub bounds: Mutex<WindowBoundsState>,
    pub closing: Mutex<bool>,
}

fn find_legacy_workspace_root() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    let candidates = [
        cwd.clone(),
        cwd.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| cwd.clone()),
    ];
    for c in candidates {
        if c.join("learning_notebook.db").exists() {
            return Some(c);
        }
    }
    None
}

fn copy_dir_recursive_missing(src: &Path, dst: &Path) {
    if !src.exists() {
        return;
    }
    let _ = std::fs::create_dir_all(dst);
    if let Ok(entries) = std::fs::read_dir(src) {
        for entry in entries.flatten() {
            let s_path = entry.path();
            let d_path = dst.join(entry.file_name());
            if s_path.is_dir() {
                copy_dir_recursive_missing(&s_path, &d_path);
            } else if !d_path.exists() {
                let _ = std::fs::copy(&s_path, &d_path);
            }
        }
    }
}

pub fn resolve_appdata_paths(appdata_dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let _ = std::fs::create_dir_all(appdata_dir);
    let db_path = appdata_dir.join("learning_notebook.db");
    let uploads_dir = appdata_dir.join("uploads");
    let vault_dir = appdata_dir.join("vault");
    let _ = std::fs::create_dir_all(&uploads_dir);
    let _ = std::fs::create_dir_all(&vault_dir);

    // One-time migration from legacy project-folder DB/uploads into AppData\Local on C: drive
    if !db_path.exists() {
        if let Some(legacy_root) = find_legacy_workspace_root() {
            let legacy_db = legacy_root.join("learning_notebook.db");
            if legacy_db.exists() {
                if let Ok(legacy_conn) = Connection::open(&legacy_db) {
                    let _ = legacy_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                }
                let _ = std::fs::copy(&legacy_db, &db_path);
            }
            copy_dir_recursive_missing(&legacy_root.join("assets").join("uploads"), &uploads_dir);
        }
    } else if let Some(legacy_root) = find_legacy_workspace_root() {
        copy_dir_recursive_missing(&legacy_root.join("assets").join("uploads"), &uploads_dir);
    }

    (db_path, uploads_dir, vault_dir)
}

pub fn load_window_bounds(conn: &Connection) -> Option<WindowBoundsState> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM app_state WHERE key = 'window_state'", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    raw.and_then(|s| serde_json::from_str::<WindowBoundsState>(&s).ok())
}

pub fn save_window_bounds(conn: &Connection, bounds: &WindowBoundsState) {
    if let Ok(json) = serde_json::to_string(bounds) {
        let _ = conn.execute(
            "INSERT INTO app_state (key, value) VALUES ('window_state', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        );
    }
}

pub fn checkpoint_wal(conn: &Connection) {
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
}

pub fn init_connection(db_path: &PathBuf) -> rusqlite::Result<Connection> {
    let conn = Connection::open(db_path)?;
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -64000;
        PRAGMA mmap_size = 268435456;
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        ",
    )?;

    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS topics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name VARCHAR(255) NOT NULL,
            is_deleted BOOLEAN NOT NULL DEFAULT 0,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS topic_hierarchy (
            parent_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
            child_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
            PRIMARY KEY (parent_id, child_id)
        );

        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name VARCHAR(50) NOT NULL UNIQUE
        );

        CREATE TABLE IF NOT EXISTS topic_tags (
            topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (topic_id, tag_id)
        );

        CREATE TABLE IF NOT EXISTS notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE,
            title VARCHAR(255),
            content TEXT NOT NULL DEFAULT '',
            section_type VARCHAR(50) DEFAULT 'NOTES',
            is_daily BOOLEAN DEFAULT 0,
            daily_date VARCHAR(50),
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS note_references (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
            referenced_topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE
        );

        DROP TABLE IF EXISTS note_versions;
        DROP INDEX IF EXISTS ix_note_versions_note_saved;

        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
            content VARCHAR(500) NOT NULL,
            is_completed BOOLEAN DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS planner_tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title VARCHAR(255) NOT NULL,
            description TEXT DEFAULT '',
            status VARCHAR(50) DEFAULT 'todo',
            due_date DATE,
            tracked_seconds INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS journal_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_date VARCHAR(50) NOT NULL UNIQUE,
            content TEXT DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS app_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_chats (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            scope_module_id INTEGER,
            scope_label TEXT,
            acp_session_id TEXT,
            messages_json TEXT NOT NULL,
            proposals_json TEXT NOT NULL DEFAULT '[]',
            message_count INTEGER NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS ix_ai_chats_updated ON ai_chats (updated_at DESC);

        CREATE INDEX IF NOT EXISTS ix_topic_hierarchy_child_id ON topic_hierarchy (child_id);
        CREATE INDEX IF NOT EXISTS ix_topic_tags_tag_id ON topic_tags (tag_id);
        CREATE INDEX IF NOT EXISTS ix_topics_deleted_order ON topics (is_deleted, order_index);
        CREATE INDEX IF NOT EXISTS ix_notes_topic_section ON notes (topic_id, section_type);
        CREATE INDEX IF NOT EXISTS ix_notes_daily_date ON notes (is_daily, daily_date);
        CREATE INDEX IF NOT EXISTS ix_note_references_note_id ON note_references (note_id);
        CREATE INDEX IF NOT EXISTS ix_note_references_topic_id ON note_references (referenced_topic_id);
        CREATE INDEX IF NOT EXISTS ix_tasks_topic_id ON tasks (topic_id);
        CREATE INDEX IF NOT EXISTS ix_planner_tasks_status_due ON planner_tasks (status, due_date);
        ",
    )?;

    // Ensure every topic has a persistent UUID for self-contained .folium vault storage
    let has_uuid: bool = conn
        .prepare("PRAGMA table_info(topics)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|col| col == "uuid");
    if !has_uuid {
        conn.execute("ALTER TABLE topics ADD COLUMN uuid TEXT", [])?;
    }
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS ix_topics_uuid ON topics (uuid);")?;

    let missing_ids: Vec<i64> = conn
        .prepare("SELECT id FROM topics WHERE uuid IS NULL OR TRIM(uuid) = ''")?
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();
    for tid in missing_ids {
        conn.execute(
            "UPDATE topics SET uuid = ?1 WHERE id = ?2",
            params![new_uuid(), tid],
        )?;
    }

    // Track explicit Module vs Note distinction on topics
    let has_is_module: bool = conn
        .prepare("PRAGMA table_info(topics)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|col| col == "is_module");
    if !has_is_module {
        conn.execute(
            "ALTER TABLE topics ADD COLUMN is_module BOOLEAN NOT NULL DEFAULT 0",
            [],
        )?;
        let _ = conn.execute(
            "UPDATE topics SET is_module = 1
             WHERE id IN (SELECT DISTINCT parent_id FROM topic_hierarchy)",
            [],
        );
        if let Ok(Some(raw_ids)) = conn
            .query_row(
                "SELECT value FROM app_state WHERE key = 'notes_module_ids'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
        {
            if let Ok(ids) = serde_json::from_str::<Vec<i64>>(&raw_ids) {
                for mid in ids {
                    let _ = conn.execute("UPDATE topics SET is_module = 1 WHERE id = ?1", [mid]);
                }
            }
        }
    }

    // Migrate legacy single-column UNIQUE(name) on topics to UNIQUE(name, is_module)
    // so a Note and a Module can share the same name while Notes stay unique among Notes
    // and Modules stay unique among Modules.
    let mut needs_name_unique_migration = false;
    {
        let mut idx_stmt = conn.prepare("PRAGMA index_list(topics)")?;
        let idx_names: Vec<(String, i64)> = idx_stmt
            .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?
            .filter_map(|r| r.ok())
            .collect();
        for (idx_name, is_unique) in idx_names {
            if is_unique == 0 {
                continue;
            }
            let safe_idx = idx_name.replace('"', "\"\"");
            let mut info_stmt = conn.prepare(&format!("PRAGMA index_info(\"{}\")", safe_idx))?;
            let cols: Vec<String> = info_stmt
                .query_map([], |r| r.get::<_, String>(2))?
                .filter_map(|r| r.ok())
                .collect();
            if cols.len() == 1 && cols[0] == "name" {
                needs_name_unique_migration = true;
                break;
            }
        }
    }
    if needs_name_unique_migration {
        conn.execute_batch(
            "
            PRAGMA foreign_keys = OFF;
            BEGIN TRANSACTION;
            CREATE TABLE topics_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL,
                is_deleted BOOLEAN NOT NULL DEFAULT 0,
                order_index INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                uuid TEXT,
                is_module BOOLEAN NOT NULL DEFAULT 0
            );
            INSERT INTO topics_new (id, name, is_deleted, order_index, created_at, updated_at, uuid, is_module)
            SELECT id, name, is_deleted, order_index, created_at, updated_at, uuid, COALESCE(is_module, 0)
            FROM topics;
            DROP TABLE topics;
            ALTER TABLE topics_new RENAME TO topics;
            CREATE INDEX IF NOT EXISTS ix_topics_deleted_order ON topics (is_deleted, order_index);
            CREATE UNIQUE INDEX IF NOT EXISTS ix_topics_uuid ON topics (uuid);
            COMMIT;
            PRAGMA foreign_keys = ON;
            ",
        )?;
    }
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_topics_name_kind ON topics (name, is_module);",
    )?;

    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_unique_name_to_per_kind_and_enforces_rules() {
        let dir = std::env::temp_dir().join(format!("folium_db_test_{}", new_uuid()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("test.db");

        // Seed a legacy DB with global UNIQUE(name) plus child notes & hierarchy
        {
            let legacy = Connection::open(&db_path).unwrap();
            legacy
                .execute_batch(
                    "
                    CREATE TABLE topics (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name VARCHAR(255) NOT NULL UNIQUE,
                        is_deleted BOOLEAN NOT NULL DEFAULT 0,
                        order_index INTEGER NOT NULL DEFAULT 0,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        uuid TEXT,
                        is_module BOOLEAN NOT NULL DEFAULT 0
                    );
                    CREATE TABLE topic_hierarchy (
                        parent_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
                        child_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
                        PRIMARY KEY (parent_id, child_id)
                    );
                    CREATE TABLE notes (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE,
                        title VARCHAR(255),
                        content TEXT NOT NULL DEFAULT '',
                        section_type VARCHAR(50) DEFAULT 'NOTES',
                        is_daily BOOLEAN DEFAULT 0,
                        daily_date VARCHAR(50),
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                    );
                    INSERT INTO topics (id, name, uuid, is_module) VALUES (1, 'History', 'u1', 1);
                    INSERT INTO topics (id, name, uuid, is_module) VALUES (2, 'Ancient', 'u2', 0);
                    INSERT INTO topic_hierarchy (parent_id, child_id) VALUES (1, 2);
                    INSERT INTO notes (topic_id, content, section_type) VALUES (2, '<p>kept</p>', 'NOTES');
                    ",
                )
                .unwrap();
        }

        let conn = init_connection(&db_path).unwrap();

        // Existing hierarchy and notes preserved
        let note_html: String = conn
            .query_row("SELECT content FROM notes WHERE topic_id = 2", [], |r| r.get(0))
            .unwrap();
        assert_eq!(note_html, "<p>kept</p>");

        // Note named 'History' allowed alongside Module named 'History'
        conn.execute(
            "INSERT INTO topics (name, uuid, is_module) VALUES ('History', 'u3', 0)",
            [],
        )
        .unwrap();

        // Duplicate Note named 'History' rejected
        assert!(conn
            .execute(
                "INSERT INTO topics (name, uuid, is_module) VALUES ('History', 'u4', 0)",
                [],
            )
            .is_err());

        // Duplicate Module named 'History' rejected
        assert!(conn
            .execute(
                "INSERT INTO topics (name, uuid, is_module) VALUES ('History', 'u5', 1)",
                [],
            )
            .is_err());

        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
