mod backend;
mod commands;
mod deeplink;
mod menu;
mod notifications;
mod paths;
pub mod preview;
mod settings;
pub mod updater;
mod vibrancy;

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::json;
use tauri::{
    DragDropEvent, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;

use crate::backend::BackendManager;
use crate::commands::AppState;
use crate::paths::T3Paths;
use crate::settings::{
    extract_macos_backdrop_style, read_client_settings, read_local_environment_enabled,
};
use crate::vibrancy::apply_macos_backdrop;

const TAURI_BRIDGE_SCRIPT: &str = include_str!("../bridge/tauriBridge.js");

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
        "appBranding": {
            "baseName": "Orbis",
            "stageLabel": stage_label,
            "displayName": display_name,
        },
    });
    format!("window.__T3_TAURI_INIT__ = {init_payload};\n{TAURI_BRIDGE_SCRIPT}")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let paths = T3Paths::resolve().map_err(std::io::Error::other)?;
            let resource_dir = app.path().resource_dir().ok();
            let local_enabled = read_local_environment_enabled(&paths);

            let client_settings = read_client_settings(&paths.client_settings_path).ok().flatten();
            let initial_backdrop = extract_macos_backdrop_style(client_settings.as_ref());

            let backend = if local_enabled {
                tauri::async_runtime::block_on(BackendManager::spawn(&paths, resource_dir))
                    .map_err(std::io::Error::other)?
            } else {
                BackendManager::disabled()
            };

            let app_version = app.package_info().version.to_string();
            let bootstraps = backend.bootstraps();
            let init_script =
                build_initialization_script(&app_version, local_enabled, &bootstraps);

            let http_client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .no_proxy()
                .build()
                .map_err(std::io::Error::other)?;

            let deep_links = deeplink::DeepLinkQueue::default();
            for arg in std::env::args().skip(1) {
                if let Some(normalized) = deeplink::normalize_deep_link_url(&arg) {
                    let _ = deep_links.enqueue(&normalized);
                }
            }

            app.manage(AppState {
                paths,
                backend: backend.clone(),
                current_backdrop_style: Mutex::new(initial_backdrop.clone()),
                http_client,
                deep_links,
                zoom_factor: Mutex::new(1.0),
                preview_windows: preview::PreviewWindowRegistry::default(),
                preview_diagnostics: preview::PreviewDiagnosticsRegistry::default(),
                updater: Mutex::new(updater::TauriUpdaterRuntime::initial(
                    &app_version,
                    detect_arch(),
                )),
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
                        backend_for_signal.shutdown().await;
                        handle_for_signal.exit(0);
                    }
                });
            }

            menu::install_app_menu(app.handle())?;

            let mut window_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(app_display_name(cfg!(debug_assertions)))
                    .inner_size(1100.0, 780.0)
                    .min_inner_size(400.0, 360.0)
                    .initialization_script(&init_script);

            #[cfg(target_os = "macos")]
            {
                window_builder = window_builder
                    .title_bar_style(TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .transparent(true);
            }

            let window = window_builder.build()?;
            apply_macos_backdrop(&window, &initial_backdrop);

            let handle_for_ready = app.handle().clone();
            let backend_for_ready = backend.clone();
            tauri::async_runtime::spawn(async move {
                if backend_for_ready.wait_until_ready().await.is_ok() {
                    let updated = backend_for_ready.bootstraps();
                    let _ = handle_for_ready.emit("t3:bootstraps-changed", updated);
                }
            });

            let window_for_events = window.clone();
            window.on_window_event(move |event| match event {
                WindowEvent::Resized(_) => {
                    let is_fullscreen = window_for_events.is_fullscreen().unwrap_or(false);
                    let _ = window_for_events.emit("t3:fullscreen-changed", is_fullscreen);
                }
                WindowEvent::DragDrop(drag_event) => {
                    let scale = window_for_events.scale_factor().unwrap_or(1.0);
                    match drag_event {
                        DragDropEvent::Enter { paths, position } => {
                            let (dirs, files) = classify_dropped_paths(paths);
                            let (x, y) = physical_to_logical(position.x, position.y, scale);
                            let _ = window_for_events.emit(
                                "orbis:native-drag-drop",
                                json!({
                                    "kind": "enter",
                                    "directories": dirs,
                                    "files": files,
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
                            let (x, y) = physical_to_logical(position.x, position.y, scale);
                            let _ = window_for_events.emit(
                                "orbis:native-drag-drop",
                                json!({
                                    "kind": "drop",
                                    "directories": dirs,
                                    "files": files,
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

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_local_environment_bearer_token,
            commands::get_local_environment_bootstraps,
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
            commands::reveal_window,
            commands::sync_html_fullscreen,
            commands::get_window_fullscreen_state,
            commands::start_window_drag,
            commands::toggle_window_maximize,
            commands::set_notification_badge,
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
            commands::get_update_state,
            commands::check_for_update,
            commands::download_update,
            commands::install_update,
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build Orbis Tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            let state = app_handle.state::<AppState>();
            tauri::async_runtime::block_on(state.backend.shutdown());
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
        let script = build_initialization_script("0.1.13", true, &[]);
        assert!(script.contains(r#""baseName":"Orbis""#));
        assert!(!script.contains("T3 Code Rust"));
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
}
