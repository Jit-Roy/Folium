use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

pub const ANTIGRAVITY_MANIFEST_BASE: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
pub const ANTIGRAVITY_TERMS_URL: &str = "https://antigravity.google/terms";

pub const STATE_KEY_MODE: &str = "ai_agy_mode";
pub const STATE_KEY_PATH: &str = "ai_agy_path";
pub const STATE_KEY_VERSION: &str = "ai_agy_version";
pub const STATE_KEY_CONSENT: &str = "ai_agy_consent_accepted";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseManifest {
    pub version: String,
    pub url: String,
    pub sha512: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BinarySource {
    None,
    Managed,
    Path,
}

#[derive(Debug, Clone)]
pub struct ResolvedBinary {
    pub source: BinarySource,
    pub path: Option<PathBuf>,
    pub version: Option<String>,
    pub path_available: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressPayload {
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub installed_version: Option<String>,
    pub latest_version: String,
    pub update_available: bool,
    pub download_url: String,
}

pub fn ai_root_dir(appdata_dir: &Path) -> PathBuf {
    appdata_dir.join("ai")
}

pub fn managed_binaries_dir(appdata_dir: &Path) -> PathBuf {
    ai_root_dir(appdata_dir).join("agy")
}

pub fn current_platform() -> Result<&'static str, String> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    return Ok("windows_amd64");

    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    return Ok("windows_arm64");

    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return Ok("darwin_amd64");

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return Ok("darwin_arm64");

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        if is_musl_linux() {
            return Ok("linux_amd64_musl");
        }
        return Ok("linux_amd64");
    }

    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        if is_musl_linux() {
            return Ok("linux_arm64_musl");
        }
        return Ok("linux_arm64");
    }

    #[allow(unreachable_code)]
    Err("Unsupported operating system or CPU architecture for Antigravity CLI".into())
}

#[cfg(target_os = "linux")]
fn is_musl_linux() -> bool {
    if Path::new("/lib/libc.musl-x86_64.so.1").exists()
        || Path::new("/lib/libc.musl-aarch64.so.1").exists()
    {
        return true;
    }
    if let Ok(out) = std::process::Command::new("ldd").arg("/bin/ls").output() {
        let combined = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        return combined.contains("musl");
    }
    false
}

pub fn manifest_url_for_platform(platform: &str) -> String {
    format!("{}/{}.json", ANTIGRAVITY_MANIFEST_BASE, platform)
}

pub fn validate_manifest(m: &ReleaseManifest) -> Result<(), String> {
    if m.version.trim().is_empty() {
        return Err("Release manifest missing version".into());
    }
    if !m.url.starts_with("https://") && !m.url.starts_with("http://127.0.0.1") {
        return Err("Release manifest download URL must use HTTPS".into());
    }
    let clean_hash = m.sha512.trim();
    if clean_hash.len() != 128 || !clean_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Release manifest sha512 checksum has invalid format".into());
    }
    Ok(())
}

pub fn compute_sha512_hex<R: Read>(mut reader: R) -> Result<String, String> {
    let mut hasher = Sha512::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn verify_sha512_file(path: &Path, expected_hex: &str) -> Result<(), String> {
    let file = fs::File::open(path).map_err(|e| format!("Cannot open file for checksum: {}", e))?;
    let actual = compute_sha512_hex(file)?;
    let expected = expected_hex.trim().to_ascii_lowercase();
    if actual != expected {
        return Err(format!(
            "SHA-512 checksum verification failed (expected {}, got {})",
            &expected[..12.min(expected.len())],
            &actual[..12.min(actual.len())]
        ));
    }
    Ok(())
}

pub fn extract_tar_gz_binary(archive_path: &Path, dest_path: &Path) -> Result<(), String> {
    let file = fs::File::open(archive_path).map_err(|e| e.to_string())?;
    let gz = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(gz);
    let entries = archive.entries().map_err(|e| e.to_string())?;

    for entry_res in entries {
        let mut entry = entry_res.map_err(|e| e.to_string())?;
        let entry_path = entry.path().map_err(|e| e.to_string())?;
        let file_name = entry_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if file_name == "antigravity" || file_name == "agy" {
            if let Some(parent) = dest_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out = fs::File::create(dest_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            out.sync_all().map_err(|e| e.to_string())?;
            return Ok(());
        }
    }
    Err("Downloaded archive did not contain the 'antigravity' binary".into())
}

pub fn set_executable_permissions(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o755);
        fs::set_permissions(path, perms)
            .map_err(|e| format!("Failed to set executable permissions: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("xattr")
            .args(["-d", "com.apple.quarantine"])
            .arg(path)
            .output();
    }
    #[cfg(windows)]
    {
        let _ = path;
    }
    Ok(())
}

pub fn find_agy_on_path(exclude_dir: Option<&Path>) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    #[cfg(windows)]
    let candidates: &[&str] = &["agy.exe", "agy.cmd", "agy.bat"];
    #[cfg(not(windows))]
    let candidates: &[&str] = &["agy"];

    for dir in std::env::split_paths(&path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        if let Some(excl) = exclude_dir {
            if dir.starts_with(excl) {
                continue;
            }
        }
        for name in candidates {
            let full = dir.join(name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

pub fn sanitize_version_segment(version: &str) -> Result<String, String> {
    let clean: String = version
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect();
    if clean.is_empty() || clean.contains("..") {
        return Err("Invalid release version string".into());
    }
    Ok(clean)
}

pub fn resolve_binary_state(
    appdata_dir: &Path,
    stored_mode: Option<&str>,
    stored_path: Option<&str>,
    stored_version: Option<&str>,
) -> ResolvedBinary {
    let managed_root = managed_binaries_dir(appdata_dir);
    let path_available = find_agy_on_path(Some(&managed_root));

    match stored_mode {
        Some("managed") => {
            if let Some(p_str) = stored_path {
                let p = PathBuf::from(p_str);
                if p.is_file() {
                    return ResolvedBinary {
                        source: BinarySource::Managed,
                        path: Some(p),
                        version: stored_version.map(|s| s.to_string()),
                        path_available,
                    };
                }
            }
        }
        Some("path") => {
            if let Some(p_str) = stored_path {
                let p = PathBuf::from(p_str);
                if p.is_file() {
                    return ResolvedBinary {
                        source: BinarySource::Path,
                        path: Some(p),
                        version: stored_version.map(|s| s.to_string()),
                        path_available,
                    };
                }
            }
            if let Some(ref p) = path_available {
                return ResolvedBinary {
                    source: BinarySource::Path,
                    path: Some(p.clone()),
                    version: None,
                    path_available,
                };
            }
        }
        _ => {}
    }

    ResolvedBinary {
        source: BinarySource::None,
        path: None,
        version: None,
        path_available,
    }
}

pub fn binary_filename() -> &'static str {
    #[cfg(windows)]
    {
        "agy.exe"
    }
    #[cfg(not(windows))]
    {
        "agy"
    }
}

pub async fn fetch_latest_manifest(manifest_url: &str) -> Result<ReleaseManifest, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(manifest_url)
        .send()
        .await
        .map_err(|e| format!("Failed to reach Antigravity release manifest: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Release manifest request failed with HTTP {}",
            resp.status()
        ));
    }
    let manifest: ReleaseManifest = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse release manifest: {}", e))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

pub fn verify_and_install_staging_file(
    staging_file: &Path,
    expected_sha512: &str,
    version_dir: &Path,
    is_tar_gz: bool,
) -> Result<PathBuf, String> {
    if let Err(err) = verify_sha512_file(staging_file, expected_sha512) {
        let _ = fs::remove_file(staging_file);
        return Err(err);
    }

    let final_bin = version_dir.join(binary_filename());
    fs::create_dir_all(version_dir).map_err(|e| {
        let _ = fs::remove_file(staging_file);
        e.to_string()
    })?;

    if is_tar_gz {
        if let Err(err) = extract_tar_gz_binary(staging_file, &final_bin) {
            let _ = fs::remove_file(staging_file);
            let _ = fs::remove_file(&final_bin);
            return Err(err);
        }
        let _ = fs::remove_file(staging_file);
    } else {
        // Retry removing existing binary briefly on Windows while a shutting-down agy process releases handles.
        if final_bin.exists() {
            let mut removed = false;
            for _ in 0..8 {
                if fs::remove_file(&final_bin).is_ok() {
                    removed = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(120));
            }
            if !removed && final_bin.exists() {
                let old_path = version_dir.join(format!("{}.old", binary_filename()));
                let _ = fs::remove_file(&old_path);
                let _ = fs::rename(&final_bin, &old_path);
            }
        }
        if fs::rename(staging_file, &final_bin).is_err() {
            if let Err(e) = fs::copy(staging_file, &final_bin) {
                let _ = fs::remove_file(staging_file);
                return Err(format!("Failed to place binary: {}", e));
            }
            let _ = fs::remove_file(staging_file);
        }
    }

    set_executable_permissions(&final_bin)?;
    Ok(final_bin)
}

pub async fn download_and_install_agy(
    app: Option<&AppHandle>,
    appdata_dir: &Path,
    manifest: &ReleaseManifest,
    cancel_flag: Arc<AtomicBool>,
) -> Result<PathBuf, String> {
    validate_manifest(manifest)?;
    let safe_version = sanitize_version_segment(&manifest.version)?;
    let staging_dir = ai_root_dir(appdata_dir).join("staging");
    fs::create_dir_all(&staging_dir).map_err(|e| e.to_string())?;

    let is_tar_gz = manifest.url.to_ascii_lowercase().contains(".tar.gz");
    let staging_file = staging_dir.join(if is_tar_gz {
        format!("agy-{}.tar.gz.part", safe_version)
    } else {
        format!("agy-{}.part", safe_version)
    });
    if staging_file.exists() {
        let _ = fs::remove_file(&staging_file);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(&manifest.url)
        .send()
        .await
        .map_err(|e| format!("Failed to download Antigravity CLI: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Download failed with HTTP {}",
            resp.status()
        ));
    }

    let total_bytes = resp.content_length();
    let mut file = fs::File::create(&staging_file).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit: u64 = 0;

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(file);
            let _ = fs::remove_file(&staging_file);
            return Err("Download cancelled by user".into());
        }
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&staging_file);
                return Err(format!("Download interrupted: {}", e));
            }
        };
        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&staging_file);
            return Err(format!("Failed writing downloaded file: {}", e));
        }
        downloaded += chunk.len() as u64;
        if let Some(a) = app {
            if downloaded - last_emit >= 65_536 || total_bytes.map(|t| downloaded >= t).unwrap_or(false)
            {
                last_emit = downloaded;
                let percent = total_bytes.map(|t| {
                    if t == 0 {
                        100
                    } else {
                        ((downloaded as f64 / t as f64) * 100.0).min(100.0).round() as u8
                    }
                });
                let _ = a.emit_to(
                    "main",
                    "ai://download-progress",
                    DownloadProgressPayload {
                        downloaded_bytes: downloaded,
                        total_bytes,
                        percent,
                        version: manifest.version.clone(),
                    },
                );
            }
        }
    }

    file.flush().map_err(|e| e.to_string())?;
    drop(file);

    if cancel_flag.load(Ordering::Relaxed) {
        let _ = fs::remove_file(&staging_file);
        return Err("Download cancelled by user".into());
    }

    let version_dir = managed_binaries_dir(appdata_dir).join(&safe_version);
    verify_and_install_staging_file(&staging_file, &manifest.sha512, &version_dir, is_tar_gz)
}

pub fn delete_managed_binaries(appdata_dir: &Path) -> Result<(), String> {
    let managed = managed_binaries_dir(appdata_dir);
    if managed.exists() {
        fs::remove_dir_all(&managed)
            .map_err(|e| format!("Failed to delete managed Antigravity CLI: {}", e))?;
    }
    let staging = ai_root_dir(appdata_dir).join("staging");
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha512_checksum_verifies_valid_and_deletes_corrupted_staging() {
        let tmp = std::env::temp_dir().join(format!("folium_ai_chk_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let payload = b"official-agy-binary-bytes-1.6.0";
        let valid_hash = compute_sha512_hex(&payload[..]).unwrap();

        // 1. Tampered payload must fail AND delete staging file
        let bad_staging = tmp.join("bad.part");
        fs::write(&bad_staging, b"tampered-bytes").unwrap();
        let ver_dir = tmp.join("ver_bad");
        let err = verify_and_install_staging_file(&bad_staging, &valid_hash, &ver_dir, false)
            .unwrap_err();
        assert!(err.contains("checksum verification failed"), "err={}", err);
        assert!(!bad_staging.exists(), "corrupted staging file must be deleted");
        assert!(!ver_dir.join(binary_filename()).exists(), "invalid binary must not be installed");

        // 2. Valid payload must verify case-insensitively and install cleanly
        let good_staging = tmp.join("good.part");
        fs::write(&good_staging, payload).unwrap();
        let ok_dir = tmp.join("ver_ok");
        let installed = verify_and_install_staging_file(
            &good_staging,
            &valid_hash.to_ascii_uppercase(),
            &ok_dir,
            false,
        )
        .unwrap();
        assert!(installed.is_file());
        assert_eq!(fs::read(&installed).unwrap(), payload);
        assert!(!good_staging.exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_manifest_rejects_bad_urls_and_short_hashes() {
        let valid_sha = "a".repeat(128);
        let ok = ReleaseManifest {
            version: "1.6.0".into(),
            url: "https://storage.googleapis.com/antigravity-public/test.exe".into(),
            sha512: valid_sha.clone(),
        };
        assert!(validate_manifest(&ok).is_ok());

        let http_bad = ReleaseManifest {
            url: "http://evil.example.com/agy.exe".into(),
            ..ok.clone()
        };
        assert!(validate_manifest(&http_bad).is_err());

        let short_hash = ReleaseManifest {
            sha512: "deadbeef".into(),
            ..ok
        };
        assert!(validate_manifest(&short_hash).is_err());
    }
}
