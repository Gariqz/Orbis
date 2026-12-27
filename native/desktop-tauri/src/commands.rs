use std::fs;
use std::net::{Ipv4Addr, UdpSocket};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::backend::{BackendExposureConfig, BackendManager, LocalBootstrapEntry};
use crate::paths::{expand_tilde, T3Paths};
use crate::preview::{
    build_preview_diagnostics_init_script, build_preview_element_picker_script,
    preview_window_label, validate_picked_element_payload, validate_preview_tab_id,
    validate_preview_url, PreviewDiagnosticsRegistry, PreviewDiagnosticsSnapshot,
    PreviewPickedElementPayload, PreviewWindowEntry, PreviewWindowRegistry,
};
use crate::settings::{
    extract_macos_backdrop_style, normalize_server_exposure_mode, normalize_tailscale_serve_port,
    normalize_tray_sleep_mode, normalize_voice_background_reaction,
    normalize_voice_follow_up_seconds, normalize_voice_hands_free_mode, normalize_voice_hotkey,
    read_client_settings, read_connection_catalog, read_desktop_settings, read_host_environment_id,
    read_local_environment_enabled, update_desktop_settings, write_client_settings,
    write_connection_catalog, write_local_environment_enabled, WindowBounds,
};
use crate::updater::{
    check_github_release_update_with_etag_for_channel, compute_snooze_until_iso,
    download_release_asset_with_checksums_and_sigs, install_downloaded_asset, normalize_version,
    now_iso8601, should_notify_update, will_install_launch_atomic_swap,
    write_persisted_update_channel, DownloadProgressUpdate, GitHubReleaseCheckOutcome,
    InstallAssetOutcome, TauriUpdateActionResult, TauriUpdateState, TauriUpdaterRuntime,
};
use crate::vibrancy::{apply_macos_backdrop, apply_window_theme};

const READ_MEDIA_MAX_BYTES: usize = 256 * 1024 * 1024;
const PICKED_THEME_FILE_MAX_BYTES: u64 = 256 * 1024;
const TAILSCALE_STATUS_TIMEOUT: Duration = Duration::from_millis(3_500);
const TAILSCALE_PROBE_TIMEOUT: Duration = Duration::from_millis(2_500);
pub const QUIT_HOLD_DURATION_MS: u128 = 1_000;
pub const QUIT_DOUBLE_PRESS_MS: u128 = 1_200;

#[derive(Debug, Default)]
pub struct QuitShortcutTracker {
    pub active_since: Option<Instant>,
    pub last_event_at: Option<Instant>,
    pub event_count: u32,
    pub generation: u64,
    pub hint_visible: bool,
    pub active_mode: Option<String>,
}

pub struct AppState {
    pub paths: T3Paths,
    pub resource_dir: Option<PathBuf>,
    pub backend: BackendManager,
    pub current_backdrop_style: Mutex<String>,
    pub http_client: reqwest::Client,
    pub deep_links: crate::deeplink::DeepLinkQueue,
    pub zoom_factor: Mutex<f64>,
    pub preview_windows: PreviewWindowRegistry,
    pub preview_diagnostics: PreviewDiagnosticsRegistry,
    pub updater: Mutex<TauriUpdaterRuntime>,
    pub explicit_quit: AtomicBool,
    pub suppress_next_exit_for_tray_unload: AtomicBool,
    pub auto_unload_generation: AtomicU64,
    pub auto_unload_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    pub saved_bounds: Mutex<Option<WindowBounds>>,
    pub quit_shortcut: Mutex<QuitShortcutTracker>,
    pub tray_icon: Mutex<Option<tauri::tray::TrayIcon<tauri::Wry>>>,
    pub tray_menu: Mutex<Option<tauri::menu::Menu<tauri::Wry>>>,
    pub tray_fleet_state: Mutex<crate::menu::FleetTrayState>,
    pub tray_fleet_routes: Mutex<std::collections::HashMap<String, String>>,
    pub tray_next_automation: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    pub tray_next_automation_label: Mutex<String>,
    pub tray_pause_automations: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    pub tray_voice_toggle: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    pub tray_voice_mute: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    pub tray_voice_status: Mutex<(crate::voice_daemon::DaemonPhase, bool)>,
    pub last_focus_update_check_epoch_secs: AtomicU64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickFolderOptions {
    pub initial_path: Option<String>,
    pub target_environment_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedThemeFile {
    pub name: String,
    pub size: u64,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopMediaReadResponse {
    pub status: u16,
    pub mime_type: String,
    pub data_base64: String,
}

#[tauri::command]
pub async fn get_local_environment_bearer_token(state: State<'_, AppState>) -> Result<String, String> {
    state.backend.get_bearer_token().await
}

#[tauri::command]
pub fn get_local_environment_bootstraps(state: State<'_, AppState>) -> Vec<LocalBootstrapEntry> {
    state.backend.bootstraps()
}

#[tauri::command]
pub fn get_local_backend_diagnostics(state: State<'_, AppState>) -> Value {
    state.backend.diagnostics()
}

#[tauri::command]
pub fn get_host_environment_id(state: State<'_, AppState>) -> Option<String> {
    read_host_environment_id(&state.paths)
}

#[tauri::command]
pub fn get_database_migration_progress() -> Option<Value> {
    None
}

#[tauri::command]
pub fn get_local_environment_enabled(state: State<'_, AppState>) -> bool {
    read_local_environment_enabled(&state.paths)
}

#[tauri::command]
pub fn set_local_environment_enabled(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    write_local_environment_enabled(&state.paths, enabled)
}

#[tauri::command]
pub fn get_client_settings(state: State<'_, AppState>) -> Result<Option<Value>, String> {
    read_client_settings(&state.paths.client_settings_path)
}

#[tauri::command]
pub fn set_client_settings(
    state: State<'_, AppState>,
    window: WebviewWindow,
    settings: Value,
) -> Result<(), String> {
    write_client_settings(&state.paths.client_settings_path, &settings)?;
    let next_style = extract_macos_backdrop_style(Some(&settings));
    let should_apply = {
        let mut current = state
            .current_backdrop_style
            .lock()
            .map_err(|_| "Backdrop style mutex poisoned".to_string())?;
        if *current != next_style {
            *current = next_style.clone();
            true
        } else {
            false
        }
    };
    if should_apply {
        apply_macos_backdrop(&window, &next_style);
    }
    Ok(())
}

#[tauri::command]
pub fn get_connection_catalog(state: State<'_, AppState>) -> Result<Option<String>, String> {
    read_connection_catalog(&state.paths.connection_catalog_path)
}

#[tauri::command]
pub fn set_connection_catalog(state: State<'_, AppState>, input: Value) -> Result<bool, String> {
    let catalog = match input {
        Value::String(s) => s,
        Value::Object(mut map) => match map.remove("catalog") {
            Some(Value::String(s)) => s,
            _ => return Ok(false),
        },
        _ => return Ok(false),
    };
    write_connection_catalog(&state.paths.connection_catalog_path, &catalog)?;
    Ok(true)
}

#[tauri::command]
pub fn set_theme(window: WebviewWindow, theme: String) {
    apply_window_theme(&window, &theme);
}

fn resolve_initial_directory(raw: &str, home_dir: &std::path::Path) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = expand_tilde(trimmed, home_dir);
    if expanded.is_dir() {
        return Some(expanded);
    }
    expanded
        .parent()
        .filter(|parent| parent.is_dir())
        .map(std::path::Path::to_path_buf)
}

#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    options: Option<PickFolderOptions>,
) -> Result<Option<String>, String> {
    if !read_local_environment_enabled(&state.paths) {
        return Ok(None);
    }
    if let Some(target_id) = options
        .as_ref()
        .and_then(|o| o.target_environment_id.as_deref())
        && target_id != "primary"
    {
        return Ok(None);
    }

    let mut builder = app.dialog().file();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        builder = builder.set_parent(&window);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = &window;
    if let Some(raw_initial) = options.and_then(|o| o.initial_path)
        && let Some(dir) = resolve_initial_directory(&raw_initial, &state.paths.home_dir)
    {
        builder = builder.set_directory(dir);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_folder(move |selected| {
        let path = selected
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(path);
    });
    rx.await
        .map_err(|_| "Folder picker dialog failed to respond.".to_string())
}

#[tauri::command]
pub async fn pick_project_favicon(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    initial_path: Option<String>,
) -> Result<Option<String>, String> {
    if !read_local_environment_enabled(&state.paths) {
        return Ok(None);
    }

    let mut builder = app.dialog().file().add_filter(
        "Images",
        &[
            "avif", "bmp", "gif", "ico", "heic", "heif", "jpeg", "jpg", "png", "svg", "tif",
            "tiff", "webp", "icns",
        ],
    );
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        builder = builder.set_parent(&window);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = &window;
    if let Some(raw_initial) = initial_path
        && let Some(dir) = resolve_initial_directory(&raw_initial, &state.paths.home_dir)
    {
        builder = builder.set_directory(dir);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_file(move |selected| {
        let path = selected
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(path);
    });
    rx.await
        .map_err(|_| "Image picker dialog failed to respond.".to_string())
}

#[tauri::command]
pub async fn pick_theme_files(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<Vec<PickedThemeFile>>, String> {
    let mut builder = app.dialog().file().add_filter("JSON", &["json"]);
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        builder = builder.set_parent(&window);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = &window;
    let extensions_dir = state.paths.home_dir.join(".vscode").join("extensions");
    if extensions_dir.exists() {
        builder = builder.set_directory(extensions_dir);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_files(move |selected| {
        let paths = selected.map(|items| {
            items
                .into_iter()
                .filter_map(|fp| fp.into_path().ok())
                .collect::<Vec<PathBuf>>()
        });
        let _ = tx.send(paths);
    });

    let Some(paths) = rx
        .await
        .map_err(|_| "Theme file picker dialog failed to respond.".to_string())?
    else {
        return Ok(None);
    };
    if paths.is_empty() {
        return Ok(None);
    }

    let files = paths
        .into_iter()
        .map(|file_path| {
            let name = file_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("theme.json")
                .to_string();
            let size = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
            if size > PICKED_THEME_FILE_MAX_BYTES {
                return PickedThemeFile {
                    name,
                    size,
                    text: String::new(),
                };
            }
            let text = fs::read_to_string(&file_path).unwrap_or_default();
            PickedThemeFile { name, size, text }
        })
        .collect();

    Ok(Some(files))
}

fn is_allowed_external_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw) else {
        return false;
    };
    match parsed.scheme() {
        "http" | "https" => true,
        "vscode" | "vscode-insiders" | "cursor" | "windsurf" | "zed" | "jetbrains" | "antigravity"
        | "kiro" => {
            parsed.username().is_empty() && parsed.password().is_none()
        }
        _ => false,
    }
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> bool {
    if !is_allowed_external_url(&url) {
        return false;
    }
    app.opener().open_url(url, None::<&str>).is_ok()
}

#[tauri::command]
pub fn open_system_settings(app: AppHandle, pane: String) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    let settings_url = match pane.as_str() {
        "full-disk-access" => {
            "x-apple.settings.PrivacySecurity.extension?Privacy_AllFiles"
        }
        "screen-recording" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        "accessibility" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        _ => return false,
    };
    app.opener().open_url(settings_url, None::<&str>).is_ok()
}

fn is_allowed_local_media_url(url: &str, backend_port: Option<u16>) -> bool {
    let Some(expected_port) = backend_port.filter(|&port| port > 0) else {
        return false;
    };
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    if parsed.scheme() != "http" {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let normalized_host = host.trim_end_matches('.').to_ascii_lowercase();
    if normalized_host != "127.0.0.1" && normalized_host != "localhost" {
        return false;
    }
    parsed.port_or_known_default() == Some(expected_port)
}

#[tauri::command]
pub async fn read_media(
    state: State<'_, AppState>,
    url: String,
) -> Result<Option<DesktopMediaReadResponse>, String> {
    if !is_allowed_local_media_url(&url, state.backend.port()) {
        return Ok(None);
    }
    let Ok(parsed) = Url::parse(&url) else {
        return Ok(None);
    };

    let Ok(response) = state.http_client.get(parsed).send().await else {
        return Ok(None);
    };

    let status = response.status().as_u16();
    let mime_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if !response.status().is_success() {
        return Ok(Some(DesktopMediaReadResponse {
            status,
            mime_type,
            data_base64: String::new(),
        }));
    }

    if let Some(len) = response.content_length()
        && len as usize > READ_MEDIA_MAX_BYTES
    {
        return Ok(Some(DesktopMediaReadResponse {
            status: 413,
            mime_type,
            data_base64: String::new(),
        }));
    }

    let Ok(bytes) = response.bytes().await else {
        return Ok(None);
    };
    if bytes.len() > READ_MEDIA_MAX_BYTES {
        return Ok(Some(DesktopMediaReadResponse {
            status: 413,
            mime_type,
            data_base64: String::new(),
        }));
    }

    let data_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(DesktopMediaReadResponse {
        status,
        mime_type,
        data_base64,
    }))
}

#[tauri::command]
pub async fn read_dropped_file_bytes(
    registry: State<'_, crate::drop_files::DropGrantRegistry>,
    drop_id: String,
    file_path: String,
) -> Result<crate::drop_files::DroppedFileBytes, String> {
    let registry = registry.inner().clone();
    tokio::task::spawn_blocking(move || registry.read_granted_file_bytes(&drop_id, &file_path))
        .await
        .map_err(|err| format!("Failed to read dropped file: {err}"))?
}

#[tauri::command]
pub async fn upload_dropped_file(
    registry: State<'_, crate::drop_files::DropGrantRegistry>,
    drop_id: String,
    file_path: String,
    upload_url: String,
    method: Option<String>,
    headers: Option<std::collections::HashMap<String, String>>,
) -> Result<crate::drop_files::DropUploadResult, String> {
    let method = method.unwrap_or_else(|| "PUT".to_string());
    let headers = headers.unwrap_or_default();
    registry
        .upload_granted_file(&drop_id, &file_path, &upload_url, &method, &headers)
        .await
}

#[tauri::command]
pub fn reveal_window(app: AppHandle) {
    crate::reveal_main_window(&app);
}

#[tauri::command]
pub fn sync_html_fullscreen(window: WebviewWindow, fullscreen: bool) {
    let _ = window.set_fullscreen(fullscreen);
}

#[tauri::command]
pub fn get_window_fullscreen_state(window: WebviewWindow) -> bool {
    window.is_fullscreen().unwrap_or(false)
}

#[tauri::command]
pub fn start_window_drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
pub fn toggle_window_maximize(window: WebviewWindow) {
    let is_maximized = window.is_maximized().unwrap_or(false);
    if is_maximized {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
pub fn set_notification_badge(app: AppHandle, window: WebviewWindow, count: u32) {
    let badge = if count == 0 {
        None
    } else {
        Some(count as i64)
    };
    let _ = window.set_badge_count(badge);

    if let Some(tray) = app.tray_by_id("orbis-tray") {
        let tooltip = if count > 0 {
            format!("Orbis ({count} pending)")
        } else {
            "Orbis".to_string()
        };
        let _ = tray.set_tooltip(Some(&tooltip));
    }
}

#[tauri::command]
pub async fn request_quit(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state
        .explicit_quit
        .store(true, std::sync::atomic::Ordering::Release);
    if let Some(voice) = app.try_state::<crate::voice::VoiceController>() {
        voice.stop_all();
    }
    state.backend.shutdown().await;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn web_links_set_ready(state: State<'_, AppState>) -> Vec<String> {
    state.deep_links.mark_ready()
}

#[tauri::command]
pub async fn send_native_notification(
    title: String,
    body: String,
    actions: Option<crate::notifications::NotificationActions>,
) -> Result<(), String> {
    let request = crate::notifications::NotificationRequest {
        title,
        body,
        actions,
    };
    tokio::task::spawn_blocking(move || crate::notifications::send_os_notification_request(&request))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn reveal_in_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Path cannot be empty".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let target = PathBuf::from(&trimmed);
        if !target.exists() {
            return Err(format!("Path does not exist: {trimmed}"));
        }
        #[cfg(target_os = "macos")]
        {
            let status = std::process::Command::new("open")
                .arg("-R")
                .arg(&target)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map_err(|err| err.to_string())?;
            if status.success() {
                return Ok(());
            }
            let fallback = if target.is_dir() {
                target.as_path()
            } else {
                target.parent().unwrap_or(target.as_path())
            };
            let fallback_status = std::process::Command::new("open")
                .arg(fallback)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map_err(|err| err.to_string())?;
            if fallback_status.success() {
                Ok(())
            } else {
                Err(format!("Failed to reveal path: {trimmed}"))
            }
        }
        #[cfg(target_os = "linux")]
        {
            let dir = if target.is_dir() {
                target.as_path()
            } else {
                target.parent().unwrap_or(target.as_path())
            };
            let status = std::process::Command::new("xdg-open")
                .arg(dir)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map_err(|err| err.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(format!("Failed to reveal path: {trimmed}"))
            }
        }
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(format!("/select,{}", target.display()))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|err| err.to_string())?;
            Ok(())
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = target;
            Err("Reveal in folder is unsupported on this platform".to_string())
        }
    })
    .await
    .map_err(|err| err.to_string())?
}

pub fn apply_main_window_zoom(
    app: &AppHandle,
    window: &WebviewWindow,
    target_factor: f64,
) -> Result<f64, String> {
    if !target_factor.is_finite() {
        return Err("Zoom factor must be a finite number".to_string());
    }
    let clamped = (target_factor.clamp(0.5, 3.0) * 100.0).round() / 100.0;
    window.set_zoom(clamped).map_err(|err| err.to_string())?;
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.zoom_factor.lock() {
        *guard = clamped;
    }
    let _ = window.emit("t3:zoom-changed", clamped);
    Ok(clamped)
}

#[tauri::command]
pub fn get_window_zoom_factor(state: State<'_, AppState>) -> f64 {
    state.zoom_factor.lock().map(|guard| *guard).unwrap_or(1.0)
}

#[tauri::command]
pub fn set_window_zoom_factor(
    app: AppHandle,
    window: WebviewWindow,
    factor: f64,
) -> Result<f64, String> {
    apply_main_window_zoom(&app, &window, factor)
}

#[tauri::command]
pub fn get_process_memory_bytes() -> Option<u64> {
    #[cfg(unix)]
    {
        let pid = std::process::id().to_string();
        let output = std::process::Command::new("ps")
            .args(["-o", "rss=", "-p", &pid])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let kb = stdout.trim().parse::<u64>().ok()?;
        kb.checked_mul(1024)
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[tauri::command]
pub fn open_preview_window(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    url: String,
    title: Option<String>,
) -> Result<PreviewWindowEntry, String> {
    let parsed_url = validate_preview_url(&url)?;
    let normalized_url = parsed_url.to_string();
    let label = preview_window_label(&tab_id);
    let clean_tab_id = {
        let trimmed = tab_id.trim();
        if trimmed.is_empty() {
            "main".to_string()
        } else {
            trimmed.to_string()
        }
    };
    let clean_title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    let entry = PreviewWindowEntry {
        tab_id: clean_tab_id,
        label: label.clone(),
        url: normalized_url,
    };

    if let Some(existing) = app.get_webview_window(&label) {
        existing
            .navigate(parsed_url)
            .map_err(|err| err.to_string())?;
        state.preview_diagnostics.clear(&entry.tab_id);
        if let Some(title_text) = clean_title.as_deref() {
            let _ = existing.set_title(title_text);
        }
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return state.preview_windows.upsert(entry);
    }

    let (stored, evicted) = state.preview_windows.upsert_with_eviction(entry)?;
    for old in evicted {
        state.preview_diagnostics.remove_by_label(&old.label);
        if let Some(old_win) = app.get_webview_window(&old.label)
            && old_win.destroy().is_err()
        {
            let _ = old_win.close();
        }
    }
    let window_title = clean_title.as_deref().unwrap_or("Orbis Preview");
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::External(parsed_url),
    )
    .title(window_title)
    .inner_size(1100.0, 760.0)
    .min_inner_size(360.0, 280.0)
    .initialization_script(build_preview_diagnostics_init_script(&stored.tab_id));

    match builder.build() {
        Ok(window) => {
            let app_for_event = app.clone();
            let label_for_event = label.clone();
            window.on_window_event(move |event| match event {
                tauri::WindowEvent::Focused(true) => {
                    if let Some(app_state) = app_for_event.try_state::<AppState>() {
                        app_state.preview_windows.touch_by_label(&label_for_event);
                    }
                }
                tauri::WindowEvent::Destroyed => {
                    if let Some(app_state) = app_for_event.try_state::<AppState>() {
                        app_state.preview_windows.remove_by_label(&label_for_event);
                        app_state
                            .preview_diagnostics
                            .remove_by_label(&label_for_event);
                    }
                }
                _ => {}
            });
            Ok(stored)
        }
        Err(err) => {
            state.preview_windows.remove_by_label(&label);
            Err(err.to_string())
        }
    }
}

#[tauri::command]
pub fn navigate_preview_window(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    url: String,
) -> Result<PreviewWindowEntry, String> {
    let parsed_url = validate_preview_url(&url)?;
    let normalized_url = parsed_url.to_string();
    let label = preview_window_label(&tab_id);
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("Preview window not found for tab '{tab_id}'"))?;

    window
        .navigate(parsed_url)
        .map_err(|err| err.to_string())?;
    state.preview_diagnostics.clear(&tab_id);

    let existing_tab_id = state
        .preview_windows
        .get(&tab_id)
        .map(|entry| entry.tab_id)
        .unwrap_or_else(|| {
            let trimmed = tab_id.trim();
            if trimmed.is_empty() {
                "main".to_string()
            } else {
                trimmed.to_string()
            }
        });

    state.preview_windows.upsert(PreviewWindowEntry {
        tab_id: existing_tab_id,
        label,
        url: normalized_url,
    })
}

#[tauri::command]
pub fn reload_preview_window(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<(), String> {
    let label = preview_window_label(&tab_id);
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("Preview window not found for tab '{tab_id}'"))?;
    window.reload().map_err(|err| err.to_string())?;
    state.preview_diagnostics.clear(&tab_id);
    state.preview_windows.touch(&tab_id);
    Ok(())
}

#[tauri::command]
pub fn close_preview_window(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<bool, String> {
    let label = preview_window_label(&tab_id);
    let removed = state.preview_windows.remove(&tab_id);
    state.preview_diagnostics.remove_by_label(&label);
    if let Some(window) = app.get_webview_window(&label) {
        window.close().map_err(|err| err.to_string())?;
        return Ok(true);
    }
    Ok(removed.is_some())
}

#[tauri::command]
pub fn list_preview_windows(state: State<'_, AppState>) -> Result<Vec<PreviewWindowEntry>, String> {
    Ok(state.preview_windows.list())
}

#[tauri::command]
pub fn record_preview_diagnostic(
    state: State<'_, AppState>,
    tab_id: String,
    kind: String,
    message: String,
) {
    state.preview_diagnostics.record(&tab_id, &kind, &message);
}

#[tauri::command]
pub fn get_preview_diagnostics(
    state: State<'_, AppState>,
    tab_id: String,
) -> PreviewDiagnosticsSnapshot {
    state.preview_diagnostics.get(&tab_id)
}

#[tauri::command]
pub fn clear_preview_diagnostics(state: State<'_, AppState>, tab_id: String) {
    state.preview_diagnostics.clear(&tab_id);
}

fn resolve_registered_preview_window(
    app: &AppHandle,
    state: &AppState,
    tab_id: &str,
) -> Result<(String, WebviewWindow), String> {
    let clean_tab_id = validate_preview_tab_id(tab_id)?;
    let entry = state
        .preview_windows
        .get(&clean_tab_id)
        .ok_or_else(|| format!("Preview window not registered for tab '{clean_tab_id}'"))?;
    let label = preview_window_label(&entry.tab_id);
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("Preview webview window not found for tab '{clean_tab_id}'"))?;
    Ok((entry.tab_id, window))
}

#[tauri::command]
pub fn start_preview_element_pick(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<bool, String> {
    let (clean_tab_id, window) = resolve_registered_preview_window(&app, &state, &tab_id)?;
    state.preview_windows.touch(&clean_tab_id);
    let script = build_preview_element_picker_script(&clean_tab_id, true)?;
    window.eval(&script).map_err(|err| err.to_string())?;
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    Ok(true)
}

#[tauri::command]
pub fn cancel_preview_element_pick(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<bool, String> {
    let (clean_tab_id, window) = resolve_registered_preview_window(&app, &state, &tab_id)?;
    let script = build_preview_element_picker_script(&clean_tab_id, false)?;
    let _ = window.eval(&script);
    let payload = serde_json::json!({ "tabId": clean_tab_id });
    if let Some(main_window) = app.get_webview_window("main") {
        let _ = main_window.emit("orbis:preview-element-pick-cancelled", &payload);
    } else {
        let _ = app.emit("orbis:preview-element-pick-cancelled", &payload);
    }
    Ok(true)
}

#[tauri::command]
pub fn submit_preview_element_pick(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    payload: PreviewPickedElementPayload,
) -> Result<PreviewPickedElementPayload, String> {
    let (clean_tab_id, window) = resolve_registered_preview_window(&app, &state, &tab_id)?;
    let validated = validate_picked_element_payload(&clean_tab_id, payload)?;
    let disable_script = build_preview_element_picker_script(&clean_tab_id, false)?;
    let _ = window.eval(&disable_script);
    if let Some(main_window) = app.get_webview_window("main") {
        let _ = main_window.emit("orbis:preview-element-picked", &validated);
        let _ = main_window.set_focus();
    } else {
        let _ = app.emit("orbis:preview-element-picked", &validated);
    }
    Ok(validated)
}

pub const UPDATE_STATE_EVENT: &str = "orbis:update-state";

pub fn emit_update_state(app: &AppHandle, state: &TauriUpdateState) {
    let _ = app.emit(UPDATE_STATE_EVENT, state);
}

#[tauri::command]
pub fn get_update_state(state: State<'_, AppState>) -> Result<TauriUpdateState, String> {
    state
        .updater
        .lock()
        .map(|guard| guard.state.clone())
        .map_err(|_| "Update state mutex poisoned".to_string())
}

#[tauri::command]
pub fn set_update_channel(
    app: AppHandle,
    state: State<'_, AppState>,
    channel: String,
) -> Result<TauriUpdateState, String> {
    let state_dir = state
        .paths
        .desktop_settings_path
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| state.paths.base_dir.join("userdata"));
    let normalized = crate::updater::normalize_update_channel(&channel)?;
    write_persisted_update_channel(&state_dir, normalized)?;
    let next_state = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        guard.set_channel(normalized)?
    };
    emit_update_state(&app, &next_state);
    Ok(next_state)
}

pub async fn run_update_check(app: &AppHandle) -> Result<TauriUpdateState, String> {
    let state = app.state::<AppState>();
    let (current_version, arch, cached_etag, channel, checking_state) = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        if guard.state.status == "downloading" {
            return Ok(guard.state.clone());
        }
        let cached_etag = guard.cached_etag.clone();
        let channel = guard.state.channel.clone();
        let checking = guard.begin_check();
        (
            guard.state.current_version.clone(),
            guard.state.host_arch.clone(),
            cached_etag,
            channel,
            checking,
        )
    };
    emit_update_state(app, &checking_state);

    let outcome = check_github_release_update_with_etag_for_channel(
        &state.http_client,
        &current_version,
        &arch,
        cached_etag.as_deref(),
        &channel,
    )
    .await;

    let final_state = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        guard.apply_check_outcome(outcome)
    };
    emit_update_state(app, &final_state);

    Ok(final_state)
}

pub async fn run_background_update_check(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if state.explicit_quit.load(std::sync::atomic::Ordering::Acquire) {
        return;
    }
    state.last_focus_update_check_epoch_secs.store(
        crate::os_control::current_epoch_secs(),
        std::sync::atomic::Ordering::Release,
    );

    let (current_version, arch, cached_etag, channel) = {
        let Ok(guard) = state.updater.lock() else {
            return;
        };
        if matches!(
            guard.state.status.as_str(),
            "downloading" | "checking" | "downloaded"
        ) {
            return;
        }
        (
            guard.state.current_version.clone(),
            guard.state.host_arch.clone(),
            guard.cached_etag.clone(),
            guard.state.channel.clone(),
        )
    };

    let outcome = check_github_release_update_with_etag_for_channel(
        &state.http_client,
        &current_version,
        &arch,
        cached_etag.as_deref(),
        &channel,
    )
    .await;

    if let GitHubReleaseCheckOutcome::Updated { state: ref next, .. } = outcome
        && next.status == "error"
    {
        return;
    }

    let emit_candidate = {
        let Ok(mut guard) = state.updater.lock() else {
            return;
        };
        if matches!(guard.state.status.as_str(), "downloading" | "downloaded") {
            return;
        }
        match outcome {
            GitHubReleaseCheckOutcome::NotModified { checked_at } => {
                guard.state.checked_at = Some(checked_at);
                None
            }
            other => {
                let final_state = guard.apply_check_outcome(other);
                if final_state.status == "available" {
                    should_notify_update(&final_state, &now_iso8601()).then_some(final_state)
                } else {
                    Some(final_state)
                }
            }
        }
    };

    if let Some(next_state) = emit_candidate {
        emit_update_state(app, &next_state);
    }
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<TauriUpdateState, String> {
    run_update_check(&app).await
}

async fn download_update_inner(
    app: &AppHandle,
    state: &AppState,
) -> Result<TauriUpdateActionResult, String> {
    let (version, url, filename, checksum_urls, checksum_sig_urls, current_version, downloading_state) = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        match guard.begin_download_with_checksums() {
            Ok((version, url, filename, checksum_urls)) => {
                let checksum_sig_urls = guard.available_checksum_sig_urls.clone();
                let current_version = guard.state.current_version.clone();
                let downloading_state = guard.state.clone();
                (
                    version,
                    url,
                    filename,
                    checksum_urls,
                    checksum_sig_urls,
                    current_version,
                    downloading_state,
                )
            }
            Err(current_state) => {
                let was_missing_asset = current_state.status == "error"
                    && current_state.error_context.as_deref() == Some("download");
                if was_missing_asset {
                    emit_update_state(app, &current_state);
                }
                return Ok(TauriUpdateActionResult {
                    accepted: was_missing_asset,
                    completed: current_state.status == "downloaded",
                    state: current_state,
                });
            }
        }
    };
    emit_update_state(app, &downloading_state);

    let updates_dir = match app.path().app_cache_dir() {
        Ok(cache_dir) => cache_dir.join("updates"),
        Err(err) => {
            let error_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.finish_download_error(format!("Failed to resolve updates directory: {err}"))
            };
            emit_update_state(app, &error_state);
            return Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            });
        }
    };

    let checksum_url_refs: Vec<&str> = checksum_urls.iter().map(String::as_str).collect();
    let download_result = download_release_asset_with_checksums_and_sigs(
        &state.http_client,
        &url,
        &filename,
        &checksum_url_refs,
        &checksum_sig_urls,
        &current_version,
        &updates_dir,
        |progress| match progress {
            DownloadProgressUpdate::Downloading {
                downloaded_bytes,
                percent,
                ..
            } => {
                if let Ok(mut guard) = state.updater.lock() {
                    let progress_state =
                        guard.update_download_progress_bytes(downloaded_bytes, percent);
                    emit_update_state(app, &progress_state);
                }
            }
            DownloadProgressUpdate::VerifyingChecksum { downloaded_bytes } => {
                if let Ok(mut guard) = state.updater.lock() {
                    let verifying_state = guard.begin_checksum_verification(downloaded_bytes);
                    emit_update_state(app, &verifying_state);
                }
            }
        },
    )
    .await;

    match download_result {
        Ok(final_path) => {
            let downloaded_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.finish_download_success(&version, final_path)
            };
            emit_update_state(app, &downloaded_state);
            Ok(TauriUpdateActionResult {
                accepted: true,
                completed: true,
                state: downloaded_state,
            })
        }
        Err(err) => {
            let error_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.finish_download_error(err)
            };
            emit_update_state(app, &error_state);
            Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            })
        }
    }
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TauriUpdateActionResult, String> {
    download_update_inner(&app, state.inner()).await
}

async fn install_update_inner(
    app: &AppHandle,
    state: &AppState,
    expected_version: Option<String>,
) -> Result<TauriUpdateActionResult, String> {
    let (asset_path, current_state) = {
        let guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        let Some(path) = guard.downloaded_path.clone() else {
            return Ok(TauriUpdateActionResult {
                accepted: false,
                completed: false,
                state: guard.state.clone(),
            });
        };
        let Some(downloaded_version) = guard.state.downloaded_version.as_deref() else {
            return Ok(TauriUpdateActionResult {
                accepted: false,
                completed: false,
                state: guard.state.clone(),
            });
        };
        if let Some(expected) = expected_version
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            && expected != downloaded_version
        {
            return Ok(TauriUpdateActionResult {
                accepted: false,
                completed: false,
                state: guard.state.clone(),
            });
        }
        (path, guard.state.clone())
    };

    let updates_dir = match app.path().app_cache_dir() {
        Ok(cache_dir) => cache_dir.join("updates"),
        Err(err) => {
            let error_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.mark_install_error(format!("Failed to resolve updates directory: {err}"))
            };
            emit_update_state(app, &error_state);
            return Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            });
        }
    };

    let updates_dir_for_check = updates_dir.clone();
    let asset_path_for_check = asset_path.clone();
    let will_launch_atomic = match tokio::task::spawn_blocking(move || {
        will_install_launch_atomic_swap(&updates_dir_for_check, &asset_path_for_check)
    })
    .await
    .map_err(|err| err.to_string())
    .and_then(|res| res)
    {
        Ok(will_swap) => will_swap,
        Err(err) => {
            let error_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.mark_install_error(err)
            };
            emit_update_state(app, &error_state);
            return Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            });
        }
    };

    if will_launch_atomic {
        state
            .explicit_quit
            .store(true, std::sync::atomic::Ordering::Release);
        if let Some(voice) = app.try_state::<crate::voice::VoiceController>() {
            voice.stop_all();
        }
        state.backend.shutdown().await;
    }

    let install_result =
        tokio::task::spawn_blocking(move || install_downloaded_asset(&updates_dir, &asset_path))
            .await
            .map_err(|err| err.to_string())
            .and_then(|res| res);

    match install_result {
        Ok(outcome) => {
            if outcome == InstallAssetOutcome::AtomicSwapLaunched {
                app.exit(0);
            } else if will_launch_atomic {
                state
                    .explicit_quit
                    .store(false, std::sync::atomic::Ordering::Release);
                let _ = restart_backend_if_enabled(app, state).await;
            }
            Ok(TauriUpdateActionResult {
                accepted: true,
                completed: true,
                state: current_state,
            })
        }
        Err(err) => {
            if will_launch_atomic {
                state
                    .explicit_quit
                    .store(false, std::sync::atomic::Ordering::Release);
                let _ = restart_backend_if_enabled(app, state).await;
            }
            let error_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.mark_install_error(err)
            };
            emit_update_state(app, &error_state);
            Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            })
        }
    }
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, AppState>,
    expected_version: Option<String>,
) -> Result<TauriUpdateActionResult, String> {
    install_update_inner(&app, state.inner(), expected_version).await
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TauriUpdateActionResult, String> {
    let already_downloaded = state
        .updater
        .lock()
        .map(|guard| {
            guard.state.status == "downloaded"
                && guard.downloaded_path.as_ref().is_some_and(|p| p.is_file())
        })
        .map_err(|_| "Update state mutex poisoned".to_string())?;

    if already_downloaded {
        return install_update_inner(&app, state.inner(), None).await;
    }

    let download_result = download_update_inner(&app, state.inner()).await?;
    if !download_result.completed {
        return Ok(download_result);
    }

    install_update_inner(&app, state.inner(), None).await
}

#[tauri::command]
pub fn skip_update_version(
    app: AppHandle,
    state: State<'_, AppState>,
    version: String,
) -> Result<TauriUpdateState, String> {
    let normalized = normalize_version(&version);
    let next_pref = (!normalized.is_empty()).then_some(normalized);
    update_desktop_settings(&state.paths, |doc| {
        doc.skipped_update_version = next_pref.clone();
    })?;
    let next_state = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        guard.skip_version(next_pref.as_deref().unwrap_or(""))
    };
    emit_update_state(&app, &next_state);
    Ok(next_state)
}

#[tauri::command]
pub fn snooze_update(
    app: AppHandle,
    state: State<'_, AppState>,
    hours: Option<u64>,
) -> Result<TauriUpdateState, String> {
    let requested_hours = hours.unwrap_or(24);
    let until_iso = if requested_hours == 0 {
        None
    } else {
        Some(compute_snooze_until_iso(requested_hours.clamp(1, 24 * 30)))
    };
    update_desktop_settings(&state.paths, |doc| {
        doc.snoozed_update_until = until_iso.clone();
    })?;
    let next_state = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        guard.snooze_until(until_iso)
    };
    emit_update_state(&app, &next_state);
    Ok(next_state)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopServerExposureState {
    pub mode: String,
    pub endpoint_url: Option<String>,
    pub advertised_host: Option<String>,
    pub tailscale_serve_enabled: bool,
    pub tailscale_serve_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdvertisedEndpointProvider {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub is_addon: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdvertisedEndpointCompatibility {
    pub hosted_https_app: String,
    pub desktop_app: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdvertisedEndpoint {
    pub id: String,
    pub label: String,
    pub provider: AdvertisedEndpointProvider,
    pub http_base_url: String,
    pub ws_base_url: String,
    pub reachability: String,
    pub compatibility: AdvertisedEndpointCompatibility,
    pub source: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TailscaleStatusInfo {
    pub running: bool,
    pub magic_dns_name: Option<String>,
    pub tailnet_ipv4s: Vec<Ipv4Addr>,
}

pub fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

pub fn is_usable_lan_ipv4(ip: Ipv4Addr) -> bool {
    !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && !is_tailscale_ipv4(ip)
}

fn is_virtual_interface_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("bridge")
        && rest.bytes().next().is_some_and(|b| b.is_ascii_digit())
    {
        return true;
    }
    [
        "utun",
        "ipsec",
        "ppp",
        "tun",
        "tap",
        "wg",
        "docker",
        "br-",
        "veth",
        "virbr",
        "vmnet",
        "vboxnet",
        "virtualbox",
        "vmware",
        "tailscale",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

fn select_preferred_lan_ipv4(candidates: &[(String, Ipv4Addr)]) -> Option<Ipv4Addr> {
    candidates
        .iter()
        .find(|(name, ip)| is_usable_lan_ipv4(*ip) && !is_virtual_interface_name(name))
        .or_else(|| candidates.iter().find(|(_, ip)| is_usable_lan_ipv4(*ip)))
        .map(|(_, ip)| *ip)
}

#[cfg_attr(not(any(target_os = "macos", target_os = "freebsd", test)), allow(dead_code))]
pub fn parse_ifconfig_ipv4_candidates(output: &str) -> Vec<(String, Ipv4Addr)> {
    let mut results = Vec::new();
    let mut current_iface = String::new();
    for line in output.lines() {
        if !line.starts_with(char::is_whitespace)
            && let Some((name, _)) = line.split_once(':')
        {
            current_iface = name.trim().to_string();
            continue;
        }
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("inet ")
            && let Some(ip_str) = rest.split_whitespace().next()
            && let Ok(ip) = ip_str.parse::<Ipv4Addr>()
        {
            results.push((current_iface.clone(), ip));
        }
    }
    results
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub fn parse_ip_addr_ipv4_candidates(output: &str) -> Vec<(String, Ipv4Addr)> {
    let mut results = Vec::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if let Some(inet_pos) = parts.iter().position(|&p| p == "inet")
            && inet_pos >= 1
            && let Some(cidr) = parts.get(inet_pos + 1)
        {
            let iface = parts[1].trim_end_matches(':').to_string();
            let ip_str = cidr.split('/').next().unwrap_or(cidr);
            if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                results.push((iface, ip));
            }
        }
    }
    results
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub fn parse_ipconfig_ipv4_candidates(output: &str) -> Vec<(String, Ipv4Addr)> {
    let mut results = Vec::new();
    let mut current_iface = String::new();
    for line in output.lines() {
        if !line.starts_with(char::is_whitespace) && line.trim_end().ends_with(':') {
            current_iface = line.trim().trim_end_matches(':').to_string();
            continue;
        }
        let trimmed = line.trim();
        if trimmed.contains("IPv4")
            && let Some((_, val)) = trimmed.split_once(':')
        {
            let ip_str = val.trim().split('(').next().unwrap_or("").trim();
            if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                results.push((current_iface.clone(), ip));
            }
        }
    }
    results
}

fn detect_lan_ipv4() -> Option<Ipv4Addr> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/sbin/ifconfig")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            && output.status.success()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            let candidates = parse_ifconfig_ipv4_candidates(&text);
            if let Some(ip) = select_preferred_lan_ipv4(&candidates) {
                return Some(ip);
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(output) = std::process::Command::new("ip")
            .args(["-4", "-o", "addr", "show", "scope", "global"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            && output.status.success()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            let candidates = parse_ip_addr_ipv4_candidates(&text);
            if let Some(ip) = select_preferred_lan_ipv4(&candidates) {
                return Some(ip);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        if let Ok(output) = std::process::Command::new("ipconfig")
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            && output.status.success()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            let candidates = parse_ipconfig_ipv4_candidates(&text);
            if let Some(ip) = select_preferred_lan_ipv4(&candidates) {
                return Some(ip);
            }
        }
    }

    // Kernel routing-table fallback without transmitting packets
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if is_usable_lan_ipv4(ip) => Some(ip),
        _ => None,
    }
}

pub fn parse_tailscale_status_json(raw: &str) -> Option<TailscaleStatusInfo> {
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let running = parsed
        .get("BackendState")
        .and_then(Value::as_str)
        .is_some_and(|s| s == "Running");

    let self_obj = parsed.get("Self").and_then(Value::as_object);
    let magic_dns_name = self_obj
        .and_then(|obj| obj.get("DNSName"))
        .and_then(Value::as_str)
        .map(|s| s.trim().trim_end_matches('.').to_string())
        .filter(|s| !s.is_empty());

    let mut tailnet_ipv4s = Vec::new();
    if let Some(ips) = self_obj
        .and_then(|obj| obj.get("TailscaleIPs"))
        .and_then(Value::as_array)
    {
        for item in ips {
            if let Some(s) = item.as_str()
                && let Ok(ip) = s.trim().parse::<Ipv4Addr>()
                && is_tailscale_ipv4(ip)
                && !tailnet_ipv4s.contains(&ip)
            {
                tailnet_ipv4s.push(ip);
            }
        }
    }

    Some(TailscaleStatusInfo {
        running,
        magic_dns_name,
        tailnet_ipv4s,
    })
}

fn resolve_tailscale_binary() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let candidates: Vec<PathBuf> = {
        let mut list = vec![PathBuf::from("tailscale.exe"), PathBuf::from("tailscale")];
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            list.push(PathBuf::from(pf).join("Tailscale").join("tailscale.exe"));
        }
        list
    };

    #[cfg(target_os = "macos")]
    let candidates: Vec<PathBuf> = vec![
        PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
        PathBuf::from("/opt/homebrew/bin/tailscale"),
        PathBuf::from("/usr/local/bin/tailscale"),
        PathBuf::from("tailscale"),
    ];

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let candidates: Vec<PathBuf> = vec![
        PathBuf::from("/usr/bin/tailscale"),
        PathBuf::from("/usr/local/bin/tailscale"),
        PathBuf::from("tailscale"),
    ];

    if let Some(found) = candidates.iter().find(|p| p.components().count() > 1 && p.is_file()) {
        return Some(found.clone());
    }
    if let Ok(path_env) = std::env::var("PATH") {
        let bin_name = if cfg!(target_os = "windows") {
            "tailscale.exe"
        } else {
            "tailscale"
        };
        for dir in std::env::split_paths(&path_env) {
            let full = dir.join(bin_name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    candidates.into_iter().last()
}

async fn read_tailscale_status() -> Option<TailscaleStatusInfo> {
    let bin = resolve_tailscale_binary()?;
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(["status", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    let output = tokio::time::timeout(TAILSCALE_STATUS_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let raw = String::from_utf8(output.stdout).ok()?;
    parse_tailscale_status_json(&raw)
}

pub fn build_tailscale_https_base_url(magic_dns_name: &str, serve_port: u16) -> String {
    let host = magic_dns_name.trim().trim_end_matches('.');
    if serve_port == 443 || serve_port == 0 {
        format!("https://{host}/")
    } else {
        format!("https://{host}:{serve_port}/")
    }
}

async fn probe_tailscale_https(
    client: &reqwest::Client,
    https_base_url: &str,
    expected_env_id: Option<&str>,
) -> bool {
    let probe_url = format!("{https_base_url}.well-known/t3/environment");
    let Ok(resp) = client
        .get(&probe_url)
        .timeout(TAILSCALE_PROBE_TIMEOUT)
        .send()
        .await
    else {
        return false;
    };
    if !resp.status().is_success() {
        return false;
    }
    let Ok(json) = resp.json::<Value>().await else {
        return false;
    };
    let Some(found_id) = json.get("environmentId").and_then(Value::as_str) else {
        return false;
    };
    match expected_env_id {
        Some(expected) => found_id == expected,
        None => !found_id.trim().is_empty(),
    }
}

fn make_endpoint(
    id: String,
    label: &str,
    provider: AdvertisedEndpointProvider,
    http_base_url: String,
    reachability: &str,
    hosted_https_app: &str,
    source: &str,
    status: &str,
    is_default: Option<bool>,
    description: Option<&str>,
) -> AdvertisedEndpoint {
    let ws_base_url = if let Some(rest) = http_base_url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = http_base_url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        http_base_url.clone()
    };
    AdvertisedEndpoint {
        id,
        label: label.to_string(),
        provider,
        http_base_url,
        ws_base_url,
        reachability: reachability.to_string(),
        compatibility: AdvertisedEndpointCompatibility {
            hosted_https_app: hosted_https_app.to_string(),
            desktop_app: "compatible".to_string(),
        },
        source: source.to_string(),
        status: status.to_string(),
        is_default,
        description: description.map(str::to_string),
    }
}

fn desktop_core_provider() -> AdvertisedEndpointProvider {
    AdvertisedEndpointProvider {
        id: "desktop-core".to_string(),
        label: "Desktop".to_string(),
        kind: "core".to_string(),
        is_addon: false,
    }
}

fn tailscale_provider() -> AdvertisedEndpointProvider {
    AdvertisedEndpointProvider {
        id: "tailscale".to_string(),
        label: "Tailscale".to_string(),
        kind: "private-network".to_string(),
        is_addon: true,
    }
}

async fn build_exposure_state(
    paths: &T3Paths,
    backend: &BackendManager,
) -> DesktopServerExposureState {
    let settings = read_desktop_settings(paths);
    let mode = normalize_server_exposure_mode(&settings.server_exposure_mode).to_string();
    let port = backend.port().unwrap_or(0);
    let tailscale_serve_port = normalize_tailscale_serve_port(settings.tailscale_serve_port);

    if mode != "network-accessible" {
        return DesktopServerExposureState {
            mode,
            endpoint_url: None,
            advertised_host: None,
            tailscale_serve_enabled: settings.tailscale_serve_enabled,
            tailscale_serve_port,
        };
    }

    let lan_ip = tokio::task::spawn_blocking(detect_lan_ipv4)
        .await
        .ok()
        .flatten();
    let advertised_host = lan_ip.map(|ip| ip.to_string());
    let endpoint_url = advertised_host
        .as_ref()
        .filter(|_| port > 0)
        .map(|host| format!("http://{host}:{port}"));

    DesktopServerExposureState {
        mode,
        endpoint_url,
        advertised_host,
        tailscale_serve_enabled: settings.tailscale_serve_enabled,
        tailscale_serve_port,
    }
}

async fn restart_backend_if_enabled(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let settings = read_desktop_settings(&state.paths);
    if !settings.local_environment_enabled {
        return Ok(());
    }
    let exposure = BackendExposureConfig {
        mode: settings.server_exposure_mode,
        tailscale_serve_enabled: settings.tailscale_serve_enabled,
        tailscale_serve_port: settings.tailscale_serve_port,
    };
    state
        .backend
        .restart(&state.paths, state.resource_dir.clone(), &exposure)
        .await?;
    state.backend.wait_until_ready().await?;
    let updated = state.backend.bootstraps();
    let _ = app.emit("t3:bootstraps-changed", updated);
    Ok(())
}

#[tauri::command]
pub async fn get_server_exposure_state(
    state: State<'_, AppState>,
) -> Result<DesktopServerExposureState, String> {
    Ok(build_exposure_state(&state.paths, &state.backend).await)
}

#[tauri::command]
pub async fn set_server_exposure_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
) -> Result<DesktopServerExposureState, String> {
    let normalized_mode = match mode.trim() {
        "local-only" => "local-only",
        "network-accessible" => "network-accessible",
        other => return Err(format!("Invalid server exposure mode '{other}'")),
    };

    if normalized_mode == "network-accessible" {
        let lan_ip = tokio::task::spawn_blocking(detect_lan_ipv4)
            .await
            .ok()
            .flatten();
        if lan_ip.is_none() {
            let has_tailscale = read_tailscale_status()
                .await
                .is_some_and(|s| s.running && !s.tailnet_ipv4s.is_empty());
            if !has_tailscale {
                let port = state.backend.port().unwrap_or(0);
                return Err(format!(
                    "No reachable network address is available for desktop network access on port {port}."
                ));
            }
        }
    }

    let previous = read_desktop_settings(&state.paths);
    let changed = previous.server_exposure_mode != normalized_mode;

    update_desktop_settings(&state.paths, |doc| {
        doc.server_exposure_mode = normalized_mode.to_string();
    })?;

    if changed {
        restart_backend_if_enabled(&app, &state).await?;
    }

    Ok(build_exposure_state(&state.paths, &state.backend).await)
}

#[tauri::command]
pub async fn set_tailscale_serve_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    port: Option<u16>,
) -> Result<DesktopServerExposureState, String> {
    let previous = read_desktop_settings(&state.paths);
    let updated = update_desktop_settings(&state.paths, |doc| {
        doc.tailscale_serve_enabled = enabled;
        if let Some(p) = port
            && p > 0
        {
            doc.tailscale_serve_port = p;
        }
    })?;

    let changed = previous.tailscale_serve_enabled != updated.tailscale_serve_enabled
        || previous.tailscale_serve_port != updated.tailscale_serve_port;

    if changed {
        restart_backend_if_enabled(&app, &state).await?;
    }

    Ok(build_exposure_state(&state.paths, &state.backend).await)
}

#[tauri::command]
pub async fn get_advertised_endpoints(
    state: State<'_, AppState>,
) -> Result<Vec<AdvertisedEndpoint>, String> {
    let settings = read_desktop_settings(&state.paths);
    let port = state.backend.port().unwrap_or(0);
    let mode = normalize_server_exposure_mode(&settings.server_exposure_mode);
    let tailscale_serve_port = normalize_tailscale_serve_port(settings.tailscale_serve_port);

    let local_http_url = format!("http://127.0.0.1:{port}/");
    let mut endpoints = vec![make_endpoint(
        format!("desktop-loopback:{port}"),
        "This machine",
        desktop_core_provider(),
        local_http_url,
        "loopback",
        "mixed-content-blocked",
        "desktop-core",
        "available",
        None,
        Some("Loopback endpoint for this desktop app."),
    )];

    if mode == "network-accessible"
        && let Some(lan_ip) = tokio::task::spawn_blocking(detect_lan_ipv4)
            .await
            .ok()
            .flatten()
    {
        let lan_url = format!("http://{lan_ip}:{port}/");
        endpoints.push(make_endpoint(
            format!("desktop-lan:http://{lan_ip}:{port}"),
            "Local network",
            desktop_core_provider(),
            lan_url,
            "lan",
            "mixed-content-blocked",
            "desktop-core",
            "available",
            Some(true),
            Some("Reachable from devices on the same network."),
        ));
    }

    // Avoid spawning Tailscale when exposure is disabled to prevent macOS TCC prompts.
    if (mode == "network-accessible" || settings.tailscale_serve_enabled)
        && let Some(ts) = read_tailscale_status().await
        && ts.running
    {
        for ip in &ts.tailnet_ipv4s {
            let ip_url = format!("http://{ip}:{port}/");
            endpoints.push(make_endpoint(
                format!("tailscale-ip:http://{ip}:{port}"),
                "Tailscale IP",
                tailscale_provider(),
                ip_url,
                "private-network",
                "mixed-content-blocked",
                "desktop-addon",
                "available",
                None,
                Some("Reachable from devices on the same Tailnet."),
            ));
        }

        if let Some(dns_name) = ts.magic_dns_name.as_deref() {
            let https_url = build_tailscale_https_base_url(dns_name, tailscale_serve_port);
            let reachable = if settings.tailscale_serve_enabled {
                let env_id = read_host_environment_id(&state.paths);
                probe_tailscale_https(&state.http_client, &https_url, env_id.as_deref()).await
            } else {
                false
            };
            endpoints.push(make_endpoint(
                format!("tailscale-magicdns:{https_url}"),
                "Tailscale HTTPS",
                tailscale_provider(),
                https_url,
                "private-network",
                if reachable {
                    "compatible"
                } else {
                    "requires-configuration"
                },
                "desktop-addon",
                if reachable {
                    "available"
                } else {
                    "unavailable"
                },
                None,
                Some(if reachable {
                    "HTTPS endpoint served by Tailscale Serve."
                } else {
                    "MagicDNS hostname. Configure Tailscale Serve for HTTPS access."
                }),
            ));
        }
    }

    Ok(endpoints)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPowerSettingsState {
    pub tray_sleep_mode: String,
    pub launch_at_login: bool,
    pub automations_paused: bool,
}

fn build_power_settings_state(paths: &T3Paths) -> DesktopPowerSettingsState {
    let settings = read_desktop_settings(paths);
    DesktopPowerSettingsState {
        tray_sleep_mode: normalize_tray_sleep_mode(&settings.tray_sleep_mode).to_string(),
        launch_at_login: crate::autostart::is_enabled(),
        automations_paused: settings.automations_paused,
    }
}

#[tauri::command]
pub fn get_desktop_power_settings(state: State<'_, AppState>) -> DesktopPowerSettingsState {
    build_power_settings_state(&state.paths)
}

#[tauri::command]
pub fn set_tray_sleep_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
) -> Result<DesktopPowerSettingsState, String> {
    let normalized = match mode.trim() {
        "pause" => "pause",
        "unload-webview" => "unload-webview",
        "auto-unload" => "auto-unload",
        other => return Err(format!("Invalid tray sleep mode '{other}'")),
    };
    update_desktop_settings(&state.paths, |doc| {
        doc.tray_sleep_mode = normalized.to_string();
    })?;
    if normalized != "auto-unload" {
        crate::cancel_auto_unload_timer(&app);
    }
    Ok(build_power_settings_state(&state.paths))
}

#[tauri::command]
pub fn set_launch_at_login(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<DesktopPowerSettingsState, String> {
    let exe_path = std::env::current_exe()
        .map_err(|err| format!("Failed to resolve executable path: {err}"))?;
    crate::autostart::set_enabled(enabled, &exe_path)?;
    update_desktop_settings(&state.paths, |doc| {
        doc.launch_at_login = enabled;
    })?;
    Ok(build_power_settings_state(&state.paths))
}

#[tauri::command]
pub fn set_tray_automation_summary(
    state: State<'_, AppState>,
    label: String,
) -> Result<(), String> {
    let cleaned = label.replace(['\r', '\n'], " ").trim().to_string();
    let next_text = if cleaned.is_empty() {
        "Next: No scheduled runs"
    } else {
        cleaned.as_str()
    };
    if let Ok(mut guard) = state.tray_next_automation_label.lock() {
        *guard = next_text.to_string();
    }
    if let Ok(guard) = state.tray_next_automation.lock()
        && let Some(item) = guard.as_ref()
    {
        item.set_text(next_text).map_err(|err| err.to_string())?;
    }
    Ok(())
}

pub fn resolve_fleet_tray_state(
    fleet_state: Option<crate::menu::FleetTrayState>,
    status: Option<crate::menu::FleetTrayState>,
    active: Option<usize>,
    waiting: Option<usize>,
    needs_review: Option<usize>,
    items: Option<Vec<crate::menu::FleetTrayThreadItem>>,
) -> crate::menu::FleetTrayState {
    if let Some(explicit) = fleet_state.or(status) {
        return explicit;
    }
    let items_list = items.unwrap_or_default();
    let (derived_active, derived_waiting, derived_review) =
        if active.is_none() && waiting.is_none() && needs_review.is_none() && !items_list.is_empty()
        {
            let mut a = 0usize;
            let mut w = 0usize;
            let mut r = 0usize;
            for item in &items_list {
                match item.state.trim().to_ascii_lowercase().as_str() {
                    "active" | "running" | "working" => a += 1,
                    "waiting" | "input" | "waiting-for-input" | "waiting_for_input" => w += 1,
                    "needs-review" | "needs_review" | "review" | "approval"
                    | "pending-approval" => r += 1,
                    _ => {}
                }
            }
            (a, w, r)
        } else {
            (
                active.unwrap_or(0),
                waiting.unwrap_or(0),
                needs_review.unwrap_or(0),
            )
        };
    crate::menu::FleetTrayState {
        active: derived_active,
        waiting: derived_waiting,
        needs_review: derived_review,
        items: items_list,
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn update_tray_fleet_status(
    app: AppHandle,
    state: State<'_, AppState>,
    fleet_state: Option<crate::menu::FleetTrayState>,
    status: Option<crate::menu::FleetTrayState>,
    active: Option<usize>,
    waiting: Option<usize>,
    needs_review: Option<usize>,
    items: Option<Vec<crate::menu::FleetTrayThreadItem>>,
) -> Result<(), String> {
    let next_state = resolve_fleet_tray_state(
        fleet_state,
        status,
        active,
        waiting,
        needs_review,
        items,
    );
    {
        let mut guard = state
            .tray_fleet_state
            .lock()
            .map_err(|_| "Fleet tray state mutex poisoned".to_string())?;
        if *guard == next_state {
            return Ok(());
        }
        *guard = next_state;
    }
    crate::rebuild_tray_menu(&app)
}

#[tauri::command]
pub fn get_voice_settings(
    voice: State<'_, crate::voice::VoiceController>,
) -> crate::voice::VoiceSettingsStatus {
    voice.status()
}

#[tauri::command]
pub async fn set_voice_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: Option<String>,
    hotkey: Option<String>,
    background_reaction: Option<String>,
    follow_up_window_seconds: Option<u32>,
    mute_minutes: Option<u64>,
) -> Result<crate::voice::VoiceSettingsStatus, String> {
    let updated = update_desktop_settings(&state.paths, |doc| {
        if let Some(next_mode) = mode.as_deref() {
            doc.voice_hands_free_mode = normalize_voice_hands_free_mode(next_mode).to_string();
        }
        if let Some(next_hotkey) = hotkey.as_deref() {
            doc.voice_hotkey = normalize_voice_hotkey(next_hotkey);
        }
        if let Some(next_reaction) = background_reaction.as_deref() {
            doc.voice_background_reaction =
                normalize_voice_background_reaction(next_reaction).to_string();
        }
        if let Some(next_follow_up) = follow_up_window_seconds {
            doc.voice_follow_up_seconds = normalize_voice_follow_up_seconds(next_follow_up);
        }
    })?;

    let next_mode = updated.voice_hands_free_mode;
    let next_hotkey = updated.voice_hotkey;
    let next_reaction = updated.voice_background_reaction;
    let next_follow_up = updated.voice_follow_up_seconds;
    let app_handle = app.clone();
    tokio::task::spawn_blocking(move || {
        let controller = app_handle.state::<crate::voice::VoiceController>();
        let mut status = controller.apply_settings(
            &app_handle,
            &next_mode,
            &next_hotkey,
            &next_reaction,
            next_follow_up,
        );
        if let Some(minutes) = mute_minutes {
            status = controller.set_mute_minutes(
                &app_handle,
                if minutes == 0 { None } else { Some(minutes) },
            );
        }
        crate::os_control::register_kill_switch(&app_handle);
        crate::register_quick_command_shortcut(&app_handle);
        status
    })
    .await
    .map_err(|err| format!("Failed to update voice settings: {err}"))
}

#[tauri::command]
pub fn trigger_voice_capture(app: AppHandle, source: Option<String>) {
    let resolved_source = source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("manual");
    crate::voice::trigger_capture(&app, resolved_source);
}

#[tauri::command]
pub fn trigger_voice_hud(
    app: AppHandle,
    voice: State<'_, crate::voice::VoiceController>,
    source: Option<String>,
) -> bool {
    let resolved_source = source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("manual");
    voice.trigger_standalone_hud(&app, resolved_source)
}

#[tauri::command]
pub async fn request_microphone_permission() -> Result<String, String> {
    tokio::task::spawn_blocking(|| crate::os_control::request_microphone_permission().to_string())
        .await
        .map_err(|err| format!("Failed to request microphone permission: {err}"))
}

#[tauri::command]
pub async fn request_speech_recognition_permission() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        crate::os_control::request_speech_recognition_permission().to_string()
    })
    .await
    .map_err(|err| format!("Failed to request speech recognition permission: {err}"))
}

#[tauri::command]
pub fn get_voice_hud_state(
    voice: State<'_, crate::voice::VoiceController>,
) -> crate::voice_daemon::VoiceHudSnapshot {
    voice.hud_snapshot()
}

#[tauri::command]
pub fn send_voice_hud_action(
    app: AppHandle,
    voice: State<'_, crate::voice::VoiceController>,
    action: String,
) {
    voice.handle_hud_action(&app, &action);
}

#[tauri::command]
pub async fn get_os_control_status(
    os_control: State<'_, crate::os_control::OsControlState>,
) -> Result<crate::os_control::OsControlStatus, String> {
    let state = os_control.inner().clone();
    tokio::task::spawn_blocking(move || state.status())
        .await
        .map_err(|err| format!("Failed to probe OS control status: {err}"))
}

#[tauri::command]
pub async fn open_os_permission_pane(pane: String) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || crate::os_control::open_permission_pane(&pane))
        .await
        .map_err(|err| format!("Failed to open OS permission pane: {err}"))?
}

#[tauri::command]
pub async fn abort_os_control(
    app: AppHandle,
    os_control: State<'_, crate::os_control::OsControlState>,
) -> Result<crate::os_control::OsControlStatus, String> {
    os_control.abort();
    let _ = app.emit(
        crate::os_control::OS_CONTROL_ABORTED_EVENT,
        serde_json::json!({ "aborted": true }),
    );
    let state = os_control.inner().clone();
    tokio::task::spawn_blocking(move || state.status())
        .await
        .map_err(|err| format!("Failed to probe OS control status: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after unix epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "orbis-commands-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn resolve_initial_directory_returns_existing_directory() {
        let temp_root = make_temp_dir("existing-dir");
        let resolved = resolve_initial_directory(
            &temp_root.to_string_lossy(),
            std::path::Path::new("/nonexistent-home"),
        );
        assert_eq!(resolved, Some(temp_root.clone()));
        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn resolve_initial_directory_falls_back_to_existing_parent_for_file_or_missing_leaf() {
        let temp_root = make_temp_dir("parent-fallback");
        let file_path = temp_root.join("sample.txt");
        fs::write(&file_path, b"hello").expect("write temp file");
        let missing_leaf = temp_root.join("does-not-exist");

        assert_eq!(
            resolve_initial_directory(
                &file_path.to_string_lossy(),
                std::path::Path::new("/nonexistent-home")
            ),
            Some(temp_root.clone())
        );
        assert_eq!(
            resolve_initial_directory(
                &missing_leaf.to_string_lossy(),
                std::path::Path::new("/nonexistent-home")
            ),
            Some(temp_root.clone())
        );

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn resolve_initial_directory_expands_tilde_against_home_dir() {
        let home = make_temp_dir("tilde-home");
        let projects = home.join("projects");
        fs::create_dir_all(&projects).expect("create projects dir");

        assert_eq!(resolve_initial_directory("~", &home), Some(home.clone()));
        assert_eq!(
            resolve_initial_directory("~/projects", &home),
            Some(projects)
        );

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn resolve_initial_directory_returns_none_for_empty_or_whitespace() {
        let home = std::path::Path::new("/tmp");
        assert_eq!(resolve_initial_directory("", home), None);
        assert_eq!(resolve_initial_directory("   \t\n ", home), None);
    }

    #[test]
    fn resolve_initial_directory_returns_none_when_path_and_parent_are_missing() {
        let temp_root = make_temp_dir("missing-parent");
        let missing = temp_root.join("missing-parent-dir").join("leaf");
        let _ = fs::remove_dir_all(&temp_root);

        assert_eq!(
            resolve_initial_directory(&missing.to_string_lossy(), temp_root.as_path()),
            None
        );
    }

    #[test]
    fn parse_interface_outputs_and_select_preferred_lan_ipv4() {
        let ifconfig_out = "\
lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384\n\
\tinet 127.0.0.1 netmask 0xff000000\n\
utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1280\n\
\tinet 100.88.12.4 --> 100.88.12.4 netmask 0xffffffff\n\
bridge0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500\n\
\tinet 192.168.64.1 netmask 0xffffff00 broadcast 192.168.64.255\n\
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500\n\
\tinet 192.168.1.42 netmask 0xffffff00 broadcast 192.168.1.255\n";
        let mac_candidates = parse_ifconfig_ipv4_candidates(ifconfig_out);
        assert_eq!(
            select_preferred_lan_ipv4(&mac_candidates),
            Some(Ipv4Addr::new(192, 168, 1, 42))
        );

        let ip_out = "\
2: eth0    inet 10.0.0.15/24 brd 10.0.0.255 scope global dynamic eth0\n\
3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\n";
        let linux_candidates = parse_ip_addr_ipv4_candidates(ip_out);
        assert_eq!(
            select_preferred_lan_ipv4(&linux_candidates),
            Some(Ipv4Addr::new(10, 0, 0, 15))
        );

        let ipconfig_out = "\
Ethernet adapter vEthernet (Default Switch):\r\n\
   IPv4 Address. . . . . . . . . . . : 172.28.144.1(Preferred)\r\n\
Wireless LAN adapter Wi-Fi:\r\n\
   IPv4 Address. . . . . . . . . . . : 192.168.1.77(Preferred)\r\n";
        let win_candidates = parse_ipconfig_ipv4_candidates(ipconfig_out);
        assert!(win_candidates.iter().any(|(_, ip)| *ip == Ipv4Addr::new(192, 168, 1, 77)));
    }

    #[test]
    fn parse_tailscale_status_json_extracts_dns_and_ips() {
        let json = r#"{
            "BackendState": "Running",
            "Self": {
                "DNSName": "macbook-pro.tailnet-abc.ts.net.",
                "TailscaleIPs": ["100.64.12.34", "fd7a:115c:a1e0::1", "192.168.1.10"]
            }
        }"#;
        let parsed = parse_tailscale_status_json(json).expect("status json should parse");
        assert!(parsed.running);
        assert_eq!(
            parsed.magic_dns_name.as_deref(),
            Some("macbook-pro.tailnet-abc.ts.net")
        );
        assert_eq!(parsed.tailnet_ipv4s, vec![Ipv4Addr::new(100, 64, 12, 34)]);
        assert_eq!(
            build_tailscale_https_base_url("macbook-pro.tailnet-abc.ts.net", 443),
            "https://macbook-pro.tailnet-abc.ts.net/"
        );
        assert_eq!(
            build_tailscale_https_base_url("macbook-pro.tailnet-abc.ts.net", 8443),
            "https://macbook-pro.tailnet-abc.ts.net:8443/"
        );
    }

    #[test]
    fn is_allowed_local_media_url_enforces_loopback_and_backend_port() {
        assert!(is_allowed_local_media_url(
            "http://127.0.0.1:3773/api/attachments/foo.png",
            Some(3773)
        ));
        assert!(is_allowed_local_media_url(
            "http://localhost:3773/api/attachments/foo.png",
            Some(3773)
        ));

        // Mismatched port, missing backend port, or non-http schemes must be rejected.
        assert!(!is_allowed_local_media_url(
            "http://127.0.0.1:9999/api/attachments/foo.png",
            Some(3773)
        ));
        assert!(!is_allowed_local_media_url(
            "http://127.0.0.1:3773/api/attachments/foo.png",
            None
        ));
        assert!(!is_allowed_local_media_url(
            "https://127.0.0.1:3773/api/attachments/foo.png",
            Some(3773)
        ));
        assert!(!is_allowed_local_media_url(
            "file:///etc/passwd",
            Some(3773)
        ));
        assert!(!is_allowed_local_media_url(
            "javascript:alert(1)",
            Some(3773)
        ));

        // Cloud metadata, LAN, and external URLs must be rejected.
        assert!(!is_allowed_local_media_url(
            "http://169.254.169.254/latest/meta-data/",
            Some(80)
        ));
        assert!(!is_allowed_local_media_url(
            "http://192.168.1.10:3773/media.png",
            Some(3773)
        ));
        assert!(!is_allowed_local_media_url(
            "https://evil.example/payload.png",
            Some(3773)
        ));
        assert!(!is_allowed_local_media_url(
            "http://user:pass@127.0.0.1:3773/api/attachments/foo.png",
            Some(3773)
        ));
    }

    #[test]
    fn resolve_fleet_tray_state_accepts_wrapped_or_flat_inputs() {
        let wrapped = resolve_fleet_tray_state(
            Some(crate::menu::FleetTrayState {
                active: 2,
                waiting: 1,
                needs_review: 3,
                items: Vec::new(),
            }),
            None,
            Some(99),
            None,
            None,
            None,
        );
        assert_eq!(wrapped.active, 2);
        assert_eq!(wrapped.waiting, 1);
        assert_eq!(wrapped.needs_review, 3);

        let derived = resolve_fleet_tray_state(
            None,
            None,
            None,
            None,
            None,
            Some(vec![
                crate::menu::FleetTrayThreadItem {
                    id: "t1".to_string(),
                    title: "A".to_string(),
                    state: "active".to_string(),
                    ..Default::default()
                },
                crate::menu::FleetTrayThreadItem {
                    id: "t2".to_string(),
                    title: "B".to_string(),
                    state: "needs-review".to_string(),
                    ..Default::default()
                },
                crate::menu::FleetTrayThreadItem {
                    id: "t3".to_string(),
                    title: "C".to_string(),
                    state: "waiting".to_string(),
                    ..Default::default()
                },
            ]),
        );
        assert_eq!(derived.active, 1);
        assert_eq!(derived.waiting, 1);
        assert_eq!(derived.needs_review, 1);
    }
}
