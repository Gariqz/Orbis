use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const GITHUB_LATEST_RELEASE_URL: &str = "https://api.github.com/repos/Gariqz/Orbis/releases/latest";
const RELEASE_CHECK_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_RELEASE_NOTE_ITEMS: usize = 20;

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

fn summarize_release_notes(version: &str, body_text: &str, released_at: Option<String>) -> Vec<TauriUpdateReleaseNote> {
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

pub fn parse_github_release_payload(
    current_version: &str,
    arch: &str,
    body: &Value,
) -> Result<TauriUpdateState, String> {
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
        return Ok(TauriUpdateState::up_to_date(
            current_version,
            arch,
            checked_at,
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
    Ok(state)
}

pub async fn check_github_release_update(
    client: &reqwest::Client,
    current_version: &str,
    arch: &str,
) -> TauriUpdateState {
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
            return TauriUpdateState::error(
                current_version,
                arch,
                format!("Failed to check for updates: {err}"),
                checked_at,
            );
        }
    };

    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return TauriUpdateState::up_to_date(current_version, arch, checked_at);
    }

    if !status.is_success() {
        return TauriUpdateState::error(
            current_version,
            arch,
            format!("Update check failed with HTTP {}", status.as_u16()),
            checked_at,
        );
    }

    let payload = match response.json::<Value>().await {
        Ok(json) => json,
        Err(err) => {
            return TauriUpdateState::error(
                current_version,
                arch,
                format!("Invalid update response JSON: {err}"),
                checked_at,
            );
        }
    };

    match parse_github_release_payload(current_version, arch, &payload) {
        Ok(state) => state,
        Err(err) => TauriUpdateState::error(current_version, arch, err, checked_at),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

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
    fn utc_timestamp_formats_epoch_correctly() {
        assert_eq!(utc_timestamp_iso8601(UNIX_EPOCH), "1970-01-01T00:00:00Z");
    }
}
