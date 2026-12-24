use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};

use crate::settings::{
    normalize_voice_background_reaction, normalize_voice_follow_up_seconds,
    normalize_voice_hands_free_mode, normalize_voice_hotkey, update_desktop_settings,
};
use crate::voice_daemon::{DaemonPhase, VoiceDaemonConfig, VoiceDaemonHandle, VoiceHudSnapshot};

pub const DEFAULT_VOICE_HOTKEY: &str = "CmdOrCtrl+Shift+O";
pub const VOICE_CAPTURE_EVENT: &str = "orbis:voice-capture-trigger";
const MIC_PERMISSION_DENIED_HUD_MESSAGE: &str =
    "Microphone access denied — click Orb to open macOS Privacy Settings";

fn microphone_denied_hud_snapshot() -> VoiceHudSnapshot {
    let mut snapshot = VoiceHudSnapshot::hidden(DaemonPhase::Error.as_str(), false);
    snapshot.visible = true;
    snapshot.error_message = Some(MIC_PERMISSION_DENIED_HUD_MESSAGE.to_string());
    snapshot
}

fn resolve_error_permission_pane(
    daemon_state: DaemonPhase,
    mic_status: &str,
    speech_status: &str,
) -> Option<&'static str> {
    if daemon_state != DaemonPhase::Error {
        return None;
    }
    if mic_status == "denied" {
        Some("microphone")
    } else if speech_status == "denied" {
        Some("speech-recognition")
    } else {
        None
    }
}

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

fn format_utc_iso_after_secs(offset_secs: u64) -> String {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let secs = now_secs.saturating_add(offset_secs);
    let days = (secs / 86_400) as i64;
    let day_secs = secs % 86_400;
    let hour = day_secs / 3_600;
    let minute = (day_secs % 3_600) / 60;
    let second = day_secs % 60;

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
    pub background_reaction: String,
    pub follow_up_window_seconds: u32,
    pub daemon_state: String,
    pub daemon_error: Option<String>,
    pub muted_until: Option<String>,
    pub microphone_permission: String,
    pub speech_recognition_permission: String,
    pub native_speech_available: bool,
    pub engine_kind: String,
}

struct VoiceInner {
    mode: String,
    hotkey: String,
    background_reaction: String,
    follow_up_window_seconds: u32,
    hotkey_registered: bool,
    hotkey_error: Option<String>,
    kws_binary_path: PathBuf,
    kws_child: Option<Child>,
    kws_running: bool,
    kws_generation: u64,
    daemon: Option<VoiceDaemonHandle>,
    daemon_is_one_shot: bool,
    daemon_state: DaemonPhase,
    daemon_error: Option<String>,
    muted_until_instant: Option<Instant>,
    muted_until_iso: Option<String>,
    latest_hud_snapshot: VoiceHudSnapshot,
    engine_kind: String,
}

pub struct VoiceController {
    op_lock: Mutex<()>,
    inner: Mutex<VoiceInner>,
}

impl VoiceController {
    pub fn new(
        state_dir: &Path,
        mode: &str,
        hotkey: &str,
        background_reaction: &str,
        follow_up_window_seconds: u32,
    ) -> Self {
        Self {
            op_lock: Mutex::new(()),
            inner: Mutex::new(VoiceInner {
                mode: normalize_voice_hands_free_mode(mode).to_string(),
                hotkey: normalize_voice_hotkey(hotkey),
                background_reaction: normalize_voice_background_reaction(background_reaction)
                    .to_string(),
                follow_up_window_seconds: normalize_voice_follow_up_seconds(
                    follow_up_window_seconds,
                ),
                hotkey_registered: false,
                hotkey_error: None,
                kws_binary_path: resolve_kws_binary_path(state_dir),
                kws_child: None,
                kws_running: false,
                kws_generation: 0,
                daemon: None,
                daemon_is_one_shot: false,
                daemon_state: DaemonPhase::Off,
                daemon_error: None,
                muted_until_instant: None,
                muted_until_iso: None,
                latest_hud_snapshot: VoiceHudSnapshot::hidden(DaemonPhase::Off.as_str(), false),
                engine_kind: "none".to_string(),
            }),
        }
    }

    pub fn initialize(&self, app: &AppHandle) -> VoiceSettingsStatus {
        let (mode, hotkey, background_reaction, follow_up_window_seconds) =
            match self.inner.lock() {
                Ok(guard) => (
                    guard.mode.clone(),
                    guard.hotkey.clone(),
                    guard.background_reaction.clone(),
                    guard.follow_up_window_seconds,
                ),
                Err(poisoned) => {
                    let guard = poisoned.into_inner();
                    (
                        guard.mode.clone(),
                        guard.hotkey.clone(),
                        guard.background_reaction.clone(),
                        guard.follow_up_window_seconds,
                    )
                }
            };
        let allow_daemon_start =
            mode != "wake-word" || crate::os_control::microphone_permission_status() == "granted";
        self.apply_settings_inner(
            app,
            &mode,
            &hotkey,
            &background_reaction,
            follow_up_window_seconds,
            allow_daemon_start,
        )
    }

    pub fn status(&self) -> VoiceSettingsStatus {
        let mut guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        if let Some(until) = guard.muted_until_instant
            && Instant::now() >= until
        {
            guard.muted_until_instant = None;
            guard.muted_until_iso = None;
        }

        let kws_binary_installed = guard.kws_binary_path.is_file();
        if let Some(ref daemon) = guard.daemon {
            let phase = daemon.current_phase();
            let err = daemon.current_error();
            if guard.daemon_is_one_shot && phase == DaemonPhase::Off {
                let finished = guard.daemon.take();
                guard.daemon_is_one_shot = false;
                guard.daemon_state = DaemonPhase::Off;
                guard.daemon_error = None;
                guard.kws_running = false;
                guard.engine_kind = "none".to_string();
                drop(finished);
            } else {
                guard.daemon_state = phase;
                guard.daemon_error = err;
                guard.kws_running = !matches!(phase, DaemonPhase::Off | DaemonPhase::Error);
                guard.engine_kind = "builtin-daemon".to_string();
            }
        } else if let Some(child) = guard.kws_child.as_mut() {
            match child.try_wait() {
                Ok(None) => {
                    guard.kws_running = true;
                    guard.engine_kind = "external-kws".to_string();
                }
                Ok(Some(_)) | Err(_) => {
                    guard.kws_child = None;
                    guard.kws_running = false;
                    guard.engine_kind = "none".to_string();
                }
            }
        } else {
            guard.kws_running = false;
            if guard.engine_kind != "builtin-daemon" {
                guard.engine_kind = "none".to_string();
            }
        }

        VoiceSettingsStatus {
            mode: guard.mode.clone(),
            hotkey: guard.hotkey.clone(),
            hotkey_registered: guard.hotkey_registered,
            hotkey_error: guard.hotkey_error.clone(),
            kws_binary_installed,
            kws_running: guard.kws_running,
            kws_binary_path: guard.kws_binary_path.to_string_lossy().into_owned(),
            background_reaction: guard.background_reaction.clone(),
            follow_up_window_seconds: guard.follow_up_window_seconds,
            daemon_state: guard.daemon_state.as_str().to_string(),
            daemon_error: guard.daemon_error.clone(),
            muted_until: guard.muted_until_iso.clone(),
            microphone_permission: crate::os_control::microphone_permission_status().to_string(),
            speech_recognition_permission: crate::os_control::speech_recognition_permission_status()
                .to_string(),
            native_speech_available: crate::macos_speech::supports_on_device_en(),
            engine_kind: guard.engine_kind.clone(),
        }
    }

    pub fn apply_settings(
        &self,
        app: &AppHandle,
        mode: &str,
        hotkey: &str,
        background_reaction: &str,
        follow_up_window_seconds: u32,
    ) -> VoiceSettingsStatus {
        self.apply_settings_inner(
            app,
            mode,
            hotkey,
            background_reaction,
            follow_up_window_seconds,
            true,
        )
    }

    fn apply_settings_inner(
        &self,
        app: &AppHandle,
        mode: &str,
        hotkey: &str,
        background_reaction: &str,
        follow_up_window_seconds: u32,
        allow_daemon_start: bool,
    ) -> VoiceSettingsStatus {
        let _op_guard = match self.op_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let normalized_mode = normalize_voice_hands_free_mode(mode).to_string();
        let normalized_hotkey = normalize_voice_hotkey(hotkey);
        let normalized_reaction = normalize_voice_background_reaction(background_reaction).to_string();
        let normalized_follow_up = normalize_voice_follow_up_seconds(follow_up_window_seconds);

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
                        if let Some(ctrl) = app_for_hotkey.try_state::<VoiceController>()
                            && ctrl.trigger_standalone_hud(&app_for_hotkey, "hotkey")
                        {
                            return;
                        }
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

        let mut one_shot_to_stop = None;
        let daemon_already_running = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.mode = normalized_mode.clone();
            guard.hotkey = normalized_hotkey;
            guard.background_reaction = normalized_reaction.clone();
            guard.follow_up_window_seconds = normalized_follow_up;
            guard.hotkey_registered = hotkey_registered;
            guard.hotkey_error = hotkey_error;
            if guard.daemon_is_one_shot && normalized_mode == "wake-word" {
                guard.daemon_is_one_shot = false;
                one_shot_to_stop = guard.daemon.take();
                false
            } else if let Some(ref daemon) = guard.daemon {
                if normalized_mode == "wake-word" {
                    daemon.update_preferences(normalized_reaction.clone(), normalized_follow_up);
                }
                true
            } else {
                false
            }
        };
        if let Some(old_daemon) = one_shot_to_stop {
            old_daemon.shutdown();
        }

        if normalized_mode == "wake-word" {
            if !daemon_already_running {
                if allow_daemon_start {
                    let _ = self.start_builtin_daemon(
                        app,
                        normalized_reaction,
                        normalized_follow_up,
                        false,
                        false,
                        false,
                    );
                } else {
                    crate::update_tray_voice_status(app, DaemonPhase::Off, false);
                }
            } else {
                let (phase, muted) = match self.inner.lock() {
                    Ok(guard) => (
                        guard.daemon_state,
                        guard.muted_until_instant.is_some()
                            || guard.daemon_state == DaemonPhase::Muted,
                    ),
                    Err(poisoned) => {
                        let guard = poisoned.into_inner();
                        (
                            guard.daemon_state,
                            guard.muted_until_instant.is_some()
                                || guard.daemon_state == DaemonPhase::Muted,
                        )
                    }
                };
                crate::update_tray_voice_status(app, phase, muted);
            }
        } else {
            self.stop_daemon_and_kws();
            crate::update_voice_hud(app, VoiceHudSnapshot::hidden(DaemonPhase::Off.as_str(), false));
            crate::update_tray_voice_status(app, DaemonPhase::Off, false);
        }

        self.status()
    }

    pub fn trigger_standalone_hud(&self, app: &AppHandle, source: &str) -> bool {
        let _ = source;
        let _op_guard = match self.op_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let (reaction, follow_up, stale_daemon) = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            if guard.background_reaction == "open-orb" {
                return false;
            }
            if let Some(ref daemon) = guard.daemon
                && !matches!(daemon.current_phase(), DaemonPhase::Off | DaemonPhase::Error)
            {
                daemon.arm_now();
                guard.muted_until_instant = None;
                guard.muted_until_iso = None;
                return true;
            }
            let stale = guard.daemon.take();
            guard.daemon_is_one_shot = false;
            guard.muted_until_instant = None;
            guard.muted_until_iso = None;
            (
                guard.background_reaction.clone(),
                guard.follow_up_window_seconds,
                stale,
            )
        };

        if let Some(old_daemon) = stale_daemon {
            old_daemon.shutdown();
        }

        if crate::os_control::microphone_permission_status() == "not_determined" {
            let _ = crate::os_control::request_microphone_permission();
        }
        if crate::os_control::microphone_permission_status() == "denied" {
            let snapshot = microphone_denied_hud_snapshot();
            if let Ok(mut guard) = self.inner.lock() {
                guard.daemon_is_one_shot = false;
                guard.daemon_state = DaemonPhase::Error;
                guard.daemon_error = snapshot.error_message.clone();
                guard.engine_kind = "none".to_string();
                guard.kws_running = false;
                guard.latest_hud_snapshot = snapshot.clone();
            }
            crate::update_voice_hud(app, snapshot);
            crate::update_tray_voice_status(app, DaemonPhase::Error, false);
            return true;
        }
        if crate::os_control::speech_recognition_permission_status() == "not_determined" {
            let _ = crate::os_control::request_speech_recognition_permission();
        }

        self.start_builtin_daemon(app, reaction, follow_up, true, true, true)
    }

    fn start_builtin_daemon(
        &self,
        app: &AppHandle,
        background_reaction: String,
        follow_up_seconds: u32,
        start_armed: bool,
        auto_stop_on_standby: bool,
        is_one_shot: bool,
    ) -> bool {
        let Some(app_state) = app.try_state::<crate::commands::AppState>() else {
            if let Ok(mut guard) = self.inner.lock() {
                guard.daemon_is_one_shot = false;
                guard.daemon_state = DaemonPhase::Error;
                guard.daemon_error = Some("Application state unavailable.".to_string());
                guard.engine_kind = "none".to_string();
            }
            crate::update_tray_voice_status(app, DaemonPhase::Error, false);
            return false;
        };

        let app_hud = app.clone();
        let app_orb = app.clone();
        let app_phase = app.clone();
        let config = VoiceDaemonConfig {
            backend: app_state.backend.clone(),
            state_dir: app_state
                .paths
                .desktop_settings_path
                .parent()
                .map(Path::to_path_buf),
            background_reaction,
            follow_up_seconds,
            start_armed,
            auto_stop_on_standby,
            on_hud_update: Arc::new(move |snapshot| {
                if let Some(ctrl) = app_hud.try_state::<VoiceController>()
                    && let Ok(mut guard) = ctrl.inner.lock()
                {
                    guard.latest_hud_snapshot = snapshot.clone();
                }
                crate::update_voice_hud(&app_hud, snapshot);
            }),
            on_open_orb: Arc::new(move |source| {
                trigger_capture(&app_orb, source);
            }),
            on_state_change: Arc::new(move |phase, err| {
                let mut finished_daemon = None;
                let muted = if let Some(ctrl) = app_phase.try_state::<VoiceController>()
                    && let Ok(mut guard) = ctrl.inner.lock()
                {
                    guard.daemon_state = phase;
                    guard.daemon_error = err;
                    if matches!(phase, DaemonPhase::Standby | DaemonPhase::Armed) {
                        guard.muted_until_instant = None;
                        guard.muted_until_iso = None;
                    }
                    if phase == DaemonPhase::Off && guard.daemon_is_one_shot {
                        finished_daemon = guard.daemon.take();
                        guard.daemon_is_one_shot = false;
                        guard.kws_running = false;
                        guard.engine_kind = "none".to_string();
                        guard.daemon_state = DaemonPhase::Off;
                    }
                    phase == DaemonPhase::Muted || guard.muted_until_instant.is_some()
                } else {
                    phase == DaemonPhase::Muted
                };
                drop(finished_daemon);
                crate::update_tray_voice_status(&app_phase, phase, muted);
            }),
            is_screen_locked: Arc::new(crate::os_control::is_screen_locked),
        };

        match VoiceDaemonHandle::start(config) {
            Ok(handle) => {
                self.stop_kws();
                let mut muted_target = None;
                if let Ok(mut guard) = self.inner.lock() {
                    if start_armed {
                        guard.muted_until_instant = None;
                        guard.muted_until_iso = None;
                        guard.daemon_state = handle.current_phase();
                        guard.latest_hud_snapshot = handle.current_hud_snapshot();
                    } else if let Some(until) = guard.muted_until_instant
                        && Instant::now() < until
                    {
                        muted_target = Some(until);
                        handle.set_muted_until(Some(until));
                        guard.daemon_state = DaemonPhase::Muted;
                    } else {
                        guard.muted_until_instant = None;
                        guard.muted_until_iso = None;
                        guard.daemon_state = DaemonPhase::Standby;
                    }
                    guard.daemon = Some(handle);
                    guard.daemon_is_one_shot = is_one_shot;
                    guard.daemon_error = None;
                    guard.engine_kind = "builtin-daemon".to_string();
                    guard.kws_running = true;
                }
                let is_muted = muted_target.is_some();
                let phase = if start_armed {
                    DaemonPhase::Armed
                } else if is_muted {
                    DaemonPhase::Muted
                } else {
                    DaemonPhase::Standby
                };
                crate::update_tray_voice_status(app, phase, is_muted);
                true
            }
            Err(err) => {
                if let Ok(mut guard) = self.inner.lock() {
                    guard.daemon = None;
                    guard.daemon_is_one_shot = false;
                    guard.daemon_state = DaemonPhase::Error;
                    guard.daemon_error = Some(err);
                    guard.engine_kind = "none".to_string();
                    guard.kws_running = false;
                }
                if !is_one_shot {
                    self.ensure_kws_running(Some(app));
                }
                crate::update_tray_voice_status(app, DaemonPhase::Error, false);
                false
            }
        }
    }

    pub fn set_mute_minutes(&self, app: &AppHandle, minutes: Option<u64>) -> VoiceSettingsStatus {
        let _op_guard = match self.op_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let (phase, muted, hud_snapshot) = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            match minutes.filter(|&m| m > 0) {
                Some(m) => {
                    let secs = m.saturating_mul(60);
                    let until = Instant::now() + Duration::from_secs(secs);
                    let iso = format_utc_iso_after_secs(secs);
                    guard.muted_until_instant = Some(until);
                    guard.muted_until_iso = Some(iso);
                    if let Some(ref daemon) = guard.daemon {
                        daemon.set_muted_until(Some(until));
                        guard.daemon_state = DaemonPhase::Muted;
                    } else if guard.mode == "wake-word" {
                        guard.daemon_state = DaemonPhase::Muted;
                    }
                    guard.latest_hud_snapshot =
                        VoiceHudSnapshot::hidden(guard.daemon_state.as_str(), true);
                    (guard.daemon_state, true, guard.latest_hud_snapshot.clone())
                }
                None => {
                    guard.muted_until_instant = None;
                    guard.muted_until_iso = None;
                    if let Some(ref daemon) = guard.daemon {
                        daemon.set_muted_until(None);
                        guard.daemon_state = DaemonPhase::Standby;
                    } else if guard.mode == "wake-word" {
                        guard.daemon_state = DaemonPhase::Standby;
                    } else {
                        guard.daemon_state = DaemonPhase::Off;
                    }
                    guard.latest_hud_snapshot =
                        VoiceHudSnapshot::hidden(guard.daemon_state.as_str(), false);
                    (guard.daemon_state, false, guard.latest_hud_snapshot.clone())
                }
            }
        };

        crate::update_voice_hud(app, hud_snapshot);
        crate::update_tray_voice_status(app, phase, muted);
        self.status()
    }

    pub fn toggle_always_on_from_tray(&self, app: &AppHandle) {
        let current_mode = match self.inner.lock() {
            Ok(guard) => guard.mode.clone(),
            Err(poisoned) => poisoned.into_inner().mode.clone(),
        };
        let next_mode = if current_mode == "wake-word" {
            "ptt"
        } else {
            "wake-word"
        };

        if let Some(state) = app.try_state::<crate::commands::AppState>()
            && let Ok(updated) = update_desktop_settings(&state.paths, |doc| {
                doc.voice_hands_free_mode = next_mode.to_string();
            })
        {
            let _ = self.apply_settings(
                app,
                &updated.voice_hands_free_mode,
                &updated.voice_hotkey,
                &updated.voice_background_reaction,
                updated.voice_follow_up_seconds,
            );
            return;
        }

        let (hotkey, reaction, follow_up) = match self.inner.lock() {
            Ok(guard) => (
                guard.hotkey.clone(),
                guard.background_reaction.clone(),
                guard.follow_up_window_seconds,
            ),
            Err(poisoned) => {
                let guard = poisoned.into_inner();
                (
                    guard.hotkey.clone(),
                    guard.background_reaction.clone(),
                    guard.follow_up_window_seconds,
                )
            }
        };
        let _ = self.apply_settings(app, next_mode, &hotkey, &reaction, follow_up);
    }

    pub fn hud_snapshot(&self) -> VoiceHudSnapshot {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(ref daemon) = guard.daemon {
            return daemon.current_hud_snapshot();
        }
        guard.latest_hud_snapshot.clone()
    }

    pub fn handle_hud_action(&self, app: &AppHandle, action: &str) {
        match action.trim() {
            "stop" => {
                let guard = match self.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if let Some(ref daemon) = guard.daemon {
                    daemon.stop_or_barge_in();
                }
            }
            "barge_in" => {
                let guard = match self.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if let Some(ref daemon) = guard.daemon {
                    daemon.barge_in();
                }
            }
            "approve" | "deny" => {
                let decision = action.trim();
                let guard = match self.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if let Some(ref daemon) = guard.daemon {
                    daemon.send_approval_reply(decision);
                }
            }
            "open_thread" => {
                let active_thread = self.hud_snapshot().active_thread;
                let env_id = app
                    .try_state::<crate::commands::AppState>()
                    .and_then(|s| crate::settings::read_host_environment_id(&s.paths));
                let route = match (env_id, active_thread) {
                    (Some(env), Some(thread))
                        if !env.trim().is_empty() && !thread.thread_id.trim().is_empty() =>
                    {
                        format!("/{}/{}", env.trim(), thread.thread_id.trim())
                    }
                    _ => "/".to_string(),
                };
                let app_for_main = app.clone();
                let _ = app.run_on_main_thread(move || {
                    crate::reveal_main_window_to_route(&app_for_main, &route);
                });
            }
            "dismiss" => {
                let hidden_snapshot = {
                    let mut guard = match self.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    if let Some(ref daemon) = guard.daemon {
                        daemon.dismiss_hud();
                        None
                    } else {
                        let muted = guard.muted_until_instant.is_some()
                            || guard.daemon_state == DaemonPhase::Muted;
                        let hidden = VoiceHudSnapshot::hidden(guard.daemon_state.as_str(), muted);
                        guard.latest_hud_snapshot = hidden.clone();
                        Some(hidden)
                    }
                };
                if let Some(snapshot) = hidden_snapshot {
                    crate::update_voice_hud(app, snapshot);
                }
            }
            "mute" => {
                let _ = self.set_mute_minutes(app, Some(15));
                let guard = match self.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if let Some(ref daemon) = guard.daemon {
                    daemon.dismiss_hud();
                }
            }
            "expand" => {
                let (daemon_state, hidden_snapshot) = {
                    let mut guard = match self.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    if let Some(ref daemon) = guard.daemon {
                        let phase = daemon.current_phase();
                        daemon.dismiss_hud();
                        (phase, None)
                    } else {
                        let phase = guard.daemon_state;
                        let muted =
                            guard.muted_until_instant.is_some() || phase == DaemonPhase::Muted;
                        let hidden = VoiceHudSnapshot::hidden(phase.as_str(), muted);
                        guard.latest_hud_snapshot = hidden.clone();
                        (phase, Some(hidden))
                    }
                };
                if let Some(snapshot) = hidden_snapshot {
                    crate::update_voice_hud(app, snapshot);
                }
                let mic_status = crate::os_control::microphone_permission_status();
                let speech_status = crate::os_control::speech_recognition_permission_status();
                if let Some(pane) =
                    resolve_error_permission_pane(daemon_state, mic_status, speech_status)
                {
                    let app_for_main = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        crate::reveal_main_window_to_route(&app_for_main, "/settings/voice");
                    });
                    std::thread::spawn(move || {
                        let _ = crate::os_control::open_permission_pane(pane);
                    });
                } else {
                    trigger_capture(app, "wake-word");
                }
            }
            _ => {}
        }
    }

    fn stop_daemon_and_kws(&self) {
        let daemon_to_stop = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.daemon_state = DaemonPhase::Off;
            guard.daemon_is_one_shot = false;
            guard.daemon_error = None;
            guard.muted_until_instant = None;
            guard.muted_until_iso = None;
            guard.latest_hud_snapshot = VoiceHudSnapshot::hidden(DaemonPhase::Off.as_str(), false);
            guard.engine_kind = "none".to_string();
            guard.daemon.take()
        };
        if let Some(daemon) = daemon_to_stop {
            daemon.shutdown();
        }
        self.stop_kws();
    }

    pub fn stop_all(&self) {
        let _op_guard = match self.op_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        self.stop_daemon_and_kws();
    }

    pub fn stop_kws(&self) {
        let child_to_kill = {
            let mut guard = match self.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.kws_generation = guard.kws_generation.wrapping_add(1);
            guard.kws_running = guard.daemon.is_some();
            if guard.daemon.is_none() {
                guard.engine_kind = "none".to_string();
            }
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
                            guard.engine_kind = "external-kws".to_string();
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
                guard.engine_kind = "external-kws".to_string();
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
                if guard.daemon.is_none() {
                    guard.engine_kind = "none".to_string();
                }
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
        self.stop_all();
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
    use crate::settings::{
        normalize_voice_background_reaction, normalize_voice_follow_up_seconds,
        normalize_voice_hands_free_mode, normalize_voice_hotkey,
    };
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

        assert_eq!(normalize_voice_background_reaction("open-orb"), "open-orb");
        assert_eq!(normalize_voice_background_reaction("OPEN_ORB"), "open-orb");
        assert_eq!(normalize_voice_background_reaction("hud-pill"), "hud-pill");
        assert_eq!(normalize_voice_background_reaction("other"), "hud-pill");

        assert_eq!(normalize_voice_follow_up_seconds(0), 0);
        assert_eq!(normalize_voice_follow_up_seconds(6), 6);
        assert_eq!(normalize_voice_follow_up_seconds(42), 15);
    }

    #[test]
    fn voice_controller_default_state_has_zero_processes() {
        let missing_state_dir = std::env::temp_dir().join(format!(
            "orbis-voice-test-missing-{}",
            std::process::id()
        ));
        let controller = VoiceController::new(
            &missing_state_dir,
            "ptt",
            DEFAULT_VOICE_HOTKEY,
            "hud-pill",
            6,
        );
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
        assert_eq!(status.background_reaction, "hud-pill");
        assert_eq!(status.follow_up_window_seconds, 6);
        assert_eq!(status.daemon_state, "off");
        assert!(status.daemon_error.is_none());
        assert!(status.muted_until.is_none());
        assert_eq!(status.engine_kind, "none");
        assert!(matches!(
            status.microphone_permission.as_str(),
            "granted" | "not_determined" | "denied" | "unknown"
        ));
        assert!(!controller.hud_snapshot().visible);

        controller.stop_all();
        assert_eq!(controller.status().daemon_state, "off");
    }

    #[test]
    fn voice_controller_missing_kws_binary_stays_stopped_cleanly() {
        let missing_state_dir = std::env::temp_dir().join(format!(
            "orbis-voice-test-kws-missing-{}",
            std::process::id()
        ));
        let controller = VoiceController::new(
            &missing_state_dir,
            "wake-word",
            DEFAULT_VOICE_HOTKEY,
            "open_orb",
            25,
        );
        controller.ensure_kws_running(None);
        let status = controller.status();

        assert_eq!(status.mode, "wake-word");
        assert_eq!(status.background_reaction, "open-orb");
        assert_eq!(status.follow_up_window_seconds, 15);
        assert!(!status.kws_binary_installed);
        assert!(!status.kws_running);

        controller.stop_all();
        assert!(!controller.status().kws_running);
        assert_eq!(controller.status().engine_kind, "none");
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
            background_reaction: "hud-pill".to_string(),
            follow_up_window_seconds: 6,
            daemon_state: "off".to_string(),
            daemon_error: None,
            muted_until: None,
            microphone_permission: "granted".to_string(),
            speech_recognition_permission: "granted".to_string(),
            native_speech_available: true,
            engine_kind: "none".to_string(),
        };
        let value: Value = serde_json::to_value(&status).expect("serialize status");
        assert_eq!(value["mode"], "ptt");
        assert_eq!(value["hotkey"], DEFAULT_VOICE_HOTKEY);
        assert_eq!(value["hotkeyRegistered"], true);
        assert!(value["hotkeyError"].is_null());
        assert_eq!(value["kwsBinaryInstalled"], false);
        assert_eq!(value["kwsRunning"], false);
        assert_eq!(value["kwsBinaryPath"], "/tmp/orbis-kws");
        assert_eq!(value["backgroundReaction"], "hud-pill");
        assert_eq!(value["followUpWindowSeconds"], 6);
        assert_eq!(value["daemonState"], "off");
        assert!(value["daemonError"].is_null());
        assert!(value["mutedUntil"].is_null());
        assert_eq!(value["microphonePermission"], "granted");
        assert_eq!(value["speechRecognitionPermission"], "granted");
        assert_eq!(value["nativeSpeechAvailable"], true);
        assert_eq!(value["engineKind"], "none");
    }

    #[test]
    fn format_utc_iso_after_secs_produces_valid_utc_timestamp() {
        let iso = format_utc_iso_after_secs(900);
        assert!(iso.ends_with('Z'));
        assert_eq!(iso.len(), 20);
        assert_eq!(&iso[4..5], "-");
        assert_eq!(&iso[7..8], "-");
        assert_eq!(&iso[10..11], "T");
        assert_eq!(&iso[13..14], ":");
        assert_eq!(&iso[16..17], ":");
    }

    #[test]
    fn microphone_denied_hud_snapshot_and_expand_pane_resolution() {
        let snapshot = microphone_denied_hud_snapshot();
        assert!(snapshot.visible);
        assert_eq!(snapshot.phase, "error");
        assert_eq!(
            snapshot.error_message.as_deref(),
            Some(MIC_PERMISSION_DENIED_HUD_MESSAGE)
        );

        assert_eq!(
            resolve_error_permission_pane(DaemonPhase::Error, "denied", "granted"),
            Some("microphone")
        );
        assert_eq!(
            resolve_error_permission_pane(DaemonPhase::Error, "granted", "denied"),
            Some("speech-recognition")
        );
        assert_eq!(
            resolve_error_permission_pane(DaemonPhase::Error, "denied", "denied"),
            Some("microphone")
        );
        assert_eq!(
            resolve_error_permission_pane(DaemonPhase::Error, "granted", "granted"),
            None
        );
        assert_eq!(
            resolve_error_permission_pane(DaemonPhase::Standby, "denied", "denied"),
            None
        );
    }
}
