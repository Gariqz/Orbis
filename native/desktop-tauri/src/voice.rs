use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};

use crate::settings::{normalize_voice_hands_free_mode, normalize_voice_hotkey};

pub const DEFAULT_VOICE_HOTKEY: &str = "CmdOrCtrl+Shift+O";
pub const VOICE_CAPTURE_EVENT: &str = "orbis:voice-capture-trigger";

pub fn resolve_kws_binary_path(state_dir: &Path) -> PathBuf {
    let bin_name = if cfg!(target_os = "windows") {
        "orbis-kws.exe"
    } else {
        "orbis-kws"
    };
    state_dir
        .join("speech")
        .join("models")
        .join("kws")
        .join(bin_name)
}

pub fn parse_kws_wake_line(line: &str) -> bool {
    let trimmed = line.trim().to_ascii_uppercase();
    trimmed == "WAKE" || trimmed.starts_with("WAKE:")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettingsStatus {
    pub mode: String,
    pub hotkey: String,
    pub hotkey_registered: bool,
    pub hotkey_error: Option<String>,
    pub kws_binary_installed: bool,
    pub kws_running: bool,
    pub kws_binary_path: String,
}

struct VoiceInner {
    mode: String,
    hotkey: String,
    hotkey_registered: bool,
    hotkey_error: Option<String>,
    kws_binary_path: PathBuf,
    kws_child: Option<Child>,
    kws_running: bool,
    kws_generation: u64,
}

pub struct VoiceController {
    op_lock: Mutex<()>,
    inner: Mutex<VoiceInner>,
}

impl VoiceController {
    pub fn new(state_dir: &Path, mode: &str, hotkey: &str) -> Self {
        Self {
            op_lock: Mutex::new(()),
            inner: Mutex::new(VoiceInner {
                mode: normalize_voice_hands_free_mode(mode).to_string(),
                hotkey: normalize_voice_hotkey(hotkey),
                hotkey_registered: false,
                hotkey_error: None,
                kws_binary_path: resolve_kws_binary_path(state_dir),
                kws_child: None,
                kws_running: false,
                kws_generation: 0,
            }),
        }
    }

    pub fn initialize(&self, app: &AppHandle) -> VoiceSettingsStatus {
        let (mode, hotkey) = match self.inner.lock() {
            Ok(guard) => (guard.mode.clone(), guard.hotkey.clone()),
            Err(poisoned) => {
                let guard = poisoned.into_inner();
                (guard.mode.clone(), guard.hotkey.clone())
            }
        };
        self.apply_settings(app, &mode, &hotkey)
    }

    pub fn status(&self) -> VoiceSettingsStatus {
        let mut guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let kws_binary_installed = guard.kws_binary_path.is_file();
        if let Some(child) = guard.kws_child.as_mut() {
            match child.try_wait() {
                Ok(None) => {
                    guard.kws_running = true;
                }
                Ok(Some(_)) | Err(_) => {
                    guard.kws_child = None;
                    guard.kws_running = false;
                }
            }
        } else {
            guard.kws_running = false;
        }
        VoiceSettingsStatus {
            mode: guard.mode.clone(),
            hotkey: guard.hotkey.clone(),
            hotkey_registered: guard.hotkey_registered,
            hotkey_error: guard.hotkey_error.clone(),
            kws_binary_installed,
            kws_running: guard.kws_running,
            kws_binary_path: guard.kws_binary_path.to_string_lossy().into_owned(),
        }
    }

    pub fn apply_settings(
        &self,
        app: &AppHandle,
        mode: &str,
        hotkey: &str,
    ) -> VoiceSettingsStatus {
        let _op_guard = match self.op_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let normalized_mode = normalize_voice_hands_free_mode(mode).to_string();
        let normalized_hotkey = normalize_voice_hotkey(hotkey);

        let (hotkey_registered, hotkey_error) = if let Some(gs) =
            app.try_state::<GlobalShortcut<Wry>>()
        {
            let _ = gs.unregister_all();
            if normalized_mode == "off" {
                (false, None)
            } else {
                let app_for_hotkey = app.clone();
                match gs.on_shortcut(normalized_hotkey.as_str(), move |_app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        trigger_capture(&app_for_hotkey, "hotkey");
                    }
                }) {
                    Ok(()) => (true, None),
                    Err(err) => (false, Some(err.to_string())),
                }
            }
        } else if normalized_mode == "off" {
            (false, None)
        } else {
            (false, Some("Global shortcut service is unavailable.".to_string()))
        };

        if let Ok(mut guard) = self.inner.lock() {
            guard.mode = normalized_mode.clone();
            guard.hotkey = normalized_hotkey;
            guard.hotkey_registered = hotkey_registered;
            guard.hotkey_error = hotkey_error;
        }

        if normalized_mode == "wake-word" {
            self.ensure_kws_running(Some(app));
        } else {
            self.stop_kws();
        }

        self.status()
    }

    pub fn stop_kws(&self) {
        let child_to_kill = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.kws_generation = guard.kws_generation.wrapping_add(1);
            guard.kws_running = false;
            guard.kws_child.take()
        };

        if let Some(mut child) = child_to_kill {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn ensure_kws_running(&self, app: Option<&AppHandle>) {
        let (binary_path, old_child) = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            let binary_path = guard.kws_binary_path.clone();
            if !binary_path.is_file() {
                guard.kws_generation = guard.kws_generation.wrapping_add(1);
                guard.kws_running = false;
                let old = guard.kws_child.take();
                (binary_path, old)
            } else {
                if let Some(child) = guard.kws_child.as_mut() {
                    match child.try_wait() {
                        Ok(None) => {
                            guard.kws_running = true;
                            return;
                        }
                        Ok(Some(_)) | Err(_) => {
                            guard.kws_child = None;
                            guard.kws_running = false;
                        }
                    }
                }
                (binary_path, None)
            }
        };

        if let Some(mut child) = old_child {
            let _ = child.kill();
            let _ = child.wait();
        }

        if !binary_path.is_file() {
            return;
        }

        let Some(app_handle) = app else {
            return;
        };

        let mut cmd = Command::new(&binary_path);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }

        let spawn_result = cmd.spawn();
        let mut guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        match spawn_result {
            Ok(mut child) => {
                let stdout = child.stdout.take();
                guard.kws_generation = guard.kws_generation.wrapping_add(1);
                let generation = guard.kws_generation;
                guard.kws_child = Some(child);
                guard.kws_running = true;
                drop(guard);

                if let Some(stdout) = stdout {
                    let app_for_reader = app_handle.clone();
                    let _ = std::thread::Builder::new()
                        .name("orbis-kws-reader".to_string())
                        .spawn(move || {
                            let reader = BufReader::new(stdout);
                            for line in reader.lines() {
                                let Ok(line) = line else {
                                    break;
                                };
                                let still_active = app_for_reader
                                    .try_state::<VoiceController>()
                                    .is_some_and(|ctrl| ctrl.is_generation_active(generation));
                                if !still_active {
                                    break;
                                }
                                if parse_kws_wake_line(&line) {
                                    trigger_capture(&app_for_reader, "wake-word");
                                }
                            }
                            if let Some(ctrl) = app_for_reader.try_state::<VoiceController>() {
                                ctrl.mark_kws_exited(generation);
                            }
                        });
                }
            }
            Err(_) => {
                guard.kws_child = None;
                guard.kws_running = false;
            }
        }
    }

    fn is_generation_active(&self, generation: u64) -> bool {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.kws_generation == generation && guard.mode == "wake-word"
    }

    fn mark_kws_exited(&self, generation: u64) {
        let exited_child = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            if guard.kws_generation == generation {
                guard.kws_running = false;
                guard.kws_child.take()
            } else {
                None
            }
        };

        if let Some(mut child) = exited_child
            && matches!(child.try_wait(), Ok(None))
        {
            let _ = child.wait();
        }
    }
}

impl Drop for VoiceController {
    fn drop(&mut self) {
        self.stop_kws();
    }
}

pub fn trigger_capture(app: &AppHandle, source: &str) {
    let source_owned = source.to_string();
    let app_for_main = app.clone();
    if app
        .run_on_main_thread(move || {
            crate::reveal_main_window(&app_for_main);
            let _ = app_for_main.emit(
                VOICE_CAPTURE_EVENT,
                serde_json::json!({ "source": source_owned }),
            );
        })
        .is_err()
    {
        let _ = app.emit(
            VOICE_CAPTURE_EVENT,
            serde_json::json!({ "source": source }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn resolve_kws_binary_path_matches_platform() {
        let state_dir = Path::new("/tmp/orbis-state");
        let resolved = resolve_kws_binary_path(state_dir);
        let expected_name = if cfg!(target_os = "windows") {
            "orbis-kws.exe"
        } else {
            "orbis-kws"
        };
        assert_eq!(
            resolved,
            state_dir
                .join("speech")
                .join("models")
                .join("kws")
                .join(expected_name)
        );
    }

    #[test]
    fn parse_kws_wake_line_matches_wake_and_wake_colon_only() {
        assert!(parse_kws_wake_line("WAKE"));
        assert!(parse_kws_wake_line("  wake \r\n"));
        assert!(parse_kws_wake_line("WAKE: hey orbis"));
        assert!(parse_kws_wake_line("wake:0.94"));

        assert!(!parse_kws_wake_line(""));
        assert!(!parse_kws_wake_line("   "));
        assert!(!parse_kws_wake_line("WAKEUP"));
        assert!(!parse_kws_wake_line("READY"));
        assert!(!parse_kws_wake_line("INFO WAKE"));
    }

    #[test]
    fn voice_normalization_handles_valid_and_invalid_inputs() {
        assert_eq!(normalize_voice_hands_free_mode("ptt"), "ptt");
        assert_eq!(normalize_voice_hands_free_mode("  WAKE-WORD "), "wake-word");
        assert_eq!(normalize_voice_hands_free_mode("wake_word"), "wake-word");
        assert_eq!(normalize_voice_hands_free_mode("OFF"), "off");
        assert_eq!(normalize_voice_hands_free_mode("invalid"), "ptt");

        assert_eq!(
            normalize_voice_hotkey("  Alt+Space  "),
            "Alt+Space".to_string()
        );
        assert_eq!(
            normalize_voice_hotkey("   "),
            DEFAULT_VOICE_HOTKEY.to_string()
        );
        assert_eq!(
            normalize_voice_hotkey("CmdOrCtrl+Shift+O\n"),
            "CmdOrCtrl+Shift+O".to_string()
        );
        assert_eq!(
            normalize_voice_hotkey("Bad\nHotkey"),
            DEFAULT_VOICE_HOTKEY.to_string()
        );
    }

    #[test]
    fn voice_controller_default_state_has_zero_processes() {
        let missing_state_dir = std::env::temp_dir().join(format!(
            "orbis-voice-test-missing-{}",
            std::process::id()
        ));
        let controller = VoiceController::new(&missing_state_dir, "ptt", DEFAULT_VOICE_HOTKEY);
        let status = controller.status();

        assert_eq!(status.mode, "ptt");
        assert_eq!(status.hotkey, DEFAULT_VOICE_HOTKEY);
        assert!(!status.hotkey_registered);
        assert!(status.hotkey_error.is_none());
        assert!(!status.kws_binary_installed);
        assert!(!status.kws_running);
        assert_eq!(
            status.kws_binary_path,
            resolve_kws_binary_path(&missing_state_dir)
                .to_string_lossy()
                .into_owned()
        );
    }

    #[test]
    fn voice_controller_missing_kws_binary_stays_stopped_cleanly() {
        let missing_state_dir = std::env::temp_dir().join(format!(
            "orbis-voice-test-kws-missing-{}",
            std::process::id()
        ));
        let controller = VoiceController::new(&missing_state_dir, "wake-word", DEFAULT_VOICE_HOTKEY);
        controller.ensure_kws_running(None);
        let status = controller.status();

        assert_eq!(status.mode, "wake-word");
        assert!(!status.kws_binary_installed);
        assert!(!status.kws_running);

        controller.stop_kws();
        assert!(!controller.status().kws_running);
    }

    #[test]
    fn voice_settings_status_serializes_expected_camel_case_keys() {
        let status = VoiceSettingsStatus {
            mode: "ptt".to_string(),
            hotkey: DEFAULT_VOICE_HOTKEY.to_string(),
            hotkey_registered: true,
            hotkey_error: None,
            kws_binary_installed: false,
            kws_running: false,
            kws_binary_path: "/tmp/orbis-kws".to_string(),
        };
        let value: Value = serde_json::to_value(&status).expect("serialize status");
        assert_eq!(value["mode"], "ptt");
        assert_eq!(value["hotkey"], DEFAULT_VOICE_HOTKEY);
        assert_eq!(value["hotkeyRegistered"], true);
        assert!(value["hotkeyError"].is_null());
        assert_eq!(value["kwsBinaryInstalled"], false);
        assert_eq!(value["kwsRunning"], false);
        assert_eq!(value["kwsBinaryPath"], "/tmp/orbis-kws");
    }
}
