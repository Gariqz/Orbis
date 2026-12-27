mod autostart;
mod backend;
mod commands;
mod deeplink;
mod drop_files;
mod macos_speech;
mod menu;
mod notifications;
mod os_control;
mod paths;
pub mod preview;
mod settings;
mod single_instance;
pub mod updater;
mod vibrancy;
mod voice;
mod voice_daemon;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{Color, PermissionKind, PermissionResponse};
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::backend::{BackendExposureConfig, BackendManager, OsControlEnvConfig};
use crate::commands::{
    apply_main_window_zoom, run_background_update_check, run_update_check, AppState,
    QuitShortcutTracker, QUIT_DOUBLE_PRESS_MS, QUIT_HOLD_DURATION_MS,
};
use crate::paths::T3Paths;
use crate::settings::{
    clamp_window_bounds, extract_macos_backdrop_style, extract_quit_shortcut_mode,
    normalize_tray_sleep_mode, read_client_settings, read_desktop_settings,
    update_desktop_settings, DisplayRect, WindowBounds,
};
use crate::vibrancy::apply_macos_backdrop;

const TAURI_BRIDGE_SCRIPT: &str = include_str!("../bridge/tauriBridge.js");
const WINDOW_HIDDEN_SCRIPT: &str = "window.dispatchEvent(new CustomEvent('orbis:window-hidden'))";
const WINDOW_SHOWN_SCRIPT: &str = "window.dispatchEvent(new CustomEvent('orbis:window-shown'))";
const OPEN_UPDATE_MODAL_EVENT: &str = "orbis:open-update-modal";
const QUICK_COMMAND_SHORTCUT: &str = "CmdOrCtrl+Shift+Space";
const QUICK_COMMAND_EVENT: &str = "orbis:quick-command";
pub const VOICE_HUD_WINDOW_LABEL: &str = "orbis-hud";
pub const VOICE_HUD_STATE_EVENT: &str = "orbis:voice-hud-state";
const VOICE_HUD_WIDTH: f64 = 380.0;
const VOICE_HUD_HEIGHT: f64 = 200.0;
const VOICE_HUD_TOP_MARGIN: f64 = 8.0;
const VOICE_HUD_IDLE_DESTROY_SECS: u64 = 60;
const AUTO_UNLOAD_GRACE_SECS: u64 = 60;

static VOICE_HUD_HIDE_GEN: AtomicU64 = AtomicU64::new(0);
const BACKGROUND_UPDATE_INITIAL_DELAY_SECS: u64 = 12;
const BACKGROUND_UPDATE_INTERVAL_SECS: u64 = 30 * 60;
const FOCUS_UPDATE_COOLDOWN_SECS: u64 = 15 * 60;

const VOICE_BRIDGE_PATCH_SCRIPT: &str = r#"(() => {
  if (typeof window === "undefined" || !window.desktopBridge) return;
  const tauri = window.__TAURI__;
  const tauriInternals = window.__TAURI_INTERNALS__;
  function invoke(cmd, args) {
    if (tauri && tauri.core && typeof tauri.core.invoke === "function") {
      return tauri.core.invoke(cmd, args);
    }
    if (tauriInternals && typeof tauriInternals.invoke === "function") {
      return tauriInternals.invoke(cmd, args);
    }
    return Promise.reject(new Error("Tauri invoke API unavailable"));
  }
  function listenEvent(eventName, handler) {
    if (typeof handler !== "function") return () => {};
    if (tauri && tauri.event && typeof tauri.event.listen === "function") {
      let unlisten = null;
      let active = true;
      tauri.event
        .listen(eventName, (event) => {
          if (active) handler(event.payload);
        })
        .then((fn) => {
          if (!active) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {});
      return () => {
        active = false;
        if (unlisten) unlisten();
      };
    }
    const listeners = (window.__T3_TAURI_EVENTS__ = window.__T3_TAURI_EVENTS__ || {});
    const set = (listeners[eventName] = listeners[eventName] || new Set());
    set.add(handler);
    return () => set.delete(handler);
  }
  window.desktopBridge.setVoiceSettings = (input) =>
    invoke("set_voice_settings", {
      mode: input?.mode ?? null,
      hotkey: input?.hotkey ?? null,
      backgroundReaction: input?.backgroundReaction ?? null,
      followUpWindowSeconds:
        typeof input?.followUpWindowSeconds === "number" && Number.isFinite(input.followUpWindowSeconds)
          ? Math.max(0, Math.floor(input.followUpWindowSeconds))
          : null,
      muteMinutes:
        input && Object.prototype.hasOwnProperty.call(input, "muteMinutes")
          ? input.muteMinutes === null
            ? 0
            : typeof input.muteMinutes === "number" && Number.isFinite(input.muteMinutes)
              ? Math.max(0, Math.floor(input.muteMinutes))
              : null
          : null,
    });
  window.desktopBridge.requestMicrophonePermission = () =>
    invoke("request_microphone_permission");
  window.desktopBridge.requestSpeechRecognitionPermission = () =>
    invoke("request_speech_recognition_permission");
  window.desktopBridge.getVoiceHudState = () => invoke("get_voice_hud_state");
  window.desktopBridge.sendVoiceHudAction = (action) =>
    invoke("send_voice_hud_action", { action: String(action ?? "") });
  window.desktopBridge.triggerVoiceHud = (source) =>
    invoke("trigger_voice_hud", { source: source ?? null });
  window.desktopBridge.onVoiceHudState = (listener) =>
    listenEvent("orbis:voice-hud-state", listener);
  window.desktopBridge.getLocalBackendDiagnostics = () =>
    invoke("get_local_backend_diagnostics");
})();"#;

fn detect_client_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

fn detect_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        "other"
    }
}

fn app_display_name(is_debug: bool) -> &'static str {
    if is_debug {
        "Orbis (Dev)"
    } else {
        "Orbis"
    }
}

fn classify_dropped_paths(paths: &[PathBuf]) -> (Vec<String>, Vec<String>) {
    let mut directories = Vec::new();
    let mut files = Vec::new();
    for path in paths {
        let value = path.to_string_lossy().into_owned();
        if path.is_dir() {
            directories.push(value);
        } else {
            files.push(value);
        }
    }
    (directories, files)
}

fn physical_to_logical(x: f64, y: f64, scale_factor: f64) -> (f64, f64) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (x / scale, y / scale)
}

fn build_initialization_script(
    app_version: &str,
    local_environment_enabled: bool,
    bootstraps: &[backend::LocalBootstrapEntry],
    initial_route: Option<&str>,
) -> String {
    let stage_label = if cfg!(debug_assertions) { "Dev" } else { "Beta" };
    let display_name = app_display_name(cfg!(debug_assertions));
    let init_payload = json!({
        "appVersion": app_version,
        "clientPlatform": detect_client_platform(),
        "arch": detect_arch(),
        "systemLocale": "en-US",
        "preferredSystemLanguages": ["en-US"],
        "localEnvironmentEnabled": local_environment_enabled,
        "windowFullscreen": false,
        "windowZoomFactor": 1.0,
        "bootstraps": bootstraps,
        "initialRoute": initial_route,
        "appBranding": {
            "baseName": "Orbis",
            "stageLabel": stage_label,
            "displayName": display_name,
        },
    });
    format!(
        "window.__T3_TAURI_INIT__ = {init_payload};\n{TAURI_BRIDGE_SCRIPT}\n{VOICE_BRIDGE_PATCH_SCRIPT}"
    )
}

fn build_voice_hud_init_script() -> String {
    let platform = detect_client_platform();
    format!(
        r##"(() => {{
  if (typeof window === "undefined") return;
  window.__ORBIS_VOICE_HUD__ = true;
  try {{
    document.documentElement.style.background = "transparent";
    document.documentElement.style.backgroundColor = "transparent";
  }} catch {{}}
  try {{ window.history.replaceState(null, "", "/voice-hud"); }} catch {{}}
  window.location.hash = "#/voice-hud";
  if (window.desktopBridge) return;
  const tauri = window.__TAURI__;
  const tauriInternals = window.__TAURI_INTERNALS__;
  function invoke(cmd, args) {{
    if (tauri && tauri.core && typeof tauri.core.invoke === "function") {{
      return tauri.core.invoke(cmd, args);
    }}
    if (tauriInternals && typeof tauriInternals.invoke === "function") {{
      return tauriInternals.invoke(cmd, args);
    }}
    return Promise.reject(new Error("Tauri invoke API unavailable"));
  }}
  function listenEvent(eventName, handler) {{
    if (typeof handler !== "function") return () => {{}};
    if (tauri && tauri.event && typeof tauri.event.listen === "function") {{
      let unlisten = null;
      let active = true;
      tauri.event
        .listen(eventName, (event) => {{
          if (active) handler(event.payload);
        }})
        .then((fn) => {{
          if (!active) {{
            fn();
          }} else {{
            unlisten = fn;
          }}
        }})
        .catch(() => {{}});
      return () => {{
        active = false;
        if (unlisten) unlisten();
      }};
    }}
    const listeners = (window.__T3_TAURI_EVENTS__ = window.__T3_TAURI_EVENTS__ || {{}});
    const set = (listeners[eventName] = listeners[eventName] || new Set());
    set.add(handler);
    return () => set.delete(handler);
  }}
  const noopUnsubscribe = () => () => {{}};
  window.desktopBridge = {{
    getAppBranding: () => null,
    getClientPlatform: () => "{platform}",
    getSystemLocale: () => "en-US",
    getPreferredSystemLanguages: () => ["en-US"],
    getRelayTelemetryEnabled: () => false,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
    getClientSettings: async () => null,
    onMenuAction: noopUnsubscribe,
    pasteAsText: async () => {{}},
    getUpdateState: async () => ({{ enabled: false, status: "disabled", channel: "latest", currentVersion: "", hostArch: "other", appArch: "other", runningUnderArm64Translation: false, availableVersion: null, downloadedVersion: null, releaseNotes: [], releaseNotesMarkdown: null, omittedReleaseCount: 0, downloadPercent: null, checkedAt: null, message: null, errorContext: null, canRetry: false }}),
    onUpdateState: noopUnsubscribe,
    getVoiceHudState: () => invoke("get_voice_hud_state"),
    sendVoiceHudAction: (action) => invoke("send_voice_hud_action", {{ action: String(action ?? "") }}),
    onVoiceHudState: (listener) => listenEvent("{VOICE_HUD_STATE_EVENT}", listener),
  }};
}})();"##
    )
}

fn emit_window_hidden(window: &WebviewWindow) {
    let _ = window.eval(WINDOW_HIDDEN_SCRIPT);
}

fn emit_window_shown(window: &WebviewWindow) {
    let _ = window.eval(WINDOW_SHOWN_SCRIPT);
}

fn navigate_webview_to_route(window: &WebviewWindow, route: &str) {
    if let Ok(route_json) = serde_json::to_string(route) {
        let script = format!(
            "(() => {{ const r = {route_json}; if (window.location.hash.startsWith('#/') || window.desktopBridge) {{ window.location.hash = '#' + r; }} else {{ window.history.pushState({{}}, '', r); window.dispatchEvent(new PopStateEvent('popstate')); }} }})()"
        );
        let _ = window.eval(&script);
    }
}

fn pause_automations_menu_label(paused: bool) -> &'static str {
    if paused {
        "Resume All Automations"
    } else {
        "Pause All Automations (Power Saver)"
    }
}

fn attach_main_window_events(app: &AppHandle, window: &WebviewWindow) {
    let app_for_events = app.clone();
    let window_for_events = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) => {
            let is_fullscreen = window_for_events.is_fullscreen().unwrap_or(false);
            let _ = window_for_events.emit("t3:fullscreen-changed", is_fullscreen);
            capture_and_save_window_bounds(&app_for_events, &window_for_events);
        }
        WindowEvent::Moved(_) => {
            capture_and_save_window_bounds(&app_for_events, &window_for_events);
        }
        WindowEvent::Focused(true) => {
            cancel_auto_unload_timer(&app_for_events);
            trigger_debounced_focus_update_check(&app_for_events);
        }
        WindowEvent::CloseRequested { api, .. } => {
            capture_and_save_window_bounds(&app_for_events, &window_for_events);
            if let Some(state) = app_for_events.try_state::<AppState>() {
                let explicit_quit = state.explicit_quit.load(Ordering::Acquire);
                let settings = read_desktop_settings(&state.paths);
                if !explicit_quit
                    && settings.close_to_tray
                    && settings.local_environment_enabled
                {
                    hide_main_window_to_tray(&app_for_events, &window_for_events, Some(api));
                }
            }
        }
        WindowEvent::DragDrop(drag_event) => {
            let scale = window_for_events.scale_factor().unwrap_or(1.0);
            match drag_event {
                DragDropEvent::Enter { paths, position } => {
                    let (dirs, files) = classify_dropped_paths(paths);
                    let entries = drop_files::DropGrantRegistry::inspect_entries(paths);
                    let (x, y) = physical_to_logical(position.x, position.y, scale);
                    let _ = window_for_events.emit(
                        "orbis:native-drag-drop",
                        json!({
                            "kind": "enter",
                            "directories": dirs,
                            "files": files,
                            "entries": entries,
                            "x": x,
                            "y": y,
                        }),
                    );
                }
                DragDropEvent::Over { position } => {
                    let (x, y) = physical_to_logical(position.x, position.y, scale);
                    let _ = window_for_events.emit(
                        "orbis:native-drag-drop",
                        json!({
                            "kind": "over",
                            "x": x,
                            "y": y,
                        }),
                    );
                }
                DragDropEvent::Drop { paths, position } => {
                    let (dirs, files) = classify_dropped_paths(paths);
                    let (drop_id, entries) = app_for_events
                        .try_state::<drop_files::DropGrantRegistry>()
                        .map(|registry| registry.mint_grant(paths))
                        .unwrap_or_else(|| {
                            (
                                String::new(),
                                drop_files::DropGrantRegistry::inspect_entries(paths),
                            )
                        });
                    let (x, y) = physical_to_logical(position.x, position.y, scale);
                    let _ = window_for_events.emit(
                        "orbis:native-drag-drop",
                        json!({
                            "kind": "drop",
                            "dropId": drop_id,
                            "directories": dirs,
                            "files": files,
                            "entries": entries,
                            "x": x,
                            "y": y,
                        }),
                    );
                }
                DragDropEvent::Leave => {
                    let _ = window_for_events.emit(
                        "orbis:native-drag-drop",
                        json!({
                            "kind": "leave",
                        }),
                    );
                }
                _ => {}
            }
        }
        _ => {}
    });
}

fn build_main_window(
    app: &AppHandle,
    visible: bool,
    initial_route: Option<&str>,
) -> tauri::Result<WebviewWindow> {
    let state = app.state::<AppState>();
    let desktop_settings = read_desktop_settings(&state.paths);
    let client_settings = read_client_settings(&state.paths.client_settings_path)
        .ok()
        .flatten();
    let backdrop = extract_macos_backdrop_style(client_settings.as_ref());
    if let Ok(mut guard) = state.current_backdrop_style.lock() {
        *guard = backdrop.clone();
    }

    let app_version = app.package_info().version.to_string();
    let bootstraps = state.backend.bootstraps();
    let init_script = build_initialization_script(
        &app_version,
        desktop_settings.local_environment_enabled,
        &bootstraps,
        initial_route,
    );

    let displays = collect_display_rects(app);
    let saved = state
        .saved_bounds
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .or(desktop_settings.main_window_bounds);
    let restored_bounds = saved
        .as_ref()
        .and_then(|bounds| clamp_window_bounds(bounds, &displays));

    let mut window_builder =
        WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
            .title(app_display_name(cfg!(debug_assertions)))
            .min_inner_size(400.0, 360.0)
            .visible(visible)
            .initialization_script(&init_script)
            .on_permission_request(|_webview, kind| match kind {
                PermissionKind::Microphone => PermissionResponse::Allow,
                _ => PermissionResponse::Default,
            });

    if let Some(bounds) = restored_bounds.as_ref() {
        window_builder = window_builder
            .inner_size(bounds.width as f64, bounds.height as f64)
            .position(bounds.x as f64, bounds.y as f64);
        if bounds.maximized {
            window_builder = window_builder.maximized(true);
        }
    } else {
        window_builder = window_builder.inner_size(1100.0, 780.0);
    }

    #[cfg(target_os = "macos")]
    {
        window_builder = window_builder
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true)
            .transparent(true);
    }

    let window = window_builder.build()?;
    apply_macos_backdrop(&window, &backdrop);

    if let Ok(guard) = state.zoom_factor.lock()
        && (*guard - 1.0).abs() > f64::EPSILON
    {
        let _ = window.set_zoom(*guard);
    }

    attach_main_window_events(app, &window);
    if visible {
        let _ = window.set_focus();
    }
    Ok(window)
}

#[cfg(target_os = "macos")]
fn configure_voice_hud_macos_window(window: &WebviewWindow, order_front: bool) {
    use objc2_app_kit::{NSColor, NSWindow, NSWindowCollectionBehavior};

    let Ok(ns_win_ptr) = window.ns_window() else {
        return;
    };
    if ns_win_ptr.is_null() {
        return;
    }
    let ns_window: &NSWindow = unsafe { &*(ns_win_ptr as *const NSWindow) };
    // NSStatusWindowLevel (25) floats above normal and floating app windows without stealing focus.
    ns_window.setLevel(25);
    ns_window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    ns_window.setOpaque(false);
    ns_window.setHasShadow(false);
    ns_window.setBackgroundColor(Some(&NSColor::clearColor()));
    if order_front {
        ns_window.orderFrontRegardless();
    }
}

fn monitor_to_logical_rect(monitor: &tauri::Monitor) -> DisplayRect {
    let scale = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.0 {
        monitor.scale_factor()
    } else {
        1.0
    };
    let pos = monitor.position();
    let size = monitor.size();
    let (lx, ly) = physical_to_logical(pos.x as f64, pos.y as f64, scale);
    let (lw, lh) = physical_to_logical(size.width as f64, size.height as f64, scale);
    DisplayRect {
        x: lx.round() as i32,
        y: ly.round() as i32,
        width: lw.round().max(1.0) as u32,
        height: lh.round().max(1.0) as u32,
    }
}

fn select_monitor_rect_for_point(
    point_x: f64,
    point_y: f64,
    monitors: &[(DisplayRect, DisplayRect)],
) -> Option<DisplayRect> {
    if !point_x.is_finite() || !point_y.is_finite() {
        return None;
    }
    for (physical, logical) in monitors {
        let left = physical.x as f64;
        let top = physical.y as f64;
        let right = left + physical.width as f64;
        let bottom = top + physical.height as f64;
        if point_x >= left && point_x < right && point_y >= top && point_y < bottom {
            return Some(*logical);
        }
    }
    None
}

fn position_voice_hud_on_active_monitor(app: &AppHandle, window: &WebviewWindow) {
    let monitors: Vec<(DisplayRect, DisplayRect)> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|monitor| {
            let pos = monitor.position();
            let size = monitor.size();
            let physical = DisplayRect {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
            };
            (physical, monitor_to_logical_rect(&monitor))
        })
        .collect();

    let active_rect = app
        .cursor_position()
        .ok()
        .and_then(|pos| select_monitor_rect_for_point(pos.x, pos.y, &monitors))
        .or_else(|| {
            app.primary_monitor()
                .ok()
                .flatten()
                .map(|monitor| monitor_to_logical_rect(&monitor))
        })
        .or_else(|| collect_display_rects(app).into_iter().next());

    if let Some(rect) = active_rect {
        let x = rect.x as f64 + (rect.width as f64 - VOICE_HUD_WIDTH) / 2.0;
        let y = rect.y as f64 + VOICE_HUD_TOP_MARGIN;
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
}

fn ensure_voice_hud_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = app.get_webview_window(VOICE_HUD_WINDOW_LABEL) {
        return Ok(existing);
    }

    let primary_rect = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor))
        .or_else(|| collect_display_rects(app).into_iter().next());

    let (x, y) = if let Some(rect) = primary_rect {
        (
            rect.x as f64 + (rect.width as f64 - VOICE_HUD_WIDTH) / 2.0,
            rect.y as f64 + VOICE_HUD_TOP_MARGIN,
        )
    } else {
        (400.0, VOICE_HUD_TOP_MARGIN)
    };

    let hud_init_script = build_voice_hud_init_script();
    let win = WebviewWindowBuilder::new(
        app,
        VOICE_HUD_WINDOW_LABEL,
        WebviewUrl::App("voice-hud.html".into()),
    )
        .title("Orbis Voice HUD")
        .inner_size(VOICE_HUD_WIDTH, VOICE_HUD_HEIGHT)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .focusable(false)
        .initialization_script(&hud_init_script)
        .on_permission_request(|_webview, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .build()?;

    #[cfg(target_os = "macos")]
    configure_voice_hud_macos_window(&win, false);

    Ok(win)
}

fn should_prewarm_voice_hud(mode: &str) -> bool {
    crate::settings::normalize_voice_hands_free_mode(mode) == "wake-word"
}

fn should_destroy_idle_voice_hud(
    current_gen: u64,
    scheduled_gen: u64,
    is_active_session: bool,
    is_visible: bool,
) -> bool {
    current_gen == scheduled_gen && !is_active_session && !is_visible
}

fn is_voice_hud_active(app: &AppHandle) -> bool {
    app.try_state::<voice::VoiceController>()
        .map(|ctrl| {
            let snapshot = ctrl.hud_snapshot();
            snapshot.visible
                || matches!(
                    snapshot.phase.as_str(),
                    "armed" | "capturing" | "thinking" | "speaking" | "follow_up"
                )
        })
        .unwrap_or(false)
}

fn schedule_voice_hud_idle_destroy(app: &AppHandle, hide_gen: u64) {
    let app_for_timer = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(VOICE_HUD_IDLE_DESTROY_SECS)).await;
        let current_gen = VOICE_HUD_HIDE_GEN.load(Ordering::Acquire);
        let is_active = is_voice_hud_active(&app_for_timer);
        if !should_destroy_idle_voice_hud(current_gen, hide_gen, is_active, false) {
            return;
        }
        if app_for_timer
            .get_webview_window(VOICE_HUD_WINDOW_LABEL)
            .is_none()
        {
            return;
        }
        let app_for_main = app_for_timer.clone();
        let _ = app_for_timer.run_on_main_thread(move || {
            if let Some(win) = app_for_main.get_webview_window(VOICE_HUD_WINDOW_LABEL) {
                let current_gen = VOICE_HUD_HIDE_GEN.load(Ordering::Acquire);
                let is_active = is_voice_hud_active(&app_for_main);
                let is_visible = win.is_visible().unwrap_or(false);
                if should_destroy_idle_voice_hud(current_gen, hide_gen, is_active, is_visible) {
                    let _ = win.destroy();
                }
            }
        });
    });
}

pub fn update_voice_hud(app: &AppHandle, snapshot: crate::voice_daemon::VoiceHudSnapshot) {
    let _ = app.emit(VOICE_HUD_STATE_EVENT, &snapshot);
    let hide_gen = VOICE_HUD_HIDE_GEN
        .fetch_add(1, Ordering::AcqRel)
        .wrapping_add(1);
    if !snapshot.visible {
        schedule_voice_hud_idle_destroy(app, hide_gen);
    }
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if snapshot.visible {
            if let Ok(win) = ensure_voice_hud_window(&app_handle) {
                let was_visible = win.is_visible().unwrap_or(false);
                if !was_visible {
                    position_voice_hud_on_active_monitor(&app_handle, &win);
                    let _ = win.show();
                    #[cfg(target_os = "macos")]
                    configure_voice_hud_macos_window(&win, true);
                }
                let _ = win.emit(VOICE_HUD_STATE_EVENT, &snapshot);
            }
        } else if let Some(win) = app_handle.get_webview_window(VOICE_HUD_WINDOW_LABEL) {
            let _ = win.hide();
        }
    });
}

fn should_run_focus_update_check(
    last_epoch: &AtomicU64,
    now_epoch: u64,
    cooldown_secs: u64,
) -> bool {
    loop {
        let prev = last_epoch.load(Ordering::Acquire);
        if now_epoch.saturating_sub(prev) < cooldown_secs {
            return false;
        }
        if last_epoch
            .compare_exchange(prev, now_epoch, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            return true;
        }
    }
}

fn trigger_debounced_focus_update_check(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if state.explicit_quit.load(Ordering::Acquire) {
        return;
    }
    let now_epoch = os_control::current_epoch_secs();
    if should_run_focus_update_check(
        &state.last_focus_update_check_epoch_secs,
        now_epoch,
        FOCUS_UPDATE_COOLDOWN_SECS,
    ) {
        let app_for_update = app.clone();
        tauri::async_runtime::spawn(async move {
            run_background_update_check(&app_for_update).await;
        });
    }
}

pub fn cancel_auto_unload_timer(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    state.auto_unload_generation.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut guard) = state.auto_unload_task.lock()
        && let Some(handle) = guard.take()
    {
        handle.abort();
    }
}

fn destroy_all_preview_windows(app: &AppHandle) {
    let entries = app
        .try_state::<AppState>()
        .map(|state| {
            let drained = state.preview_windows.drain_all();
            for entry in &drained {
                state.preview_diagnostics.remove_by_label(&entry.label);
            }
            drained
        })
        .unwrap_or_default();

    for entry in entries {
        if let Some(preview_win) = app.get_webview_window(&entry.label) {
            let _ = preview_win.destroy();
        }
    }

    for (label, preview_win) in app.webview_windows() {
        if label.starts_with("preview-") {
            if let Some(state) = app.try_state::<AppState>() {
                state.preview_windows.remove_by_label(&label);
                state.preview_diagnostics.remove_by_label(&label);
            }
            let _ = preview_win.destroy();
        }
    }
}

fn schedule_auto_unload_timer(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let generation = state.auto_unload_generation.fetch_add(1, Ordering::AcqRel) + 1;
    let app_handle = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(AUTO_UNLOAD_GRACE_SECS)).await;
        let Some(state) = app_handle.try_state::<AppState>() else {
            return;
        };
        if state.auto_unload_generation.load(Ordering::Acquire) != generation {
            return;
        }
        if state.explicit_quit.load(Ordering::Acquire) {
            return;
        }
        let settings = read_desktop_settings(&state.paths);
        if normalize_tray_sleep_mode(&settings.tray_sleep_mode) != "auto-unload" {
            return;
        }
        if let Some(window) = app_handle.get_webview_window("main")
            && !window.is_visible().unwrap_or(false)
        {
            state
                .suppress_next_exit_for_tray_unload
                .store(true, Ordering::Release);
            let win = window.clone();
            let app_for_main = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                destroy_all_preview_windows(&app_for_main);
                let _ = win.destroy();
            });
        }
    });
    if let Ok(mut guard) = state.auto_unload_task.lock()
        && let Some(prev) = guard.replace(task)
    {
        prev.abort();
    }
}

fn hide_main_window_to_tray(
    app: &AppHandle,
    window: &WebviewWindow,
    close_api: Option<&tauri::CloseRequestApi>,
) {
    emit_window_hidden(window);
    let sleep_mode = app
        .try_state::<AppState>()
        .map(|state| {
            let settings = read_desktop_settings(&state.paths);
            normalize_tray_sleep_mode(&settings.tray_sleep_mode).to_string()
        })
        .unwrap_or_else(|| "pause".to_string());

    if let Some(api) = close_api {
        api.prevent_close();
    }

    if sleep_mode == "unload-webview" {
        cancel_auto_unload_timer(app);
        if let Some(state) = app.try_state::<AppState>() {
            state
                .suppress_next_exit_for_tray_unload
                .store(true, Ordering::Release);
        }
        let win = window.clone();
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            destroy_all_preview_windows(&app_for_main);
            let _ = win.destroy();
        });
    } else {
        let _ = window.hide();
        if sleep_mode == "auto-unload" {
            schedule_auto_unload_timer(app);
        } else {
            cancel_auto_unload_timer(app);
        }
    }
}

pub fn reveal_main_window(app: &AppHandle) {
    reveal_main_window_to(app, None);
}

pub fn reveal_main_window_to_route(app: &AppHandle, route: &str) {
    reveal_main_window_to(app, Some(route));
}

pub fn register_quick_command_shortcut(app: &AppHandle) {
    use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};

    let Some(gs) = app.try_state::<GlobalShortcut<Wry>>() else {
        eprintln!("[orbis-quick-command] Warning: global shortcut service unavailable.");
        return;
    };
    if gs.is_registered(QUICK_COMMAND_SHORTCUT) {
        return;
    }
    if let Err(err) = gs.on_shortcut(QUICK_COMMAND_SHORTCUT, move |app_handle, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let handle = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                reveal_main_window(&handle);
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.emit(QUICK_COMMAND_EVENT, ());
                } else {
                    let _ = handle.emit(QUICK_COMMAND_EVENT, ());
                }
            });
        }
    }) {
        eprintln!(
            "[orbis-quick-command] Warning: could not register global shortcut {QUICK_COMMAND_SHORTCUT}: {err}"
        );
    }
}

fn reveal_main_window_to(app: &AppHandle, route: Option<&str>) {
    cancel_auto_unload_timer(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        emit_window_shown(&window);
        if let Some(target_route) = route {
            navigate_webview_to_route(&window, target_route);
        }
    } else if let Ok(window) = build_main_window(app, true, route) {
        let _ = window.set_focus();
        emit_window_shown(&window);
    }
}

fn handle_tray_pause_automations(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Ok(updated) = update_desktop_settings(&state.paths, |doc| {
        doc.automations_paused = !doc.automations_paused;
    }) else {
        return;
    };
    let next_paused = updated.automations_paused;

    if let Ok(guard) = state.tray_pause_automations.lock()
        && let Some(item) = guard.as_ref()
    {
        let _ = item.set_text(pause_automations_menu_label(next_paused));
    }

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(state) = handle.try_state::<AppState>() else {
            return;
        };
        let mut notified_backend = false;
        if let Some(port) = state.backend.port()
            && let Ok(token) = state.backend.get_bearer_token().await
        {
            let url = format!("http://127.0.0.1:{port}/api/internal/automations/pause");
            if let Ok(resp) = state
                .http_client
                .post(&url)
                .bearer_auth(&token)
                .json(&json!({ "enabled": !next_paused }))
                .send()
                .await
                && resp.status().is_success()
            {
                notified_backend = true;
            }
        }
        if !notified_backend && let Some(window) = handle.get_webview_window("main") {
            let js = format!(
                "window.dispatchEvent(new CustomEvent('orbis:toggle-automations-pause', {{ detail: {{ paused: {} }} }}))",
                if next_paused { "true" } else { "false" }
            );
            let _ = window.eval(&js);
        }
    });
}

fn perform_explicit_quit(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.explicit_quit.store(true, Ordering::Release);
    }
    if let Some(guard) = app.try_state::<single_instance::SingleInstanceGuard>() {
        guard.cleanup();
    }
    if let Some(voice) = app.try_state::<voice::VoiceController>() {
        voice.stop_all();
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(state) = handle.try_state::<AppState>() {
            state.backend.shutdown().await;
        }
        handle.exit(0);
    });
}

fn emit_quit_shortcut_up(app: &AppHandle) {
    let _ = app.emit("t3:quit-shortcut", json!({ "state": "up" }));
}

fn handle_quit_shortcut(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        app.exit(0);
        return;
    };

    let desktop_settings = read_desktop_settings(&state.paths);
    let client_settings = read_client_settings(&state.paths.client_settings_path)
        .ok()
        .flatten();
    let mode = extract_quit_shortcut_mode(client_settings.as_ref(), &desktop_settings);

    if mode == "instant" {
        perform_explicit_quit(app);
        return;
    }

    let now = Instant::now();
    enum QuitAction {
        QuitNow,
        EmitDown {
            overlay_mode: &'static str,
            generation: u64,
            timeout_ms: u64,
            schedule_double_tap_check: bool,
        },
        ContinueHold {
            generation: u64,
            timeout_ms: u64,
            schedule_double_tap_check: bool,
        },
    }

    let action = {
        let Ok(mut tracker) = state.quit_shortcut.lock() else {
            perform_explicit_quit(app);
            return;
        };

        let window_ms = if mode == "double-press" {
            QUIT_DOUBLE_PRESS_MS
        } else {
            1_200
        };
        let is_active = tracker
            .last_event_at
            .is_some_and(|t| now.duration_since(t).as_millis() <= window_ms)
            && tracker.active_mode.as_deref() == Some(mode);

        if mode == "double-press" {
            if is_active {
                *tracker = QuitShortcutTracker::default();
                QuitAction::QuitNow
            } else {
                tracker.generation = tracker.generation.wrapping_add(1);
                tracker.active_since = Some(now);
                tracker.last_event_at = Some(now);
                tracker.event_count = 1;
                tracker.hint_visible = true;
                tracker.active_mode = Some(mode.to_string());
                QuitAction::EmitDown {
                    overlay_mode: "double-click",
                    generation: tracker.generation,
                    timeout_ms: QUIT_DOUBLE_PRESS_MS as u64,
                    schedule_double_tap_check: false,
                }
            }
        } else if is_active {
            let started = tracker.active_since.unwrap_or(now);
            let elapsed_ms = now.duration_since(started).as_millis();
            if elapsed_ms >= QUIT_HOLD_DURATION_MS {
                *tracker = QuitShortcutTracker::default();
                QuitAction::QuitNow
            } else {
                tracker.generation = tracker.generation.wrapping_add(1);
                tracker.last_event_at = Some(now);
                tracker.event_count = tracker.event_count.saturating_add(1);
                let schedule_double_tap_check = tracker.event_count == 2 && elapsed_ms >= 120;
                QuitAction::ContinueHold {
                    generation: tracker.generation,
                    timeout_ms: 1_200,
                    schedule_double_tap_check,
                }
            }
        } else {
            tracker.generation = tracker.generation.wrapping_add(1);
            tracker.active_since = Some(now);
            tracker.last_event_at = Some(now);
            tracker.event_count = 1;
            tracker.hint_visible = true;
            tracker.active_mode = Some(mode.to_string());
            QuitAction::EmitDown {
                overlay_mode: "hold",
                generation: tracker.generation,
                timeout_ms: 1_200,
                schedule_double_tap_check: false,
            }
        }
    };

    match action {
        QuitAction::QuitNow => {
            emit_quit_shortcut_up(app);
            perform_explicit_quit(app);
        }
        QuitAction::EmitDown {
            overlay_mode,
            generation,
            timeout_ms,
            schedule_double_tap_check,
        } => {
            let _ = app.emit(
                "t3:quit-shortcut",
                json!({ "state": "down", "mode": overlay_mode }),
            );
            schedule_quit_watchdogs(app, generation, timeout_ms, schedule_double_tap_check);
        }
        QuitAction::ContinueHold {
            generation,
            timeout_ms,
            schedule_double_tap_check,
        } => {
            schedule_quit_watchdogs(app, generation, timeout_ms, schedule_double_tap_check);
        }
    }
}

fn schedule_quit_watchdogs(
    app: &AppHandle,
    generation: u64,
    timeout_ms: u64,
    schedule_double_tap_check: bool,
) {
    if schedule_double_tap_check {
        let app_for_tap = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(160)).await;
            let should_quit = app_for_tap
                .try_state::<AppState>()
                .and_then(|state| {
                    let mut tracker = state.quit_shortcut.lock().ok()?;
                    if tracker.generation == generation && tracker.event_count == 2 {
                        *tracker = QuitShortcutTracker::default();
                        Some(true)
                    } else {
                        Some(false)
                    }
                })
                .unwrap_or(false);
            if should_quit {
                emit_quit_shortcut_up(&app_for_tap);
                perform_explicit_quit(&app_for_tap);
            }
        });
    }

    let app_for_idle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(timeout_ms)).await;
        let should_hide = app_for_idle
            .try_state::<AppState>()
            .and_then(|state| {
                let mut tracker = state.quit_shortcut.lock().ok()?;
                if tracker.generation == generation && tracker.hint_visible {
                    *tracker = QuitShortcutTracker::default();
                    Some(true)
                } else {
                    Some(false)
                }
            })
            .unwrap_or(false);
        if should_hide {
            emit_quit_shortcut_up(&app_for_idle);
        }
    });
}

fn toggle_devtools(window: &WebviewWindow) {
    #[cfg(debug_assertions)]
    {
        if window.is_devtools_open() {
            window.close_devtools();
        } else {
            window.open_devtools();
        }
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = window;
    }
}

fn handle_check_for_updates_menu(app: AppHandle) {
    let was_open = app.get_webview_window("main").is_some();
    reveal_main_window(&app);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit(OPEN_UPDATE_MODAL_EVENT, ());
        let app_for_task = app.clone();
        tauri::async_runtime::spawn(async move {
            if !was_open {
                tokio::time::sleep(Duration::from_millis(600)).await;
                if let Some(win) = app_for_task.get_webview_window("main") {
                    let _ = win.emit(OPEN_UPDATE_MODAL_EVENT, ());
                }
            }
            let _ = run_update_check(&app_for_task).await;
        });
        return;
    }

    tauri::async_runtime::spawn(async move {
        let Ok(state) = run_update_check(&app).await else {
            return;
        };
        match state.status.as_str() {
            "up-to-date" => {
                app.dialog()
                    .message(format!(
                        "Orbis {} is currently the newest version available.",
                        state.current_version
                    ))
                    .title("You're up to date!")
                    .kind(MessageDialogKind::Info)
                    .buttons(MessageDialogButtons::Ok)
                    .show(|_| {});
            }
            "available" => {
                let msg = match state.available_version.as_deref() {
                    Some(ver) => format!(
                        "Orbis {ver} is available. You're running Orbis {}.",
                        state.current_version
                    ),
                    None => "A new version of Orbis is available.".to_string(),
                };
                app.dialog()
                    .message(msg)
                    .title("Update available")
                    .kind(MessageDialogKind::Info)
                    .buttons(MessageDialogButtons::Ok)
                    .show(|_| {});
            }
            "error" => {
                let detail = state
                    .message
                    .unwrap_or_else(|| "Could not check for updates.".to_string());
                app.dialog()
                    .message(detail)
                    .title("Update check failed")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::Ok)
                    .show(|_| {});
            }
            _ => {}
        }
    });
}

fn handle_menu_event(app_handle: &AppHandle, id: &str) {
    match id {
        "open-settings" => {
            reveal_main_window(app_handle);
            let _ = app_handle.emit(menu::MENU_ACTION_EVENT, id);
        }
        "sidebar.toggle" | "paste-as-text" => {
            let _ = app_handle.emit(menu::MENU_ACTION_EVENT, id);
        }
        "view.reload" | "view.force-reload" => {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.reload();
            }
        }
        "view.toggle-devtools" => {
            if let Some(window) = app_handle.get_webview_window("main") {
                toggle_devtools(&window);
            }
        }
        "view.zoom-in" | "view.zoom-out" | "view.zoom-reset" => {
            if let Some(window) = app_handle.get_webview_window("main")
                && let Some(state) = app_handle.try_state::<AppState>()
            {
                let current = state.zoom_factor.lock().map(|g| *g).unwrap_or(1.0);
                let target = match id {
                    "view.zoom-in" => current + 0.1,
                    "view.zoom-out" => current - 0.1,
                    _ => 1.0,
                };
                let _ = apply_main_window_zoom(app_handle, &window, target);
            }
        }
        "check-for-updates" => {
            handle_check_for_updates_menu(app_handle.clone());
        }
        "orbis-quit" => {
            handle_quit_shortcut(app_handle);
        }
        "tray-show" => {
            reveal_main_window(app_handle);
        }
        menu::TRAY_FLEET_SUMMARY_ID
        | menu::TRAY_FLEET_ACTIVE_ID
        | menu::TRAY_FLEET_WAITING_ID
        | menu::TRAY_FLEET_REVIEW_ID => {
            reveal_main_window_to(app_handle, Some("/board"));
        }
        id if id.starts_with(menu::TRAY_FLEET_ITEM_ID_PREFIX) => {
            let route = app_handle
                .try_state::<AppState>()
                .and_then(|state| {
                    state
                        .tray_fleet_routes
                        .lock()
                        .ok()
                        .and_then(|routes| routes.get(id).cloned())
                })
                .unwrap_or_else(|| "/board".to_string());
            reveal_main_window_to(app_handle, Some(&route));
        }
        menu::TRAY_QUICK_VOICE_CAPTURE_ID => {
            voice::trigger_capture(app_handle, "tray");
        }
        "tray-voice-toggle" => {
            let handle = app_handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Some(voice) = handle.try_state::<voice::VoiceController>() {
                    voice.toggle_always_on_from_tray(&handle);
                }
            });
        }
        "tray-voice-mute" => {
            let handle = app_handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Some(voice) = handle.try_state::<voice::VoiceController>() {
                    let status = voice.status();
                    let currently_muted =
                        status.muted_until.is_some() || status.daemon_state == "muted";
                    if currently_muted {
                        voice.set_mute_minutes(&handle, None);
                    } else {
                        voice.set_mute_minutes(&handle, Some(15));
                    }
                }
            });
        }
        "tray-hide" => {
            if let Some(window) = app_handle.get_webview_window("main") {
                capture_and_save_window_bounds(app_handle, &window);
                hide_main_window_to_tray(app_handle, &window, None);
            }
        }
        "tray-open-automations" => {
            reveal_main_window_to(app_handle, Some("/automations"));
        }
        "tray-pause-automations" => {
            handle_tray_pause_automations(app_handle);
        }
        "tray-quit" => {
            perform_explicit_quit(app_handle);
        }
        _ => {}
    }
}

fn capture_and_save_window_bounds(app: &AppHandle, window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };

    let maximized = window.is_maximized().unwrap_or(false);
    let scale = window
        .scale_factor()
        .ok()
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(1.0);

    let next_bounds = if maximized {
        if let Ok(guard) = state.saved_bounds.lock()
            && let Some(prev) = guard.as_ref()
        {
            WindowBounds {
                maximized: true,
                ..prev.clone()
            }
        } else {
            let Ok(pos) = window.outer_position() else {
                return;
            };
            let Ok(size) = window.inner_size() else {
                return;
            };
            WindowBounds {
                x: (pos.x as f64 / scale).round() as i32,
                y: (pos.y as f64 / scale).round() as i32,
                width: (size.width as f64 / scale).round().max(0.0) as u32,
                height: (size.height as f64 / scale).round().max(0.0) as u32,
                maximized: true,
            }
        }
    } else {
        let Ok(pos) = window.outer_position() else {
            return;
        };
        let Ok(size) = window.inner_size() else {
            return;
        };
        let width = (size.width as f64 / scale).round().max(0.0) as u32;
        let height = (size.height as f64 / scale).round().max(0.0) as u32;
        if width < 100 || height < 100 {
            return;
        }
        WindowBounds {
            x: (pos.x as f64 / scale).round() as i32,
            y: (pos.y as f64 / scale).round() as i32,
            width,
            height,
            maximized: false,
        }
    };

    let changed = {
        let Ok(mut guard) = state.saved_bounds.lock() else {
            return;
        };
        if guard.as_ref() == Some(&next_bounds) {
            false
        } else {
            *guard = Some(next_bounds.clone());
            true
        }
    };

    if changed {
        let _ = update_desktop_settings(&state.paths, |doc| {
            doc.main_window_bounds = Some(next_bounds);
        });
    }
}

fn collect_display_rects(app: &AppHandle) -> Vec<DisplayRect> {
    app.available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|monitor| {
            let scale = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.0 {
                monitor.scale_factor()
            } else {
                1.0
            };
            let pos = monitor.position();
            let size = monitor.size();
            DisplayRect {
                x: (pos.x as f64 / scale).round() as i32,
                y: (pos.y as f64 / scale).round() as i32,
                width: (size.width as f64 / scale).round().max(1.0) as u32,
                height: (size.height as f64 / scale).round().max(1.0) as u32,
            }
        })
        .collect()
}

fn tray_voice_toggle_label(daemon_state: voice_daemon::DaemonPhase, muted: bool) -> &'static str {
    if muted || daemon_state == voice_daemon::DaemonPhase::Muted {
        "Always-On 'Orbis': Muted"
    } else if daemon_state == voice_daemon::DaemonPhase::Off {
        "Always-On 'Orbis': Off"
    } else {
        "Always-On 'Orbis': Listening"
    }
}

fn tray_voice_mute_label(daemon_state: voice_daemon::DaemonPhase, muted: bool) -> &'static str {
    if muted || daemon_state == voice_daemon::DaemonPhase::Muted {
        "Resume 'Orbis'"
    } else {
        "Mute 'Orbis' (15 min)"
    }
}

pub fn update_tray_voice_status(
    app: &AppHandle,
    daemon_state: voice_daemon::DaemonPhase,
    muted: bool,
) {
    let is_muted = muted || daemon_state == voice_daemon::DaemonPhase::Muted;
    let is_active = daemon_state != voice_daemon::DaemonPhase::Off;
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut guard) = state.tray_voice_status.lock() {
            *guard = (daemon_state, is_muted);
        }
        if let Ok(guard) = state.tray_voice_toggle.lock()
            && let Some(item) = guard.as_ref()
        {
            let _ = item.set_text(tray_voice_toggle_label(daemon_state, is_muted));
        }
        if let Ok(guard) = state.tray_voice_mute.lock()
            && let Some(item) = guard.as_ref()
        {
            let _ = item.set_text(tray_voice_mute_label(daemon_state, is_muted));
            let _ = item.set_enabled(is_active);
        }
    }
    if let Some(tray) = app.tray_by_id("orbis-tray") {
        let tooltip = if is_active && !is_muted && daemon_state != voice_daemon::DaemonPhase::Error {
            "Orbis — Listening for 'Orbis'"
        } else {
            "Orbis"
        };
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

struct TrayMenuHandles {
    menu: Menu<Wry>,
    next_automation: MenuItem<Wry>,
    pause_automations: MenuItem<Wry>,
    voice_toggle: MenuItem<Wry>,
    voice_mute: MenuItem<Wry>,
    fleet_routes: HashMap<String, String>,
}

struct TrayMenuSnapshot {
    automations_paused: bool,
    next_automation_label: String,
    voice_phase: voice_daemon::DaemonPhase,
    voice_muted: bool,
    fleet_state: menu::FleetTrayState,
    fallback_env_id: Option<String>,
}

fn build_tray_menu(app: &AppHandle, snapshot: &TrayMenuSnapshot) -> tauri::Result<TrayMenuHandles> {
    let show_item = MenuItemBuilder::with_id("tray-show", "Show Orbis").build(app)?;
    let hide_item = MenuItemBuilder::with_id("tray-hide", "Hide to Tray").build(app)?;
    let fleet_items = menu::build_fleet_tray_items(app, snapshot.fleet_state.counts())?;
    let (fleet_thread_items, fleet_route_pairs) = menu::build_fleet_thread_tray_items(
        app,
        &snapshot.fleet_state.items,
        snapshot.fallback_env_id.as_deref(),
    )?;
    let fleet_routes: HashMap<String, String> = fleet_route_pairs.into_iter().collect();

    let quick_voice_item = menu::build_quick_voice_capture_tray_item(app)?;
    let toggle_voice_item = MenuItemBuilder::with_id(
        "tray-voice-toggle",
        tray_voice_toggle_label(snapshot.voice_phase, snapshot.voice_muted),
    )
    .build(app)?;
    let mute_voice_item = MenuItemBuilder::with_id(
        "tray-voice-mute",
        tray_voice_mute_label(snapshot.voice_phase, snapshot.voice_muted),
    )
    .enabled(snapshot.voice_phase != voice_daemon::DaemonPhase::Off)
    .build(app)?;
    let next_automation_item =
        MenuItemBuilder::with_id("tray-next-automation", &snapshot.next_automation_label)
            .enabled(false)
            .build(app)?;
    let open_automations_item =
        MenuItemBuilder::with_id("tray-open-automations", "Open Automations…").build(app)?;
    let pause_automations_item = MenuItemBuilder::with_id(
        "tray-pause-automations",
        pause_automations_menu_label(snapshot.automations_paused),
    )
    .build(app)?;
    let check_updates_item =
        MenuItemBuilder::with_id("check-for-updates", "Check for Updates…").build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray-quit", "Quit Orbis").build(app)?;

    let mut builder = MenuBuilder::new(app)
        .item(&show_item)
        .item(&hide_item)
        .separator();
    for item in &fleet_items {
        builder = builder.item(item);
    }
    for item in &fleet_thread_items {
        builder = builder.item(item);
    }
    let tray_menu = builder
        .separator()
        .item(&quick_voice_item)
        .item(&toggle_voice_item)
        .item(&mute_voice_item)
        .separator()
        .item(&next_automation_item)
        .item(&open_automations_item)
        .item(&pause_automations_item)
        .separator()
        .item(&check_updates_item)
        .separator()
        .item(&quit_item)
        .build()?;

    Ok(TrayMenuHandles {
        menu: tray_menu,
        next_automation: next_automation_item,
        pause_automations: pause_automations_item,
        voice_toggle: toggle_voice_item,
        voice_mute: mute_voice_item,
        fleet_routes,
    })
}

pub fn rebuild_tray_menu(app: &AppHandle) -> Result<(), String> {
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(());
    };
    let automations_paused = read_desktop_settings(&state.paths).automations_paused;
    let next_automation_label = state
        .tray_next_automation_label
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "Next: No scheduled runs".to_string());
    let (voice_phase, voice_muted) = state
        .tray_voice_status
        .lock()
        .map(|g| *g)
        .unwrap_or((voice_daemon::DaemonPhase::Off, false));
    let fleet_state = state
        .tray_fleet_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let fallback_env_id = crate::settings::read_host_environment_id(&state.paths);

    let handles = build_tray_menu(
        app,
        &TrayMenuSnapshot {
            automations_paused,
            next_automation_label,
            voice_phase,
            voice_muted,
            fleet_state,
            fallback_env_id,
        },
    )
    .map_err(|err| err.to_string())?;

    let tray_result = if let Ok(guard) = state.tray_icon.lock()
        && let Some(tray) = guard.as_ref()
    {
        tray.set_menu(Some(handles.menu.clone()))
    } else if let Some(tray) = app.tray_by_id("orbis-tray") {
        tray.set_menu(Some(handles.menu.clone()))
    } else {
        Ok(())
    };
    tray_result.map_err(|err| err.to_string())?;

    if let Ok(mut guard) = state.tray_menu.lock() {
        *guard = Some(handles.menu);
    }
    if let Ok(mut guard) = state.tray_next_automation.lock() {
        *guard = Some(handles.next_automation);
    }
    if let Ok(mut guard) = state.tray_pause_automations.lock() {
        *guard = Some(handles.pause_automations);
    }
    if let Ok(mut guard) = state.tray_voice_toggle.lock() {
        *guard = Some(handles.voice_toggle);
    }
    if let Ok(mut guard) = state.tray_voice_mute.lock() {
        *guard = Some(handles.voice_mute);
    }
    if let Ok(mut guard) = state.tray_fleet_routes.lock() {
        *guard = handles.fleet_routes;
    }

    Ok(())
}

fn install_system_tray(
    app: &AppHandle,
    automations_paused: bool,
    initial_voice_mode: &str,
    fallback_env_id: Option<&str>,
) -> tauri::Result<(
    TrayIcon<Wry>,
    TrayMenuHandles,
    voice_daemon::DaemonPhase,
    String,
)> {
    let initial_phase = if initial_voice_mode == "wake-word" {
        voice_daemon::DaemonPhase::Standby
    } else {
        voice_daemon::DaemonPhase::Off
    };
    let next_automation_label = "Next: No scheduled runs".to_string();
    let handles = build_tray_menu(
        app,
        &TrayMenuSnapshot {
            automations_paused,
            next_automation_label: next_automation_label.clone(),
            voice_phase: initial_phase,
            voice_muted: false,
            fleet_state: menu::FleetTrayState::default(),
            fallback_env_id: fallback_env_id.map(str::to_string),
        },
    )?;

    let mut tray_builder = TrayIconBuilder::with_id("orbis-tray")
        .menu(&handles.menu)
        .tooltip(if initial_phase != voice_daemon::DaemonPhase::Off {
            "Orbis — Listening for 'Orbis'"
        } else {
            "Orbis"
        })
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                reveal_main_window(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    let tray_icon = tray_builder.build(app)?;
    Ok((tray_icon, handles, initial_phase, next_automation_label))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_deep_links: Vec<String> = std::env::args()
        .skip(1)
        .filter_map(|arg| deeplink::normalize_deep_link_url(&arg))
        .collect();
    if let Ok(paths) = T3Paths::resolve() {
        let state_dir = paths
            .desktop_settings_path
            .parent()
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| paths.base_dir.join("userdata"));
        if single_instance::try_notify_existing_instance(&state_dir, &initial_deep_links) {
            eprintln!("[orbis-single-instance] Focusing existing Orbis window.");
            return;
        }
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let paths = T3Paths::resolve().map_err(std::io::Error::other)?;
            let resource_dir = app.path().resource_dir().ok();
            let desktop_settings = read_desktop_settings(&paths);
            let local_enabled = desktop_settings.local_environment_enabled;

            let client_settings = read_client_settings(&paths.client_settings_path).ok().flatten();
            let initial_backdrop = extract_macos_backdrop_style(client_settings.as_ref());

            let exposure = BackendExposureConfig {
                mode: desktop_settings.server_exposure_mode.clone(),
                tailscale_serve_enabled: desktop_settings.tailscale_serve_enabled,
                tailscale_serve_port: desktop_settings.tailscale_serve_port,
            };

            let os_control_state = os_control::start_os_control_server().unwrap_or_else(|err| {
                eprintln!("[os-control] {err}");
                os_control::OsControlState::new(0)
            });
            let os_control_env = (os_control_state.loopback_port > 0).then(|| OsControlEnvConfig {
                port: os_control_state.loopback_port,
                secret: os_control_state.hmac_secret.clone(),
            });

            let backend = if local_enabled {
                match tauri::async_runtime::block_on(BackendManager::spawn(
                    &paths,
                    resource_dir.clone(),
                    &exposure,
                    os_control_env,
                )) {
                    Ok(manager) => manager,
                    Err(err) => {
                        eprintln!("[t3-server] Local backend startup failed: {err}");
                        let quarantine = err.contains("[ORBIS_MACOS_QUARANTINE]");
                        let log_path = Some(crate::backend::backend_log_path(&paths));
                        BackendManager::failed(err, log_path, quarantine)
                    }
                }
            } else {
                BackendManager::disabled()
            };

            let app_version = app.package_info().version.to_string();

            let http_client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .no_proxy()
                .build()
                .map_err(std::io::Error::other)?;

            let deep_links = deeplink::DeepLinkQueue::default();
            let mut start_minimized_to_tray = false;
            for arg in std::env::args().skip(1) {
                if arg == autostart::MINIMIZED_TO_TRAY_ARG {
                    start_minimized_to_tray = true;
                } else if let Some(normalized) = deeplink::normalize_deep_link_url(&arg) {
                    let _ = deep_links.enqueue(&normalized);
                }
            }

            let displays = collect_display_rects(app.handle());
            let restored_bounds = desktop_settings
                .main_window_bounds
                .as_ref()
                .and_then(|b| clamp_window_bounds(b, &displays));

            menu::install_app_menu(app.handle())?;
            let host_env_id = crate::settings::read_host_environment_id(&paths);
            let (tray_icon, tray_handles, initial_voice_phase, initial_next_automation_label) =
                install_system_tray(
                    app.handle(),
                    desktop_settings.automations_paused,
                    &desktop_settings.voice_hands_free_mode,
                    host_env_id.as_deref(),
                )?;

            let state_dir = paths
                .desktop_settings_path
                .parent()
                .map(std::path::Path::to_path_buf)
                .unwrap_or_else(|| paths.base_dir.join("userdata"));
            let voice_controller = voice::VoiceController::new(
                &state_dir,
                &desktop_settings.voice_hands_free_mode,
                &desktop_settings.voice_hotkey,
                &desktop_settings.voice_background_reaction,
                desktop_settings.voice_follow_up_seconds,
            );
            app.manage(os_control_state);
            app.manage(voice_controller);
            app.manage(drop_files::DropGrantRegistry::default());

            let mut updater_runtime = updater::TauriUpdaterRuntime::initial(
                &app_version,
                detect_arch(),
            );
            if let Some(saved_channel) = updater::read_persisted_update_channel(&state_dir) {
                updater_runtime.set_channel_preference(&saved_channel);
            }
            updater_runtime.set_skip_snooze_preferences(
                desktop_settings.skipped_update_version.clone(),
                desktop_settings.snoozed_update_until.clone(),
            );

            app.manage(AppState {
                paths,
                resource_dir,
                backend: backend.clone(),
                current_backdrop_style: Mutex::new(initial_backdrop.clone()),
                http_client,
                deep_links,
                zoom_factor: Mutex::new(1.0),
                preview_windows: preview::PreviewWindowRegistry::default(),
                preview_diagnostics: preview::PreviewDiagnosticsRegistry::default(),
                updater: Mutex::new(updater_runtime),
                explicit_quit: AtomicBool::new(false),
                suppress_next_exit_for_tray_unload: AtomicBool::new(false),
                auto_unload_generation: AtomicU64::new(0),
                auto_unload_task: Mutex::new(None),
                saved_bounds: Mutex::new(restored_bounds.clone()),
                quit_shortcut: Mutex::new(QuitShortcutTracker::default()),
                tray_icon: Mutex::new(Some(tray_icon)),
                tray_menu: Mutex::new(Some(tray_handles.menu)),
                tray_fleet_state: Mutex::new(menu::FleetTrayState::default()),
                tray_fleet_routes: Mutex::new(tray_handles.fleet_routes),
                tray_next_automation: Mutex::new(Some(tray_handles.next_automation)),
                tray_next_automation_label: Mutex::new(initial_next_automation_label),
                tray_pause_automations: Mutex::new(Some(tray_handles.pause_automations)),
                tray_voice_toggle: Mutex::new(Some(tray_handles.voice_toggle)),
                tray_voice_mute: Mutex::new(Some(tray_handles.voice_mute)),
                tray_voice_status: Mutex::new((initial_voice_phase, false)),
                last_focus_update_check_epoch_secs: AtomicU64::new(
                    os_control::current_epoch_secs(),
                ),
            });

            let handle_for_single_instance = app.handle().clone();
            match single_instance::start_single_instance_listener(
                &state_dir,
                move |forwarded_links| {
                    if let Some(state) = handle_for_single_instance.try_state::<AppState>() {
                        for link in forwarded_links {
                            if let deeplink::DeepLinkEnqueueOutcome::Emit(normalized) =
                                state.deep_links.enqueue(&link)
                            {
                                let _ = handle_for_single_instance.emit("t3:web-link", normalized);
                            }
                        }
                    }
                    let app_for_main = handle_for_single_instance.clone();
                    let _ = handle_for_single_instance.run_on_main_thread(move || {
                        reveal_main_window(&app_for_main);
                    });
                },
            ) {
                Ok(guard) => {
                    app.manage(guard);
                }
                Err(err) => {
                    eprintln!("[orbis-single-instance] Failed to start listener: {err}");
                }
            }

            let handle_for_voice = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Some(voice) = handle_for_voice.try_state::<voice::VoiceController>() {
                    voice.initialize(&handle_for_voice);
                }
                os_control::register_kill_switch(&handle_for_voice);
                register_quick_command_shortcut(&handle_for_voice);
            });

            #[cfg(unix)]
            for kind in [
                tokio::signal::unix::SignalKind::terminate(),
                tokio::signal::unix::SignalKind::interrupt(),
            ] {
                let handle_for_signal = app.handle().clone();
                let backend_for_signal = backend.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(mut sig) = tokio::signal::unix::signal(kind)
                        && sig.recv().await.is_some()
                    {
                        if let Some(state) = handle_for_signal.try_state::<AppState>() {
                            state.explicit_quit.store(true, Ordering::Release);
                        }
                        if let Some(voice) = handle_for_signal.try_state::<voice::VoiceController>() {
                            voice.stop_all();
                        }
                        backend_for_signal.shutdown().await;
                        handle_for_signal.exit(0);
                    }
                });
            }

            let handle_for_menu = app.handle().clone();
            app.on_menu_event(move |_app, event| {
                handle_menu_event(&handle_for_menu, event.id().as_ref());
            });

            if !start_minimized_to_tray {
                build_main_window(app.handle(), true, None)?;
            } else if !matches!(
                normalize_tray_sleep_mode(&desktop_settings.tray_sleep_mode),
                "unload-webview" | "auto-unload"
            ) {
                build_main_window(app.handle(), false, None)?;
            }

            let initial_voice_mode = desktop_settings.voice_hands_free_mode.clone();
            let handle_for_ready = app.handle().clone();
            let backend_for_ready = backend.clone();
            tauri::async_runtime::spawn(async move {
                if backend_for_ready.wait_until_ready().await.is_ok() {
                    let updated = backend_for_ready.bootstraps();
                    let _ = handle_for_ready.emit("t3:bootstraps-changed", updated);
                    let voice_mode = handle_for_ready
                        .try_state::<AppState>()
                        .map(|state| read_desktop_settings(&state.paths).voice_hands_free_mode)
                        .unwrap_or(initial_voice_mode);
                    if should_prewarm_voice_hud(&voice_mode) {
                        let handle_for_hud = handle_for_ready.clone();
                        let _ = handle_for_ready.run_on_main_thread(move || {
                            if ensure_voice_hud_window(&handle_for_hud).is_ok()
                                && !is_voice_hud_active(&handle_for_hud)
                            {
                                let hide_gen = VOICE_HUD_HIDE_GEN
                                    .fetch_add(1, Ordering::AcqRel)
                                    .wrapping_add(1);
                                schedule_voice_hud_idle_destroy(&handle_for_hud, hide_gen);
                            }
                        });
                    }
                }
            });

            let handle_for_updater = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(BACKGROUND_UPDATE_INITIAL_DELAY_SECS)).await;
                let mut interval =
                    tokio::time::interval(Duration::from_secs(BACKGROUND_UPDATE_INTERVAL_SECS));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    interval.tick().await;
                    run_background_update_check(&handle_for_updater).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_local_environment_bearer_token,
            commands::get_local_environment_bootstraps,
            commands::get_local_backend_diagnostics,
            commands::get_host_environment_id,
            commands::get_database_migration_progress,
            commands::get_local_environment_enabled,
            commands::set_local_environment_enabled,
            commands::get_client_settings,
            commands::set_client_settings,
            commands::get_connection_catalog,
            commands::set_connection_catalog,
            commands::set_theme,
            commands::pick_folder,
            commands::pick_project_favicon,
            commands::pick_theme_files,
            commands::open_external,
            commands::open_system_settings,
            commands::read_media,
            commands::read_dropped_file_bytes,
            commands::upload_dropped_file,
            commands::reveal_window,
            commands::sync_html_fullscreen,
            commands::get_window_fullscreen_state,
            commands::start_window_drag,
            commands::toggle_window_maximize,
            commands::set_notification_badge,
            commands::request_quit,
            commands::web_links_set_ready,
            commands::send_native_notification,
            commands::reveal_in_folder,
            commands::get_window_zoom_factor,
            commands::set_window_zoom_factor,
            commands::get_process_memory_bytes,
            commands::open_preview_window,
            commands::navigate_preview_window,
            commands::reload_preview_window,
            commands::close_preview_window,
            commands::list_preview_windows,
            commands::record_preview_diagnostic,
            commands::get_preview_diagnostics,
            commands::clear_preview_diagnostics,
            commands::start_preview_element_pick,
            commands::cancel_preview_element_pick,
            commands::submit_preview_element_pick,
            commands::get_update_state,
            commands::set_update_channel,
            commands::check_for_update,
            commands::download_update,
            commands::install_update,
            commands::download_and_install_update,
            commands::skip_update_version,
            commands::snooze_update,
            commands::get_server_exposure_state,
            commands::set_server_exposure_mode,
            commands::set_tailscale_serve_enabled,
            commands::get_advertised_endpoints,
            commands::get_desktop_power_settings,
            commands::set_tray_sleep_mode,
            commands::set_launch_at_login,
            commands::set_tray_automation_summary,
            commands::update_tray_fleet_status,
            commands::get_voice_settings,
            commands::set_voice_settings,
            commands::trigger_voice_capture,
            commands::trigger_voice_hud,
            commands::request_microphone_permission,
            commands::request_speech_recognition_permission,
            commands::get_voice_hud_state,
            commands::send_voice_hud_action,
            commands::get_os_control_status,
            commands::open_os_permission_pane,
            commands::abort_os_control,
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build Orbis Tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                let explicit_quit = state.explicit_quit.load(Ordering::Acquire);
                let suppressed = state
                    .suppress_next_exit_for_tray_unload
                    .swap(false, Ordering::AcqRel);
                let settings = read_desktop_settings(&state.paths);
                if !explicit_quit
                    && (suppressed
                        || (settings.close_to_tray && settings.local_environment_enabled))
                {
                    api.prevent_exit();
                    return;
                }
                if let Some(voice) = app_handle.try_state::<voice::VoiceController>() {
                    voice.stop_all();
                }
                tauri::async_runtime::block_on(state.backend.shutdown());
            }
        }
        RunEvent::Exit => {
            if let Some(guard) = app_handle.try_state::<single_instance::SingleInstanceGuard>() {
                guard.cleanup();
            }
            if let Some(voice) = app_handle.try_state::<voice::VoiceController>() {
                voice.stop_all();
            }
            if let Some(state) = app_handle.try_state::<AppState>() {
                tauri::async_runtime::block_on(state.backend.shutdown());
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                reveal_main_window(app_handle);
            }
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.preview_diagnostics.remove_by_label(&label);
            }
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => {
            let state = app_handle.state::<AppState>();
            for url in urls {
                if let deeplink::DeepLinkEnqueueOutcome::Emit(normalized) =
                    state.deep_links.enqueue(url.as_str())
                {
                    let _ = app_handle.emit("t3:web-link", normalized);
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_display_name_matches_orbis_branding_by_build_mode() {
        assert_eq!(app_display_name(false), "Orbis");
        assert_eq!(app_display_name(true), "Orbis (Dev)");
    }

    #[test]
    fn initialization_script_injects_orbis_branding() {
        let script = build_initialization_script("0.1.13", true, &[], None);
        assert!(script.contains(r#""baseName":"Orbis""#));
        assert!(!script.contains("T3 Code Rust"));
        assert!(script.contains("requestMicrophonePermission"));
        assert!(script.contains("requestSpeechRecognitionPermission"));
        assert!(script.contains("getVoiceHudState"));
        assert!(script.contains("sendVoiceHudAction"));
        assert!(script.contains("triggerVoiceHud"));
        assert!(script.contains("onVoiceHudState"));
        assert!(script.contains("getLocalBackendDiagnostics"));
        assert!(script.contains("backgroundReaction"));
        assert!(script.contains("followUpWindowSeconds"));
        assert!(script.contains("muteMinutes"));
    }

    #[test]
    fn voice_hud_init_script_exposes_minimal_hud_bridge_and_route() {
        let script = build_voice_hud_init_script();
        assert!(script.contains("window.__ORBIS_VOICE_HUD__ = true"));
        assert!(script.contains("document.documentElement.style.background = \"transparent\""));
        assert!(script.contains("/voice-hud"));
        assert!(script.contains("#/voice-hud"));
        assert!(script.contains("getVoiceHudState"));
        assert!(script.contains("sendVoiceHudAction"));
        assert!(script.contains("onVoiceHudState"));
        assert!(!script.contains("setVoiceSettings"));
    }

    #[test]
    fn classify_dropped_paths_separates_directories_and_files() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system time after unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "orbis-dragdrop-test-{}-{nanos}",
            std::process::id()
        ));
        let sub_dir = root.join("folder");
        let file_path = root.join("notes.txt");
        let missing_path = root.join("missing.txt");
        std::fs::create_dir_all(&sub_dir).expect("create sub dir");
        std::fs::write(&file_path, b"hi").expect("write temp file");

        let (dirs, files) =
            classify_dropped_paths(&[sub_dir.clone(), file_path.clone(), missing_path.clone()]);
        assert_eq!(dirs, vec![sub_dir.to_string_lossy().into_owned()]);
        assert_eq!(
            files,
            vec![
                file_path.to_string_lossy().into_owned(),
                missing_path.to_string_lossy().into_owned(),
            ]
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn physical_to_logical_scales_and_guards_invalid_factors() {
        assert_eq!(physical_to_logical(200.0, 100.0, 2.0), (100.0, 50.0));
        assert_eq!(physical_to_logical(120.0, 60.0, 0.0), (120.0, 60.0));
        assert_eq!(physical_to_logical(120.0, 60.0, -2.0), (120.0, 60.0));
        assert_eq!(physical_to_logical(120.0, 60.0, f64::NAN), (120.0, 60.0));
        assert_eq!(
            physical_to_logical(120.0, 60.0, f64::INFINITY),
            (120.0, 60.0)
        );
    }

    #[test]
    fn select_monitor_rect_for_point_picks_matching_monitor_and_handles_boundaries() {
        let primary = (
            DisplayRect {
                x: 0,
                y: 0,
                width: 3024,
                height: 1964,
            },
            DisplayRect {
                x: 0,
                y: 0,
                width: 1512,
                height: 982,
            },
        );
        let external_right = (
            DisplayRect {
                x: 3024,
                y: 0,
                width: 2560,
                height: 1440,
            },
            DisplayRect {
                x: 3024,
                y: 0,
                width: 2560,
                height: 1440,
            },
        );
        let external_left = (
            DisplayRect {
                x: -1920,
                y: -200,
                width: 1920,
                height: 1080,
            },
            DisplayRect {
                x: -1920,
                y: -200,
                width: 1920,
                height: 1080,
            },
        );
        let monitors = [primary, external_right, external_left];

        assert_eq!(
            select_monitor_rect_for_point(100.0, 100.0, &monitors),
            Some(primary.1)
        );
        assert_eq!(
            select_monitor_rect_for_point(3024.0, 0.0, &monitors),
            Some(external_right.1)
        );
        assert_eq!(
            select_monitor_rect_for_point(-500.0, 400.0, &monitors),
            Some(external_left.1)
        );
        assert_eq!(select_monitor_rect_for_point(9999.0, 9999.0, &monitors), None);
        assert_eq!(select_monitor_rect_for_point(f64::NAN, 100.0, &monitors), None);
    }

    #[test]
    fn focus_update_check_respects_15_minute_cooldown() {
        let last = AtomicU64::new(1_000);
        assert!(!should_run_focus_update_check(
            &last,
            1_000 + 899,
            FOCUS_UPDATE_COOLDOWN_SECS
        ));
        assert!(should_run_focus_update_check(
            &last,
            1_000 + 900,
            FOCUS_UPDATE_COOLDOWN_SECS
        ));
        assert_eq!(last.load(Ordering::Acquire), 1_900);
        assert!(!should_run_focus_update_check(
            &last,
            1_900 + 100,
            FOCUS_UPDATE_COOLDOWN_SECS
        ));
    }

    #[test]
    fn should_prewarm_voice_hud_only_for_wake_word_mode() {
        assert!(should_prewarm_voice_hud("wake-word"));
        assert!(should_prewarm_voice_hud("  WAKE-WORD "));
        assert!(should_prewarm_voice_hud("wake_word"));
        assert!(!should_prewarm_voice_hud("ptt"));
        assert!(!should_prewarm_voice_hud("off"));
        assert!(!should_prewarm_voice_hud(""));
    }

    #[test]
    fn should_destroy_idle_voice_hud_requires_matching_gen_inactive_and_hidden() {
        assert!(should_destroy_idle_voice_hud(7, 7, false, false));
        assert!(!should_destroy_idle_voice_hud(8, 7, false, false));
        assert!(!should_destroy_idle_voice_hud(7, 7, true, false));
        assert!(!should_destroy_idle_voice_hud(7, 7, false, true));
    }
}
