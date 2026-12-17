use crate::db::new_uuid;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const ALL_SECTIONS: [&str; 5] = ["NOTES", "QUESTIONS", "RESOURCES", "SUB TOPICS", "OVERVIEW"];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VaultReference {
    pub target_uuid: String,
    pub target_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VaultTask {
    pub content: String,
    pub is_completed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultManifest {
    pub format_version: u32,
    pub uuid: String,
    pub name: String,
    pub tags: Vec<String>,
    pub references: Vec<VaultReference>,
    pub updated_at: String,
    #[serde(default)]
    pub is_module: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VaultContent {
    pub notes: HashMap<String, String>,
    pub tasks: Vec<VaultTask>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleBundleNode {
    pub index: usize,
    pub parent_index: Option<usize>,
    pub is_module: bool,
    pub order_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleBundleManifest {
    pub format_version: u32,
    pub root_name: String,
    pub nodes: Vec<ModuleBundleNode>,
}

pub fn get_topic_uuid(conn: &Connection, topic_id: i64) -> Result<String, String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT uuid FROM topics WHERE id = ?1",
            [topic_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();

    if let Some(u) = existing {
        if !u.trim().is_empty() {
            return Ok(u);
        }
    }

    let generated = new_uuid();
    conn.execute(
        "UPDATE topics SET uuid = ?1 WHERE id = ?2",
        params![generated, topic_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(generated)
}

pub fn vault_file_path(vault_dir: &Path, uuid: &str) -> PathBuf {
    vault_dir.join(format!("{}.folium", uuid))
}

pub fn topic_uploads_dir(uploads_dir: &Path, uuid: &str) -> PathBuf {
    uploads_dir.join(uuid)
}

fn draft_file_path(uploads_dir: &Path, uuid: &str) -> PathBuf {
    topic_uploads_dir(uploads_dir, uuid).join("draft.json")
}

fn escape_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn unescape_attr(s: &str) -> String {
    s.replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn decode_percent_uri(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(data.len() + 72);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        let vars = [a, b, c, d, e, f, g, hh];
        for i in 0..8 {
            h[i] = h[i].wrapping_add(vars[i]);
        }
    }

    let mut out = String::with_capacity(64);
    for word in h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            break;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Invalid base64 image payload".into()),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

pub fn store_dedup_image_bytes(
    dest_dir: &Path,
    bytes: &[u8],
    ext: &str,
) -> Result<PathBuf, String> {
    let _ = std::fs::create_dir_all(dest_dir);
    let clean_ext: String = ext
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    let final_ext = if clean_ext.is_empty() {
        "png".to_string()
    } else {
        clean_ext
    };
    let hash16 = &sha256_hex(bytes)[..16];
    let filename = format!("img_{}.{}", hash16, final_ext);
    let dest = dest_dir.join(&filename);
    if !dest.exists() {
        std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}

fn parse_img_attrs(tag_inner: &str) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    let chars: Vec<char> = tag_inner.chars().collect();
    let len = chars.len();
    let mut i = 0;

    while i < len {
        while i < len && (chars[i].is_whitespace() || chars[i] == '/') {
            i += 1;
        }
        if i >= len {
            break;
        }
        let name_start = i;
        while i < len && !chars[i].is_whitespace() && chars[i] != '=' && chars[i] != '>' && chars[i] != '/' {
            i += 1;
        }
        if i == name_start {
            i += 1;
            continue;
        }
        let name: String = chars[name_start..i].iter().collect();
        while i < len && chars[i].is_whitespace() {
            i += 1;
        }
        let val = if i < len && chars[i] == '=' {
            i += 1;
            while i < len && chars[i].is_whitespace() {
                i += 1;
            }
            if i < len && (chars[i] == '"' || chars[i] == '\'') {
                let quote = chars[i];
                i += 1;
                let v_start = i;
                while i < len && chars[i] != quote {
                    i += 1;
                }
                let raw: String = chars[v_start..i].iter().collect();
                if i < len {
                    i += 1;
                }
                unescape_attr(&raw)
            } else {
                let v_start = i;
                while i < len && !chars[i].is_whitespace() && chars[i] != '>' {
                    i += 1;
                }
                let raw: String = chars[v_start..i].iter().collect();
                unescape_attr(&raw)
            }
        } else {
            String::new()
        };
        attrs.push((name.to_lowercase(), val));
    }
    attrs
}

fn resolve_source_path(
    src_or_local: &str,
    shared_uploads_dir: &Path,
) -> Option<PathBuf> {
    let trimmed = src_or_local.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate_str = if let Some(rest) = trimmed.strip_prefix("http://asset.localhost/") {
        decode_percent_uri(rest)
    } else if let Some(rest) = trimmed.strip_prefix("https://asset.localhost/") {
        decode_percent_uri(rest)
    } else if let Some(rest) = trimmed.strip_prefix("asset://localhost/") {
        decode_percent_uri(rest)
    } else if let Some(rest) = trimmed.strip_prefix("file:///") {
        decode_percent_uri(rest)
    } else {
        decode_percent_uri(trimmed)
    };

    let clean = candidate_str.trim_start_matches('/');
    let path_norm = if clean.len() >= 2 && clean.as_bytes()[1] == b':' {
        clean.replace('/', "\\")
    } else if trimmed.starts_with('/') && Path::new(trimmed).exists() {
        trimmed.to_string()
    } else {
        candidate_str.replace('/', "\\")
    };

    let p = PathBuf::from(&path_norm);
    if p.exists() && p.is_file() {
        return Some(p);
    }

    // Legacy fallback: bare filename inside shared_uploads_dir
    if let Some(fname) = p.file_name().and_then(|f| f.to_str()) {
        let legacy = shared_uploads_dir.join(fname);
        if legacy.exists() && legacy.is_file() {
            return Some(legacy);
        }
    }

    None
}

fn ensure_asset_in_topic_dir(
    src_path: &Path,
    topic_dir: &Path,
) -> Option<String> {
    let _ = std::fs::create_dir_all(topic_dir);
    let bytes = std::fs::read(src_path).ok()?;
    let ext = src_path.extension().and_then(|e| e.to_str()).unwrap_or("png");
    let dest = store_dedup_image_bytes(topic_dir, &bytes, ext).ok()?;
    dest.file_name().map(|n| n.to_string_lossy().to_string())
}

/// Converts runtime HTML (`data-local-path` / `asset.localhost` / `file:///`) into
/// portable `.folium` HTML (`data-folium-asset="<filename>"`) AND copies any external
/// local images into `topic_dir`, returning `(portable_html, referenced_asset_filenames)`.
pub fn dehydrate_html_and_collect_assets(
    html: &str,
    topic_dir: &Path,
    shared_uploads_dir: &Path,
) -> (String, HashSet<String>) {
    let mut out = String::with_capacity(html.len());
    let mut collected = HashSet::new();
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;

    while let Some(rel_start) = lower[cursor..].find("<img") {
        let tag_start = cursor + rel_start;
        let after_prefix = tag_start + 4;
        if let Some(next_ch) = html[after_prefix..].chars().next() {
            if !next_ch.is_whitespace() && next_ch != '>' && next_ch != '/' {
                out.push_str(&html[cursor..after_prefix]);
                cursor = after_prefix;
                continue;
            }
        }
        let Some(rel_end) = html[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + rel_end;
        out.push_str(&html[cursor..tag_start]);

        let inner = &html[after_prefix..tag_end];
        let attrs = parse_img_attrs(inner);

        let local_attr = attrs.iter().find(|(k, _)| k == "data-local-path").map(|(_, v)| v.as_str());
        let asset_attr = attrs.iter().find(|(k, _)| k == "data-folium-asset").map(|(_, v)| v.as_str());
        let src_attr = attrs.iter().find(|(k, _)| k == "src").map(|(_, v)| v.as_str());

        let mut resolved_name: Option<String> = None;
        if let Some(a_name) = asset_attr {
            let candidate = topic_dir.join(a_name);
            if !a_name.trim().is_empty() && candidate.exists() {
                resolved_name = ensure_asset_in_topic_dir(&candidate, topic_dir);
            }
        }
        if resolved_name.is_none() {
            if let Some(lp) = local_attr {
                if let Some(found) = resolve_source_path(lp, shared_uploads_dir) {
                    resolved_name = ensure_asset_in_topic_dir(&found, topic_dir);
                }
            }
        }
        if resolved_name.is_none() {
            if let Some(s) = src_attr {
                if !s.starts_with("http://") && !s.starts_with("https://")
                    || s.starts_with("http://asset.localhost/")
                    || s.starts_with("https://asset.localhost/")
                {
                    if let Some(found) = resolve_source_path(s, shared_uploads_dir) {
                        resolved_name = ensure_asset_in_topic_dir(&found, topic_dir);
                    }
                }
            }
        }

        if let Some(asset_name) = resolved_name {
            collected.insert(asset_name.clone());
            out.push_str(&format!("<img data-folium-asset=\"{}\"", escape_attr(&asset_name)));
            for (k, v) in &attrs {
                if k == "src" || k == "data-local-path" || k == "data-folium-asset" {
                    continue;
                }
                if v.is_empty() {
                    out.push(' ');
                    out.push_str(k);
                } else {
                    out.push_str(&format!(" {}=\"{}\"", k, escape_attr(v)));
                }
            }
            out.push('>');
        } else {
            out.push_str(&html[tag_start..=tag_end]);
        }

        cursor = tag_end + 1;
    }

    out.push_str(&html[cursor..]);
    (out, collected)
}

/// Converts portable `.folium` HTML (`data-folium-asset="<filename>"`) back into runtime HTML
/// with `data-local-path` pointing to `uploads/<uuid>/<filename>`.
pub fn hydrate_html_from_topic_dir(html: &str, topic_dir: &Path) -> String {
    let mut out = String::with_capacity(html.len());
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;

    while let Some(rel_start) = lower[cursor..].find("<img") {
        let tag_start = cursor + rel_start;
        let after_prefix = tag_start + 4;
        if let Some(next_ch) = html[after_prefix..].chars().next() {
            if !next_ch.is_whitespace() && next_ch != '>' && next_ch != '/' {
                out.push_str(&html[cursor..after_prefix]);
                cursor = after_prefix;
                continue;
            }
        }
        let Some(rel_end) = html[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + rel_end;
        out.push_str(&html[cursor..tag_start]);

        let inner = &html[after_prefix..tag_end];
        let attrs = parse_img_attrs(inner);

        let asset_attr = attrs.iter().find(|(k, _)| k == "data-folium-asset").map(|(_, v)| v.as_str());
        let local_attr = attrs.iter().find(|(k, _)| k == "data-local-path").map(|(_, v)| v.as_str());

        let asset_name = asset_attr
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                local_attr.and_then(|lp| {
                    Path::new(lp).file_name().map(|n| n.to_string_lossy().to_string())
                })
            });

        if let Some(fname) = asset_name {
            let abs_path = topic_dir.join(&fname);
            let local_path_str = abs_path.to_string_lossy().to_string();
            out.push_str("<img");
            out.push_str(&format!(
                " src=\"folium-asset://{}\" data-local-path=\"{}\" data-folium-asset=\"{}\"",
                escape_attr(&fname),
                escape_attr(&local_path_str),
                escape_attr(&fname)
            ));
            for (k, v) in &attrs {
                if k == "src" || k == "data-local-path" || k == "data-folium-asset" {
                    continue;
                }
                if v.is_empty() {
                    out.push(' ');
                    out.push_str(k);
                } else {
                    out.push_str(&format!(" {}=\"{}\"", k, escape_attr(v)));
                }
            }
            out.push('>');
        } else {
            out.push_str(&html[tag_start..=tag_end]);
        }

        cursor = tag_end + 1;
    }

    out.push_str(&html[cursor..]);
    out
}

pub fn write_draft_section(
    conn: &Connection,
    uploads_dir: &Path,
    topic_id: i64,
    section_type: &str,
    runtime_html: &str,
) -> Result<(String, String), String> {
    let uuid = get_topic_uuid(conn, topic_id)?;
    let t_dir = topic_uploads_dir(uploads_dir, &uuid);
    let _ = std::fs::create_dir_all(&t_dir);

    let (portable_html, _) = dehydrate_html_and_collect_assets(runtime_html, &t_dir, uploads_dir);
    let hydrated_html = hydrate_html_from_topic_dir(&portable_html, &t_dir);

    let draft_path = draft_file_path(uploads_dir, &uuid);
    let mut sections_map: HashMap<String, String> = if draft_path.exists() {
        std::fs::read_to_string(&draft_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    } else {
        load_all_sections_map_from_sqlite(conn, topic_id)?
    };
    sections_map.insert(section_type.to_string(), portable_html);

    if let Ok(json) = serde_json::to_string(&sections_map) {
        let tmp = t_dir.join("draft.json.tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &draft_path);
        }
    }

    Ok((uuid, hydrated_html))
}

fn load_all_sections_map_from_sqlite(
    conn: &Connection,
    topic_id: i64,
) -> Result<HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare("SELECT section_type, content FROM notes WHERE topic_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([topic_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    for r in rows {
        let (sec, content) = r.map_err(|e| e.to_string())?;
        map.insert(sec, content);
    }
    Ok(map)
}

fn read_folium_archive_prefixed(
    archive: &mut ZipArchive<std::fs::File>,
    prefix: &str,
    extract_assets_to: Option<&Path>,
) -> Result<(VaultManifest, VaultContent), String> {
    let mut manifest_str = String::new();
    {
        let mut entry = archive
            .by_name(&format!("{}manifest.json", prefix))
            .map_err(|e| format!("Invalid .folium package (missing manifest.json): {}", e))?;
        entry.read_to_string(&mut manifest_str).map_err(|e| e.to_string())?;
    }
    let manifest: VaultManifest =
        serde_json::from_str(&manifest_str).map_err(|e| format!("Invalid manifest.json: {}", e))?;

    let mut content_str = String::new();
    {
        let mut entry = archive
            .by_name(&format!("{}content.json", prefix))
            .map_err(|e| format!("Invalid .folium package (missing content.json): {}", e))?;
        entry.read_to_string(&mut content_str).map_err(|e| e.to_string())?;
    }
    let content: VaultContent =
        serde_json::from_str(&content_str).map_err(|e| format!("Invalid content.json: {}", e))?;

    if let Some(dest_dir) = extract_assets_to {
        let assets_prefix = format!("{}assets/", prefix);
        let _ = std::fs::create_dir_all(dest_dir);
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            let name = entry.name().to_string();
            if name.starts_with(&assets_prefix) && !entry.is_dir() {
                if let Some(fname) = Path::new(&name).file_name() {
                    let target = dest_dir.join(fname);
                    if !target.exists() {
                        if let Ok(mut out_f) = std::fs::File::create(&target) {
                            let _ = std::io::copy(&mut entry, &mut out_f);
                        }
                    }
                }
            }
        }
    }

    Ok((manifest, content))
}

fn read_folium_archive(
    folium_path: &Path,
    extract_assets_to: Option<&Path>,
) -> Result<(VaultManifest, VaultContent), String> {
    let file = std::fs::File::open(folium_path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    read_folium_archive_prefixed(&mut archive, "", extract_assets_to)
}

pub fn load_section_from_vault_or_cache(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    topic_id: i64,
    section_type: &str,
) -> Result<String, String> {
    let uuid = get_topic_uuid(conn, topic_id)?;
    let t_dir = topic_uploads_dir(uploads_dir, &uuid);
    let _ = std::fs::create_dir_all(&t_dir);

    let draft_path = draft_file_path(uploads_dir, &uuid);
    if draft_path.exists() {
        if let Ok(raw_draft) = std::fs::read_to_string(&draft_path) {
            if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&raw_draft) {
                if let Some(portable_or_raw) = map.get(section_type) {
                    let (portable, _) =
                        dehydrate_html_and_collect_assets(portable_or_raw, &t_dir, uploads_dir);
                    return Ok(hydrate_html_from_topic_dir(&portable, &t_dir));
                }
                return Ok(String::new());
            }
        }
    }

    if !section_type.ends_with("_STUDY") {
        let v_path = vault_file_path(vault_dir, &uuid);
        if v_path.exists() {
            if let Ok((_manifest, content)) = read_folium_archive(&v_path, Some(&t_dir)) {
                let portable = content.notes.get(section_type).cloned().unwrap_or_default();
                return Ok(hydrate_html_from_topic_dir(&portable, &t_dir));
            }
        }
    }

    // Fallback to SQLite cache if vault file hasn't been written yet
    let cached: Option<String> = conn
        .query_row(
            "SELECT content FROM notes WHERE topic_id = ?1 AND section_type = ?2 LIMIT 1",
            params![topic_id, section_type],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    Ok(hydrate_html_from_topic_dir(&cached.unwrap_or_default(), &t_dir))
}

struct PreparedTopicPackage {
    manifest: VaultManifest,
    content: VaultContent,
    assets: Vec<String>,
    t_dir: PathBuf,
    draft_path: PathBuf,
}

fn prepare_topic_package(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    topic_id: i64,
) -> Result<PreparedTopicPackage, String> {
    let (uuid, name, updated_at, is_mod_col): (String, String, String, i64) = conn
        .query_row(
            "SELECT COALESCE(uuid, ''), name, COALESCE(updated_at, ''), COALESCE(is_module, 0) FROM topics WHERE id = ?1",
            [topic_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| e.to_string())?;
    let has_children: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM topic_hierarchy WHERE parent_id = ?1)",
            [topic_id],
            |r| r.get(0),
        )
        .unwrap_or(false);
    let is_module = is_mod_col != 0 || has_children;
    let uuid = if uuid.trim().is_empty() {
        get_topic_uuid(conn, topic_id)?
    } else {
        uuid
    };

    let t_dir = topic_uploads_dir(uploads_dir, &uuid);
    let _ = std::fs::create_dir_all(&t_dir);

    let draft_path = draft_file_path(uploads_dir, &uuid);
    let v_path = vault_file_path(vault_dir, &uuid);

    // Base notes: draft.json > existing .folium archive > SQLite cache
    let mut raw_notes: HashMap<String, String> = HashMap::new();
    if v_path.exists() {
        if let Ok((_m, c)) = read_folium_archive(&v_path, Some(&t_dir)) {
            raw_notes = c.notes;
        }
    }
    let sqlite_notes = load_all_sections_map_from_sqlite(conn, topic_id)?;
    for (sec, val) in sqlite_notes {
        if !raw_notes.contains_key(&sec) || raw_notes.get(&sec).map(|s| s.is_empty()).unwrap_or(true) {
            raw_notes.insert(sec, val);
        }
    }
    if draft_path.exists() {
        if let Ok(raw_draft) = std::fs::read_to_string(&draft_path) {
            if let Ok(draft_map) = serde_json::from_str::<HashMap<String, String>>(&raw_draft) {
                for (sec, val) in draft_map {
                    raw_notes.insert(sec, val);
                }
            }
        }
    }

    let mut portable_notes = HashMap::new();
    let mut all_assets = HashSet::new();
    for sec in ALL_SECTIONS {
        let raw = raw_notes.get(sec).cloned().unwrap_or_default();
        let (portable, assets) = dehydrate_html_and_collect_assets(&raw, &t_dir, uploads_dir);
        all_assets.extend(assets);
        if !portable.is_empty() {
            portable_notes.insert(sec.to_string(), portable);
        }
    }

    let tags: Vec<String> = conn
        .prepare(
            "SELECT tags.name FROM tags
             JOIN topic_tags ON tags.id = topic_tags.tag_id
             WHERE topic_tags.topic_id = ?1
             ORDER BY tags.name ASC",
        )
        .map_err(|e| e.to_string())?
        .query_map([topic_id], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    let tasks: Vec<VaultTask> = conn
        .prepare("SELECT content, COALESCE(is_completed, 0) FROM tasks WHERE topic_id = ?1 ORDER BY id ASC")
        .map_err(|e| e.to_string())?
        .query_map([topic_id], |r| {
            Ok(VaultTask {
                content: r.get(0)?,
                is_completed: r.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    let references: Vec<VaultReference> = conn
        .prepare(
            "SELECT DISTINCT COALESCE(t.uuid, ''), t.name
             FROM note_references nr
             JOIN notes n ON n.id = nr.note_id
             JOIN topics t ON t.id = nr.referenced_topic_id
             WHERE n.topic_id = ?1 AND t.is_deleted = 0",
        )
        .map_err(|e| e.to_string())?
        .query_map([topic_id], |r| {
            Ok(VaultReference {
                target_uuid: r.get(0)?,
                target_name: r.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    let manifest = VaultManifest {
        format_version: 1,
        uuid,
        name,
        tags,
        references,
        updated_at,
        is_module,
    };

    let content = VaultContent {
        notes: portable_notes,
        tasks,
    };

    let mut sorted_assets: Vec<String> = all_assets.into_iter().collect();
    sorted_assets.sort();

    Ok(PreparedTopicPackage {
        manifest,
        content,
        assets: sorted_assets,
        t_dir,
        draft_path,
    })
}

fn write_package_to_zip(
    zip: &mut ZipWriter<std::fs::File>,
    prefix: &str,
    pkg: &PreparedTopicPackage,
) -> Result<(), String> {
    let json_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let asset_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

    zip.start_file(format!("{}manifest.json", prefix), json_opts)
        .map_err(|e| e.to_string())?;
    let m_bytes = serde_json::to_vec_pretty(&pkg.manifest).map_err(|e| e.to_string())?;
    zip.write_all(&m_bytes).map_err(|e| e.to_string())?;

    zip.start_file(format!("{}content.json", prefix), json_opts)
        .map_err(|e| e.to_string())?;
    let c_bytes = serde_json::to_vec(&pkg.content).map_err(|e| e.to_string())?;
    zip.write_all(&c_bytes).map_err(|e| e.to_string())?;

    for fname in &pkg.assets {
        let asset_file = pkg.t_dir.join(fname);
        if asset_file.exists() && asset_file.is_file() {
            if let Ok(bytes) = std::fs::read(&asset_file) {
                zip.start_file(format!("{}assets/{}", prefix, fname), asset_opts)
                    .map_err(|e| e.to_string())?;
                zip.write_all(&bytes).map_err(|e| e.to_string())?;
            }
        }
    }

    Ok(())
}

pub fn pack_topic_to_path(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    topic_id: i64,
    dest_path: &Path,
    remove_draft_if_vault: bool,
) -> Result<(), String> {
    let pkg = prepare_topic_package(conn, vault_dir, uploads_dir, topic_id)?;

    if let Some(parent) = dest_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let tmp_path = dest_path.with_extension("folium.tmp");
    {
        let file = std::fs::File::create(&tmp_path).map_err(|e| e.to_string())?;
        let mut zip = ZipWriter::new(file);
        write_package_to_zip(&mut zip, "", &pkg)?;
        zip.finish().map_err(|e| e.to_string())?;
    }

    if dest_path.exists() {
        let _ = std::fs::remove_file(dest_path);
    }
    std::fs::rename(&tmp_path, dest_path).map_err(|e| e.to_string())?;

    if remove_draft_if_vault && pkg.draft_path.exists() {
        let _ = std::fs::remove_file(&pkg.draft_path);
    }

    Ok(())
}

fn load_persisted_module_ids(conn: &Connection) -> HashSet<i64> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_state WHERE key = 'notes_module_ids'",
            [],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    raw.and_then(|s| serde_json::from_str::<Vec<i64>>(&s).ok())
        .map(|v| v.into_iter().collect())
        .unwrap_or_default()
}

pub fn pack_module_to_path(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    root_topic_id: i64,
    dest_path: &Path,
) -> Result<(), String> {
    let root_name: String = conn
        .query_row(
            "SELECT name FROM topics WHERE id = ?1 AND is_deleted = 0",
            [root_topic_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    let mut topic_order: HashMap<i64, i64> = HashMap::new();
    let mut db_modules: HashSet<i64> = HashSet::new();
    let mut t_stmt = conn
        .prepare("SELECT id, order_index, COALESCE(is_module, 0) FROM topics WHERE is_deleted = 0 ORDER BY order_index ASC, id ASC")
        .map_err(|e| e.to_string())?;
    let t_rows = t_stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))
        .map_err(|e| e.to_string())?;
    for r in t_rows {
        let (tid, ord, is_mod) = r.map_err(|e| e.to_string())?;
        topic_order.insert(tid, ord);
        if is_mod != 0 {
            db_modules.insert(tid);
        }
    }

    let mut children_map: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut h_stmt = conn
        .prepare(
            "SELECT h.parent_id, h.child_id
             FROM topic_hierarchy h
             JOIN topics t ON t.id = h.child_id
             WHERE t.is_deleted = 0
             ORDER BY t.order_index ASC, t.id ASC",
        )
        .map_err(|e| e.to_string())?;
    let h_rows = h_stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for r in h_rows {
        let (p, c) = r.map_err(|e| e.to_string())?;
        children_map.entry(p).or_default().push(c);
    }

    let mut known_modules = load_persisted_module_ids(conn);
    known_modules.extend(db_modules);
    let mut collected: Vec<(i64, ModuleBundleNode)> = Vec::new();
    let mut seen = HashSet::new();

    fn collect_subtree(
        topic_id: i64,
        parent_index: Option<usize>,
        children_map: &HashMap<i64, Vec<i64>>,
        topic_order: &HashMap<i64, i64>,
        known_modules: &HashSet<i64>,
        seen: &mut HashSet<i64>,
        collected: &mut Vec<(i64, ModuleBundleNode)>,
    ) {
        if !seen.insert(topic_id) {
            return;
        }
        let kids = children_map.get(&topic_id);
        let has_kids = kids.map(|k| !k.is_empty()).unwrap_or(false);
        let is_module =
            parent_index.is_none() || has_kids || known_modules.contains(&topic_id);
        let idx = collected.len();
        collected.push((
            topic_id,
            ModuleBundleNode {
                index: idx,
                parent_index,
                is_module,
                order_index: *topic_order.get(&topic_id).unwrap_or(&0),
            },
        ));
        if let Some(child_ids) = kids {
            for &cid in child_ids {
                collect_subtree(
                    cid,
                    Some(idx),
                    children_map,
                    topic_order,
                    known_modules,
                    seen,
                    collected,
                );
            }
        }
    }

    collect_subtree(
        root_topic_id,
        None,
        &children_map,
        &topic_order,
        &known_modules,
        &mut seen,
        &mut collected,
    );

    let bundle_nodes: Vec<ModuleBundleNode> = collected.iter().map(|(_, n)| n.clone()).collect();
    let bundle_manifest = ModuleBundleManifest {
        format_version: 2,
        root_name,
        nodes: bundle_nodes,
    };

    if let Some(parent) = dest_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let tmp_path = dest_path.with_extension("folium.tmp");
    {
        let file = std::fs::File::create(&tmp_path).map_err(|e| e.to_string())?;
        let mut zip = ZipWriter::new(file);
        let json_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("module.json", json_opts)
            .map_err(|e| e.to_string())?;
        let bm_bytes = serde_json::to_vec_pretty(&bundle_manifest).map_err(|e| e.to_string())?;
        zip.write_all(&bm_bytes).map_err(|e| e.to_string())?;

        for (tid, node) in &collected {
            let pkg = prepare_topic_package(conn, vault_dir, uploads_dir, *tid)?;
            let prefix = format!("nodes/{}/", node.index);
            write_package_to_zip(&mut zip, &prefix, &pkg)?;
        }

        zip.finish().map_err(|e| e.to_string())?;
    }

    if dest_path.exists() {
        let _ = std::fs::remove_file(dest_path);
    }
    std::fs::rename(&tmp_path, dest_path).map_err(|e| e.to_string())?;

    Ok(())
}

pub fn pack_topic_vault(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    topic_id: i64,
) -> Result<(), String> {
    let uuid = get_topic_uuid(conn, topic_id)?;
    let dest = vault_file_path(vault_dir, &uuid);
    pack_topic_to_path(conn, vault_dir, uploads_dir, topic_id, &dest, true)
}

pub fn delete_topic_vault(vault_dir: &Path, uploads_dir: &Path, uuid: &str) {
    if uuid.trim().is_empty() {
        return;
    }
    let vf = vault_file_path(vault_dir, uuid);
    if vf.exists() {
        let _ = std::fs::remove_file(vf);
    }
    let td = topic_uploads_dir(uploads_dir, uuid);
    if td.exists() {
        let _ = std::fs::remove_dir_all(td);
    }
}

fn insert_imported_topic(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    archive: &mut ZipArchive<std::fs::File>,
    prefix: &str,
    fallback_name: &str,
    manifest: &VaultManifest,
    content: &VaultContent,
    parent_id: Option<i64>,
    is_module: bool,
) -> Result<(i64, String, Option<i64>), String> {
    let existing_uuid_conflict: Option<i64> = conn
        .query_row(
            "SELECT id FROM topics WHERE uuid = ?1 LIMIT 1",
            [&manifest.uuid],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let final_uuid = if existing_uuid_conflict.is_some() || manifest.uuid.trim().is_empty() {
        new_uuid()
    } else {
        manifest.uuid.clone()
    };

    let base_name = if manifest.name.trim().is_empty() {
        fallback_name.to_string()
    } else {
        manifest.name.trim().to_string()
    };

    let is_mod_flag: i64 = if is_module { 1 } else { 0 };
    let mut final_name = base_name.clone();
    let mut suffix = 1usize;
    loop {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM topics WHERE name = ?1 AND COALESCE(is_module, 0) = ?2)",
                params![&final_name, is_mod_flag],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !exists {
            break;
        }
        final_name = if suffix == 1 {
            format!("{} (Imported)", base_name)
        } else {
            format!("{} (Imported {})", base_name, suffix)
        };
        suffix += 1;
    }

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

    conn.execute(
        "INSERT INTO topics (name, uuid, is_deleted, order_index, is_module) VALUES (?1, ?2, 0, ?3, ?4)",
        params![final_name, final_uuid, order_index, is_mod_flag],
    )
    .map_err(|e| e.to_string())?;
    let new_topic_id = conn.last_insert_rowid();

    if let Some(pid) = parent_id {
        conn.execute(
            "INSERT OR IGNORE INTO topic_hierarchy (parent_id, child_id) VALUES (?1, ?2)",
            params![pid, new_topic_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("UPDATE topics SET is_module = 1 WHERE id = ?1", [pid])
            .map_err(|e| e.to_string())?;
    }

    let t_dir = topic_uploads_dir(uploads_dir, &final_uuid);
    let _ = read_folium_archive_prefixed(archive, prefix, Some(&t_dir))?;

    let mut notes_note_id: Option<i64> = None;
    for sec in ALL_SECTIONS {
        if let Some(portable) = content.notes.get(sec) {
            let hydrated = hydrate_html_from_topic_dir(portable, &t_dir);
            conn.execute(
                "INSERT INTO notes (topic_id, section_type, content, is_daily) VALUES (?1, ?2, ?3, 0)",
                params![new_topic_id, sec, hydrated],
            )
            .map_err(|e| e.to_string())?;
            if sec == "NOTES" {
                notes_note_id = Some(conn.last_insert_rowid());
            }
        }
    }

    for tag in &manifest.tags {
        let clean = tag.trim().trim_start_matches('#').to_lowercase();
        if clean.is_empty() {
            continue;
        }
        let _ = conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [&clean]);
        if let Ok(tag_id) = conn.query_row("SELECT id FROM tags WHERE name = ?1", [&clean], |r| {
            r.get::<_, i64>(0)
        }) {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO topic_tags (topic_id, tag_id) VALUES (?1, ?2)",
                params![new_topic_id, tag_id],
            );
        }
    }

    for task in &content.tasks {
        let _ = conn.execute(
            "INSERT INTO tasks (topic_id, content, is_completed) VALUES (?1, ?2, ?3)",
            params![new_topic_id, task.content, task.is_completed],
        );
    }

    pack_topic_vault(conn, vault_dir, uploads_dir, new_topic_id)?;
    Ok((new_topic_id, final_name, notes_note_id))
}

fn relink_imported_references(
    conn: &Connection,
    topic_id: i64,
    notes_note_id: Option<i64>,
    references: &[VaultReference],
    uuid_remap: &HashMap<String, i64>,
) -> Result<(), String> {
    if references.is_empty() {
        return Ok(());
    }
    let note_id = match notes_note_id {
        Some(nid) => nid,
        None => {
            conn.execute(
                "INSERT INTO notes (topic_id, section_type, content, is_daily) VALUES (?1, 'NOTES', '', 0)",
                params![topic_id],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        }
    };
    for r in references {
        let target_id: Option<i64> = if !r.target_uuid.trim().is_empty() {
            uuid_remap.get(&r.target_uuid).copied().or_else(|| {
                conn.query_row(
                    "SELECT id FROM topics WHERE uuid = ?1 AND is_deleted = 0 LIMIT 1",
                    [&r.target_uuid],
                    |row| row.get(0),
                )
                .optional()
                .ok()
                .flatten()
            })
        } else {
            None
        }
        .or_else(|| {
            conn.query_row(
                "SELECT id FROM topics WHERE LOWER(name) = LOWER(?1) AND is_deleted = 0 LIMIT 1",
                [&r.target_name],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten()
        });

        if let Some(tid) = target_id {
            let _ = conn.execute(
                "INSERT INTO note_references (note_id, referenced_topic_id) VALUES (?1, ?2)",
                params![note_id, tid],
            );
        }
    }
    Ok(())
}

pub fn import_folium_package_file(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
    src_path: &Path,
    parent_id: Option<i64>,
) -> Result<(i64, String, Vec<i64>), String> {
    let fallback_name = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported Note");

    let file = std::fs::File::open(src_path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;

    let module_json_str: Option<String> = match archive.by_name("module.json") {
        Ok(mut entry) => {
            let mut s = String::new();
            entry.read_to_string(&mut s).map_err(|e| e.to_string())?;
            Some(s)
        }
        Err(_) => None,
    };

    if let Some(raw_module_json) = module_json_str {
        let bundle: ModuleBundleManifest = serde_json::from_str(&raw_module_json)
            .map_err(|e| format!("Invalid module.json: {}", e))?;
        if bundle.nodes.is_empty() {
            return Err("Invalid module package: no nodes found".into());
        }

        let mut idx_to_new_id: HashMap<usize, i64> = HashMap::new();
        let mut uuid_remap: HashMap<String, i64> = HashMap::new();
        let mut imported_module_ids: Vec<i64> = Vec::new();
        let mut pending_refs: Vec<(i64, Option<i64>, Vec<VaultReference>)> = Vec::new();
        let mut root_result: Option<(i64, String)> = None;

        for node in &bundle.nodes {
            let prefix = format!("nodes/{}/", node.index);
            let (manifest, content) = read_folium_archive_prefixed(&mut archive, &prefix, None)?;
            let target_parent = match node.parent_index {
                Some(p_idx) => idx_to_new_id.get(&p_idx).copied(),
                None => parent_id,
            };

            let (new_id, final_name, notes_note_id) = insert_imported_topic(
                conn,
                vault_dir,
                uploads_dir,
                &mut archive,
                &prefix,
                fallback_name,
                &manifest,
                &content,
                target_parent,
                node.is_module,
            )?;

            idx_to_new_id.insert(node.index, new_id);
            if !manifest.uuid.trim().is_empty() {
                uuid_remap.insert(manifest.uuid.clone(), new_id);
            }
            if node.is_module {
                imported_module_ids.push(new_id);
            }
            if !manifest.references.is_empty() {
                pending_refs.push((new_id, notes_note_id, manifest.references));
            }
            if root_result.is_none() {
                root_result = Some((new_id, final_name));
            }
        }

        for (tid, note_id, refs) in pending_refs {
            relink_imported_references(conn, tid, note_id, &refs, &uuid_remap)?;
        }

        let (root_id, root_name) = root_result.ok_or("Empty module package")?;
        return Ok((root_id, root_name, imported_module_ids));
    }

    let (manifest, content) = read_folium_archive_prefixed(&mut archive, "", None)?;
    let (new_topic_id, final_name, notes_note_id) = insert_imported_topic(
        conn,
        vault_dir,
        uploads_dir,
        &mut archive,
        "",
        fallback_name,
        &manifest,
        &content,
        parent_id,
        manifest.is_module,
    )?;
    let empty_map = HashMap::new();
    relink_imported_references(
        conn,
        new_topic_id,
        notes_note_id,
        &manifest.references,
        &empty_map,
    )?;

    let imported_mods = if manifest.is_module {
        vec![new_topic_id]
    } else {
        vec![]
    };
    Ok((new_topic_id, final_name, imported_mods))
}

pub fn migrate_legacy_and_recover_vaults(
    conn: &Connection,
    vault_dir: &Path,
    uploads_dir: &Path,
) -> Result<(), String> {
    let rows: Vec<(i64, String)> = conn
        .prepare("SELECT id, uuid FROM topics WHERE is_deleted = 0")
        .map_err(|e| e.to_string())?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    for (tid, uuid) in rows {
        let vf = vault_file_path(vault_dir, &uuid);
        let df = draft_file_path(uploads_dir, &uuid);
        let needs_pack = !vf.exists() || df.exists();
        if needs_pack {
            let _ = pack_topic_vault(conn, vault_dir, uploads_dir, tid);
        }

        // Prune unreferenced asset files in uploads/<uuid>/ against what is packed in <uuid>.folium
        if vf.exists() {
            if let Ok(file) = std::fs::File::open(&vf) {
                if let Ok(archive) = ZipArchive::new(file) {
                    let active_names: HashSet<String> = archive
                        .file_names()
                        .filter_map(|n| n.strip_prefix("assets/"))
                        .map(|n| n.to_string())
                        .collect();
                    let t_dir = topic_uploads_dir(uploads_dir, &uuid);
                    if let Ok(entries) = std::fs::read_dir(&t_dir) {
                        for entry in entries.flatten() {
                            let p = entry.path();
                            if p.is_file() {
                                if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                                    if fname != "draft.json" && !active_names.contains(fname) {
                                        let _ = std::fs::remove_file(p);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{init_connection, new_uuid, resolve_appdata_paths};

    fn make_temp_env() -> (PathBuf, Connection, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("folium_vault_test_{}", new_uuid()));
        let (db_path, uploads_dir, vault_dir) = resolve_appdata_paths(&root);
        let conn = init_connection(&db_path).expect("init temp db");
        (root, conn, vault_dir, uploads_dir)
    }

    #[test]
    fn sha256_and_base64_decode() {
        let payload = b"Folium-Vault-Asset-123";
        let decoded = decode_base64("Rm9saXVtLVZhdWx0LUFzc2V0LTEyMw==").expect("decode base64");
        assert_eq!(decoded, payload);
        assert_eq!(sha256_hex(payload).len(), 64);
        assert_eq!(sha256_hex(payload), sha256_hex(payload));
        assert!(decode_base64("not_valid!").is_err());
    }

    #[test]
    fn remote_image_urls_stay_remote_while_local_assets_deduplicate() {
        let (root, _conn, _vault_dir, uploads_dir) = make_temp_env();
        let t_dir = topic_uploads_dir(&uploads_dir, "topic-u1");
        std::fs::create_dir_all(&t_dir).unwrap();

        let png_bytes = decode_base64(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        )
        .unwrap();
        let saved_a = store_dedup_image_bytes(&t_dir, &png_bytes, "png").unwrap();
        let saved_b = store_dedup_image_bytes(&t_dir, &png_bytes, "png").unwrap();
        assert_eq!(saved_a, saved_b, "identical image bytes must deduplicate to the same file path");

        let remote = "https://images.openai.com/static-rsc-4/example?purpose=inline";
        let html = format!(
            "<p><img data-local-path=\"{0}\" alt=\"a\" /><img data-local-path=\"{0}\" alt=\"b\" /><img src=\"{1}\" alt=\"remote\" /></p>",
            saved_a.to_string_lossy(),
            remote
        );

        let (portable, assets) = dehydrate_html_and_collect_assets(&html, &t_dir, &uploads_dir);
        assert_eq!(assets.len(), 1, "identical local assets must deduplicate to 1 asset entry");
        assert!(portable.contains("data-folium-asset=\""), "local path must dehydrate to data-folium-asset");
        assert!(portable.contains(remote), "remote URL must stay untouched");

        let hydrated = hydrate_html_from_topic_dir(&portable, &t_dir);
        assert!(hydrated.contains(remote), "remote URL must stay remote after hydrate");
        assert!(hydrated.contains("data-local-path="), "local asset should re-hydrate data-local-path");
        assert!(hydrated.contains("folium-asset://"), "hydrated runtime HTML should expose folium-asset src");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn recursive_module_export_and_import_preserves_hierarchy_sections_and_assets() {
        let (src_root, src_conn, src_vault, src_uploads) = make_temp_env();
        let (dst_root, dst_conn, dst_vault, dst_uploads) = make_temp_env();

        src_conn
            .execute(
                "INSERT INTO topics (id, name, uuid, is_module, order_index) VALUES (1, 'RootMod', 'u-root', 1, 0)",
                [],
            )
            .unwrap();
        src_conn
            .execute(
                "INSERT INTO topics (id, name, uuid, is_module, order_index) VALUES (2, 'ChildMod', 'u-child', 1, 0)",
                [],
            )
            .unwrap();
        src_conn
            .execute(
                "INSERT INTO topics (id, name, uuid, is_module, order_index) VALUES (3, 'LeafNote', 'u-leaf', 0, 0)",
                [],
            )
            .unwrap();
        src_conn
            .execute(
                "INSERT INTO topics (id, name, uuid, is_module, order_index) VALUES (4, 'RootNote', 'u-rnote', 0, 1)",
                [],
            )
            .unwrap();
        src_conn
            .execute(
                "INSERT INTO topic_hierarchy (parent_id, child_id) VALUES (1, 2), (2, 3), (1, 4)",
                [],
            )
            .unwrap();

        let png_bytes = decode_base64(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        )
        .unwrap();
        let leaf_tdir = topic_uploads_dir(&src_uploads, "u-leaf");
        let saved_img = store_dedup_image_bytes(&leaf_tdir, &png_bytes, "png").unwrap();
        let leaf_html = format!(
            "<p>Deep study note</p><img data-local-path=\"{}\" />",
            saved_img.to_string_lossy()
        );
        write_draft_section(&src_conn, &src_uploads, 3, "NOTES", &leaf_html).unwrap();
        write_draft_section(&src_conn, &src_uploads, 3, "QUESTIONS", "<p>Q1?</p>").unwrap();
        write_draft_section(&src_conn, &src_uploads, 1, "NOTES", "<p>Root overview</p>").unwrap();

        src_conn
            .execute(
                "INSERT INTO notes (topic_id, section_type, content) VALUES (3, 'NOTES', ?1), (3, 'QUESTIONS', '<p>Q1?</p>'), (1, 'NOTES', '<p>Root overview</p>')",
                [&leaf_html],
            )
            .unwrap();

        let bundle_path = src_root.join("RootMod.folium");
        pack_module_to_path(&src_conn, &src_vault, &src_uploads, 1, &bundle_path)
            .expect("pack recursive module bundle");
        assert!(bundle_path.exists());

        let (imp_root_id, imp_root_name, imp_mod_ids) =
            import_folium_package_file(&dst_conn, &dst_vault, &dst_uploads, &bundle_path, None)
                .expect("import recursive module bundle");
        assert_eq!(imp_root_name, "RootMod");
        assert_eq!(imp_mod_ids.len(), 2, "both RootMod and ChildMod should be imported as modules");

        let total_topics: i64 = dst_conn
            .query_row("SELECT COUNT(*) FROM topics WHERE is_deleted = 0", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total_topics, 4);

        let imp_leaf_id: i64 = dst_conn
            .query_row("SELECT id FROM topics WHERE name = 'LeafNote' AND is_module = 0", [], |r| r.get(0))
            .unwrap();
        let loaded_leaf = load_section_from_vault_or_cache(
            &dst_conn,
            &dst_vault,
            &dst_uploads,
            imp_leaf_id,
            "NOTES",
        )
        .unwrap();
        assert!(loaded_leaf.contains("Deep study note"), "leaf note content must survive export/import");
        assert!(loaded_leaf.contains("data-local-path="), "imported asset must re-hydrate locally");
        assert!(loaded_leaf.contains("folium-asset://"), "imported asset must use folium-asset URL");

        let loaded_root_ov = load_section_from_vault_or_cache(
            &dst_conn,
            &dst_vault,
            &dst_uploads,
            imp_root_id,
            "NOTES",
        )
        .unwrap();
        assert!(loaded_root_ov.contains("Root overview"));

        let _ = std::fs::remove_dir_all(&src_root);
        let _ = std::fs::remove_dir_all(&dst_root);
    }
}
