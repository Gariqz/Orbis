use std::fs;
use std::path::Path;

use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::paths::T3Paths;

pub const MIN_WINDOW_WIDTH: u32 = 400;
pub const MIN_WINDOW_HEIGHT: u32 = 360;
pub const DEFAULT_TAILSCALE_SERVE_PORT: u16 = 443;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DisplayRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsDocument {
    #[serde(default = "default_true")]
    pub local_environment_enabled: bool,
    #[serde(default)]
    pub main_window_bounds: Option<WindowBounds>,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_server_exposure_mode")]
    pub server_exposure_mode: String,
    #[serde(default)]
    pub tailscale_serve_enabled: bool,
    #[serde(default = "default_tailscale_serve_port")]
    pub tailscale_serve_port: u16,
    #[serde(default = "default_quit_shortcut_mode")]
    pub quit_shortcut_mode: String,
    #[serde(default = "default_tray_sleep_mode")]
    pub tray_sleep_mode: String,
    #[serde(default)]
    pub launch_at_login: bool,
    #[serde(default)]
    pub automations_paused: bool,
    #[serde(default = "default_voice_hands_free_mode")]
    pub voice_hands_free_mode: String,
    #[serde(default = "default_voice_hotkey")]
    pub voice_hotkey: String,
    #[serde(default = "default_voice_background_reaction")]
    pub voice_background_reaction: String,
    #[serde(default = "default_voice_follow_up_seconds")]
    pub voice_follow_up_seconds: u32,
    #[serde(default)]
    pub skipped_update_version: Option<String>,
    #[serde(default)]
    pub snoozed_update_until: Option<String>,
}

fn default_true() -> bool {
    true
}

fn default_server_exposure_mode() -> String {
    "local-only".to_string()
}

fn default_tailscale_serve_port() -> u16 {
    DEFAULT_TAILSCALE_SERVE_PORT
}

fn default_quit_shortcut_mode() -> String {
    "hold".to_string()
}

fn default_tray_sleep_mode() -> String {
    "auto-unload".to_string()
}

fn default_voice_hands_free_mode() -> String {
    "ptt".to_string()
}

fn default_voice_hotkey() -> String {
    crate::voice::DEFAULT_VOICE_HOTKEY.to_string()
}

fn default_voice_background_reaction() -> String {
    "hud-pill".to_string()
}

fn default_voice_follow_up_seconds() -> u32 {
    6
}

impl Default for DesktopSettingsDocument {
    fn default() -> Self {
        Self {
            local_environment_enabled: true,
            main_window_bounds: None,
            close_to_tray: true,
            server_exposure_mode: default_server_exposure_mode(),
            tailscale_serve_enabled: false,
            tailscale_serve_port: DEFAULT_TAILSCALE_SERVE_PORT,
            quit_shortcut_mode: default_quit_shortcut_mode(),
            tray_sleep_mode: default_tray_sleep_mode(),
            launch_at_login: false,
            automations_paused: false,
            voice_hands_free_mode: default_voice_hands_free_mode(),
            voice_hotkey: default_voice_hotkey(),
            voice_background_reaction: default_voice_background_reaction(),
            voice_follow_up_seconds: default_voice_follow_up_seconds(),
            skipped_update_version: None,
            snoozed_update_until: None,
        }
    }
}

pub fn normalize_voice_background_reaction(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "open-orb" | "open_orb" => "open-orb",
        _ => "hud-pill",
    }
}

pub fn normalize_voice_follow_up_seconds(secs: u32) -> u32 {
    secs.min(15)
}

pub fn normalize_voice_hands_free_mode(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "wake-word" | "wake_word" | "wakeword" => "wake-word",
        "off" => "off",
        _ => "ptt",
    }
}

pub fn normalize_voice_hotkey(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        crate::voice::DEFAULT_VOICE_HOTKEY.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn normalize_tray_sleep_mode(raw: &str) -> &'static str {
    match raw.trim() {
        "pause" => "pause",
        "unload-webview" => "unload-webview",
        _ => "auto-unload",
    }
}

pub fn normalize_server_exposure_mode(raw: &str) -> &'static str {
    match raw.trim() {
        "network-accessible" => "network-accessible",
        _ => "local-only",
    }
}

pub fn normalize_quit_shortcut_mode(raw: &str) -> &'static str {
    match raw.trim() {
        "instant" | "direct" => "instant",
        "double-press" | "double-click" => "double-press",
        "hold" => "hold",
        _ => "hold",
    }
}

pub fn normalize_tailscale_serve_port(port: u16) -> u16 {
    if port == 0 {
        DEFAULT_TAILSCALE_SERVE_PORT
    } else {
        port
    }
}

impl DesktopSettingsDocument {
    pub fn normalized(mut self) -> Self {
        self.server_exposure_mode = normalize_server_exposure_mode(&self.server_exposure_mode).to_string();
        self.tailscale_serve_port = normalize_tailscale_serve_port(self.tailscale_serve_port);
        self.quit_shortcut_mode = normalize_quit_shortcut_mode(&self.quit_shortcut_mode).to_string();
        self.tray_sleep_mode = normalize_tray_sleep_mode(&self.tray_sleep_mode).to_string();
        self.voice_hands_free_mode =
            normalize_voice_hands_free_mode(&self.voice_hands_free_mode).to_string();
        self.voice_hotkey = normalize_voice_hotkey(&self.voice_hotkey);
        self.voice_background_reaction =
            normalize_voice_background_reaction(&self.voice_background_reaction).to_string();
        self.voice_follow_up_seconds =
            normalize_voice_follow_up_seconds(self.voice_follow_up_seconds);
        self.skipped_update_version = self
            .skipped_update_version
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        self.snoozed_update_until = self
            .snoozed_update_until
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        self
    }
}

pub fn read_client_settings(path: &Path) -> Result<Option<Value>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(format!(
                "Failed to read client settings at {}: {err}",
                path.display()
            ));
        }
    };

    let parsed: Value = serde_json::from_str(&raw).map_err(|err| {
        format!(
            "Failed to parse client settings JSON at {}: {err}",
            path.display()
        )
    })?;

    if let Some(obj) = parsed.as_object()
        && let Some(inner) = obj.get("settings")
        && inner.is_object()
    {
        return Ok(Some(inner.clone()));
    }

    if parsed.is_object() {
        return Ok(Some(parsed));
    }

    Ok(None)
}

pub fn write_client_settings(path: &Path, settings: &Value) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(settings)
        .map_err(|err| format!("Failed to serialize client settings: {err}"))?;
    atomic_write_string(path, &format!("{serialized}\n"))
}

pub fn extract_macos_backdrop_style(settings: Option<&Value>) -> String {
    settings
        .and_then(Value::as_object)
        .and_then(|obj| obj.get("macosBackdropStyle"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| "macos-glass".to_string())
}

pub fn read_connection_catalog(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(content) => {
            let trimmed = content.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(content))
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!(
            "Failed to read connection catalog at {}: {err}",
            path.display()
        )),
    }
}

pub fn write_connection_catalog(path: &Path, catalog: &str) -> Result<(), String> {
    atomic_write_string(path, catalog)
}

pub fn read_desktop_settings(paths: &T3Paths) -> DesktopSettingsDocument {
    let raw = match fs::read_to_string(&paths.desktop_settings_path) {
        Ok(content) => content,
        Err(_) => return DesktopSettingsDocument::default(),
    };
    serde_json::from_str::<DesktopSettingsDocument>(&raw)
        .map(DesktopSettingsDocument::normalized)
        .unwrap_or_default()
}

pub fn write_desktop_settings(
    paths: &T3Paths,
    doc: &DesktopSettingsDocument,
) -> Result<(), String> {
    let normalized = doc.clone().normalized();
    let serialized = serde_json::to_string_pretty(&normalized)
        .map_err(|err| format!("Failed to serialize desktop settings: {err}"))?;
    atomic_write_string(&paths.desktop_settings_path, &format!("{serialized}\n"))
}

pub fn update_desktop_settings<F>(
    paths: &T3Paths,
    mutate: F,
) -> Result<DesktopSettingsDocument, String>
where
    F: FnOnce(&mut DesktopSettingsDocument),
{
    let mut doc = read_desktop_settings(paths);
    mutate(&mut doc);
    let normalized = doc.normalized();
    write_desktop_settings(paths, &normalized)?;
    Ok(normalized)
}

pub fn read_local_environment_enabled(paths: &T3Paths) -> bool {
    read_desktop_settings(paths).local_environment_enabled
}

pub fn write_local_environment_enabled(paths: &T3Paths, enabled: bool) -> Result<(), String> {
    update_desktop_settings(paths, |doc| {
        doc.local_environment_enabled = enabled;
    })?;
    Ok(())
}

pub fn extract_quit_shortcut_mode(
    client_settings: Option<&Value>,
    desktop_settings: &DesktopSettingsDocument,
) -> &'static str {
    if let Some(raw) = client_settings
        .and_then(Value::as_object)
        .and_then(|obj| obj.get("confirmQuit"))
        .and_then(Value::as_str)
    {
        return normalize_quit_shortcut_mode(raw);
    }
    normalize_quit_shortcut_mode(&desktop_settings.quit_shortcut_mode)
}

pub fn clamp_window_bounds(
    bounds: &WindowBounds,
    displays: &[DisplayRect],
) -> Option<WindowBounds> {
    if bounds.width == 0 || bounds.height == 0 {
        return None;
    }

    if displays.is_empty() {
        return Some(WindowBounds {
            x: bounds.x,
            y: bounds.y,
            width: bounds.width.max(MIN_WINDOW_WIDTH),
            height: bounds.height.max(MIN_WINDOW_HEIGHT),
            maximized: bounds.maximized,
        });
    }

    let bounds_right = (bounds.x as i64).saturating_add(bounds.width as i64);
    let bounds_bottom = (bounds.y as i64).saturating_add(bounds.height as i64);
    let bounds_cx = (bounds.x as i64).saturating_add((bounds.width / 2) as i64);
    let bounds_cy = (bounds.y as i64).saturating_add((bounds.height / 2) as i64);

    let mut best_display = displays[0];
    let mut best_overlap: i128 = -1;
    let mut best_dist_sq: i128 = i128::MAX;

    for &display in displays {
        let disp_right = (display.x as i64).saturating_add(display.width as i64);
        let disp_bottom = (display.y as i64).saturating_add(display.height as i64);
        let overlap_w = (bounds_right.min(disp_right) - (bounds.x as i64).max(display.x as i64)).max(0) as i128;
        let overlap_h = (bounds_bottom.min(disp_bottom) - (bounds.y as i64).max(display.y as i64)).max(0) as i128;
        let overlap = overlap_w * overlap_h;

        let disp_cx = (display.x as i64).saturating_add((display.width / 2) as i64);
        let disp_cy = (display.y as i64).saturating_add((display.height / 2) as i64);
        let dx = (bounds_cx - disp_cx) as i128;
        let dy = (bounds_cy - disp_cy) as i128;
        let dist_sq = dx * dx + dy * dy;

        if overlap > best_overlap || (overlap == best_overlap && dist_sq < best_dist_sq) {
            best_overlap = overlap;
            best_dist_sq = dist_sq;
            best_display = display;
        }
    }

    let max_width = best_display.width.max(1);
    let max_height = best_display.height.max(1);
    let width = bounds.width.max(MIN_WINDOW_WIDTH.min(max_width)).min(max_width);
    let height = bounds.height.max(MIN_WINDOW_HEIGHT.min(max_height)).min(max_height);

    let max_x = best_display
        .x
        .saturating_add(best_display.width.saturating_sub(width) as i32);
    let max_y = best_display
        .y
        .saturating_add(best_display.height.saturating_sub(height) as i32);

    Some(WindowBounds {
        x: bounds.x.clamp(best_display.x, max_x),
        y: bounds.y.clamp(best_display.y, max_y),
        width,
        height,
        maximized: bounds.maximized,
    })
}

pub fn read_host_environment_id(paths: &T3Paths) -> Option<String> {
    let raw = fs::read_to_string(&paths.environment_id_path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn atomic_write_string(target_path: &Path, contents: &str) -> Result<(), String> {
    let resolved = fs::canonicalize(target_path).unwrap_or_else(|_| target_path.to_path_buf());
    let parent = resolved
        .parent()
        .ok_or_else(|| format!("Target path has no parent directory: {}", resolved.display()))?;
    fs::create_dir_all(parent).map_err(|err| {
        format!(
            "Failed to create directory {}: {err}",
            parent.display()
        )
    })?;

    let mut rand_bytes = [0u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut rand_bytes);
    let suffix = hex::encode(rand_bytes);
    let file_name = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let temp_path = parent.join(format!("{file_name}.{}.{suffix}.tmp", std::process::id()));

    fs::write(&temp_path, contents).map_err(|err| {
        format!(
            "Failed to write temporary file {}: {err}",
            temp_path.display()
        )
    })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "Failed to set permissions on {}: {err}",
                temp_path.display()
            ));
        }
    }

    if let Err(err) = fs::rename(&temp_path, &resolved) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!(
            "Failed to replace {}: {err}",
            resolved.display()
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn client_settings_round_trip_and_missing_file() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let settings_path = temp_dir.join("client-settings.json");
        assert!(read_client_settings(&settings_path).unwrap().is_none());

        let payload = json!({
            "macosBackdropStyle": "macos-hud",
            "theme": "dark"
        });
        write_client_settings(&settings_path, &payload).unwrap();

        let read_back = read_client_settings(&settings_path).unwrap().unwrap();
        assert_eq!(read_back, payload);
        assert_eq!(
            extract_macos_backdrop_style(Some(&read_back)),
            "macos-hud"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn client_settings_unwraps_legacy_envelope() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-legacy-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let settings_path = temp_dir.join("client-settings.json");
        fs::write(
            &settings_path,
            r#"{"settings":{"theme":"light","macosBackdropStyle":"off"}}"#,
        )
        .unwrap();

        let decoded = read_client_settings(&settings_path).unwrap().unwrap();
        assert_eq!(decoded["theme"], "light");
        assert_eq!(extract_macos_backdrop_style(Some(&decoded)), "off");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn extract_macos_backdrop_style_handles_custom_image_and_ambient() {
        let custom_image = json!({
            "macosBackdropStyle": "custom-image",
            "macosBackdropBlur": 24
        });
        assert_eq!(
            extract_macos_backdrop_style(Some(&custom_image)),
            "custom-image"
        );

        let ambient = json!({
            "macosBackdropStyle": "ambient"
        });
        assert_eq!(extract_macos_backdrop_style(Some(&ambient)), "ambient");

        assert_eq!(extract_macos_backdrop_style(None), "macos-glass");
    }

    #[test]
    fn desktop_settings_backward_compatible_and_round_trip() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-desktop-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let paths = T3Paths {
            home_dir: temp_dir.clone(),
            base_dir: temp_dir.clone(),
            client_settings_path: temp_dir.join("client-settings.json"),
            desktop_settings_path: temp_dir.join("desktop-settings-tauri.json"),
            connection_catalog_path: temp_dir.join("connection-catalog-tauri.json"),
            environment_id_path: temp_dir.join("environment-id"),
        };

        // Missing file uses defaults
        let defaults = read_desktop_settings(&paths);
        assert!(defaults.local_environment_enabled);
        assert!(defaults.close_to_tray);
        assert_eq!(defaults.server_exposure_mode, "local-only");
        assert!(!defaults.tailscale_serve_enabled);
        assert_eq!(defaults.tailscale_serve_port, 443);
        assert_eq!(defaults.quit_shortcut_mode, "hold");
        assert_eq!(defaults.tray_sleep_mode, "auto-unload");
        assert!(!defaults.launch_at_login);
        assert!(!defaults.automations_paused);
        assert_eq!(defaults.voice_hands_free_mode, "ptt");
        assert_eq!(defaults.voice_hotkey, crate::voice::DEFAULT_VOICE_HOTKEY);
        assert_eq!(defaults.voice_background_reaction, "hud-pill");
        assert_eq!(defaults.voice_follow_up_seconds, 6);
        assert!(defaults.main_window_bounds.is_none());

        // Legacy file with only localEnvironmentEnabled still loads with defaults
        fs::write(&paths.desktop_settings_path, r#"{"localEnvironmentEnabled":false}"#).unwrap();
        let legacy = read_desktop_settings(&paths);
        assert!(!legacy.local_environment_enabled);
        assert!(legacy.close_to_tray);
        assert_eq!(legacy.server_exposure_mode, "local-only");
        assert_eq!(legacy.tray_sleep_mode, "auto-unload");
        assert!(!legacy.launch_at_login);
        assert!(!legacy.automations_paused);
        assert_eq!(legacy.voice_hands_free_mode, "ptt");
        assert_eq!(legacy.voice_hotkey, crate::voice::DEFAULT_VOICE_HOTKEY);
        assert_eq!(legacy.voice_background_reaction, "hud-pill");
        assert_eq!(legacy.voice_follow_up_seconds, 6);

        // Read-modify-write preserves unrelated fields
        update_desktop_settings(&paths, |doc| {
            doc.main_window_bounds = Some(WindowBounds {
                x: 100,
                y: 50,
                width: 1280,
                height: 820,
                maximized: false,
            });
            doc.server_exposure_mode = "network-accessible".to_string();
            doc.tailscale_serve_enabled = true;
            doc.tailscale_serve_port = 8443;
            doc.quit_shortcut_mode = "double-press".to_string();
            doc.close_to_tray = false;
            doc.tray_sleep_mode = "unload-webview".to_string();
            doc.launch_at_login = true;
            doc.automations_paused = true;
        })
        .unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&paths.desktop_settings_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        write_local_environment_enabled(&paths, true).unwrap();
        let updated = read_desktop_settings(&paths);
        assert!(updated.local_environment_enabled);
        assert!(!updated.close_to_tray);
        assert_eq!(updated.server_exposure_mode, "network-accessible");
        assert!(updated.tailscale_serve_enabled);
        assert_eq!(updated.tailscale_serve_port, 8443);
        assert_eq!(updated.quit_shortcut_mode, "double-press");
        assert_eq!(updated.tray_sleep_mode, "unload-webview");
        assert!(updated.launch_at_login);
        assert!(updated.automations_paused);

        // Invalid traySleepMode normalizes to "auto-unload"
        fs::write(
            &paths.desktop_settings_path,
            r#"{"traySleepMode":"invalid-mode","launchAtLogin":true}"#,
        )
        .unwrap();
        let normalized = read_desktop_settings(&paths);
        assert_eq!(normalized.tray_sleep_mode, "auto-unload");
        assert!(normalized.launch_at_login);
        assert_eq!(
            updated.main_window_bounds,
            Some(WindowBounds {
                x: 100,
                y: 50,
                width: 1280,
                height: 820,
                maximized: false,
            })
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn clamp_window_bounds_clamps_offscreen_and_oversized_bounds() {
        let displays = [
            DisplayRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            DisplayRect {
                x: 1920,
                y: 0,
                width: 1440,
                height: 900,
            },
        ];

        // Valid bounds inside first monitor remain unchanged
        let valid = WindowBounds {
            x: 120,
            y: 80,
            width: 1100,
            height: 780,
            maximized: false,
        };
        assert_eq!(clamp_window_bounds(&valid, &displays), Some(valid));

        // Disconnected / offscreen bounds clamp back onto nearest display
        let offscreen = WindowBounds {
            x: 5000,
            y: 1200,
            width: 1200,
            height: 800,
            maximized: true,
        };
        assert_eq!(
            clamp_window_bounds(&offscreen, &displays),
            Some(WindowBounds {
                x: 1920 + (1440 - 1200),
                y: 900 - 800,
                width: 1200,
                height: 800,
                maximized: true,
            })
        );

        // Zero-sized bounds are rejected
        let zero = WindowBounds {
            x: 0,
            y: 0,
            width: 0,
            height: 500,
            maximized: false,
        };
        assert_eq!(clamp_window_bounds(&zero, &displays), None);
    }

    #[test]
    fn desktop_settings_normalizes_voice_fields_and_round_trips() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-voice-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let paths = T3Paths {
            home_dir: temp_dir.clone(),
            base_dir: temp_dir.clone(),
            client_settings_path: temp_dir.join("client-settings.json"),
            desktop_settings_path: temp_dir.join("desktop-settings-tauri.json"),
            connection_catalog_path: temp_dir.join("connection-catalog-tauri.json"),
            environment_id_path: temp_dir.join("environment-id"),
        };

        fs::write(
            &paths.desktop_settings_path,
            r#"{"voiceHandsFreeMode":"  WAKE-WORD ","voiceHotkey":"   ","voiceBackgroundReaction":"open_orb","voiceFollowUpSeconds":99}"#,
        )
        .unwrap();
        let loaded = read_desktop_settings(&paths);
        assert_eq!(loaded.voice_hands_free_mode, "wake-word");
        assert_eq!(loaded.voice_hotkey, crate::voice::DEFAULT_VOICE_HOTKEY);
        assert_eq!(loaded.voice_background_reaction, "open-orb");
        assert_eq!(loaded.voice_follow_up_seconds, 15);

        let updated = update_desktop_settings(&paths, |doc| {
            doc.voice_hands_free_mode = "off".to_string();
            doc.voice_hotkey = "  Alt+Space  ".to_string();
            doc.voice_background_reaction = "unexpected".to_string();
            doc.voice_follow_up_seconds = 10;
        })
        .unwrap();
        assert_eq!(updated.voice_hands_free_mode, "off");
        assert_eq!(updated.voice_hotkey, "Alt+Space");
        assert_eq!(updated.voice_background_reaction, "hud-pill");
        assert_eq!(updated.voice_follow_up_seconds, 10);

        let reread = read_desktop_settings(&paths);
        assert_eq!(reread.voice_hands_free_mode, "off");
        assert_eq!(reread.voice_hotkey, "Alt+Space");
        assert_eq!(reread.voice_background_reaction, "hud-pill");
        assert_eq!(reread.voice_follow_up_seconds, 10);

        assert_eq!(normalize_voice_background_reaction("OPEN-ORB"), "open-orb");
        assert_eq!(normalize_voice_background_reaction("open_orb"), "open-orb");
        assert_eq!(normalize_voice_background_reaction("hud-pill"), "hud-pill");
        assert_eq!(normalize_voice_background_reaction("anything"), "hud-pill");
        assert_eq!(normalize_voice_follow_up_seconds(0), 0);
        assert_eq!(normalize_voice_follow_up_seconds(6), 6);
        assert_eq!(normalize_voice_follow_up_seconds(15), 15);
        assert_eq!(normalize_voice_follow_up_seconds(42), 15);

        fs::write(
            &paths.desktop_settings_path,
            r#"{"voiceHandsFreeMode":"unknown"}"#,
        )
        .unwrap();
        let fallback = read_desktop_settings(&paths);
        assert_eq!(fallback.voice_hands_free_mode, "ptt");
        assert_eq!(fallback.voice_hotkey, crate::voice::DEFAULT_VOICE_HOTKEY);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn normalize_tray_sleep_mode_supports_all_modes_and_defaults_to_auto_unload() {
        assert_eq!(normalize_tray_sleep_mode("pause"), "pause");
        assert_eq!(normalize_tray_sleep_mode("  pause  "), "pause");
        assert_eq!(normalize_tray_sleep_mode("unload-webview"), "unload-webview");
        assert_eq!(normalize_tray_sleep_mode("  unload-webview  "), "unload-webview");
        assert_eq!(normalize_tray_sleep_mode("auto-unload"), "auto-unload");
        assert_eq!(normalize_tray_sleep_mode("  auto-unload  "), "auto-unload");
        assert_eq!(normalize_tray_sleep_mode("unknown"), "auto-unload");
    }

    #[test]
    fn desktop_settings_update_skip_and_snooze_round_trip_and_backward_compat() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-updater-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let paths = T3Paths {
            home_dir: temp_dir.clone(),
            base_dir: temp_dir.clone(),
            client_settings_path: temp_dir.join("client-settings.json"),
            desktop_settings_path: temp_dir.join("desktop-settings-tauri.json"),
            connection_catalog_path: temp_dir.join("connection-catalog-tauri.json"),
            environment_id_path: temp_dir.join("environment-id"),
        };

        // Legacy file missing update preferences defaults cleanly to None
        fs::write(&paths.desktop_settings_path, r#"{"traySleepMode":"auto-unload"}"#).unwrap();
        let loaded = read_desktop_settings(&paths);
        assert_eq!(loaded.tray_sleep_mode, "auto-unload");
        assert_eq!(loaded.skipped_update_version, None);
        assert_eq!(loaded.snoozed_update_until, None);

        // Saving and normalizing trims whitespace and turns blank strings into None
        let updated = update_desktop_settings(&paths, |doc| {
            doc.skipped_update_version = Some("  0.3.0  ".to_string());
            doc.snoozed_update_until = Some(" 2026-12-24T12:00:00Z ".to_string());
        })
        .unwrap();
        assert_eq!(updated.skipped_update_version.as_deref(), Some("0.3.0"));
        assert_eq!(
            updated.snoozed_update_until.as_deref(),
            Some("2026-12-24T12:00:00Z")
        );

        let cleared = update_desktop_settings(&paths, |doc| {
            doc.skipped_update_version = Some("   ".to_string());
            doc.snoozed_update_until = None;
        })
        .unwrap();
        assert_eq!(cleared.skipped_update_version, None);
        assert_eq!(cleared.snoozed_update_until, None);

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
