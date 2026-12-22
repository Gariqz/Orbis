use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

const GITHUB_LATEST_RELEASE_URL: &str = "https://api.github.com/repos/Gariqz/Orbis/releases/latest";
const RELEASE_CHECK_TIMEOUT: Duration = Duration::from_secs(8);
const RELEASE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_RELEASE_NOTE_ITEMS: usize = 20;
pub const MAX_UPDATE_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const MAX_CHECKSUM_DOWNLOAD_BYTES: u64 = 1024 * 1024;
const MAX_ASSET_FILENAME_CHARS: usize = 160;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(200);
pub const EXPECTED_MACOS_BUNDLE_ID: &str = "com.t3tools.t3code.tauri";
const MACOS_DEFAULT_APP_PATH: &str = "/Applications/Orbis.app";
const MACOS_APPLICATIONS_DIR: &str = "/Applications";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallAssetOutcome {
    AtomicSwapLaunched,
    ExternalInstallerOpened,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TauriUpdateReleaseNote {
    pub version: String,
    pub items: Vec<String>,
    pub total_items: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub released_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intro: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TauriUpdateState {
    pub enabled: bool,
    pub status: String,
    pub channel: String,
    pub current_version: String,
    pub host_arch: String,
    pub app_arch: String,
    pub running_under_arm64_translation: bool,
    pub available_version: Option<String>,
    pub downloaded_version: Option<String>,
    pub release_notes: Vec<TauriUpdateReleaseNote>,
    pub omitted_release_count: usize,
    pub download_percent: Option<f64>,
    pub checked_at: Option<String>,
    pub message: Option<String>,
    pub error_context: Option<String>,
    pub can_retry: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TauriUpdateActionResult {
    pub accepted: bool,
    pub completed: bool,
    pub state: TauriUpdateState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReleaseAssetInfo {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct TauriUpdaterRuntime {
    pub state: TauriUpdateState,
    pub available_asset_url: Option<String>,
    pub available_asset_name: Option<String>,
    pub available_checksum_url: Option<String>,
    pub available_checksum_name: Option<String>,
    pub available_checksum_urls: Vec<String>,
    pub downloaded_path: Option<PathBuf>,
}

impl TauriUpdaterRuntime {
    pub fn initial(current_version: &str, arch: &str) -> Self {
        Self {
            state: TauriUpdateState::initial(current_version, arch),
            available_asset_url: None,
            available_asset_name: None,
            available_checksum_url: None,
            available_checksum_name: None,
            available_checksum_urls: Vec::new(),
            downloaded_path: None,
        }
    }

    pub fn begin_check(&mut self) -> TauriUpdateState {
        let next = self.state.checking_from();
        self.state = next.clone();
        next
    }

    pub fn apply_check_result(
        &mut self,
        next_state: TauriUpdateState,
        asset: Option<ReleaseAssetInfo>,
    ) -> TauriUpdateState {
        self.apply_check_result_with_assets(next_state, asset, None)
    }

    pub fn apply_check_result_with_assets(
        &mut self,
        next_state: TauriUpdateState,
        asset: Option<ReleaseAssetInfo>,
        checksum_asset: Option<ReleaseAssetInfo>,
    ) -> TauriUpdateState {
        self.apply_check_result_with_checksums(
            next_state,
            asset,
            checksum_asset.into_iter().collect(),
        )
    }

    pub fn apply_check_result_with_checksums(
        &mut self,
        next_state: TauriUpdateState,
        asset: Option<ReleaseAssetInfo>,
        checksum_candidates: Vec<ReleaseAssetInfo>,
    ) -> TauriUpdateState {
        if next_state.status == "available" {
            let same_downloaded = self.state.status == "downloaded"
                && self.state.downloaded_version.is_some()
                && self.state.downloaded_version == next_state.available_version
                && self.downloaded_path.as_ref().is_some_and(|p| p.is_file());

            if let Some(matched) = asset {
                self.available_asset_url = Some(matched.browser_download_url);
                self.available_asset_name = Some(matched.name);
            } else {
                self.available_asset_url = None;
                self.available_asset_name = None;
            }

            let mut urls = Vec::new();
            let mut primary_name = None;
            for candidate in checksum_candidates {
                let url = candidate.browser_download_url.trim().to_string();
                if url.is_empty() || urls.contains(&url) {
                    continue;
                }
                if primary_name.is_none() {
                    primary_name = Some(candidate.name);
                }
                urls.push(url);
            }
            self.available_checksum_url = urls.first().cloned();
            self.available_checksum_name = primary_name;
            self.available_checksum_urls = urls;

            if same_downloaded {
                self.state.available_version = next_state.available_version;
                self.state.release_notes = next_state.release_notes;
                self.state.omitted_release_count = next_state.omitted_release_count;
                self.state.checked_at = next_state.checked_at;
                self.state.message = None;
                self.state.error_context = None;
                self.state.can_retry = false;
            } else {
                self.state = next_state;
                self.downloaded_path = None;
            }
        } else {
            self.state = next_state;
            if self.state.status != "error" {
                self.available_asset_url = None;
                self.available_asset_name = None;
                self.available_checksum_url = None;
                self.available_checksum_name = None;
                self.available_checksum_urls.clear();
                self.downloaded_path = None;
            }
        }

        self.state.clone()
    }

    pub fn begin_download(
        &mut self,
    ) -> Result<(String, String, String, Option<String>), TauriUpdateState> {
        let can_download = self.state.status == "available"
            || (self.state.status == "error"
                && self.state.error_context.as_deref() == Some("download")
                && self.state.available_version.is_some());

        if !can_download {
            return Err(self.state.clone());
        }

        let Some(version) = self.state.available_version.clone() else {
            return Err(self.state.clone());
        };

        let (Some(url), Some(name)) = (
            self.available_asset_url.clone(),
            self.available_asset_name.clone(),
        ) else {
            let failed = self.finish_download_error(
                "No compatible release installer asset was found for this platform",
            );
            return Err(failed);
        };

        let checksum_url = self.available_checksum_url.clone();

        self.state.status = "downloading".to_string();
        self.state.download_percent = Some(0.0);
        self.state.message = None;
        self.state.error_context = None;
        self.state.can_retry = false;
        self.downloaded_path = None;

        Ok((version, url, name, checksum_url))
    }

    pub fn update_download_progress(&mut self, percent: f64) -> TauriUpdateState {
        if self.state.status == "downloading" {
            let rounded = (percent.clamp(0.0, 100.0) * 10.0).round() / 10.0;
            self.state.download_percent = Some(rounded);
        }
        self.state.clone()
    }

    pub fn finish_download_success(&mut self, version: &str, path: PathBuf) -> TauriUpdateState {
        self.state.status = "downloaded".to_string();
        self.state.downloaded_version = Some(version.to_string());
        self.state.download_percent = Some(100.0);
        self.state.message = None;
        self.state.error_context = None;
        self.state.can_retry = false;
        self.downloaded_path = Some(path);
        self.state.clone()
    }

    pub fn finish_download_error(&mut self, message: impl Into<String>) -> TauriUpdateState {
        self.state.status = "error".to_string();
        self.state.download_percent = None;
        self.state.message = Some(message.into());
        self.state.error_context = Some("download".to_string());
        self.state.can_retry = true;
        self.downloaded_path = None;
        self.state.clone()
    }

    pub fn mark_install_error(&mut self, message: impl Into<String>) -> TauriUpdateState {
        self.state.status = "error".to_string();
        self.state.message = Some(message.into());
        self.state.error_context = Some("install".to_string());
        self.state.can_retry = self.downloaded_path.is_some();
        self.state.clone()
    }
}

impl TauriUpdateState {
    pub fn initial(current_version: &str, arch: &str) -> Self {
        Self {
            enabled: true,
            status: "idle".to_string(),
            channel: "latest".to_string(),
            current_version: normalize_version(current_version),
            host_arch: arch.to_string(),
            app_arch: arch.to_string(),
            running_under_arm64_translation: false,
            available_version: None,
            downloaded_version: None,
            release_notes: Vec::new(),
            omitted_release_count: 0,
            download_percent: None,
            checked_at: None,
            message: None,
            error_context: None,
            can_retry: false,
        }
    }

    pub fn checking_from(&self) -> Self {
        let mut next = self.clone();
        next.enabled = true;
        next.status = "checking".to_string();
        next.message = None;
        next.error_context = None;
        next.can_retry = false;
        next
    }

    pub fn up_to_date(current_version: &str, arch: &str, checked_at: Option<String>) -> Self {
        let mut state = Self::initial(current_version, arch);
        state.status = "up-to-date".to_string();
        state.checked_at = checked_at;
        state
    }

    pub fn error(
        current_version: &str,
        arch: &str,
        message: impl Into<String>,
        checked_at: Option<String>,
    ) -> Self {
        let mut state = Self::initial(current_version, arch);
        state.status = "error".to_string();
        state.checked_at = checked_at;
        state.message = Some(message.into());
        state.error_context = Some("check".to_string());
        state.can_retry = true;
        state
    }
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim()
        .strip_prefix('v')
        .or_else(|| raw.trim().strip_prefix('V'))
        .unwrap_or_else(|| raw.trim())
        .to_string()
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let normalized = normalize_version(raw);
    let core = normalized.split(['-', '+']).next()?.trim();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver(current), parse_semver(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

pub fn sanitize_asset_filename(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.starts_with('.')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.len() > MAX_ASSET_FILENAME_CHARS
    {
        return None;
    }

    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }

    Some(trimmed.to_string())
}

pub fn validate_download_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Download URL cannot be empty".to_string());
    }

    let parsed =
        reqwest::Url::parse(trimmed).map_err(|err| format!("Invalid download URL: {err}"))?;
    if parsed.scheme() != "https" {
        return Err(format!(
            "Unsupported download URL scheme '{}'; only https is allowed",
            parsed.scheme()
        ));
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Download URL must not contain embedded credentials".to_string());
    }

    let host = parsed
        .host_str()
        .map(str::to_ascii_lowercase)
        .filter(|h| !h.is_empty() && !h.ends_with('.'))
        .ok_or_else(|| "Download URL is missing a valid host".to_string())?;

    let is_allowed_host = host == "github.com"
        || host == "objects.githubusercontent.com"
        || host == "release-assets.githubusercontent.com"
        || (host.ends_with(".githubusercontent.com")
            && host.len() > ".githubusercontent.com".len());

    if !is_allowed_host {
        return Err(format!("Untrusted update download host '{host}'"));
    }

    Ok(parsed)
}

pub fn select_release_asset(
    assets: &[ReleaseAssetInfo],
    os: &str,
    arch: &str,
) -> Option<ReleaseAssetInfo> {
    let valid_assets: Vec<&ReleaseAssetInfo> = assets
        .iter()
        .filter(|asset| !asset.name.trim().is_empty() && !asset.browser_download_url.trim().is_empty())
        .collect();

    let os_norm = os.trim().to_ascii_lowercase();
    let arch_norm = arch.trim().to_ascii_lowercase();

    let find_matching = |predicate: &dyn Fn(&str) -> bool| -> Option<ReleaseAssetInfo> {
        valid_assets
            .iter()
            .find(|asset| predicate(&asset.name))
            .map(|asset| (*asset).clone())
    };

    match os_norm.as_str() {
        "macos" | "darwin" => match arch_norm.as_str() {
            "arm64" | "aarch64" => find_matching(&|name| {
                name.starts_with("Orbis-Rust-") && name.to_ascii_lowercase().ends_with("-arm64.dmg")
            })
            .or_else(|| {
                find_matching(&|name| name.to_ascii_lowercase().ends_with("-arm64.dmg"))
            })
            .or_else(|| find_matching(&|name| name.to_ascii_lowercase().ends_with(".dmg"))),
            "x86_64" | "x64" => find_matching(&|name| {
                let lower = name.to_ascii_lowercase();
                lower.starts_with("orbis-rust-")
                    && (lower.ends_with("-x64.dmg") || lower.ends_with("-x86_64.dmg"))
            })
            .or_else(|| {
                find_matching(&|name| {
                    let lower = name.to_ascii_lowercase();
                    lower.ends_with("-x64.dmg") || lower.ends_with("-x86_64.dmg")
                })
            })
            .or_else(|| find_matching(&|name| name.to_ascii_lowercase().ends_with(".dmg"))),
            _ => find_matching(&|name| name.to_ascii_lowercase().ends_with(".dmg")),
        },
        "linux" => find_matching(&|name| name.to_ascii_lowercase().ends_with(".appimage"))
            .or_else(|| find_matching(&|name| name.to_ascii_lowercase().ends_with(".deb"))),
        "windows" | "win32" => {
            let is_arm64_name = |lower: &str| lower.contains("arm64") || lower.contains("aarch64");
            let is_x64_name = |lower: &str| lower.contains("x64") || lower.contains("x86_64");
            let select_by_ext = |filter: &dyn Fn(&str) -> bool| -> Option<ReleaseAssetInfo> {
                for ext in ["-setup.exe", ".exe", ".msi"] {
                    if let Some(matched) = find_matching(&|name| {
                        let lower = name.to_ascii_lowercase();
                        lower.ends_with(ext) && filter(&lower)
                    }) {
                        return Some(matched);
                    }
                }
                None
            };

            if matches!(arch_norm.as_str(), "arm64" | "aarch64") {
                select_by_ext(&|lower| lower.starts_with("orbis-rust-") && is_arm64_name(lower))
                    .or_else(|| select_by_ext(&|lower| is_arm64_name(lower)))
                    .or_else(|| select_by_ext(&|lower| !is_x64_name(lower)))
            } else {
                select_by_ext(&|lower| lower.starts_with("orbis-rust-") && is_x64_name(lower))
                    .or_else(|| select_by_ext(&|lower| is_x64_name(lower)))
                    .or_else(|| select_by_ext(&|lower| !is_arm64_name(lower)))
            }
        }
        _ => None,
    }
}

fn strip_installer_extension(name: &str) -> &str {
    for suffix in ["-setup.exe", ".appimage", ".dmg", ".exe", ".msi", ".deb"] {
        if name.len() > suffix.len()
            && name[name.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
        {
            return &name[..name.len() - suffix.len()];
        }
    }
    name
}

fn checksum_matches_os(lower: &str, os_norm: &str) -> Option<bool> {
    let mentions_macos = lower.contains("macos") || lower.contains("darwin");
    let mentions_linux = lower.contains("linux");
    let mentions_windows = lower.contains("windows") || lower.contains("win32");
    if !mentions_macos && !mentions_linux && !mentions_windows {
        return None;
    }
    let matched = match os_norm {
        "macos" | "darwin" => mentions_macos,
        "linux" => mentions_linux,
        "windows" | "win32" => mentions_windows,
        _ => false,
    };
    Some(matched)
}

fn checksum_matches_arch(lower: &str, arch_norm: &str) -> Option<bool> {
    let mentions_arm64 = lower.contains("arm64") || lower.contains("aarch64");
    let mentions_x64 =
        lower.contains("x64") || lower.contains("x86_64") || lower.contains("amd64");
    if !mentions_arm64 && !mentions_x64 {
        return None;
    }
    let matched = if matches!(arch_norm, "arm64" | "aarch64") {
        mentions_arm64
    } else if matches!(arch_norm, "x64" | "x86_64" | "amd64") {
        mentions_x64
    } else {
        false
    };
    Some(matched)
}

pub fn select_checksum_candidates(
    assets: &[ReleaseAssetInfo],
    os: &str,
    arch: &str,
    installer_name: Option<&str>,
) -> Vec<ReleaseAssetInfo> {
    let candidates: Vec<&ReleaseAssetInfo> = assets
        .iter()
        .filter(|asset| {
            let trimmed = asset.name.trim();
            !trimmed.is_empty()
                && !asset.browser_download_url.trim().is_empty()
                && trimmed.to_ascii_lowercase().ends_with("sha256sums.txt")
        })
        .collect();

    if candidates.is_empty() {
        return Vec::new();
    }

    let os_norm = os.trim().to_ascii_lowercase();
    let arch_norm = arch.trim().to_ascii_lowercase();
    let mut ordered = Vec::new();
    let mut seen_urls = std::collections::HashSet::new();

    let mut push_unique = |asset: &ReleaseAssetInfo| {
        if seen_urls.insert(asset.browser_download_url.trim().to_string()) {
            ordered.push(asset.clone());
        }
    };

    // 1. Installer stem prefix match (without conflicting OS or arch)
    if let Some(inst_stem) = installer_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(strip_installer_extension)
    {
        let stem_lower = inst_stem.to_ascii_lowercase();
        for asset in &candidates {
            let lower = asset.name.trim().to_ascii_lowercase();
            if lower.starts_with(&stem_lower)
                && checksum_matches_os(&lower, &os_norm) != Some(false)
                && checksum_matches_arch(&lower, &arch_norm) != Some(false)
            {
                push_unique(asset);
            }
        }
    }

    // 2. Platform + arch specific `*SHA256SUMS.txt`
    for asset in &candidates {
        let lower = asset.name.trim().to_ascii_lowercase();
        if checksum_matches_os(&lower, &os_norm) == Some(true)
            && checksum_matches_arch(&lower, &arch_norm) == Some(true)
        {
            push_unique(asset);
        }
    }

    // 3. OS-specific `*SHA256SUMS.txt` (without conflicting arch)
    for asset in &candidates {
        let lower = asset.name.trim().to_ascii_lowercase();
        if checksum_matches_os(&lower, &os_norm) == Some(true)
            && checksum_matches_arch(&lower, &arch_norm) != Some(false)
        {
            push_unique(asset);
        }
    }

    // 4. Combined `SHA256SUMS.txt`
    for asset in &candidates {
        if asset.name.trim().eq_ignore_ascii_case("SHA256SUMS.txt") {
            push_unique(asset);
        }
    }

    // 5. Any remaining `*SHA256SUMS.txt` without conflicting OS or arch
    for asset in &candidates {
        let lower = asset.name.trim().to_ascii_lowercase();
        if checksum_matches_os(&lower, &os_norm) != Some(false)
            && checksum_matches_arch(&lower, &arch_norm) != Some(false)
        {
            push_unique(asset);
        }
    }

    ordered
}

pub fn select_checksum_asset(
    assets: &[ReleaseAssetInfo],
    os: &str,
    arch: &str,
    installer_name: Option<&str>,
) -> Option<ReleaseAssetInfo> {
    select_checksum_candidates(assets, os, arch, installer_name)
        .into_iter()
        .next()
}

fn is_valid_sha256_hex(raw: &str) -> bool {
    raw.len() == 64 && raw.bytes().all(|b| b.is_ascii_hexdigit())
}

fn checksum_entry_matches_asset(entry_name: &str, asset_name: &str) -> bool {
    let cleaned_entry = entry_name
        .trim()
        .trim_start_matches('*')
        .trim_start_matches("./")
        .trim_start_matches(".\\");
    if cleaned_entry == asset_name {
        return true;
    }
    let basename = cleaned_entry
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(cleaned_entry);
    basename == asset_name
}

pub fn parse_sha256_for_asset(sums_text: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.trim();
    if target.is_empty() {
        return None;
    }

    for raw_line in sums_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }

        // BSD style: SHA256 (<filename>) = <64hex>
        if let Some(rest) = line.strip_prefix("SHA256") {
            let rest = rest.trim_start();
            if let Some(after_open) = rest.strip_prefix('(')
                && let Some((name_part, hash_part)) = after_open.split_once(")")
            {
                let hash = hash_part.trim().strip_prefix('=').map(str::trim).unwrap_or("");
                if is_valid_sha256_hex(hash) && checksum_entry_matches_asset(name_part, target) {
                    return Some(hash.to_ascii_lowercase());
                }
            }
            continue;
        }

        // Standard style: <64hex>  <filename> or <64hex> *<filename>
        let Some((hash, rest)) = line.split_once(char::is_whitespace) else {
            continue;
        };
        if !is_valid_sha256_hex(hash) {
            continue;
        }
        let file_part = rest.trim_start();
        if file_part.is_empty() {
            continue;
        }
        if checksum_entry_matches_asset(file_part, target) {
            return Some(hash.to_ascii_lowercase());
        }
    }

    None
}

pub fn verify_sha256_digest(expected_hex: &str, actual_hex: &str) -> Result<(), String> {
    let expected = expected_hex.trim().to_ascii_lowercase();
    let actual = actual_hex.trim().to_ascii_lowercase();
    if !is_valid_sha256_hex(&expected) {
        return Err("Expected SHA-256 digest is invalid".to_string());
    }
    if !is_valid_sha256_hex(&actual) {
        return Err("Computed SHA-256 digest is invalid".to_string());
    }
    if expected != actual {
        return Err(format!(
            "Update checksum verification failed (expected {expected}, got {actual})"
        ));
    }
    Ok(())
}

pub fn verify_bytes_sha256(bytes: &[u8], expected_hex: &str) -> Result<(), String> {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let actual_hex = hex::encode(hasher.finalize());
    verify_sha256_digest(expected_hex, &actual_hex)
}

fn summarize_release_notes(
    version: &str,
    body_text: &str,
    released_at: Option<String>,
) -> Vec<TauriUpdateReleaseNote> {
    let all_items: Vec<String> = body_text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| {
            line.strip_prefix("- ")
                .or_else(|| line.strip_prefix("* "))
                .or_else(|| line.strip_prefix("+ "))
                .unwrap_or(line)
                .trim()
                .to_string()
        })
        .filter(|line| !line.is_empty())
        .collect();

    if all_items.is_empty() {
        return Vec::new();
    }

    let total_items = all_items.len();
    let items: Vec<String> = all_items.into_iter().take(MAX_RELEASE_NOTE_ITEMS).collect();

    vec![TauriUpdateReleaseNote {
        version: version.to_string(),
        items,
        total_items,
        released_at,
        intro: None,
        stats: None,
        footer: None,
    }]
}

fn now_iso8601() -> String {
    utc_timestamp_iso8601(SystemTime::now())
}

fn utc_timestamp_iso8601(now: SystemTime) -> String {
    let secs = now
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let day_secs = secs % 86_400;
    let hour = day_secs / 3_600;
    let minute = (day_secs % 3_600) / 60;
    let second = day_secs % 60;

    // Howard Hinnant civil_from_days algorithm (UTC).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn extract_release_assets(body: &Value) -> Vec<ReleaseAssetInfo> {
    body.get("assets")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| serde_json::from_value::<ReleaseAssetInfo>(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_github_release_payload(
    current_version: &str,
    arch: &str,
    body: &Value,
) -> Result<TauriUpdateState, String> {
    let (state, _) =
        parse_github_release_payload_with_asset(current_version, std::env::consts::OS, arch, body)?;
    Ok(state)
}

pub fn parse_github_release_payload_with_asset(
    current_version: &str,
    os: &str,
    arch: &str,
    body: &Value,
) -> Result<(TauriUpdateState, Option<ReleaseAssetInfo>), String> {
    let (state, installer, _checksum) =
        parse_github_release_payload_with_assets(current_version, os, arch, body)?;
    Ok((state, installer))
}

pub fn parse_github_release_payload_with_assets(
    current_version: &str,
    os: &str,
    arch: &str,
    body: &Value,
) -> Result<(TauriUpdateState, Option<ReleaseAssetInfo>, Option<ReleaseAssetInfo>), String> {
    let raw_tag = body
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub release payload missing tag_name".to_string())?;

    let candidate_version = normalize_version(raw_tag);
    if parse_semver(&candidate_version).is_none() {
        return Err(format!("Invalid release tag semver: {raw_tag}"));
    }

    let checked_at = Some(now_iso8601());
    if !is_newer_version(current_version, &candidate_version) {
        return Ok((
            TauriUpdateState::up_to_date(current_version, arch, checked_at),
            None,
            None,
        ));
    }

    let notes_body = body.get("body").and_then(|v| v.as_str()).unwrap_or("");
    let released_at = body
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut state = TauriUpdateState::initial(current_version, arch);
    state.status = "available".to_string();
    state.available_version = Some(candidate_version.clone());
    state.release_notes = summarize_release_notes(&candidate_version, notes_body, released_at);
    state.checked_at = checked_at;

    let assets = extract_release_assets(body);
    let selected_asset = select_release_asset(&assets, os, arch);
    let selected_checksum = select_checksum_asset(
        &assets,
        os,
        arch,
        selected_asset.as_ref().map(|a| a.name.as_str()),
    );

    Ok((state, selected_asset, selected_checksum))
}

pub async fn check_github_release_update(
    client: &reqwest::Client,
    current_version: &str,
    arch: &str,
) -> (TauriUpdateState, Option<ReleaseAssetInfo>, Option<ReleaseAssetInfo>) {
    let checked_at = Some(now_iso8601());
    let user_agent = format!("Orbis-Desktop/{}", normalize_version(current_version));

    let response = match client
        .get(GITHUB_LATEST_RELEASE_URL)
        .timeout(RELEASE_CHECK_TIMEOUT)
        .header(reqwest::header::USER_AGENT, user_agent)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            return (
                TauriUpdateState::error(
                    current_version,
                    arch,
                    format!("Failed to check for updates: {err}"),
                    checked_at,
                ),
                None,
                None,
            );
        }
    };

    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return (
            TauriUpdateState::up_to_date(current_version, arch, checked_at),
            None,
            None,
        );
    }

    if !status.is_success() {
        return (
            TauriUpdateState::error(
                current_version,
                arch,
                format!("Update check failed with HTTP {}", status.as_u16()),
                checked_at,
            ),
            None,
            None,
        );
    }

    let payload = match response.json::<Value>().await {
        Ok(json) => json,
        Err(err) => {
            return (
                TauriUpdateState::error(
                    current_version,
                    arch,
                    format!("Invalid update response JSON: {err}"),
                    checked_at,
                ),
                None,
                None,
            );
        }
    };

    match parse_github_release_payload_with_assets(
        current_version,
        std::env::consts::OS,
        arch,
        &payload,
    ) {
        Ok(result) => result,
        Err(err) => (
            TauriUpdateState::error(current_version, arch, err, checked_at),
            None,
            None,
        ),
    }
}

async fn fetch_checksum_text(
    client: &reqwest::Client,
    checksum_url_str: &str,
    user_agent: &str,
) -> Result<String, String> {
    let validated_checksum_url = validate_download_url(checksum_url_str)?;

    let mut response = client
        .get(validated_checksum_url)
        .timeout(RELEASE_CHECK_TIMEOUT)
        .header(reqwest::header::USER_AGENT, user_agent)
        .header(reqwest::header::ACCEPT, "text/plain, application/octet-stream")
        .send()
        .await
        .map_err(|err| format!("Failed to fetch SHA256SUMS.txt: {err}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Failed to fetch SHA256SUMS.txt (HTTP {})",
            response.status().as_u16()
        ));
    }

    validate_download_url(response.url().as_str())?;

    if let Some(len) = response.content_length()
        && len > MAX_CHECKSUM_DOWNLOAD_BYTES
    {
        return Err("SHA256SUMS.txt exceeds maximum allowed size".to_string());
    }

    let mut buf = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("Failed reading SHA256SUMS.txt: {err}"))?
    {
        if (buf.len() as u64).saturating_add(chunk.len() as u64) > MAX_CHECKSUM_DOWNLOAD_BYTES {
            return Err("SHA256SUMS.txt exceeds maximum allowed size".to_string());
        }
        buf.extend_from_slice(&chunk);
    }

    String::from_utf8(buf).map_err(|err| format!("SHA256SUMS.txt is not valid UTF-8: {err}"))
}

async fn resolve_expected_sha256_from_candidates_with<F, Fut>(
    checksum_urls: &[&str],
    asset_filename: &str,
    mut fetch_text: F,
) -> Result<String, String>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    let mut unique_urls = Vec::new();
    for raw_url in checksum_urls {
        let trimmed = raw_url.trim();
        if !trimmed.is_empty() && !unique_urls.iter().any(|existing| existing == trimmed) {
            unique_urls.push(trimmed.to_string());
        }
    }

    if unique_urls.is_empty() {
        return Err("Release is missing a required SHA256SUMS.txt checksum asset".to_string());
    }

    let mut last_err = None;
    for url in unique_urls {
        match fetch_text(url).await {
            Ok(sums_text) => {
                if let Some(hash) = parse_sha256_for_asset(&sums_text, asset_filename) {
                    return Ok(hash);
                }
                last_err = Some(format!(
                    "Checksum for '{asset_filename}' was not found in SHA256SUMS.txt"
                ));
            }
            Err(err) => {
                last_err = Some(err);
            }
        }
    }

    Err(last_err
        .unwrap_or_else(|| "Release is missing a required SHA256SUMS.txt checksum asset".to_string()))
}

pub async fn fetch_expected_sha256_from_candidates(
    client: &reqwest::Client,
    checksum_urls: &[&str],
    asset_filename: &str,
    user_agent: &str,
) -> Result<String, String> {
    for raw_url in checksum_urls {
        let trimmed = raw_url.trim();
        if !trimmed.is_empty() {
            validate_download_url(trimmed)?;
        }
    }

    resolve_expected_sha256_from_candidates_with(checksum_urls, asset_filename, |url| async move {
        fetch_checksum_text(client, &url, user_agent).await
    })
    .await
}

pub async fn download_release_asset<F>(
    client: &reqwest::Client,
    raw_url: &str,
    raw_filename: &str,
    raw_checksum_url: Option<&str>,
    current_version: &str,
    updates_dir: &Path,
    on_progress: F,
) -> Result<PathBuf, String>
where
    F: FnMut(f64),
{
    let checksum_candidates: Vec<&str> = raw_checksum_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .into_iter()
        .collect();
    download_release_asset_with_checksums(
        client,
        raw_url,
        raw_filename,
        &checksum_candidates,
        current_version,
        updates_dir,
        on_progress,
    )
    .await
}

pub async fn download_release_asset_with_checksums<F>(
    client: &reqwest::Client,
    raw_url: &str,
    raw_filename: &str,
    checksum_urls: &[&str],
    current_version: &str,
    updates_dir: &Path,
    mut on_progress: F,
) -> Result<PathBuf, String>
where
    F: FnMut(f64),
{
    let validated_url = validate_download_url(raw_url)?;
    let safe_filename = sanitize_asset_filename(raw_filename)
        .ok_or_else(|| "Release asset filename failed validation".to_string())?;

    let user_agent = format!("Orbis-Desktop/{}", normalize_version(current_version));
    let expected_sha256 =
        fetch_expected_sha256_from_candidates(client, checksum_urls, &safe_filename, &user_agent)
            .await?;

    std::fs::create_dir_all(updates_dir)
        .map_err(|err| format!("Failed to create updates directory: {err}"))?;

    let final_path = updates_dir.join(&safe_filename);
    let temp_path = updates_dir.join(format!("{safe_filename}.part"));
    let _ = std::fs::remove_file(&temp_path);

    let mut response = client
        .get(validated_url)
        .timeout(RELEASE_DOWNLOAD_TIMEOUT)
        .header(reqwest::header::USER_AGENT, user_agent)
        .header(reqwest::header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .map_err(|err| format!("Failed to download update: {err}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Update download failed with HTTP {}",
            response.status().as_u16()
        ));
    }

    validate_download_url(response.url().as_str())?;

    let total_bytes = response.content_length();
    if let Some(total) = total_bytes
        && total > MAX_UPDATE_DOWNLOAD_BYTES
    {
        return Err(format!(
            "Update installer exceeds maximum size of {} MiB",
            MAX_UPDATE_DOWNLOAD_BYTES / (1024 * 1024)
        ));
    }

    let mut file = File::create(&temp_path)
        .map_err(|err| format!("Failed to create temporary update file: {err}"))?;

    let mut hasher = Sha256::new();
    let mut downloaded_bytes: u64 = 0;
    let mut last_emitted_percent: f64 = 0.0;
    let mut last_emit_at = Instant::now();

    loop {
        let chunk = match response.chunk().await {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break,
            Err(err) => {
                drop(file);
                let _ = std::fs::remove_file(&temp_path);
                return Err(format!("Failed while downloading update: {err}"));
            }
        };

        downloaded_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);
        if downloaded_bytes > MAX_UPDATE_DOWNLOAD_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&temp_path);
            return Err(format!(
                "Update installer exceeds maximum size of {} MiB",
                MAX_UPDATE_DOWNLOAD_BYTES / (1024 * 1024)
            ));
        }

        hasher.update(&chunk);

        if let Err(err) = file.write_all(&chunk) {
            drop(file);
            let _ = std::fs::remove_file(&temp_path);
            return Err(format!("Failed to write update file: {err}"));
        }

        if let Some(total) = total_bytes
            && total > 0
        {
            let pct = ((downloaded_bytes as f64 / total as f64) * 100.0).clamp(0.0, 100.0);
            if pct - last_emitted_percent >= 1.0 || last_emit_at.elapsed() >= PROGRESS_EMIT_INTERVAL
            {
                last_emitted_percent = pct;
                last_emit_at = Instant::now();
                on_progress(pct);
            }
        }
    }

    if let Err(err) = file.flush() {
        drop(file);
        let _ = std::fs::remove_file(&temp_path);
        return Err(format!("Failed to flush downloaded update: {err}"));
    }
    drop(file);

    let actual_sha256 = hex::encode(hasher.finalize());
    if let Err(err) = verify_sha256_digest(&expected_sha256, &actual_sha256) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(err);
    }

    if let Err(err) = std::fs::rename(&temp_path, &final_path) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(format!("Failed to finalize downloaded update: {err}"));
    }

    on_progress(100.0);
    Ok(final_path)
}

pub fn validate_downloaded_asset_path(
    updates_dir: &Path,
    asset_path: &Path,
) -> Result<PathBuf, String> {
    let file_name = asset_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Downloaded update path is missing a file name".to_string())?;
    if sanitize_asset_filename(file_name).is_none() {
        return Err("Downloaded update file name is invalid".to_string());
    }

    let canonical_updates_dir = std::fs::canonicalize(updates_dir)
        .map_err(|err| format!("Updates directory unavailable: {err}"))?;
    let canonical_asset = std::fs::canonicalize(asset_path)
        .map_err(|err| format!("Downloaded update installer not found: {err}"))?;

    if !canonical_asset.starts_with(&canonical_updates_dir) || !canonical_asset.is_file() {
        return Err("Downloaded update installer must reside inside updates directory".to_string());
    }

    Ok(canonical_asset)
}

pub fn shell_quote(raw: &str) -> String {
    let mut quoted = String::with_capacity(raw.len() + 2);
    quoted.push('\'');
    for ch in raw.chars() {
        if ch == '\'' {
            quoted.push_str("'\"'\"'");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    quoted
}

pub fn resolve_macos_target_app_from_exe(current_exe: Option<&Path>) -> PathBuf {
    if let Some(exe) = current_exe {
        for ancestor in exe.ancestors() {
            if ancestor
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
                && ancestor.starts_with(MACOS_APPLICATIONS_DIR)
                && ancestor != Path::new(MACOS_APPLICATIONS_DIR)
            {
                return ancestor.to_path_buf();
            }
        }
    }
    PathBuf::from(MACOS_DEFAULT_APP_PATH)
}

pub fn build_macos_dmg_swap_script(
    dmg_path: &Path,
    target_app_path: &Path,
    current_pid: u32,
    expected_bundle_id: &str,
) -> Result<String, String> {
    if current_pid == 0 {
        return Err("Current process PID must be non-zero".to_string());
    }

    let trimmed_bundle_id = expected_bundle_id.trim();
    if trimmed_bundle_id.is_empty()
        || trimmed_bundle_id.contains('\0')
        || trimmed_bundle_id.chars().any(char::is_whitespace)
    {
        return Err("Expected macOS bundle identifier is invalid".to_string());
    }

    let dmg_str = dmg_path
        .to_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| "DMG path must be valid UTF-8 without NUL bytes".to_string())?;

    let target_str = target_app_path
        .to_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| "Target app path must be valid UTF-8 without NUL bytes".to_string())?;

    let is_app_bundle = target_app_path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
    if !is_app_bundle {
        return Err("Target app path must end with .app".to_string());
    }

    let target_parent = target_app_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Target app path must have a parent directory".to_string())?;
    let rollback_path = target_parent.join(".orbis-rollback.app");
    let rollback_str = rollback_path
        .to_str()
        .filter(|s| !s.contains('\0'))
        .ok_or_else(|| "Rollback app path is invalid".to_string())?;

    let quoted_dmg = shell_quote(dmg_str);
    let quoted_target = shell_quote(target_str);
    let quoted_rollback = shell_quote(rollback_str);
    let quoted_bundle_id = shell_quote(trimmed_bundle_id);

    Ok(format!(
        "#!/bin/sh\n\
         set -u\n\
         \n\
         DMG_PATH={quoted_dmg}\n\
         TARGET_APP={quoted_target}\n\
         ROLLBACK_APP={quoted_rollback}\n\
         EXPECTED_BUNDLE_ID={quoted_bundle_id}\n\
         APP_PID={current_pid}\n\
         SELF_SCRIPT=\"$0\"\n\
         MOUNT_POINT=\"\"\n\
         MOVED_TO_ROLLBACK=0\n\
         SWAP_COMMITTED=0\n\
         \n\
         cleanup() {{\n\
           if [ \"$MOVED_TO_ROLLBACK\" -eq 1 ] && [ \"$SWAP_COMMITTED\" -eq 0 ] && [ -e \"$ROLLBACK_APP\" ]; then\n\
             /bin/rm -rf -- \"$TARGET_APP\" >/dev/null 2>&1 || true\n\
             /bin/mv -f -- \"$ROLLBACK_APP\" \"$TARGET_APP\" >/dev/null 2>&1 || true\n\
           fi\n\
           if [ -n \"$MOUNT_POINT\" ] && [ -d \"$MOUNT_POINT\" ]; then\n\
             /usr/bin/hdiutil detach \"$MOUNT_POINT\" -quiet >/dev/null 2>&1 || /usr/bin/hdiutil detach -force \"$MOUNT_POINT\" -quiet >/dev/null 2>&1 || true\n\
             /bin/rmdir \"$MOUNT_POINT\" >/dev/null 2>&1 || true\n\
           fi\n\
           /bin/rm -f -- \"$SELF_SCRIPT\" >/dev/null 2>&1 || true\n\
         }}\n\
         trap cleanup EXIT INT TERM\n\
         \n\
         WAIT_ITER=0\n\
         while /bin/kill -0 \"$APP_PID\" >/dev/null 2>&1; do\n\
           if [ \"$WAIT_ITER\" -ge 100 ]; then\n\
             exit 1\n\
           fi\n\
           WAIT_ITER=$((WAIT_ITER + 1))\n\
           /bin/sleep 0.2\n\
         done\n\
         \n\
         MOUNT_POINT=$(/usr/bin/mktemp -d \"${{TMPDIR:-/tmp}}/orbis-dmg-mount.XXXXXX\") || exit 1\n\
         if ! /usr/bin/hdiutil attach -nobrowse -readonly -mountpoint \"$MOUNT_POINT\" \"$DMG_PATH\" >/dev/null 2>&1; then\n\
           exit 1\n\
         fi\n\
         \n\
         SOURCE_APP=\"\"\n\
         if [ -d \"$MOUNT_POINT/Orbis.app\" ]; then\n\
           SOURCE_APP=\"$MOUNT_POINT/Orbis.app\"\n\
         else\n\
           for CANDIDATE in \"$MOUNT_POINT\"/*.app; do\n\
             if [ -d \"$CANDIDATE\" ]; then\n\
               SOURCE_APP=\"$CANDIDATE\"\n\
               break\n\
             fi\n\
           done\n\
         fi\n\
         if [ -z \"$SOURCE_APP\" ] || [ ! -d \"$SOURCE_APP\" ]; then\n\
           exit 1\n\
         fi\n\
         \n\
         BUNDLE_ID=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' \"$SOURCE_APP/Contents/Info.plist\" 2>/dev/null || true)\n\
         if [ \"$BUNDLE_ID\" != \"$EXPECTED_BUNDLE_ID\" ]; then\n\
           exit 1\n\
         fi\n\
         \n\
         if [ -e \"$ROLLBACK_APP\" ]; then\n\
           /bin/rm -rf -- \"$ROLLBACK_APP\" || exit 1\n\
         fi\n\
         if [ -e \"$TARGET_APP\" ]; then\n\
           if ! /bin/mv -f -- \"$TARGET_APP\" \"$ROLLBACK_APP\"; then\n\
             exit 1\n\
           fi\n\
           MOVED_TO_ROLLBACK=1\n\
         fi\n\
         \n\
         if ! /usr/bin/ditto \"$SOURCE_APP\" \"$TARGET_APP\"; then\n\
           /bin/rm -rf -- \"$TARGET_APP\" >/dev/null 2>&1 || true\n\
           if [ \"$MOVED_TO_ROLLBACK\" -eq 1 ] && [ -e \"$ROLLBACK_APP\" ]; then\n\
             /bin/mv -f -- \"$ROLLBACK_APP\" \"$TARGET_APP\" >/dev/null 2>&1 || true\n\
           fi\n\
           exit 1\n\
         fi\n\
         \n\
         /usr/bin/xattr -dr com.apple.quarantine \"$TARGET_APP\" >/dev/null 2>&1 || true\n\
         SWAP_COMMITTED=1\n\
         \n\
         if [ \"$MOVED_TO_ROLLBACK\" -eq 1 ] && [ -e \"$ROLLBACK_APP\" ]; then\n\
           /bin/rm -rf -- \"$ROLLBACK_APP\" >/dev/null 2>&1 || true\n\
         fi\n\
         \n\
         /usr/bin/hdiutil detach \"$MOUNT_POINT\" -quiet >/dev/null 2>&1 || /usr/bin/hdiutil detach -force \"$MOUNT_POINT\" -quiet >/dev/null 2>&1 || true\n\
         /bin/rmdir \"$MOUNT_POINT\" >/dev/null 2>&1 || true\n\
         MOUNT_POINT=\"\"\n\
         \n\
         /usr/bin/open -a \"$TARGET_APP\" >/dev/null 2>&1 || /usr/bin/open \"$TARGET_APP\" >/dev/null 2>&1 || true\n"
    ))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn probe_dir_writable(dir: &Path) -> bool {
    use std::os::unix::fs::OpenOptionsExt;

    if !dir.is_dir() {
        return false;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let probe = dir.join(format!(".orbis-write-probe-{}-{nanos}", std::process::id()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&probe)
    {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(any(target_os = "macos", all(unix, test)))]
fn write_executable_script_0700(path: &Path, contents: &str) -> Result<(), String> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let _ = std::fs::remove_file(path);
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o700)
        .open(path)
        .map_err(|err| format!("Failed to create update swap script: {err}"))?;
    file.write_all(contents.as_bytes())
        .map_err(|err| format!("Failed to write update swap script: {err}"))?;
    file.flush()
        .map_err(|err| format!("Failed to flush update swap script: {err}"))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
        .map_err(|err| format!("Failed to set permissions on update swap script: {err}"))?;
    Ok(())
}

#[cfg(any(target_os = "linux", all(unix, test)))]
fn replace_file_atomically_0755(source_path: &Path, target_path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let parent = target_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Target binary path has no parent directory".to_string())?;
    if !parent.is_dir() {
        return Err("Target binary directory does not exist".to_string());
    }

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let staged_path = parent.join(format!(
        ".orbis-update-{}-{nanos}.tmp",
        std::process::id()
    ));

    if let Err(err) = std::fs::copy(source_path, &staged_path) {
        let _ = std::fs::remove_file(&staged_path);
        return Err(format!("Failed to stage update binary: {err}"));
    }
    if let Err(err) =
        std::fs::set_permissions(&staged_path, std::fs::Permissions::from_mode(0o755))
    {
        let _ = std::fs::remove_file(&staged_path);
        return Err(format!("Failed to mark update binary executable: {err}"));
    }
    if let Err(err) = std::fs::rename(&staged_path, target_path) {
        let _ = std::fs::remove_file(&staged_path);
        return Err(format!("Failed to replace target binary: {err}"));
    }
    Ok(())
}

fn has_ascii_extension(path: &Path, ext: &str) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(ext))
}

#[cfg(target_os = "macos")]
fn is_macos_app_target_writable(target_app_path: &Path) -> bool {
    let Some(parent) = target_app_path.parent() else {
        return false;
    };
    if !probe_dir_writable(parent) {
        return false;
    }
    if target_app_path.exists() {
        let probe_target = if target_app_path.join("Contents").is_dir() {
            target_app_path.join("Contents")
        } else {
            target_app_path.to_path_buf()
        };
        return probe_dir_writable(&probe_target);
    }
    true
}

#[cfg(target_os = "macos")]
fn open_macos_external_installer(asset_path: &Path) -> Result<InstallAssetOutcome, String> {
    let status = std::process::Command::new("open")
        .arg(asset_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|err| format!("Failed to launch update installer: {err}"))?;
    if status.success() {
        Ok(InstallAssetOutcome::ExternalInstallerOpened)
    } else {
        Err(format!("Update installer exited with status {status}"))
    }
}

#[cfg(target_os = "macos")]
pub fn install_macos_dmg_atomic(dmg_path: &Path) -> Result<InstallAssetOutcome, String> {
    if !has_ascii_extension(dmg_path, "dmg") {
        return open_macos_external_installer(dmg_path);
    }

    let exe_path = std::env::current_exe().ok();
    let target_app_path = resolve_macos_target_app_from_exe(exe_path.as_deref());
    if !is_macos_app_target_writable(&target_app_path) {
        return open_macos_external_installer(dmg_path);
    }

    let current_pid = std::process::id();
    let script_contents = build_macos_dmg_swap_script(
        dmg_path,
        &target_app_path,
        current_pid,
        EXPECTED_MACOS_BUNDLE_ID,
    )?;

    let script_path = std::env::temp_dir().join(format!("orbis-apply-update-{current_pid}.sh"));
    write_executable_script_0700(&script_path, &script_contents)?;

    std::process::Command::new("/bin/sh")
        .arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| {
            let _ = std::fs::remove_file(&script_path);
            format!("Failed to launch macOS update swap script: {err}")
        })?;

    Ok(InstallAssetOutcome::AtomicSwapLaunched)
}

#[cfg(target_os = "linux")]
fn resolve_writable_linux_appimage_target() -> Option<PathBuf> {
    let raw = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty())?;
    let target = PathBuf::from(raw);
    let parent = target.parent()?;
    if probe_dir_writable(parent) {
        Some(target)
    } else {
        None
    }
}

pub fn will_install_launch_atomic_swap(
    updates_dir: &Path,
    asset_path: &Path,
) -> Result<bool, String> {
    let verified_path = validate_downloaded_asset_path(updates_dir, asset_path)?;

    #[cfg(target_os = "macos")]
    {
        if !has_ascii_extension(&verified_path, "dmg") {
            return Ok(false);
        }
        let exe_path = std::env::current_exe().ok();
        let target_app_path = resolve_macos_target_app_from_exe(exe_path.as_deref());
        Ok(is_macos_app_target_writable(&target_app_path))
    }

    #[cfg(target_os = "windows")]
    {
        Ok(has_ascii_extension(&verified_path, "exe")
            || has_ascii_extension(&verified_path, "msi"))
    }

    #[cfg(target_os = "linux")]
    {
        Ok(has_ascii_extension(&verified_path, "appimage")
            && resolve_writable_linux_appimage_target().is_some())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = verified_path;
        Ok(false)
    }
}

fn ps_single_quote_escape(raw: &str) -> String {
    raw.replace('\'', "''")
}

pub fn build_windows_delayed_installer_command_args(
    current_pid: u32,
    installer_path: &Path,
    is_msi: bool,
) -> Result<Vec<String>, String> {
    if current_pid == 0 {
        return Err("Current process PID must be non-zero".to_string());
    }

    let path_str = installer_path
        .to_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| "Installer path must be valid UTF-8 without NUL bytes".to_string())?;

    let escaped_path = ps_single_quote_escape(path_str);
    let launch_cmd = if is_msi {
        format!("Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', '{escaped_path}')")
    } else {
        format!("Start-Process -FilePath '{escaped_path}' -ArgumentList '/S'")
    };

    let script = format!(
        "for ($i = 0; $i -lt 100; $i++) {{ if (-not (Get-Process -Id {current_pid} -ErrorAction SilentlyContinue)) {{ break }}; Start-Sleep -Milliseconds 200 }}; {launch_cmd}"
    );

    Ok(vec![
        "-NoProfile".to_string(),
        "-NonInteractive".to_string(),
        "-WindowStyle".to_string(),
        "Hidden".to_string(),
        "-Command".to_string(),
        script,
    ])
}

pub fn install_downloaded_asset(
    updates_dir: &Path,
    asset_path: &Path,
) -> Result<InstallAssetOutcome, String> {
    let verified_path = validate_downloaded_asset_path(updates_dir, asset_path)?;

    #[cfg(target_os = "macos")]
    {
        install_macos_dmg_atomic(&verified_path)
    }

    #[cfg(target_os = "linux")]
    {
        if has_ascii_extension(&verified_path, "appimage")
            && let Some(target_appimage) = resolve_writable_linux_appimage_target()
        {
            replace_file_atomically_0755(&verified_path, &target_appimage)?;
            std::process::Command::new(&target_appimage)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|err| format!("Failed to relaunch updated AppImage: {err}"))?;
            return Ok(InstallAssetOutcome::AtomicSwapLaunched);
        }

        std::process::Command::new("xdg-open")
            .arg(&verified_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to launch update installer: {err}"))?;
        Ok(InstallAssetOutcome::ExternalInstallerOpened)
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let is_exe = has_ascii_extension(&verified_path, "exe");
        let is_msi = has_ascii_extension(&verified_path, "msi");
        if is_exe || is_msi {
            let args = build_windows_delayed_installer_command_args(
                std::process::id(),
                &verified_path,
                is_msi,
            )?;
            std::process::Command::new("powershell.exe")
                .args(&args)
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|err| format!("Failed to launch Windows update installer: {err}"))?;
            return Ok(InstallAssetOutcome::AtomicSwapLaunched);
        }

        std::process::Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&verified_path)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to launch update installer: {err}"))?;
        Ok(InstallAssetOutcome::ExternalInstallerOpened)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = verified_path;
        Err("Update installation is unsupported on this platform".to_string())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn make_asset(name: &str) -> ReleaseAssetInfo {
        ReleaseAssetInfo {
            name: name.to_string(),
            browser_download_url: format!("https://github.com/Gariqz/Orbis/releases/download/v0.1.14/{name}"),
            size: 1024,
        }
    }

    #[test]
    fn parse_semver_normalizes_prefix_and_rejects_invalid() {
        assert_eq!(parse_semver("0.1.13"), Some((0, 1, 13)));
        assert_eq!(parse_semver("v0.1.14"), Some((0, 1, 14)));
        assert_eq!(parse_semver("  V1.2.3 "), Some((1, 2, 3)));
        assert_eq!(parse_semver("v1.2.3-beta.1"), Some((1, 2, 3)));
        assert_eq!(parse_semver("1.2"), None);
        assert_eq!(parse_semver("1.2.3.4"), None);
        assert_eq!(parse_semver("abc"), None);
    }

    #[test]
    fn is_newer_version_compares_semvers() {
        assert!(is_newer_version("0.1.13", "v0.1.14"));
        assert!(is_newer_version("v0.1.13", "0.2.0"));
        assert!(is_newer_version("0.1.13", "1.0.0"));
        assert!(!is_newer_version("0.1.13", "v0.1.13"));
        assert!(!is_newer_version("0.1.14", "v0.1.13"));
        assert!(!is_newer_version("0.1.13", "invalid"));
    }

    #[test]
    fn parse_github_release_payload_detects_available_update() {
        let payload = json!({
            "tag_name": "v0.1.14",
            "published_at": "2026-12-06T00:00:00Z",
            "body": "## What's New\n- Native preview windows\n* GitHub release updater"
        });

        let state = parse_github_release_payload("0.1.13", "arm64", &payload)
            .expect("valid release payload should parse");

        assert!(state.enabled);
        assert_eq!(state.status, "available");
        assert_eq!(state.current_version, "0.1.13");
        assert_eq!(state.available_version.as_deref(), Some("0.1.14"));
        assert_eq!(state.host_arch, "arm64");
        assert_eq!(state.release_notes.len(), 1);
        assert_eq!(state.release_notes[0].version, "0.1.14");
        assert_eq!(
            state.release_notes[0].items,
            vec![
                "Native preview windows".to_string(),
                "GitHub release updater".to_string()
            ]
        );
        assert_eq!(state.release_notes[0].total_items, 2);
        assert_eq!(
            state.release_notes[0].released_at.as_deref(),
            Some("2026-12-06T00:00:00Z")
        );
    }

    #[test]
    fn parse_github_release_payload_with_asset_selects_platform_installer() {
        let payload = json!({
            "tag_name": "v0.1.14",
            "published_at": "2026-12-06T00:00:00Z",
            "body": "- Auto updater",
            "assets": [
                {
                    "name": "Orbis-0.1.14-arm64.dmg",
                    "browser_download_url": "https://github.com/Gariqz/Orbis/releases/download/v0.1.14/Orbis-0.1.14-arm64.dmg",
                    "size": 100
                },
                {
                    "name": "Orbis-Rust-0.1.14-arm64.dmg",
                    "browser_download_url": "https://github.com/Gariqz/Orbis/releases/download/v0.1.14/Orbis-Rust-0.1.14-arm64.dmg",
                    "size": 200
                }
            ]
        });

        let (state, asset) =
            parse_github_release_payload_with_asset("0.1.13", "macos", "arm64", &payload)
                .expect("payload with assets should parse");
        assert_eq!(state.status, "available");
        assert_eq!(
            asset.as_ref().map(|a| a.name.as_str()),
            Some("Orbis-Rust-0.1.14-arm64.dmg")
        );
    }

    #[test]
    fn parse_github_release_payload_marks_same_or_older_as_up_to_date() {
        let same = json!({
            "tag_name": "v0.1.13",
            "body": "- Current release"
        });
        let state = parse_github_release_payload("0.1.13", "arm64", &same)
            .expect("same version should parse");
        assert_eq!(state.status, "up-to-date");
        assert_eq!(state.available_version, None);
        assert!(state.release_notes.is_empty());

        let older = json!({
            "tag_name": "v0.1.12",
            "body": "- Older release"
        });
        let older_state = parse_github_release_payload("0.1.13", "arm64", &older)
            .expect("older version should parse");
        assert_eq!(older_state.status, "up-to-date");
        assert_eq!(older_state.available_version, None);
    }

    #[test]
    fn parse_github_release_payload_rejects_missing_or_invalid_tag() {
        assert!(parse_github_release_payload("0.1.13", "arm64", &json!({})).is_err());
        assert!(
            parse_github_release_payload("0.1.13", "arm64", &json!({ "tag_name": "nightly" }))
                .is_err()
        );
    }

    #[test]
    fn select_release_asset_picks_expected_artifact_per_platform() {
        let assets = vec![
            make_asset("SHA256SUMS.txt"),
            make_asset("Orbis-0.1.14-arm64.dmg"),
            make_asset("Orbis-0.1.14-arm64.zip"),
            make_asset("Orbis-Rust-0.1.14-arm64.dmg"),
            make_asset("Orbis-0.1.14-x64.dmg"),
            make_asset("Orbis_0.1.14_amd64.deb"),
            make_asset("Orbis_0.1.14_amd64.AppImage"),
            make_asset("Orbis_0.1.14_x64_en-US.msi"),
            make_asset("Orbis_0.1.14_x64-setup.exe"),
        ];

        assert_eq!(
            select_release_asset(&assets, "macos", "arm64").map(|a| a.name),
            Some("Orbis-Rust-0.1.14-arm64.dmg".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "darwin", "aarch64").map(|a| a.name),
            Some("Orbis-Rust-0.1.14-arm64.dmg".to_string())
        );
        assert_eq!(
            select_release_asset(&[make_asset("Orbis-0.1.14.dmg")], "macos", "arm64")
                .map(|a| a.name),
            Some("Orbis-0.1.14.dmg".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "macos", "x86_64").map(|a| a.name),
            Some("Orbis-0.1.14-x64.dmg".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "linux", "x64").map(|a| a.name),
            Some("Orbis_0.1.14_amd64.AppImage".to_string())
        );
        assert_eq!(
            select_release_asset(&[make_asset("Orbis_0.1.14_amd64.deb")], "linux", "x64")
                .map(|a| a.name),
            Some("Orbis_0.1.14_amd64.deb".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "windows", "x64").map(|a| a.name),
            Some("Orbis_0.1.14_x64-setup.exe".to_string())
        );
        assert_eq!(
            select_release_asset(&[make_asset("Orbis_0.1.14_x64_en-US.msi")], "windows", "x64")
                .map(|a| a.name),
            Some("Orbis_0.1.14_x64_en-US.msi".to_string())
        );
        assert_eq!(select_release_asset(&assets, "freebsd", "x64"), None);
    }

    #[test]
    fn select_release_asset_picks_windows_installer_by_arch() {
        let assets = vec![
            make_asset("Orbis-0.1.14-x64.exe"),
            make_asset("Orbis-Rust-0.1.14-arm64-setup.exe"),
            make_asset("Orbis-Rust-0.1.14-x64-setup.exe"),
            make_asset("Orbis_0.1.14_x64_en-US.msi"),
        ];

        assert_eq!(
            select_release_asset(&assets, "windows", "x64").map(|a| a.name),
            Some("Orbis-Rust-0.1.14-x64-setup.exe".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "win32", "x86_64").map(|a| a.name),
            Some("Orbis-Rust-0.1.14-x64-setup.exe".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "windows", "arm64").map(|a| a.name),
            Some("Orbis-Rust-0.1.14-arm64-setup.exe".to_string())
        );
        assert_eq!(
            select_release_asset(&assets, "win32", "aarch64").map(|a| a.name),
            Some("Orbis-Rust-0.1.14-arm64-setup.exe".to_string())
        );

        let x64_only = vec![
            make_asset("Orbis-0.1.14-x64.exe"),
            make_asset("Orbis-Rust-0.1.14-x64-setup.exe"),
        ];
        assert_eq!(
            select_release_asset(&x64_only, "windows", "arm64"),
            None
        );

        let arm64_only = vec![make_asset("Orbis-Rust-0.1.14-arm64-setup.exe")];
        assert_eq!(
            select_release_asset(&arm64_only, "windows", "x64"),
            None
        );
    }

    #[test]
    fn validate_download_url_enforces_https_github_allowlist() {
        assert!(
            validate_download_url(
                "https://github.com/Gariqz/Orbis/releases/download/v0.1.14/Orbis-Rust-0.1.14-arm64.dmg"
            )
            .is_ok()
        );
        assert!(
            validate_download_url(
                "https://objects.githubusercontent.com/github-production-release-asset/12345"
            )
            .is_ok()
        );
        assert!(
            validate_download_url(
                "https://release-assets.githubusercontent.com/github-production-release-asset/12345"
            )
            .is_ok()
        );
        assert!(
            validate_download_url("https://media.githubusercontent.com/media/asset.dmg").is_ok()
        );

        assert!(validate_download_url("").is_err());
        assert!(validate_download_url("http://github.com/Gariqz/Orbis/asset.dmg").is_err());
        assert!(validate_download_url("file:///tmp/Orbis.dmg").is_err());
        assert!(validate_download_url("https://evil.example.com/Orbis.dmg").is_err());
        assert!(validate_download_url("https://github.com.evil.com/Orbis.dmg").is_err());
        assert!(validate_download_url("https://githubusercontent.com/Orbis.dmg").is_err());
        assert!(validate_download_url("https://user:pass@github.com/Orbis.dmg").is_err());
    }

    #[test]
    fn sanitize_asset_filename_rejects_traversal_and_unsafe_chars() {
        assert_eq!(
            sanitize_asset_filename("  Orbis-Rust-0.1.14-arm64.dmg  "),
            Some("Orbis-Rust-0.1.14-arm64.dmg".to_string())
        );
        assert_eq!(
            sanitize_asset_filename("Orbis_0.1.14_amd64.AppImage"),
            Some("Orbis_0.1.14_amd64.AppImage".to_string())
        );

        assert_eq!(sanitize_asset_filename(""), None);
        assert_eq!(sanitize_asset_filename("   "), None);
        assert_eq!(sanitize_asset_filename("."), None);
        assert_eq!(sanitize_asset_filename(".."), None);
        assert_eq!(sanitize_asset_filename(".hidden.dmg"), None);
        assert_eq!(sanitize_asset_filename("../Orbis.dmg"), None);
        assert_eq!(sanitize_asset_filename("sub/Orbis.dmg"), None);
        assert_eq!(sanitize_asset_filename("sub\\Orbis.dmg"), None);
        assert_eq!(sanitize_asset_filename("Orbis..dmg"), None);
        assert_eq!(sanitize_asset_filename("Orbis 0.1.14.dmg"), None);
        assert_eq!(sanitize_asset_filename("Orbis;rm.dmg"), None);
        assert_eq!(
            sanitize_asset_filename(&format!("{}.dmg", "a".repeat(MAX_ASSET_FILENAME_CHARS))),
            None
        );
    }

    #[test]
    fn runtime_download_state_transitions_and_error_recovery() {
        let mut runtime = TauriUpdaterRuntime::initial("0.1.13", "arm64");
        let checking = runtime.begin_check();
        assert_eq!(checking.status, "checking");

        let payload = json!({
            "tag_name": "v0.1.14",
            "body": "- Release",
            "assets": [
                {
                    "name": "Orbis-Rust-0.1.14-arm64.dmg",
                    "browser_download_url": "https://github.com/Gariqz/Orbis/releases/download/v0.1.14/Orbis-Rust-0.1.14-arm64.dmg",
                    "size": 42
                }
            ]
        });
        let (parsed_state, asset) =
            parse_github_release_payload_with_asset("0.1.13", "macos", "arm64", &payload)
                .expect("payload should parse");
        let available = runtime.apply_check_result(parsed_state, asset);
        assert_eq!(available.status, "available");
        assert_eq!(
            runtime.available_asset_name.as_deref(),
            Some("Orbis-Rust-0.1.14-arm64.dmg")
        );

        let (version, url, name, checksum_url) = runtime
            .begin_download()
            .expect("available state should start download");
        assert_eq!(version, "0.1.14");
        assert_eq!(name, "Orbis-Rust-0.1.14-arm64.dmg");
        assert!(url.contains("Orbis-Rust-0.1.14-arm64.dmg"));
        assert!(checksum_url.is_none());
        assert_eq!(runtime.state.status, "downloading");
        assert_eq!(runtime.state.download_percent, Some(0.0));

        // Concurrent download while already downloading is rejected.
        assert!(runtime.begin_download().is_err());

        let mid = runtime.update_download_progress(45.67);
        assert_eq!(mid.download_percent, Some(45.7));

        let failed = runtime.finish_download_error("network drop");
        assert_eq!(failed.status, "error");
        assert_eq!(failed.error_context.as_deref(), Some("download"));
        assert!(failed.can_retry);
        assert_eq!(failed.available_version.as_deref(), Some("0.1.14"));

        // Retry download from error(download) succeeds.
        assert!(runtime.begin_download().is_ok());

        let downloaded = runtime.finish_download_success(
            "0.1.14",
            PathBuf::from("/tmp/updates/Orbis-Rust-0.1.14-arm64.dmg"),
        );
        assert_eq!(downloaded.status, "downloaded");
        assert_eq!(downloaded.downloaded_version.as_deref(), Some("0.1.14"));
        assert_eq!(downloaded.download_percent, Some(100.0));
        assert!(!downloaded.can_retry);
    }

    #[test]
    fn utc_timestamp_formats_epoch_correctly() {
        assert_eq!(utc_timestamp_iso8601(UNIX_EPOCH), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn parse_sha256_for_asset_supports_standard_and_bsd_formats() {
        let hash_a = "A".repeat(64);
        let hash_b = "0123456789abcdef".repeat(4);
        let hash_c = "fedcba9876543210".repeat(4);
        let sums = format!(
            "# release checksums\r\n\
             {hash_a}  Orbis-Rust-0.1.14-arm64.dmg\r\n\
             {hash_b} *./Orbis-Rust-0.1.14-x64.dmg\r\n\
             SHA256 (Orbis_0.1.14_amd64.AppImage) = {hash_c}\r\n\
             short-hash  bad.dmg\r\n"
        );

        assert_eq!(
            parse_sha256_for_asset(&sums, "Orbis-Rust-0.1.14-arm64.dmg"),
            Some("a".repeat(64))
        );
        assert_eq!(
            parse_sha256_for_asset(&sums, "Orbis-Rust-0.1.14-x64.dmg"),
            Some(hash_b)
        );
        assert_eq!(
            parse_sha256_for_asset(&sums, "Orbis_0.1.14_amd64.AppImage"),
            Some(hash_c)
        );
        assert_eq!(parse_sha256_for_asset(&sums, "bad.dmg"), None);
        assert_eq!(parse_sha256_for_asset(&sums, "missing.dmg"), None);
        assert_eq!(parse_sha256_for_asset(&sums, ""), None);
    }

    #[test]
    fn select_checksum_asset_prioritizes_platform_specific_then_combined() {
        let assets = vec![
            make_asset("SHA256SUMS.txt"),
            make_asset("Orbis-Rust-0.1.14-arm64-SHA256SUMS.txt"),
            make_asset("linux-x64-SHA256SUMS.txt"),
            make_asset("Orbis-Rust-0.1.14-arm64.dmg"),
        ];

        assert_eq!(
            select_checksum_asset(&assets, "macos", "arm64", Some("Orbis-Rust-0.1.14-arm64.dmg"))
                .map(|a| a.name),
            Some("Orbis-Rust-0.1.14-arm64-SHA256SUMS.txt".to_string())
        );

        // Falls back to combined SHA256SUMS.txt when no platform-specific one matches
        assert_eq!(
            select_checksum_asset(&assets, "windows", "x64", Some("Orbis-Rust-0.1.14-x64.exe"))
                .map(|a| a.name),
            Some("SHA256SUMS.txt".to_string())
        );

        // Does not pick linux checksum asset on macOS when combined is absent
        let linux_only = vec![make_asset("linux-x64-SHA256SUMS.txt")];
        assert_eq!(
            select_checksum_asset(&linux_only, "macos", "arm64", Some("Orbis-Rust-0.1.14-arm64.dmg")),
            None
        );
        assert_eq!(
            select_checksum_asset(&linux_only, "linux", "x64", Some("Orbis.AppImage"))
                .map(|a| a.name),
            Some("linux-x64-SHA256SUMS.txt".to_string())
        );
    }

    #[test]
    fn verify_bytes_sha256_checks_exact_match_and_rejects_mismatch() {
        let payload = b"orbis-installer-bytes";
        let mut hasher = Sha256::new();
        hasher.update(payload);
        let expected = hex::encode(hasher.finalize());

        assert!(verify_bytes_sha256(payload, &expected).is_ok());
        assert!(verify_bytes_sha256(payload, &expected.to_ascii_uppercase()).is_ok());

        let tampered = b"orbis-tampered-bytes";
        let err = verify_bytes_sha256(tampered, &expected).unwrap_err();
        assert!(err.contains("checksum verification failed"));
        assert!(verify_sha256_digest("not-hex", &expected).is_err());
    }

    #[test]
    fn shell_quote_escapes_single_quotes_and_metacharacters() {
        assert_eq!(shell_quote("/Applications/Orbis.app"), "'/Applications/Orbis.app'");
        assert_eq!(
            shell_quote("/tmp/Orbis's $HOME/$(whoami)`id`;rm.dmg"),
            "'/tmp/Orbis'\"'\"'s $HOME/$(whoami)`id`;rm.dmg'"
        );
    }

    #[test]
    fn build_macos_dmg_swap_script_quotes_paths_and_verifies_bundle_id() {
        let dmg_path = PathBuf::from("/tmp/Orbis's $TEST/Orbis-Rust-0.1.15-arm64.dmg");
        let target_app = PathBuf::from("/Applications/Orbis's App.app");
        let script = build_macos_dmg_swap_script(
            &dmg_path,
            &target_app,
            4242,
            EXPECTED_MACOS_BUNDLE_ID,
        )
        .expect("valid swap script inputs should succeed");

        assert!(script.starts_with("#!/bin/sh\n"));
        assert!(script.contains("APP_PID=4242\n"));
        assert!(script.contains(
            "DMG_PATH='/tmp/Orbis'\"'\"'s $TEST/Orbis-Rust-0.1.15-arm64.dmg'"
        ));
        assert!(script.contains("TARGET_APP='/Applications/Orbis'\"'\"'s App.app'"));
        assert!(script.contains("ROLLBACK_APP='/Applications/.orbis-rollback.app'"));
        assert!(script.contains("EXPECTED_BUNDLE_ID='com.t3tools.t3code.tauri'"));
        assert!(script.contains("/usr/bin/hdiutil attach -nobrowse -readonly -mountpoint"));
        assert!(script.contains(
            "/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' \"$SOURCE_APP/Contents/Info.plist\""
        ));
        assert!(script.contains("if [ \"$BUNDLE_ID\" != \"$EXPECTED_BUNDLE_ID\" ]; then"));
        assert!(script.contains("/usr/bin/ditto \"$SOURCE_APP\" \"$TARGET_APP\""));
        assert!(script.contains("/usr/bin/xattr -dr com.apple.quarantine \"$TARGET_APP\""));
        assert!(script.contains("/usr/bin/open -a \"$TARGET_APP\""));
        assert!(script.contains("/bin/rm -f -- \"$SELF_SCRIPT\""));

        #[cfg(unix)]
        {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system time after unix epoch")
                .as_nanos();
            let check_path = std::env::temp_dir().join(format!(
                "orbis-script-syntax-check-{}-{nanos}.sh",
                std::process::id()
            ));
            write_executable_script_0700(&check_path, &script)
                .expect("should write executable script");
            let status = std::process::Command::new("/bin/sh")
                .arg("-n")
                .arg(&check_path)
                .status()
                .expect("sh -n should execute");
            let _ = std::fs::remove_file(&check_path);
            assert!(status.success(), "generated swap script must pass sh -n");
        }
    }

    #[test]
    fn build_macos_dmg_swap_script_includes_rollback_restore_and_cleanup() {
        let script = build_macos_dmg_swap_script(
            Path::new("/tmp/updates/Orbis.dmg"),
            Path::new("/Applications/Orbis.app"),
            999,
            EXPECTED_MACOS_BUNDLE_ID,
        )
        .expect("script should build");

        assert!(script.contains("MOVED_TO_ROLLBACK=0"));
        assert!(script.contains("SWAP_COMMITTED=0"));
        assert!(script.contains("/bin/mv -f -- \"$TARGET_APP\" \"$ROLLBACK_APP\""));
        assert!(script.contains(
            "if [ \"$MOVED_TO_ROLLBACK\" -eq 1 ] && [ \"$SWAP_COMMITTED\" -eq 0 ] && [ -e \"$ROLLBACK_APP\" ]; then"
        ));
        assert!(script.contains("/bin/mv -f -- \"$ROLLBACK_APP\" \"$TARGET_APP\""));
        assert!(script.contains("SWAP_COMMITTED=1"));
        assert!(script.contains("/bin/rm -rf -- \"$ROLLBACK_APP\""));
    }

    #[test]
    fn build_macos_dmg_swap_script_rejects_invalid_inputs() {
        assert!(
            build_macos_dmg_swap_script(
                Path::new("/tmp/Orbis.dmg"),
                Path::new("/Applications/Orbis.app"),
                0,
                EXPECTED_MACOS_BUNDLE_ID,
            )
            .is_err()
        );
        assert!(
            build_macos_dmg_swap_script(
                Path::new("/tmp/Orbis.dmg"),
                Path::new("/Applications/Orbis.app"),
                123,
                "   ",
            )
            .is_err()
        );
        assert!(
            build_macos_dmg_swap_script(
                Path::new("/tmp/Orbis.dmg"),
                Path::new("/Applications/Orbis.app"),
                123,
                "com.t3tools.t3code.tauri; rm -rf /",
            )
            .is_err()
        );
        assert!(
            build_macos_dmg_swap_script(
                Path::new("/tmp/Orbis.dmg"),
                Path::new("/Applications/Orbis"),
                123,
                EXPECTED_MACOS_BUNDLE_ID,
            )
            .is_err()
        );
    }

    #[test]
    fn resolve_macos_target_app_from_exe_handles_applications_and_dev_paths() {
        assert_eq!(
            resolve_macos_target_app_from_exe(Some(Path::new(
                "/Applications/Orbis.app/Contents/MacOS/Orbis"
            ))),
            PathBuf::from("/Applications/Orbis.app")
        );
        assert_eq!(
            resolve_macos_target_app_from_exe(Some(Path::new(
                "/Applications/Dev/Orbis Beta.app/Contents/MacOS/orbis"
            ))),
            PathBuf::from("/Applications/Dev/Orbis Beta.app")
        );
        assert_eq!(
            resolve_macos_target_app_from_exe(Some(Path::new("/tmp/target/debug/orbis"))),
            PathBuf::from("/Applications/Orbis.app")
        );
        assert_eq!(
            resolve_macos_target_app_from_exe(None),
            PathBuf::from("/Applications/Orbis.app")
        );
    }

    #[test]
    fn install_downloaded_asset_rejects_invalid_or_outside_paths() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "orbis-updater-validate-test-{}-{nanos}",
            std::process::id()
        ));
        let updates_dir = root.join("updates");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(&updates_dir).expect("create updates dir");
        std::fs::create_dir_all(&outside_dir).expect("create outside dir");

        let outside_file = outside_dir.join("Orbis-0.1.15.dmg");
        std::fs::write(&outside_file, b"dmg-bytes").expect("write outside file");

        assert!(install_downloaded_asset(&updates_dir, &outside_file).is_err());
        assert!(will_install_launch_atomic_swap(&updates_dir, &outside_file).is_err());
        assert!(
            install_downloaded_asset(&updates_dir, &updates_dir.join("../outside/Orbis-0.1.15.dmg"))
                .is_err()
        );
        assert!(
            install_downloaded_asset(&updates_dir, &updates_dir.join("missing.dmg")).is_err()
        );
        assert!(
            install_downloaded_asset(&updates_dir, &updates_dir.join("bad name.dmg")).is_err()
        );

        #[cfg(unix)]
        {
            let link_path = updates_dir.join("Orbis-link.dmg");
            std::os::unix::fs::symlink(&outside_file, &link_path).expect("create symlink");
            assert!(install_downloaded_asset(&updates_dir, &link_path).is_err());
            assert!(will_install_launch_atomic_swap(&updates_dir, &link_path).is_err());
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn unix_helpers_set_permissions_and_replace_file_atomically() {
        use std::os::unix::fs::PermissionsExt;

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "orbis-updater-unix-test-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).expect("create temp root");

        let script_path = root.join("orbis-apply-update-test.sh");
        write_executable_script_0700(&script_path, "#!/bin/sh\nexit 0\n")
            .expect("write script");
        let script_mode = std::fs::metadata(&script_path)
            .expect("script metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(script_mode, 0o700);

        let source = root.join("new.AppImage");
        let target = root.join("Orbis.AppImage");
        std::fs::write(&source, b"new-appimage").expect("write source");
        std::fs::write(&target, b"old-appimage").expect("write target");

        replace_file_atomically_0755(&source, &target).expect("atomic replace should succeed");
        assert_eq!(std::fs::read(&target).expect("read target"), b"new-appimage");
        let appimage_mode = std::fs::metadata(&target)
            .expect("target metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(appimage_mode, 0o755);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn build_windows_delayed_installer_command_args_builds_exe_and_msi_and_escapes_quotes() {
        let exe_path = Path::new(r"C:\Users\O'Connor\AppData\Local\Orbis Updates\Orbis_0.1.17_x64-setup.exe");
        let exe_args = build_windows_delayed_installer_command_args(4242, exe_path, false)
            .expect("valid exe path should succeed");
        assert_eq!(
            &exe_args[..5],
            &[
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
            ]
        );
        let exe_script = &exe_args[5];
        assert!(exe_script.contains("for ($i = 0; $i -lt 100; $i++)"));
        assert!(exe_script.contains("Get-Process -Id 4242 -ErrorAction SilentlyContinue"));
        assert!(exe_script.contains("Start-Sleep -Milliseconds 200"));
        assert!(exe_script.contains(
            r"Start-Process -FilePath 'C:\Users\O''Connor\AppData\Local\Orbis Updates\Orbis_0.1.17_x64-setup.exe' -ArgumentList '/S'"
        ));

        let msi_path = Path::new(r"C:\Users\O'Connor\Orbis Setup\Orbis_0.1.17_x64_en-US.msi");
        let msi_args = build_windows_delayed_installer_command_args(9001, msi_path, true)
            .expect("valid msi path should succeed");
        let msi_script = &msi_args[5];
        assert!(msi_script.contains("Get-Process -Id 9001 -ErrorAction SilentlyContinue"));
        assert!(msi_script.contains(
            r"Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', 'C:\Users\O''Connor\Orbis Setup\Orbis_0.1.17_x64_en-US.msi')"
        ));

        assert!(build_windows_delayed_installer_command_args(0, exe_path, false).is_err());
        assert!(build_windows_delayed_installer_command_args(123, Path::new(""), false).is_err());
        assert!(
            build_windows_delayed_installer_command_args(123, Path::new("bad\0path.exe"), false)
                .is_err()
        );
    }

    #[test]
    fn select_checksum_candidates_orders_dedups_and_excludes_conflicting_os_arch() {
        let dup_url = "https://github.com/Gariqz/Orbis/releases/download/v0.1.17/windows-x64-SHA256SUMS.txt";
        let assets = vec![
            make_asset("Orbis-Rust-0.1.17-SHA256SUMS.txt"),
            make_asset("SHA256SUMS.txt"),
            make_asset("windows-SHA256SUMS.txt"),
            ReleaseAssetInfo {
                name: "windows-x64-SHA256SUMS.txt".to_string(),
                browser_download_url: dup_url.to_string(),
                size: 1024,
            },
            ReleaseAssetInfo {
                name: "windows-x64-duplicate-SHA256SUMS.txt".to_string(),
                browser_download_url: dup_url.to_string(),
                size: 1024,
            },
            make_asset("Orbis_0.1.17_x64-SHA256SUMS.txt"),
            make_asset("windows-arm64-SHA256SUMS.txt"),
            make_asset("linux-x64-SHA256SUMS.txt"),
            make_asset("macos-arm64-SHA256SUMS.txt"),
        ];

        let ordered = select_checksum_candidates(
            &assets,
            "windows",
            "x64",
            Some("Orbis_0.1.17_x64-setup.exe"),
        );
        let names: Vec<&str> = ordered.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "Orbis_0.1.17_x64-SHA256SUMS.txt",
                "windows-x64-SHA256SUMS.txt",
                "windows-SHA256SUMS.txt",
                "SHA256SUMS.txt",
                "Orbis-Rust-0.1.17-SHA256SUMS.txt",
            ]
        );
    }

    #[test]
    fn runtime_stores_checksum_candidates_and_resolves_fallback_sha256() {
        let mut runtime = TauriUpdaterRuntime::initial("0.1.16", "x64");
        let parsed_state = TauriUpdateState {
            status: "available".to_string(),
            available_version: Some("0.1.17".to_string()),
            ..TauriUpdateState::initial("0.1.16", "x64")
        };
        let installer = make_asset("Orbis_0.1.17_x64-setup.exe");
        let candidates = vec![
            make_asset("windows-x64-SHA256SUMS.txt"),
            make_asset("SHA256SUMS.txt"),
        ];
        runtime.apply_check_result_with_checksums(parsed_state, Some(installer), candidates);
        assert_eq!(
            runtime.available_checksum_url.as_deref(),
            Some("https://github.com/Gariqz/Orbis/releases/download/v0.1.14/windows-x64-SHA256SUMS.txt")
        );
        assert_eq!(runtime.available_checksum_urls.len(), 2);

        let rt = tokio::runtime::Runtime::new().expect("create tokio runtime");
        let expected_hash = "b".repeat(64);
        let urls = [
            "https://github.com/Gariqz/Orbis/releases/download/v0.1.17/windows-x64-SHA256SUMS.txt",
            "https://github.com/Gariqz/Orbis/releases/download/v0.1.17/SHA256SUMS.txt",
        ];

        // First checksum file returns 404 -> falls back to combined SHA256SUMS.txt
        let resolved = rt
            .block_on(resolve_expected_sha256_from_candidates_with(
                &urls,
                "Orbis_0.1.17_x64-setup.exe",
                |url| {
                    let hash = expected_hash.clone();
                    async move {
                        if url.ends_with("windows-x64-SHA256SUMS.txt") {
                            Err("Failed to fetch SHA256SUMS.txt (HTTP 404)".to_string())
                        } else {
                            Ok(format!("{hash}  Orbis_0.1.17_x64-setup.exe\n"))
                        }
                    }
                },
            ))
            .expect("should fall back to second checksum asset");
        assert_eq!(resolved, expected_hash);

        // First checksum file lacks target asset -> falls back to second checksum asset
        let resolved_missing_entry = rt
            .block_on(resolve_expected_sha256_from_candidates_with(
                &urls,
                "Orbis_0.1.17_x64-setup.exe",
                |url| {
                    let hash = expected_hash.clone();
                    async move {
                        if url.ends_with("windows-x64-SHA256SUMS.txt") {
                            Ok(format!("{}  other-file.exe\n", "c".repeat(64)))
                        } else {
                            Ok(format!("{hash}  Orbis_0.1.17_x64-setup.exe\n"))
                        }
                    }
                },
            ))
            .expect("should fall back when first checksum file omits target");
        assert_eq!(resolved_missing_entry, expected_hash);

        // Empty candidates fail cleanly
        assert!(
            rt.block_on(resolve_expected_sha256_from_candidates_with(
                &[],
                "Orbis_0.1.17_x64-setup.exe",
                |_| async { Ok(String::new()) },
            ))
            .is_err()
        );
    }
}
