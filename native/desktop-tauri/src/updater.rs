use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const GITHUB_LATEST_RELEASE_URL: &str = "https://api.github.com/repos/Gariqz/Orbis/releases/latest";
const RELEASE_CHECK_TIMEOUT: Duration = Duration::from_secs(8);
const RELEASE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_RELEASE_NOTE_ITEMS: usize = 20;
pub const MAX_UPDATE_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ASSET_FILENAME_CHARS: usize = 160;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(200);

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
    pub downloaded_path: Option<PathBuf>,
}

impl TauriUpdaterRuntime {
    pub fn initial(current_version: &str, arch: &str) -> Self {
        Self {
            state: TauriUpdateState::initial(current_version, arch),
            available_asset_url: None,
            available_asset_name: None,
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
                self.downloaded_path = None;
            }
        }

        self.state.clone()
    }

    pub fn begin_download(&mut self) -> Result<(String, String, String), TauriUpdateState> {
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

        self.state.status = "downloading".to_string();
        self.state.download_percent = Some(0.0);
        self.state.message = None;
        self.state.error_context = None;
        self.state.can_retry = false;
        self.downloaded_path = None;

        Ok((version, url, name))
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

    Ok((state, selected_asset))
}

pub async fn check_github_release_update(
    client: &reqwest::Client,
    current_version: &str,
    arch: &str,
) -> (TauriUpdateState, Option<ReleaseAssetInfo>) {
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
            );
        }
    };

    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return (
            TauriUpdateState::up_to_date(current_version, arch, checked_at),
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
            );
        }
    };

    match parse_github_release_payload_with_asset(
        current_version,
        std::env::consts::OS,
        arch,
        &payload,
    ) {
        Ok(result) => result,
        Err(err) => (
            TauriUpdateState::error(current_version, arch, err, checked_at),
            None,
        ),
    }
}

pub async fn download_release_asset<F>(
    client: &reqwest::Client,
    raw_url: &str,
    raw_filename: &str,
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

    std::fs::create_dir_all(updates_dir)
        .map_err(|err| format!("Failed to create updates directory: {err}"))?;

    let final_path = updates_dir.join(&safe_filename);
    let temp_path = updates_dir.join(format!("{safe_filename}.part"));
    let _ = std::fs::remove_file(&temp_path);

    let user_agent = format!("Orbis-Desktop/{}", normalize_version(current_version));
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

pub fn install_downloaded_asset(updates_dir: &Path, asset_path: &Path) -> Result<(), String> {
    let verified_path = validate_downloaded_asset_path(updates_dir, asset_path)?;

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg(&verified_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|err| format!("Failed to launch update installer: {err}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("Update installer exited with status {status}"))
        }
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&verified_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to launch update installer: {err}"))?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        std::process::Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&verified_path)
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to launch update installer: {err}"))?;
        Ok(())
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

        let (version, url, name) = runtime
            .begin_download()
            .expect("available state should start download");
        assert_eq!(version, "0.1.14");
        assert_eq!(name, "Orbis-Rust-0.1.14-arm64.dmg");
        assert!(url.contains("Orbis-Rust-0.1.14-arm64.dmg"));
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
}
