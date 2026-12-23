use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::File;
use std::io::Read;
use std::net::Ipv6Addr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use rand::RngCore;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};

pub const MAX_DROP_GRANTS: usize = 32;
pub const DROP_GRANT_TTL: Duration = Duration::from_secs(120);
pub const MAX_DROP_READ_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_DROP_UPLOAD_BYTES: u64 = 100 * 1024 * 1024;
pub const DROP_UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_UPLOAD_RESPONSE_BODY_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DroppedEntryInfo {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub mime_type: String,
    pub is_directory: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DroppedFileBytes {
    pub path: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub bytes_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DropUploadResult {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone)]
struct DropGrant {
    created_at: Instant,
    files: HashSet<PathBuf>,
    directories: HashSet<PathBuf>,
}

#[derive(Debug)]
struct DropGrantStore {
    grants: VecDeque<(String, DropGrant)>,
    max_grants: usize,
    ttl: Duration,
}

impl DropGrantStore {
    fn new(max_grants: usize, ttl: Duration) -> Self {
        Self {
            grants: VecDeque::new(),
            max_grants: max_grants.max(1),
            ttl,
        }
    }

    fn purge_expired(&mut self, now: Instant) {
        self.grants
            .retain(|(_, grant)| now.saturating_duration_since(grant.created_at) < self.ttl);
    }
}

#[derive(Debug, Clone)]
pub struct DropGrantRegistry {
    store: Arc<Mutex<DropGrantStore>>,
    http_client: reqwest::Client,
}

impl Default for DropGrantRegistry {
    fn default() -> Self {
        Self::with_limits(MAX_DROP_GRANTS, DROP_GRANT_TTL)
    }
}

impl DropGrantRegistry {
    pub fn with_limits(max_grants: usize, ttl: Duration) -> Self {
        let http_client = reqwest::Client::builder()
            .timeout(DROP_UPLOAD_TIMEOUT)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() > 5 {
                    attempt.error("Too many upload redirects")
                } else if let Err(reason) = validate_upload_url(attempt.url().as_str()) {
                    attempt.error(reason)
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            store: Arc::new(Mutex::new(DropGrantStore::new(max_grants, ttl))),
            http_client,
        }
    }

    pub fn inspect_entries(paths: &[PathBuf]) -> Vec<DroppedEntryInfo> {
        paths
            .iter()
            .map(|path| inspect_entry(path).0)
            .collect()
    }

    pub fn mint_grant(&self, paths: &[PathBuf]) -> (String, Vec<DroppedEntryInfo>) {
        let mut entries = Vec::with_capacity(paths.len());
        let mut files = HashSet::new();
        let mut directories = HashSet::new();

        for path in paths {
            let (info, canonical_target) = inspect_entry(path);
            if let Some(canon) = canonical_target {
                if info.is_directory {
                    directories.insert(canon);
                } else {
                    files.insert(canon);
                }
            }
            entries.push(info);
        }

        let mut random_bytes = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut random_bytes);
        let drop_id = hex::encode(random_bytes);

        if let Ok(mut guard) = self.store.lock() {
            let now = Instant::now();
            guard.purge_expired(now);
            while guard.grants.len() >= guard.max_grants {
                guard.grants.pop_front();
            }
            guard.grants.push_back((
                drop_id.clone(),
                DropGrant {
                    created_at: now,
                    files,
                    directories,
                },
            ));
        }

        (drop_id, entries)
    }

    pub fn read_granted_file_bytes(
        &self,
        drop_id: &str,
        file_path: &str,
    ) -> Result<DroppedFileBytes, String> {
        let canon_path = self.authorize_file(drop_id, file_path)?;
        let bytes = read_bounded_file(&canon_path, MAX_DROP_READ_BYTES)?;
        let name = entry_name(&canon_path);
        let mime_type = infer_mime_type(&canon_path).to_string();
        let size_bytes = bytes.len() as u64;
        let bytes_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);

        Ok(DroppedFileBytes {
            path: canon_path.to_string_lossy().into_owned(),
            name,
            mime_type,
            size_bytes,
            bytes_base64,
        })
    }

    pub async fn upload_granted_file(
        &self,
        drop_id: &str,
        file_path: &str,
        upload_url: &str,
        method: &str,
        headers: &HashMap<String, String>,
    ) -> Result<DropUploadResult, String> {
        let parsed_url = validate_upload_url(upload_url)?;
        let http_method = parse_upload_method(method)?;
        let header_map = build_upload_headers(headers)?;
        let canon_path = self.authorize_file(drop_id, file_path)?;

        let path_for_read = canon_path.clone();
        let bytes = tokio::task::spawn_blocking(move || {
            read_bounded_file(&path_for_read, MAX_DROP_UPLOAD_BYTES)
        })
        .await
        .map_err(|err| format!("Failed to read dropped file for upload: {err}"))??;

        let response = self
            .http_client
            .request(http_method, parsed_url)
            .timeout(DROP_UPLOAD_TIMEOUT)
            .headers(header_map)
            .body(bytes)
            .send()
            .await
            .map_err(|err| format!("Failed to upload dropped file: {err}"))?;

        let status = response.status().as_u16();
        let body_bytes = response
            .bytes()
            .await
            .map_err(|err| format!("Failed to read upload response body: {err}"))?;
        let truncated = &body_bytes[..body_bytes.len().min(MAX_UPLOAD_RESPONSE_BODY_BYTES)];
        let body = String::from_utf8_lossy(truncated).into_owned();

        Ok(DropUploadResult { status, body })
    }

    fn authorize_file(&self, drop_id: &str, file_path: &str) -> Result<PathBuf, String> {
        let trimmed_id = drop_id.trim();
        if trimmed_id.is_empty() {
            return Err("Missing drop grant ID".to_string());
        }
        let trimmed_path = file_path.trim();
        if trimmed_path.is_empty() {
            return Err("Missing file path".to_string());
        }

        let candidate = Path::new(trimmed_path);
        if let Ok(sym_meta) = std::fs::symlink_metadata(candidate) {
            if sym_meta.is_dir() {
                return Err("Cannot read or upload a directory".to_string());
            }
            if sym_meta.file_type().is_symlink() && !is_symlink_within_parent(candidate) {
                return Err("Symlink points outside dropped target directory".to_string());
            }
        }

        let canon_path = std::fs::canonicalize(candidate)
            .map_err(|err| format!("Failed to resolve dropped file path: {err}"))?;

        let mut guard = self
            .store
            .lock()
            .map_err(|_| "Drop grant registry mutex poisoned".to_string())?;
        let now = Instant::now();
        guard.purge_expired(now);

        let Some((_, grant)) = guard.grants.iter().find(|(id, _)| id == trimmed_id) else {
            return Err("Drop grant not found or expired".to_string());
        };

        if grant.directories.contains(&canon_path) {
            return Err("Cannot read or upload a directory".to_string());
        }
        if !grant.files.contains(&canon_path) {
            return Err("File path is not authorized by this drop grant".to_string());
        }

        Ok(canon_path)
    }
}

pub fn infer_mime_type(path: &Path) -> &'static str {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return "application/octet-stream";
    };
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" => "text/markdown",
        "ts" | "tsx" => "text/typescript",
        "js" | "jsx" => "text/javascript",
        "py" => "text/x-python",
        "rs" => "text/x-rust",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "html" => "text/html",
        "css" => "text/css",
        "yaml" | "yml" => "application/yaml",
        "toml" => "application/toml",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        _ => "application/octet-stream",
    }
}

fn entry_name(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn is_symlink_within_parent(path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    let Ok(canon_parent) = std::fs::canonicalize(parent) else {
        return false;
    };
    let Ok(canon_target) = std::fs::canonicalize(path) else {
        return false;
    };
    canon_target.starts_with(&canon_parent)
}

fn inspect_entry(path: &Path) -> (DroppedEntryInfo, Option<PathBuf>) {
    let display_path = path.to_string_lossy().into_owned();
    let name = entry_name(path);

    let Ok(sym_meta) = std::fs::symlink_metadata(path) else {
        return (
            DroppedEntryInfo {
                path: display_path,
                name,
                size_bytes: 0,
                mime_type: infer_mime_type(path).to_string(),
                is_directory: false,
            },
            None,
        );
    };

    if sym_meta.file_type().is_symlink() {
        if !is_symlink_within_parent(path) {
            return (
                DroppedEntryInfo {
                    path: display_path,
                    name,
                    size_bytes: 0,
                    mime_type: "application/octet-stream".to_string(),
                    is_directory: false,
                },
                None,
            );
        }

        let Ok(target_meta) = std::fs::metadata(path) else {
            return (
                DroppedEntryInfo {
                    path: display_path,
                    name,
                    size_bytes: 0,
                    mime_type: "application/octet-stream".to_string(),
                    is_directory: false,
                },
                None,
            );
        };
        return metadata_to_entry_info(path, display_path, name, &target_meta);
    }

    metadata_to_entry_info(path, display_path, name, &sym_meta)
}

fn metadata_to_entry_info(
    path: &Path,
    display_path: String,
    name: String,
    meta: &std::fs::Metadata,
) -> (DroppedEntryInfo, Option<PathBuf>) {
    if meta.is_dir() {
        let canon = std::fs::canonicalize(path).ok();
        return (
            DroppedEntryInfo {
                path: display_path,
                name,
                size_bytes: 0,
                mime_type: "inode/directory".to_string(),
                is_directory: true,
            },
            canon,
        );
    }

    if meta.is_file() {
        let canon = std::fs::canonicalize(path).ok();
        return (
            DroppedEntryInfo {
                path: display_path,
                name,
                size_bytes: meta.len(),
                mime_type: infer_mime_type(path).to_string(),
                is_directory: false,
            },
            canon,
        );
    }

    (
        DroppedEntryInfo {
            path: display_path,
            name,
            size_bytes: 0,
            mime_type: "application/octet-stream".to_string(),
            is_directory: false,
        },
        None,
    )
}

fn read_bounded_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    let meta =
        std::fs::metadata(path).map_err(|err| format!("Failed to inspect file metadata: {err}"))?;
    if meta.is_dir() {
        return Err("Cannot read or upload a directory".to_string());
    }
    if !meta.is_file() {
        return Err("Path is not a regular file".to_string());
    }
    if meta.len() > max_bytes {
        return Err(format!(
            "File size ({} bytes) exceeds limit of {max_bytes} bytes",
            meta.len()
        ));
    }

    let file = File::open(path).map_err(|err| format!("Failed to open file: {err}"))?;
    let mut bytes = Vec::with_capacity(meta.len().min(max_bytes) as usize);
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Failed to read file: {err}"))?;
    if bytes.len() as u64 > max_bytes {
        return Err(format!("File size exceeds limit of {max_bytes} bytes"));
    }
    Ok(bytes)
}

fn parse_upload_method(method: &str) -> Result<Method, String> {
    match method.trim().to_ascii_uppercase().as_str() {
        "PUT" => Ok(Method::PUT),
        "POST" => Ok(Method::POST),
        other => Err(format!(
            "Unsupported upload HTTP method '{other}'; expected PUT or POST"
        )),
    }
}

fn build_upload_headers(headers: &HashMap<String, String>) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for (key, value) in headers {
        let name = HeaderName::from_bytes(key.trim().as_bytes())
            .map_err(|err| format!("Invalid upload header name '{key}': {err}"))?;
        let val = HeaderValue::from_str(value)
            .map_err(|err| format!("Invalid upload header value for '{key}': {err}"))?;
        map.insert(name, val);
    }
    Ok(map)
}

pub fn validate_upload_url(upload_url: &str) -> Result<Url, String> {
    let trimmed = upload_url.trim();
    if trimmed.is_empty() {
        return Err("Upload URL cannot be empty".to_string());
    }

    let parsed = Url::parse(trimmed).map_err(|err| format!("Invalid upload URL: {err}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(format!(
                "Unsupported upload URL scheme '{scheme}'; only http and https are allowed"
            ));
        }
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Upload URL must not contain embedded credentials".to_string());
    }

    let Some(host) = parsed.host() else {
        return Err("Upload URL must include a host".to_string());
    };

    let ec2_ipv6 = "fd00:ec2::254".parse::<Ipv6Addr>().ok();
    let is_blocked_host = match host {
        url::Host::Domain(domain) => {
            let normalized = domain.trim_end_matches('.').to_ascii_lowercase();
            normalized == "169.254.169.254"
                || normalized == "metadata.google.internal"
                || normalized.ends_with(".metadata.google.internal")
        }
        url::Host::Ipv4(ipv4) => ipv4.is_link_local(),
        url::Host::Ipv6(ipv6) => {
            ec2_ipv6 == Some(ipv6)
                || ipv6
                    .to_ipv4_mapped()
                    .is_some_and(|mapped| mapped.is_link_local())
        }
    };

    if is_blocked_host {
        return Err("Upload URL host is blocked".to_string());
    }

    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after unix epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "orbis-drop-files-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn mint_grant_and_read_bytes_roundtrip() {
        let root = make_temp_dir("mint-and-read");
        let file_path = root.join("hello.txt");
        let payload = b"hello orbis drag drop";
        std::fs::write(&file_path, payload).expect("write test file");

        let registry = DropGrantRegistry::default();
        let (drop_id, entries) = registry.mint_grant(std::slice::from_ref(&file_path));

        assert_eq!(drop_id.len(), 32);
        assert!(drop_id.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "hello.txt");
        assert_eq!(entries[0].size_bytes, payload.len() as u64);
        assert_eq!(entries[0].mime_type, "text/plain");
        assert!(!entries[0].is_directory);

        let read_back = registry
            .read_granted_file_bytes(&drop_id, &file_path.to_string_lossy())
            .expect("granted file read should succeed");
        assert_eq!(read_back.name, "hello.txt");
        assert_eq!(read_back.mime_type, "text/plain");
        assert_eq!(read_back.size_bytes, payload.len() as u64);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&read_back.bytes_base64)
                .expect("valid base64"),
            payload
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn expiry_and_capacity_eviction_enforce_limits() {
        let root = make_temp_dir("eviction");
        let file_path = root.join("sample.json");
        std::fs::write(&file_path, b"{}").expect("write json file");

        let expired_registry = DropGrantRegistry::with_limits(32, Duration::ZERO);
        let (expired_id, _) = expired_registry.mint_grant(std::slice::from_ref(&file_path));
        let err = expired_registry
            .read_granted_file_bytes(&expired_id, &file_path.to_string_lossy())
            .expect_err("expired grant must be rejected");
        assert!(err.contains("expired") || err.contains("not found"));

        let capacity_registry = DropGrantRegistry::default();
        let mut minted_ids = Vec::new();
        for _ in 0..=MAX_DROP_GRANTS {
            let (id, _) = capacity_registry.mint_grant(std::slice::from_ref(&file_path));
            minted_ids.push(id);
        }

        let evicted_id = &minted_ids[0];
        let oldest_retained_id = &minted_ids[1];
        let newest_id = minted_ids.last().expect("newest id");

        assert!(
            capacity_registry
                .read_granted_file_bytes(evicted_id, &file_path.to_string_lossy())
                .is_err()
        );
        assert!(
            capacity_registry
                .read_granted_file_bytes(oldest_retained_id, &file_path.to_string_lossy())
                .is_ok()
        );
        assert!(
            capacity_registry
                .read_granted_file_bytes(newest_id, &file_path.to_string_lossy())
                .is_ok()
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_paths_outside_grant_and_directories() {
        let root = make_temp_dir("reject-outside-and-dir");
        let granted_file = root.join("allowed.md");
        let ungranted_file = root.join("secret.md");
        let dropped_dir = root.join("folder");
        std::fs::write(&granted_file, b"# allowed").expect("write allowed");
        std::fs::write(&ungranted_file, b"# secret").expect("write secret");
        std::fs::create_dir_all(&dropped_dir).expect("create folder");

        let registry = DropGrantRegistry::default();
        let (drop_id, entries) = registry.mint_grant(&[granted_file.clone(), dropped_dir.clone()]);
        assert_eq!(entries.len(), 2);
        assert!(!entries[0].is_directory);
        assert!(entries[1].is_directory);
        assert_eq!(entries[1].mime_type, "inode/directory");

        let outside_err = registry
            .read_granted_file_bytes(&drop_id, &ungranted_file.to_string_lossy())
            .expect_err("ungranted file must be rejected");
        assert!(outside_err.contains("not authorized"));

        let dir_err = registry
            .read_granted_file_bytes(&drop_id, &dropped_dir.to_string_lossy())
            .expect_err("directory read must be rejected");
        assert!(dir_err.contains("directory"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escaping_target_directory() {
        let root = make_temp_dir("symlink-escape");
        let outside_root = make_temp_dir("symlink-outside");
        let outside_file = outside_root.join("outside.txt");
        let escape_link = root.join("escape.txt");
        std::fs::write(&outside_file, b"sensitive").expect("write outside");
        std::os::unix::fs::symlink(&outside_file, &escape_link).expect("create symlink");

        let registry = DropGrantRegistry::default();
        let (drop_id, entries) = registry.mint_grant(std::slice::from_ref(&escape_link));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].size_bytes, 0);
        assert!(!entries[0].is_directory);

        assert!(
            registry
                .read_granted_file_bytes(&drop_id, &escape_link.to_string_lossy())
                .is_err()
        );
        assert!(
            registry
                .read_granted_file_bytes(&drop_id, &outside_file.to_string_lossy())
                .is_err()
        );

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside_root);
    }

    #[test]
    fn rejects_files_larger_than_32_mib_on_read() {
        let root = make_temp_dir("size-cap");
        let oversized_file = root.join("large.bin");
        let file = File::create(&oversized_file).expect("create large file");
        file.set_len(MAX_DROP_READ_BYTES + 1)
            .expect("extend sparse file");

        let registry = DropGrantRegistry::default();
        let (drop_id, _) = registry.mint_grant(std::slice::from_ref(&oversized_file));
        let err = registry
            .read_granted_file_bytes(&drop_id, &oversized_file.to_string_lossy())
            .expect_err("file > 32 MiB must be rejected");
        assert!(err.contains("exceeds limit"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn infers_expected_mime_types_and_fallback() {
        let cases = [
            ("a.png", "image/png"),
            ("a.JPG", "image/jpeg"),
            ("a.jpeg", "image/jpeg"),
            ("a.webp", "image/webp"),
            ("a.gif", "image/gif"),
            ("a.svg", "image/svg+xml"),
            ("a.pdf", "application/pdf"),
            ("a.json", "application/json"),
            ("a.md", "text/markdown"),
            ("a.ts", "text/typescript"),
            ("a.tsx", "text/typescript"),
            ("a.js", "text/javascript"),
            ("a.jsx", "text/javascript"),
            ("a.py", "text/x-python"),
            ("a.rs", "text/x-rust"),
            ("a.txt", "text/plain"),
            ("a.csv", "text/csv"),
            ("a.html", "text/html"),
            ("a.css", "text/css"),
            ("a.yaml", "application/yaml"),
            ("a.yml", "application/yaml"),
            ("a.toml", "application/toml"),
            ("a.xml", "application/xml"),
            ("a.zip", "application/zip"),
            ("a.mp3", "audio/mpeg"),
            ("a.wav", "audio/wav"),
            ("a.m4a", "audio/mp4"),
            ("a.ogg", "audio/ogg"),
            ("a.unknownext", "application/octet-stream"),
            ("noext", "application/octet-stream"),
        ];

        for (name, expected) in cases {
            assert_eq!(infer_mime_type(Path::new(name)), expected, "for {name}");
        }
    }

    #[test]
    fn upload_url_validation_blocks_metadata_hosts_credentials_and_bad_schemes() {
        assert!(validate_upload_url("http://127.0.0.1:3773/api/upload").is_ok());
        assert!(validate_upload_url("https://uploads.example.com/item").is_ok());

        for blocked in [
            "",
            "file:///etc/passwd",
            "ftp://example.com/upload",
            "https://user:pass@example.com/upload",
            "https://user@example.com/upload",
            "http://169.254.169.254/latest/meta-data/",
            "http://169.254.169.254:80/latest/meta-data/",
            "http://0xa9fea9fe/latest/meta-data/",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://metadata.google.internal./computeMetadata/v1/",
            "http://[fd00:ec2::254]/latest/meta-data/",
            "http://[::ffff:169.254.169.254]/latest/meta-data/",
        ] {
            assert!(
                validate_upload_url(blocked).is_err(),
                "expected URL '{blocked}' to be blocked"
            );
        }
    }

    #[test]
    fn upload_granted_file_streams_bytes_and_headers_to_http_server() {
        let rt = tokio::runtime::Runtime::new().expect("create tokio runtime");
        rt.block_on(async {
            let root = make_temp_dir("upload");
            let file_path = root.join("clip.txt");
            let payload = b"upload-payload-123";
            std::fs::write(&file_path, payload).expect("write upload file");

            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind local test listener");
            let addr = listener.local_addr().expect("listener addr");

            let server_task = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.expect("accept connection");
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.expect("read request");
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let resp = "HTTP/1.1 201 Created\r\nContent-Length: 7\r\nConnection: close\r\n\r\nupload1";
                socket.write_all(resp.as_bytes()).await.expect("write response");
                req
            });

            let registry = DropGrantRegistry::default();
            let (drop_id, _) = registry.mint_grant(std::slice::from_ref(&file_path));
            let mut headers = HashMap::new();
            headers.insert("x-upload-token".to_string(), "tok-abc".to_string());

            let result = registry
                .upload_granted_file(
                    &drop_id,
                    &file_path.to_string_lossy(),
                    &format!("http://{addr}/upload"),
                    "POST",
                    &headers,
                )
                .await
                .expect("upload should succeed");

            assert_eq!(result.status, 201);
            assert_eq!(result.body, "upload1");

            let raw_req = server_task.await.expect("join server task");
            assert!(raw_req.starts_with("POST /upload HTTP/1.1"));
            assert!(raw_req.to_ascii_lowercase().contains("x-upload-token: tok-abc"));
            assert!(raw_req.ends_with("upload-payload-123"));

            let _ = std::fs::remove_dir_all(&root);
        });
    }
}
