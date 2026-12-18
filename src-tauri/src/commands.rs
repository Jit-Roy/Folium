use crate::db::{new_uuid, DbState};
use crate::vault;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl};
use tauri_plugin_shell::ShellExt;

#[derive(Serialize)]
pub struct TopicNodeDto {
    pub id: i64,
    pub name: String,
    pub order_index: i64,
    pub parent_id: Option<i64>,
    pub tag_ids: Vec<i64>,
    pub is_module: bool,
}

#[derive(Serialize)]
pub struct TagDto {
    pub id: i64,
    pub name: String,
    pub count: i64,
}

#[derive(Serialize)]
pub struct TopicsTreeResponse {
    pub topics: Vec<TopicNodeDto>,
    pub tags: Vec<TagDto>,
}

#[derive(Serialize)]
pub struct NoteDto {
    pub id: Option<i64>,
    pub topic_id: i64,
    pub section_type: String,
    pub content: String,
    pub tags: Vec<String>,
}

#[derive(Serialize)]
pub struct SearchResultDto {
    pub topic_id: i64,
    pub topic_name: String,
    pub section_type: String,
    pub plain_text: String,
}

#[derive(Serialize)]
pub struct TopicTaskDto {
    pub id: i64,
    pub topic_id: i64,
    pub content: String,
    pub is_completed: bool,
}

#[derive(Serialize)]
pub struct PlannerTaskDto {
    pub id: i64,
    pub title: String,
    pub description: String,
    pub status: String,
    pub due_date: Option<String>,
    pub tracked_seconds: i64,
}

#[derive(Serialize)]
pub struct JournalEntryDto {
    pub id: i64,
    pub entry_date: String,
    pub content: String,
}

#[derive(Deserialize)]
pub struct CopyAssetPair {
    pub src_path: String,
    pub dest_rel_name: String,
}

#[derive(Serialize)]
pub struct ImportedTopicDto {
    pub id: i64,
    pub name: String,
    pub imported_module_ids: Vec<i64>,
}

pub fn flush_dirty_vault_state(state: &DbState) {
    let ids: Vec<i64> = if let Ok(mut guard) = state.dirty_vault.lock() {
        let out: Vec<i64> = guard.iter().copied().collect();
        guard.clear();
        out
    } else {
        vec![]
    };
    if ids.is_empty() {
        return;
    }
    if let Ok(conn) = state.conn.lock() {
        for tid in ids {
            let _ = vault::pack_topic_vault(&conn, &state.vault_dir, &state.uploads_dir, tid);
        }
    }
}

fn strip_html_fast(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut prev_space = true;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                if !prev_space {
                    out.push(' ');
                    prev_space = true;
                }
            }
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => {
                if ch.is_whitespace() {
                    if !prev_space {
                        out.push(' ');
                        prev_space = true;
                    }
                } else {
                    out.push(ch);
                    prev_space = false;
                }
            }
            _ => {}
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

#[tauri::command]
pub async fn list_topics_tree(state: State<'_, DbState>) -> Result<TopicsTreeResponse, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;

    let mut topic_stmt = conn
        .prepare(
            "SELECT id, name, order_index, COALESCE(is_module, 0)
             FROM topics
             WHERE is_deleted = 0
             ORDER BY order_index ASC, id ASC",
        )
        .map_err(|e| e.to_string())?;
    let raw_topics: Vec<(i64, String, i64, i64)> = topic_stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut hier_stmt = conn
        .prepare("SELECT parent_id, child_id FROM topic_hierarchy")
        .map_err(|e| e.to_string())?;
    let mut parent_map: HashMap<i64, i64> = HashMap::new();
    let mut parent_ids: HashSet<i64> = HashSet::new();
    let hier_rows = hier_stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for r in hier_rows {
        let (p, c) = r.map_err(|e| e.to_string())?;
        parent_map.entry(c).or_insert(p);
        parent_ids.insert(p);
    }

    let mut tt_stmt = conn
        .prepare("SELECT topic_id, tag_id FROM topic_tags")
        .map_err(|e| e.to_string())?;
    let mut topic_tag_map: HashMap<i64, Vec<i64>> = HashMap::new();
    let tt_rows = tt_stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for r in tt_rows {
        let (tid, tag_id) = r.map_err(|e| e.to_string())?;
        topic_tag_map.entry(tid).or_default().push(tag_id);
    }

    let topics = raw_topics
        .into_iter()
        .map(|(id, name, order_index, is_mod)| TopicNodeDto {
            id,
            name,
            order_index,
            parent_id: parent_map.get(&id).copied(),
            tag_ids: topic_tag_map.remove(&id).unwrap_or_default(),
            is_module: is_mod != 0 || parent_ids.contains(&id),
        })
        .collect();

    let mut tag_stmt = conn
        .prepare(
            "SELECT tags.id, tags.name, COUNT(topics.id)
             FROM tags
             JOIN topic_tags ON tags.id = topic_tags.tag_id
             JOIN topics ON topics.id = topic_tags.topic_id
             WHERE topics.is_deleted = 0
             GROUP BY tags.id, tags.name
             ORDER BY tags.name ASC",
        )
        .map_err(|e| e.to_string())?;
    let tags = tag_stmt
        .query_map([], |row| {
            Ok(TagDto {
                id: row.get(0)?,
                name: row.get(1)?,
                count: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(TopicsTreeResponse { topics, tags })
}

#[tauri::command]
pub fn create_topic(
    state: State<'_, DbState>,
    name: String,
    parent_id: Option<i64>,
    is_module: Option<bool>,
) -> Result<i64, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Topic name cannot be empty".into());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;

    let order_index: i64 = match parent_id {
        Some(pid) => conn
            .query_row(
                "SELECT COUNT(*) FROM topics t
                 JOIN topic_hierarchy h ON t.id = h.child_id
                 WHERE h.parent_id = ?1 AND t.is_deleted = 0",
                [pid],
                |r| r.get(0),
            )
            .unwrap_or(0),
        None => conn
            .query_row(
                "SELECT COUNT(*) FROM topics t
                 WHERE t.is_deleted = 0 AND NOT EXISTS (SELECT 1 FROM topic_hierarchy h WHERE h.child_id = t.id)",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0),
    };

    if let Some(pid) = parent_id {
        let parent_is_mod: i64 = conn
            .query_row(
                "SELECT COALESCE(is_module, 0) FROM topics WHERE id = ?1 AND is_deleted = 0",
                [pid],
                |r| r.get(0),
            )
            .map_err(|_| "Parent module not found".to_string())?;
        if parent_is_mod == 0 {
            return Err("Notes cannot contain sub-notes or sub-modules. Create inside a module instead.".into());
        }
    }

    let uuid = new_uuid();
    let is_mod_flag: i64 = if is_module.unwrap_or(false) { 1 } else { 0 };
    conn.execute(
        "INSERT INTO topics (name, uuid, is_deleted, order_index, is_module) VALUES (?1, ?2, 0, ?3, ?4)",
        params![trimmed, uuid, order_index, is_mod_flag],
    )
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            if is_mod_flag != 0 {
                format!("A module named '{}' already exists.", trimmed)
            } else {
                format!("A note named '{}' already exists.", trimmed)
            }
        } else {
            e.to_string()
        }
    })?;

    let new_id = conn.last_insert_rowid();
    if let Some(pid) = parent_id {
        conn.execute(
            "INSERT OR IGNORE INTO topic_hierarchy (parent_id, child_id) VALUES (?1, ?2)",
            params![pid, new_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let _ = vault::pack_topic_vault(&conn, &state.vault_dir, &state.uploads_dir, new_id);
    Ok(new_id)
}

#[tauri::command]
pub fn rename_topic(state: State<'_, DbState>, id: i64, new_name: String) -> Result<(), String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("Name cannot be empty".into());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let is_mod_flag: i64 = conn
        .query_row(
            "SELECT COALESCE(is_module, 0) FROM topics WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    conn.execute(
        "UPDATE topics SET name = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
        params![trimmed, id],
    )
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            if is_mod_flag != 0 {
                format!("A module named '{}' already exists.", trimmed)
            } else {
                format!("A note named '{}' already exists.", trimmed)
            }
        } else {
            e.to_string()
        }
    })?;
    let _ = vault::pack_topic_vault(&conn, &state.vault_dir, &state.uploads_dir, id);
    Ok(())
}

#[tauri::command]
pub fn delete_topic(state: State<'_, DbState>, id: i64) -> Result<Vec<i64>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut hier_stmt = conn
        .prepare("SELECT parent_id, child_id FROM topic_hierarchy")
        .map_err(|e| e.to_string())?;
    let mut children_map: HashMap<i64, Vec<i64>> = HashMap::new();
    let rows = hier_stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for r in rows {
        let (p, c) = r.map_err(|e| e.to_string())?;
        children_map.entry(p).or_default().push(c);
    }

    let mut to_delete = Vec::new();
    let mut seen = HashSet::new();
    let mut stack = vec![id];
    while let Some(cur) = stack.pop() {
        if seen.insert(cur) {
            to_delete.push(cur);
            if let Some(ch) = children_map.get(&cur) {
                stack.extend(ch.iter().copied());
            }
        }
    }

    let mut uuids_to_delete = Vec::new();
    for tid in &to_delete {
        if let Ok(Some(u)) = conn
            .query_row("SELECT uuid FROM topics WHERE id = ?1", [tid], |r| {
                r.get::<_, Option<String>>(0)
            })
            .optional()
        {
            if let Some(u_str) = u {
                uuids_to_delete.push(u_str);
            }
        }
        conn.execute("DELETE FROM note_references WHERE note_id IN (SELECT id FROM notes WHERE topic_id = ?1) OR referenced_topic_id = ?1", [tid])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM notes WHERE topic_id = ?1", [tid]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM tasks WHERE topic_id = ?1", [tid]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM topic_tags WHERE topic_id = ?1", [tid]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM topic_hierarchy WHERE parent_id = ?1 OR child_id = ?1", [tid]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM topics WHERE id = ?1", [tid]).map_err(|e| e.to_string())?;
    }

    if let Ok(mut dirty) = state.dirty_vault.lock() {
        for tid in &to_delete {
            dirty.remove(tid);
        }
    }
    for u in uuids_to_delete {
        vault::delete_topic_vault(&state.vault_dir, &state.uploads_dir, &u);
    }

    Ok(to_delete)
}

#[tauri::command]
pub fn reorder_topic(state: State<'_, DbState>, id: i64, direction: i64) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let parent_id: Option<i64> = conn
        .query_row(
            "SELECT parent_id FROM topic_hierarchy WHERE child_id = ?1 LIMIT 1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let siblings: Vec<(i64, i64)> = match parent_id {
        Some(pid) => {
            let mut stmt = conn
                .prepare(
                    "SELECT t.id, t.order_index FROM topics t
                     JOIN topic_hierarchy h ON t.id = h.child_id
                     WHERE h.parent_id = ?1 AND t.is_deleted = 0
                     ORDER BY t.order_index ASC, t.id ASC",
                )
                .map_err(|e| e.to_string())?;
            let res: Vec<(i64, i64)> = stmt
                .query_map([pid], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            res
        }
        None => {
            let mut stmt = conn
                .prepare(
                    "SELECT t.id, t.order_index FROM topics t
                     WHERE t.is_deleted = 0
                       AND NOT EXISTS (SELECT 1 FROM topic_hierarchy h WHERE h.child_id = t.id)
                     ORDER BY t.order_index ASC, t.id ASC",
                )
                .map_err(|e| e.to_string())?;
            let res: Vec<(i64, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            res
        }
    };

    if let Some(pos) = siblings.iter().position(|(tid, _)| *tid == id) {
        let target = pos as isize + direction as isize;
        if target >= 0 && (target as usize) < siblings.len() {
            let other_id = siblings[target as usize].0;
            // Normalize indices cleanly and swap
            for (idx, (tid, _)) in siblings.iter().enumerate() {
                let final_idx = if *tid == id {
                    target as i64
                } else if *tid == other_id {
                    pos as i64
                } else {
                    idx as i64
                };
                conn.execute("UPDATE topics SET order_index = ?1 WHERE id = ?2", params![final_idx, tid])
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn move_topic(
    state: State<'_, DbState>,
    id: i64,
    new_parent_id: Option<i64>,
) -> Result<(), String> {
    if new_parent_id == Some(id) {
        return Err("Cannot move topic into itself".into());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    // Prevent cycle if new_parent_id is a descendant of id
    if let Some(mut cur) = new_parent_id {
        let mut seen = HashSet::new();
        while seen.insert(cur) {
            if cur == id {
                return Err("Cannot move a folder into its own descendant".into());
            }
            let p: Option<i64> = conn
                .query_row("SELECT parent_id FROM topic_hierarchy WHERE child_id = ?1 LIMIT 1", [cur], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            match p {
                Some(parent) => cur = parent,
                None => break,
            }
        }
    }

    if let Some(pid) = new_parent_id {
        let parent_is_mod: i64 = conn
            .query_row(
                "SELECT COALESCE(is_module, 0) FROM topics WHERE id = ?1 AND is_deleted = 0",
                [pid],
                |r| r.get(0),
            )
            .map_err(|_| "Target module not found".to_string())?;
        if parent_is_mod == 0 {
            return Err("Cannot move items into a note. Move into a module instead.".into());
        }
    }

    conn.execute("DELETE FROM topic_hierarchy WHERE child_id = ?1", [id])
        .map_err(|e| e.to_string())?;
    if let Some(pid) = new_parent_id {
        conn.execute(
            "INSERT OR IGNORE INTO topic_hierarchy (parent_id, child_id) VALUES (?1, ?2)",
            params![pid, id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn add_topic_tag(state: State<'_, DbState>, topic_id: i64, tag_name: String) -> Result<(), String> {
    let clean = tag_name.trim().trim_start_matches('#').to_lowercase();
    if clean.is_empty() {
        return Ok(());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [&clean])
        .map_err(|e| e.to_string())?;
    let tag_id: i64 = conn
        .query_row("SELECT id FROM tags WHERE name = ?1", [&clean], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO topic_tags (topic_id, tag_id) VALUES (?1, ?2)",
        params![topic_id, tag_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn remove_topic_tag(state: State<'_, DbState>, topic_id: i64, tag_name: String) -> Result<(), String> {
    let clean = tag_name.trim().trim_start_matches('#').to_lowercase();
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM topic_tags WHERE topic_id = ?1 AND tag_id IN (SELECT id FROM tags WHERE name = ?2)",
        params![topic_id, clean],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_note(
    state: State<'_, DbState>,
    topic_id: i64,
    section_type: String,
) -> Result<NoteDto, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let note_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM notes WHERE topic_id = ?1 AND section_type = ?2 LIMIT 1",
            params![topic_id, section_type],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let content = vault::load_section_from_vault_or_cache(
        &conn,
        &state.vault_dir,
        &state.uploads_dir,
        topic_id,
        &section_type,
    )?;

    let mut tag_stmt = conn
        .prepare(
            "SELECT tags.name FROM tags
             JOIN topic_tags ON tags.id = topic_tags.tag_id
             WHERE topic_tags.topic_id = ?1
             ORDER BY tags.name ASC",
        )
        .map_err(|e| e.to_string())?;
    let tags = tag_stmt
        .query_map([topic_id], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(NoteDto {
        id: note_id,
        topic_id,
        section_type,
        content,
        tags,
    })
}

#[tauri::command]
pub async fn save_note(
    state: State<'_, DbState>,
    topic_id: i64,
    section_type: String,
    content: String,
    pack_now: Option<bool>,
) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let (_uuid, hydrated_html) = vault::write_draft_section(
        &conn,
        &state.uploads_dir,
        topic_id,
        &section_type,
        &content,
    )?;

    let existing_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM notes WHERE topic_id = ?1 AND section_type = ?2 LIMIT 1",
            params![topic_id, section_type],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let note_id = match existing_id {
        Some(nid) => {
            conn.execute(
                "UPDATE notes SET content = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
                params![hydrated_html, nid],
            )
            .map_err(|e| e.to_string())?;
            nid
        }
        None => {
            conn.execute(
                "INSERT INTO notes (topic_id, section_type, content, is_daily) VALUES (?1, ?2, ?3, 0)",
                params![topic_id, section_type, hydrated_html],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        }
    };

    if pack_now.unwrap_or(false) {
        let _ = vault::pack_topic_vault(&conn, &state.vault_dir, &state.uploads_dir, topic_id);
        if let Ok(mut dirty) = state.dirty_vault.lock() {
            dirty.remove(&topic_id);
        }
    } else if let Ok(mut dirty) = state.dirty_vault.lock() {
        dirty.insert(topic_id);
    }

    Ok(note_id)
}

#[tauri::command]
pub async fn flush_vault(state: State<'_, DbState>, topic_id: Option<i64>) -> Result<(), String> {
    if let Some(tid) = topic_id {
        let should_pack = state
            .dirty_vault
            .lock()
            .map(|mut d| d.remove(&tid))
            .unwrap_or(true);
        if should_pack {
            let conn = state.conn.lock().map_err(|e| e.to_string())?;
            vault::pack_topic_vault(&conn, &state.vault_dir, &state.uploads_dir, tid)?;
        }
    } else {
        flush_dirty_vault_state(&state);
    }
    Ok(())
}

#[tauri::command]
pub async fn export_folium_package(
    state: State<'_, DbState>,
    topic_id: i64,
    dest_path: String,
) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    vault::pack_topic_to_path(
        &conn,
        &state.vault_dir,
        &state.uploads_dir,
        topic_id,
        Path::new(&dest_path),
        false,
    )
}

#[tauri::command]
pub async fn export_folium_module(
    state: State<'_, DbState>,
    topic_id: i64,
    dest_path: String,
) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    vault::pack_module_to_path(
        &conn,
        &state.vault_dir,
        &state.uploads_dir,
        topic_id,
        Path::new(&dest_path),
    )
}

#[tauri::command]
pub async fn import_folium_package(
    state: State<'_, DbState>,
    src_path: String,
    parent_id: Option<i64>,
) -> Result<ImportedTopicDto, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let (id, name, imported_module_ids) = vault::import_folium_package_file(
        &conn,
        &state.vault_dir,
        &state.uploads_dir,
        Path::new(&src_path),
        parent_id,
    )?;
    Ok(ImportedTopicDto {
        id,
        name,
        imported_module_ids,
    })
}

#[tauri::command]
pub async fn search_notes(
    state: State<'_, DbState>,
    query: String,
    section_filter: String,
) -> Result<Vec<SearchResultDto>, String> {
    let q = query.trim().to_lowercase();
    if q.len() < 2 {
        return Ok(vec![]);
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let sql = if section_filter == "All Sections" {
        "SELECT t.id, t.name, n.section_type, n.content
         FROM notes n
         JOIN topics t ON n.topic_id = t.id
         WHERE t.is_deleted = 0 AND n.topic_id IS NOT NULL
           AND n.section_type NOT IN ('NOTES_STUDY', 'QUESTIONS_STUDY')"
    } else {
        "SELECT t.id, t.name, n.section_type, n.content
         FROM notes n
         JOIN topics t ON n.topic_id = t.id
         WHERE t.is_deleted = 0 AND n.topic_id IS NOT NULL AND n.section_type = ?1"
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut results = Vec::new();
    let mapper = |r: &rusqlite::Row| -> rusqlite::Result<(i64, String, String, String)> {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
    };
    let iter = if section_filter == "All Sections" {
        stmt.query_map([], mapper).map_err(|e| e.to_string())?
    } else {
        stmt.query_map([section_filter], mapper).map_err(|e| e.to_string())?
    };

    for row in iter {
        let (topic_id, topic_name, section_type, raw_content) = row.map_err(|e| e.to_string())?;
        let plain = strip_html_fast(&raw_content);
        if plain.to_lowercase().contains(&q) || topic_name.to_lowercase().contains(&q) {
            results.push(SearchResultDto {
                topic_id,
                topic_name,
                section_type,
                plain_text: plain,
            });
            if results.len() >= 50 {
                break;
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub async fn save_uploaded_image(
    state: State<'_, DbState>,
    src_path: String,
    topic_id: Option<i64>,
) -> Result<String, String> {
    let src = Path::new(&src_path);
    if !src.exists() {
        return Err("Selected image file does not exist".into());
    }
    let bytes = std::fs::read(src).map_err(|e| e.to_string())?;
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("png");
    let dest_dir = if let Some(tid) = topic_id {
        let conn = state.conn.lock().map_err(|e| e.to_string())?;
        let uuid = vault::get_topic_uuid(&conn, tid)?;
        let dir = vault::topic_uploads_dir(&state.uploads_dir, &uuid);
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut dirty) = state.dirty_vault.lock() {
            dirty.insert(tid);
        }
        dir
    } else {
        state.uploads_dir.clone()
    };
    let dest = vault::store_dedup_image_bytes(&dest_dir, &bytes, ext)?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn save_uploaded_image_bytes(
    state: State<'_, DbState>,
    base64_data: String,
    ext: String,
    topic_id: Option<i64>,
) -> Result<String, String> {
    let raw = base64_data
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&base64_data);
    let bytes = vault::decode_base64(raw)?;
    if bytes.is_empty() {
        return Err("Empty image payload".into());
    }
    let dest_dir = if let Some(tid) = topic_id {
        let conn = state.conn.lock().map_err(|e| e.to_string())?;
        let uuid = vault::get_topic_uuid(&conn, tid)?;
        let dir = vault::topic_uploads_dir(&state.uploads_dir, &uuid);
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut dirty) = state.dirty_vault.lock() {
            dirty.insert(tid);
        }
        dir
    } else {
        state.uploads_dir.clone()
    };
    let dest = vault::store_dedup_image_bytes(&dest_dir, &bytes, &ext)?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
pub fn export_text_file(
    dest_path: String,
    content: String,
    assets: Option<Vec<CopyAssetPair>>,
) -> Result<(), String> {
    let dest = Path::new(&dest_path);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        if let Some(asset_list) = assets {
            let stem = dest.file_stem().and_then(|s| s.to_str()).unwrap_or("note");
            let assets_dir = parent.join(format!("{}_assets", stem));
            for item in asset_list {
                let s = Path::new(&item.src_path);
                if s.exists() {
                    std::fs::create_dir_all(&assets_dir).map_err(|e| e.to_string())?;
                    let target = assets_dir.join(&item.dest_rel_name);
                    if s != target {
                        let _ = std::fs::copy(s, target);
                    }
                }
            }
        }
    }
    std::fs::write(dest, content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_topic_tasks(state: State<'_, DbState>, topic_id: i64) -> Result<Vec<TopicTaskDto>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, topic_id, content, is_completed FROM tasks WHERE topic_id = ?1 ORDER BY id ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([topic_id], |r| {
            Ok(TopicTaskDto {
                id: r.get(0)?,
                topic_id: r.get(1)?,
                content: r.get(2)?,
                is_completed: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub fn create_topic_task(state: State<'_, DbState>, topic_id: i64, content: String) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO tasks (topic_id, content, is_completed) VALUES (?1, ?2, 0)",
        params![topic_id, content.trim()],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn toggle_topic_task(state: State<'_, DbState>, task_id: i64, is_completed: bool) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE tasks SET is_completed = ?1 WHERE id = ?2",
        params![is_completed, task_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn delete_topic_task(state: State<'_, DbState>, task_id: i64) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tasks WHERE id = ?1", [task_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn list_planner_tasks(state: State<'_, DbState>) -> Result<Vec<PlannerTaskDto>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, title, COALESCE(description, ''), COALESCE(status, 'todo'), due_date, COALESCE(tracked_seconds, 0)
             FROM planner_tasks
             ORDER BY COALESCE(due_date, '9999-12-31') ASC, id DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PlannerTaskDto {
                id: r.get(0)?,
                title: r.get(1)?,
                description: r.get(2)?,
                status: r.get(3)?,
                due_date: r.get(4)?,
                tracked_seconds: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub fn create_planner_task(
    state: State<'_, DbState>,
    title: String,
    description: String,
    due_date: Option<String>,
) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO planner_tasks (title, description, status, due_date, tracked_seconds) VALUES (?1, ?2, 'todo', ?3, 0)",
        params![title.trim(), description, due_date],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn update_planner_task(
    state: State<'_, DbState>,
    id: i64,
    title: String,
    description: String,
    status: String,
    due_date: Option<String>,
    tracked_seconds: i64,
) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE planner_tasks SET title = ?1, description = ?2, status = ?3, due_date = ?4, tracked_seconds = ?5 WHERE id = ?6",
        params![title.trim(), description, status, due_date, tracked_seconds, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn delete_planner_task(state: State<'_, DbState>, id: i64) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM planner_tasks WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn carry_forward_tasks(state: State<'_, DbState>, today_str: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE planner_tasks SET due_date = ?1
         WHERE status IN ('todo', 'in_progress') AND due_date IS NOT NULL AND due_date < ?1",
        [today_str],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn archive_completed_tasks(state: State<'_, DbState>) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM planner_tasks WHERE status = 'completed'", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn list_journal_entries(state: State<'_, DbState>) -> Result<Vec<JournalEntryDto>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, entry_date, COALESCE(content, '') FROM journal_entries ORDER BY entry_date DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(JournalEntryDto {
                id: r.get(0)?,
                entry_date: r.get(1)?,
                content: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub fn get_journal_entry(state: State<'_, DbState>, entry_date: String) -> Result<Option<JournalEntryDto>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.query_row(
        "SELECT id, entry_date, COALESCE(content, '') FROM journal_entries WHERE entry_date = ?1",
        [entry_date],
        |r| {
            Ok(JournalEntryDto {
                id: r.get(0)?,
                entry_date: r.get(1)?,
                content: r.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_journal_entry(
    state: State<'_, DbState>,
    entry_date: String,
    content: String,
) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO journal_entries (entry_date, content) VALUES (?1, ?2)
         ON CONFLICT(entry_date) DO UPDATE SET content = excluded.content",
        params![entry_date, content],
    )
    .map_err(|e| e.to_string())?;
    let id: i64 = conn
        .query_row("SELECT id FROM journal_entries WHERE entry_date = ?1", [entry_date], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub fn delete_journal_entry(state: State<'_, DbState>, entry_date: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM journal_entries WHERE entry_date = ?1", [entry_date])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_app_state(state: State<'_, DbState>, key: String) -> Result<Option<String>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.query_row("SELECT value FROM app_state WHERE key = ?1", [key], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_app_state(state: State<'_, DbState>, key: String, value: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_app_state_batch(
    state: State<'_, DbState>,
    entries: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    let mut conn = state.conn.lock().map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO app_state (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            )
            .map_err(|e| e.to_string())?;
        for (k, v) in entries {
            stmt.execute(params![k, v]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_all_app_state(
    state: State<'_, DbState>,
) -> Result<std::collections::HashMap<String, String>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM app_state")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut map = std::collections::HashMap::new();
    for row in rows {
        let (k, v) = row.map_err(|e| e.to_string())?;
        map.insert(k, v);
    }
    Ok(map)
}

#[tauri::command]
pub fn get_db_path(state: State<'_, DbState>) -> String {
    state.db_path.to_string_lossy().to_string()
}

#[tauri::command]
pub fn get_vault_path(state: State<'_, DbState>) -> String {
    state.vault_dir.to_string_lossy().to_string()
}

#[tauri::command]
pub fn confirm_app_close(app: AppHandle, state: State<'_, DbState>) -> Result<(), String> {
    if let Some(ai_state) = app.try_state::<crate::ai::AiManagerState>() {
        ai_state.shutdown_blocking();
    }
    flush_dirty_vault_state(&state);
    if let Ok(conn) = state.conn.lock() {
        crate::db::checkpoint_wal(&conn);
    }
    if let Some(win) = app.get_window("main") {
        let _ = win.destroy();
    }
    Ok(())
}

// ── Native Multi-Tab Child WebView2 Reference Browser ───────────────────────

fn ref_webview_label(tab_id: &str) -> String {
    let clean: String = tab_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    if clean.is_empty() {
        "ref_tab_default".to_string()
    } else {
        format!("ref_tab_{}", clean)
    }
}

fn hide_other_ref_webviews(app: &AppHandle, active_label: Option<&str>) {
    for (lbl, wv) in app.webviews() {
        if (lbl.starts_with("ref_tab_") || lbl == "ref_viewer")
            && active_label.map(|a| a != lbl).unwrap_or(true)
        {
            let _ = wv.hide();
        }
    }
}

#[tauri::command]
pub async fn ref_browser_navigate(
    app: AppHandle,
    tab_id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let parsed: tauri::Url = url.parse().map_err(|e| format!("Invalid URL: {}", e))?;
    let label = ref_webview_label(&tab_id);
    hide_other_ref_webviews(&app, Some(&label));

    let w = width.max(100.0);
    let h = height.max(100.0);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.set_bounds(tauri::Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(w, h).into(),
        });
        let _ = wv.show();
        wv.navigate(parsed).map_err(|e| e.to_string())?;
        return Ok(());
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;

    let app_load = app.clone();
    let tid_load = tab_id.clone();
    let app_title = app.clone();
    let tid_title = tab_id.clone();
    let app_newwin = app.clone();

    let builder = tauri::webview::WebviewBuilder::new(&label, WebviewUrl::External(parsed))
        .on_page_load(move |_wv, payload| {
            #[derive(Serialize, Clone)]
            struct UrlPayload {
                #[serde(rename = "tabId")]
                tab_id: String,
                url: String,
                loading: bool,
            }
            let _ = app_load.emit_to(
                "main",
                "ref-browser://url-changed",
                UrlPayload {
                    tab_id: tid_load.clone(),
                    url: payload.url().to_string(),
                    loading: matches!(payload.event(), PageLoadEvent::Started),
                },
            );
        })
        .on_document_title_changed(move |_wv, title| {
            #[derive(Serialize, Clone)]
            struct TitlePayload {
                #[serde(rename = "tabId")]
                tab_id: String,
                title: String,
            }
            let _ = app_title.emit_to(
                "main",
                "ref-browser://title-changed",
                TitlePayload {
                    tab_id: tid_title.clone(),
                    title,
                },
            );
        })
        .on_new_window(move |req_url, _features| {
            #[derive(Serialize, Clone)]
            struct OpenTabPayload {
                url: String,
            }
            let _ = app_newwin.emit_to(
                "main",
                "ref-browser://open-tab",
                OpenTabPayload {
                    url: req_url.to_string(),
                },
            );
            NewWindowResponse::Deny
        });

    main_win
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(w, h),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn ref_browser_bounds(
    app: AppHandle,
    active_tab_id: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let active_label = if visible && width > 50.0 && height > 50.0 {
        active_tab_id.as_deref().map(ref_webview_label)
    } else {
        None
    };

    hide_other_ref_webviews(&app, active_label.as_deref());

    if let Some(lbl) = active_label {
        if let Some(wv) = app.get_webview(&lbl) {
            let _ = wv.set_bounds(tauri::Rect {
                position: LogicalPosition::new(x, y).into(),
                size: LogicalSize::new(width, height).into(),
            });
            let _ = wv.show();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn ref_browser_close_tab(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = ref_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.close();
    }
    Ok(())
}

#[tauri::command]
pub async fn ref_browser_back(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = ref_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.eval("window.history.back()");
    }
    Ok(())
}

#[tauri::command]
pub async fn ref_browser_forward(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = ref_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.eval("window.history.forward()");
    }
    Ok(())
}

#[tauri::command]
pub async fn ref_browser_reload(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = ref_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.eval("window.location.reload()");
    }
    Ok(())
}

#[tauri::command]
pub async fn ref_browser_open_external(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Empty URL".into());
    }
    #[allow(deprecated)]
    app.shell().open(trimmed, None).map_err(|e| e.to_string())
}

#[cfg(windows)]
extern "system" {
    fn EnableWindow(hWnd: *mut std::ffi::c_void, bEnable: i32) -> i32;
}

#[tauri::command]
pub async fn ref_browser_set_interactive(app: AppHandle, interactive: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        for (lbl, wv) in app.webviews() {
            if lbl.starts_with("ref_tab_") || lbl == "ref_viewer" {
                let _ = wv.with_webview(move |pw| unsafe {
                    let mut hwnd = std::mem::zeroed();
                    if pw.controller().ParentWindow(&mut hwnd).is_ok() {
                        let raw: *mut std::ffi::c_void =
                            *(&hwnd as *const _ as *const *mut std::ffi::c_void);
                        if !raw.is_null() {
                            EnableWindow(raw, if interactive { 1 } else { 0 });
                        }
                    }
                });
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (app, interactive);
    Ok(())
}
