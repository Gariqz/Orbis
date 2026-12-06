use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use base64::Engine;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::backend::{BackendManager, LocalBootstrapEntry};
use crate::paths::{expand_tilde, T3Paths};
use crate::settings::{
    extract_macos_backdrop_style, read_client_settings, read_connection_catalog,
    read_host_environment_id, read_local_environment_enabled, write_client_settings,
    write_connection_catalog, write_local_environment_enabled,
};
use crate::vibrancy::{apply_macos_backdrop, apply_window_theme};

const READ_MEDIA_MAX_BYTES: usize = 256 * 1024 * 1024;
const PICKED_THEME_FILE_MAX_BYTES: u64 = 256 * 1024;

pub struct AppState {
    pub paths: T3Paths,
    pub backend: BackendManager,
    pub current_backdrop_style: Mutex<String>,
    pub http_client: reqwest::Client,
    pub deep_links: crate::deeplink::DeepLinkQueue,
    pub zoom_factor: Mutex<f64>,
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

#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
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
    if let Some(raw_initial) = options.and_then(|o| o.initial_path) {
        let trimmed = raw_initial.trim();
        if !trimmed.is_empty() {
            let expanded = expand_tilde(trimmed, &state.paths.home_dir);
            if expanded.exists() {
                builder = builder.set_directory(expanded);
            }
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_folder(move |selected| {
        let path = selected
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(path);
    });
    Ok(rx.await.ok().flatten())
}

#[tauri::command]
pub async fn pick_project_favicon(
    app: AppHandle,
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
    if let Some(raw_initial) = initial_path {
        let trimmed = raw_initial.trim();
        if !trimmed.is_empty() {
            let expanded = expand_tilde(trimmed, &state.paths.home_dir);
            if expanded.exists() {
                builder = builder.set_directory(expanded);
            }
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_file(move |selected| {
        let path = selected
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(path);
    });
    Ok(rx.await.ok().flatten())
}

#[tauri::command]
pub async fn pick_theme_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Vec<PickedThemeFile>>, String> {
    let mut builder = app.dialog().file().add_filter("JSON", &["json"]);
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

    let Some(paths) = rx.await.ok().flatten() else {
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

#[tauri::command]
pub async fn read_media(
    state: State<'_, AppState>,
    url: String,
) -> Result<Option<DesktopMediaReadResponse>, String> {
    let Ok(parsed) = Url::parse(&url) else {
        return Ok(None);
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Ok(None);
    }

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
pub fn reveal_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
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
pub fn set_notification_badge(window: WebviewWindow, count: u32) {
    let badge = if count == 0 {
        None
    } else {
        Some(count as i64)
    };
    let _ = window.set_badge_count(badge);
}

#[tauri::command]
pub fn web_links_set_ready(state: State<'_, AppState>) -> Vec<String> {
    state.deep_links.mark_ready()
}

#[tauri::command]
pub async fn send_native_notification(title: String, body: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || crate::notifications::send_os_notification(&title, &body))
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
            let status = std::process::Command::new("explorer")
                .arg(format!("/select,{}", target.display()))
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
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = target;
            Err("Reveal in folder is unsupported on this platform".to_string())
        }
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn get_window_zoom_factor(state: State<'_, AppState>) -> f64 {
    state.zoom_factor.lock().map(|guard| *guard).unwrap_or(1.0)
}

#[tauri::command]
pub fn set_window_zoom_factor(
    state: State<'_, AppState>,
    window: WebviewWindow,
    factor: f64,
) -> Result<f64, String> {
    if !factor.is_finite() {
        return Err("Zoom factor must be a finite number".to_string());
    }
    let clamped = factor.clamp(0.5, 3.0);
    window.set_zoom(clamped).map_err(|err| err.to_string())?;
    if let Ok(mut guard) = state.zoom_factor.lock() {
        *guard = clamped;
    }
    let _ = window.emit("t3:zoom-changed", clamped);
    Ok(clamped)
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
