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
use crate::preview::{
    build_preview_diagnostics_init_script, preview_window_label, validate_preview_url,
    PreviewDiagnosticsRegistry, PreviewDiagnosticsSnapshot, PreviewWindowEntry,
    PreviewWindowRegistry,
};
use crate::settings::{
    extract_macos_backdrop_style, read_client_settings, read_connection_catalog,
    read_host_environment_id, read_local_environment_enabled, write_client_settings,
    write_connection_catalog, write_local_environment_enabled,
};
use crate::updater::{
    check_github_release_update, download_release_asset, install_downloaded_asset,
    TauriUpdateActionResult, TauriUpdateState, TauriUpdaterRuntime,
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
    pub preview_windows: PreviewWindowRegistry,
    pub preview_diagnostics: PreviewDiagnosticsRegistry,
    pub updater: Mutex<TauriUpdaterRuntime>,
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

    let stored = state.preview_windows.upsert(entry)?;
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
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::Destroyed = event
                    && let Some(app_state) = app_for_event.try_state::<AppState>()
                {
                    app_state.preview_windows.remove_by_label(&label_for_event);
                    app_state
                        .preview_diagnostics
                        .remove_by_label(&label_for_event);
                }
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

#[tauri::command]
pub fn get_update_state(state: State<'_, AppState>) -> Result<TauriUpdateState, String> {
    state
        .updater
        .lock()
        .map(|guard| guard.state.clone())
        .map_err(|_| "Update state mutex poisoned".to_string())
}

#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TauriUpdateState, String> {
    let (current_version, arch, checking_state) = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        let checking = guard.begin_check();
        (guard.state.current_version.clone(), guard.state.host_arch.clone(), checking)
    };
    let _ = app.emit("orbis:update-state", &checking_state);

    let (next_state, selected_asset) =
        check_github_release_update(&state.http_client, &current_version, &arch).await;

    let final_state = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        guard.apply_check_result(next_state, selected_asset)
    };
    let _ = app.emit("orbis:update-state", &final_state);

    Ok(final_state)
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TauriUpdateActionResult, String> {
    let (version, url, filename, current_version, downloading_state) = {
        let mut guard = state
            .updater
            .lock()
            .map_err(|_| "Update state mutex poisoned".to_string())?;
        match guard.begin_download() {
            Ok((version, url, filename)) => {
                let current_version = guard.state.current_version.clone();
                let downloading_state = guard.state.clone();
                (version, url, filename, current_version, downloading_state)
            }
            Err(current_state) => {
                let was_missing_asset = current_state.status == "error"
                    && current_state.error_context.as_deref() == Some("download");
                if was_missing_asset {
                    let _ = app.emit("orbis:update-state", &current_state);
                }
                return Ok(TauriUpdateActionResult {
                    accepted: was_missing_asset,
                    completed: current_state.status == "downloaded",
                    state: current_state,
                });
            }
        }
    };
    let _ = app.emit("orbis:update-state", &downloading_state);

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
            let _ = app.emit("orbis:update-state", &error_state);
            return Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            });
        }
    };

    let download_result = download_release_asset(
        &state.http_client,
        &url,
        &filename,
        &current_version,
        &updates_dir,
        |percent| {
            if let Ok(mut guard) = state.updater.lock() {
                let progress_state = guard.update_download_progress(percent);
                let _ = app.emit("orbis:update-state", &progress_state);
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
            let _ = app.emit("orbis:update-state", &downloaded_state);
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
            let _ = app.emit("orbis:update-state", &error_state);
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
            let _ = app.emit("orbis:update-state", &error_state);
            return Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            });
        }
    };

    let install_result =
        tokio::task::spawn_blocking(move || install_downloaded_asset(&updates_dir, &asset_path))
            .await
            .map_err(|err| err.to_string())
            .and_then(|res| res);

    match install_result {
        Ok(()) => Ok(TauriUpdateActionResult {
            accepted: true,
            completed: true,
            state: current_state,
        }),
        Err(err) => {
            let error_state = {
                let mut guard = state
                    .updater
                    .lock()
                    .map_err(|_| "Update state mutex poisoned".to_string())?;
                guard.mark_install_error(err)
            };
            let _ = app.emit("orbis:update-state", &error_state);
            Ok(TauriUpdateActionResult {
                accepted: true,
                completed: false,
                state: error_state,
            })
        }
    }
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
}
