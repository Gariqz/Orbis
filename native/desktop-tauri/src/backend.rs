use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
#[cfg(target_os = "macos")]
use std::time::Instant;

use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{watch, Mutex};

use crate::paths::{
    augmented_gui_path_with_node, resolve_node_binary, resolve_resource_monitor,
    resolve_server_entry, T3Paths,
};

type HmacSha256 = Hmac<Sha256>;

pub const DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS: u64 = 12 * 60 * 60 * 1000;
const DEFAULT_BACKEND_PORT: u16 = 3773;
const READINESS_POLL_INTERVAL: Duration = Duration::from_millis(100);
const READINESS_TIMEOUT: Duration = Duration::from_secs(45);
const BEARER_RETRY_INTERVAL: Duration = Duration::from_millis(500);
const BEARER_RETRY_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RECENT_STDERR_LINES: usize = 40;
const STDERR_EXCERPT_LINES: usize = 6;
const MAX_LOG_FILE_BYTES: u64 = 2 * 1024 * 1024;
const DEFAULT_NODE_MAX_OLD_SPACE_MB: u32 = 768;
const MIN_NODE_MAX_OLD_SPACE_MB: u32 = 256;
const MAX_NODE_MAX_OLD_SPACE_MB: u32 = 8192;
#[cfg(target_os = "macos")]
const QUARANTINE_CHECK_TIMEOUT: Duration = Duration::from_secs(3);
const QUARANTINE_ERROR_PREFIX: &str = "[ORBIS_MACOS_QUARANTINE]";

pub fn resolve_node_max_old_space_mb(raw: Option<&str>) -> u32 {
    raw.and_then(|value| value.trim().parse::<u32>().ok())
        .map(|mb| mb.clamp(MIN_NODE_MAX_OLD_SPACE_MB, MAX_NODE_MAX_OLD_SPACE_MB))
        .unwrap_or(DEFAULT_NODE_MAX_OLD_SPACE_MB)
}

pub fn resolve_compile_cache_dir(base_dir: &Path) -> PathBuf {
    base_dir.join("cache").join("v8-compile-cache")
}

fn default_turbo_node_env<F>(
    compile_cache_dir: &Path,
    mut has_env: F,
) -> Vec<(&'static str, OsString)>
where
    F: FnMut(&str) -> bool,
{
    let mut vars = Vec::new();
    if !has_env("NODE_COMPILE_CACHE") {
        vars.push((
            "NODE_COMPILE_CACHE",
            compile_cache_dir.as_os_str().to_os_string(),
        ));
    }
    if !has_env("ORBIS_SQLITE_READER_WORKER") {
        vars.push(("ORBIS_SQLITE_READER_WORKER", OsString::from("0")));
    }
    vars
}

pub fn backend_log_path(paths: &T3Paths) -> PathBuf {
    let state_dir = paths
        .desktop_settings_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| paths.base_dir.join("userdata"));
    state_dir.join("logs").join("desktop-backend.log")
}

#[cfg(target_os = "macos")]
pub fn detect_macos_quarantine(path: &Path) -> bool {
    let Ok(mut child) = std::process::Command::new("/usr/bin/xattr")
        .args(["-p", "com.apple.quarantine"])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };

    let deadline = Instant::now() + QUARANTINE_CHECK_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return false,
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn detect_macos_quarantine(_path: &Path) -> bool {
    false
}

fn format_quarantine_error(node_bin: &Path, server_entry: &Path, detail: &str) -> String {
    format!(
        "{QUARANTINE_ERROR_PREFIX} macOS quarantined the bundled local engine (`{}` / `{}`). {detail} Run: xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app",
        node_bin.display(),
        server_entry.display()
    )
}

fn should_log_stdout_line(line: &str) -> bool {
    cfg!(debug_assertions)
        || line.contains("ERROR")
        || line.contains("WARN")
        || line.contains("Migrations")
        || line.contains("Listening")
}

fn should_capture_stdout_error_line(line: &str) -> bool {
    line.contains("ERROR")
        || line.contains("FATAL")
        || line.contains("MigrationError")
        || line.contains("ServerAlreadyRunningError")
}

fn open_backend_log_file(log_path: &Path) -> Option<Arc<StdMutex<Option<File>>>> {
    let parent = log_path.parent()?;
    std::fs::create_dir_all(parent).ok()?;
    if let Ok(meta) = std::fs::metadata(log_path)
        && meta.len() > MAX_LOG_FILE_BYTES
    {
        let _ = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(log_path);
    }
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .ok()?;
    Some(Arc::new(StdMutex::new(Some(file))))
}

fn append_log_line(log_file: &Option<Arc<StdMutex<Option<File>>>>, stream: &str, line: &str) {
    let Some(shared) = log_file.as_ref() else {
        return;
    };
    if let Ok(mut guard) = shared.lock()
        && let Some(file) = guard.as_mut()
    {
        let _ = writeln!(file, "[{stream}] {line}");
    }
}

fn push_recent_stderr(recent_stderr: &StdMutex<VecDeque<String>>, line: String) {
    if let Ok(mut guard) = recent_stderr.lock() {
        while guard.len() >= MAX_RECENT_STDERR_LINES {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

fn format_stderr_tail(recent_stderr: &StdMutex<VecDeque<String>>) -> Option<String> {
    let guard = recent_stderr.lock().ok()?;
    if guard.is_empty() {
        return None;
    }
    let start = guard.len().saturating_sub(STDERR_EXCERPT_LINES);
    let excerpt = guard.iter().skip(start).cloned().collect::<Vec<_>>().join(" | ");
    (!excerpt.is_empty()).then_some(excerpt)
}

fn append_stderr_context(base: &str, recent_stderr: &StdMutex<VecDeque<String>>) -> String {
    match format_stderr_tail(recent_stderr) {
        Some(tail) => format!("{base} Recent stderr: {tail}"),
        None => base.to_string(),
    }
}

fn record_startup_error(
    slot: &RwLock<Option<String>>,
    log_file: &Option<Arc<StdMutex<Option<File>>>>,
    message: &str,
) {
    if let Ok(mut guard) = slot.write() {
        *guard = Some(message.to_string());
    }
    append_log_line(log_file, "startup-error", message);
}

pub fn current_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn derive_desktop_bootstrap_token(secret: &str, now_ms: u64) -> String {
    let window = now_ms / DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS;
    hmac_sha256_hex(secret, &format!("t3-desktop-bootstrap:{window}"))
}

pub fn derive_desktop_readiness_proof(secret: &str, challenge: &str) -> String {
    hmac_sha256_hex(secret, &format!("t3-desktop-readiness:{challenge}"))
}

fn hmac_sha256_hex(secret: &str, message: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(message.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub(crate) fn random_hex_32() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn pick_available_port() -> Result<u16, String> {
    let start_port = std::env::var("T3CODE_PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
        .unwrap_or(DEFAULT_BACKEND_PORT);

    for candidate in start_port..=start_port.saturating_add(100) {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", candidate)) {
            drop(listener);
            return Ok(candidate);
        }
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|err| format!("Failed to allocate loopback port: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("Failed to read allocated port: {err}"))?
        .port();
    Ok(port)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopBackendBootstrapPayload {
    mode: &'static str,
    no_browser: bool,
    port: u16,
    t3_home: String,
    host: &'static str,
    desktop_bootstrap_token: String,
    desktop_bootstrap_secret: String,
    desktop_readiness_secret: String,
    shell_environment_prepared: bool,
    tailscale_serve_enabled: bool,
    tailscale_serve_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    resource_monitor_path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OAuthTokenResponse {
    access_token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBootstrapEntry {
    pub id: String,
    pub label: String,
    pub running_distro: Option<String>,
    pub http_base_url: Option<String>,
    pub ws_base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bootstrap_token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackendExposureConfig {
    pub mode: String,
    pub tailscale_serve_enabled: bool,
    pub tailscale_serve_port: u16,
}

impl BackendExposureConfig {
    pub fn bind_host(&self) -> &'static str {
        if self.mode == "network-accessible" {
            "0.0.0.0"
        } else {
            "127.0.0.1"
        }
    }
}

struct BackendInner {
    port: u16,
    http_base_url: String,
    ws_base_url: String,
    bootstrap_secret: String,
    readiness_secret: String,
    node_bin: PathBuf,
    server_entry: PathBuf,
    child: Mutex<Option<Child>>,
    child_pid: Mutex<Option<u32>>,
    bearer_token: Mutex<Option<String>>,
    ready_tx: watch::Sender<bool>,
    ready_rx: watch::Receiver<bool>,
    exited: AtomicBool,
    http: reqwest::Client,
    recent_stderr: Arc<StdMutex<VecDeque<String>>>,
    last_startup_error: Arc<RwLock<Option<String>>>,
    quarantine_detected: Arc<AtomicBool>,
    log_file: Option<Arc<StdMutex<Option<File>>>>,
}

#[derive(Debug, Clone)]
pub struct OsControlEnvConfig {
    pub port: u16,
    pub secret: String,
}

#[derive(Clone)]
pub struct BackendManager {
    inner: Arc<RwLock<Option<Arc<BackendInner>>>>,
    restart_lock: Arc<Mutex<()>>,
    os_control: Option<OsControlEnvConfig>,
    recent_stderr: Arc<StdMutex<VecDeque<String>>>,
    last_startup_error: Arc<RwLock<Option<String>>>,
    log_path: Arc<RwLock<Option<PathBuf>>>,
    quarantine_detected: Arc<AtomicBool>,
}

impl BackendManager {
    pub fn disabled() -> Self {
        Self {
            inner: Arc::new(RwLock::new(None)),
            restart_lock: Arc::new(Mutex::new(())),
            os_control: None,
            recent_stderr: Arc::new(StdMutex::new(VecDeque::new())),
            last_startup_error: Arc::new(RwLock::new(None)),
            log_path: Arc::new(RwLock::new(None)),
            quarantine_detected: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn failed(error: String, log_path: Option<PathBuf>, quarantine_detected: bool) -> Self {
        Self {
            inner: Arc::new(RwLock::new(None)),
            restart_lock: Arc::new(Mutex::new(())),
            os_control: None,
            recent_stderr: Arc::new(StdMutex::new(VecDeque::new())),
            last_startup_error: Arc::new(RwLock::new(Some(error))),
            log_path: Arc::new(RwLock::new(log_path)),
            quarantine_detected: Arc::new(AtomicBool::new(quarantine_detected)),
        }
    }

    fn current_inner(&self) -> Option<Arc<BackendInner>> {
        self.inner.read().ok().and_then(|guard| guard.clone())
    }

    pub fn port(&self) -> Option<u16> {
        self.current_inner().map(|inner| inner.port)
    }

    pub fn last_startup_error(&self) -> Option<String> {
        self.last_startup_error
            .read()
            .ok()
            .and_then(|guard| guard.clone())
    }

    pub fn diagnostics(&self) -> serde_json::Value {
        let current = self.current_inner();
        let ready = current
            .as_ref()
            .is_some_and(|inner| *inner.ready_rx.borrow());
        let port = current.map(|inner| inner.port);
        let log_path = self
            .log_path
            .read()
            .ok()
            .and_then(|guard| guard.clone())
            .map(|p| p.to_string_lossy().into_owned());
        serde_json::json!({
            "ready": ready,
            "port": port,
            "lastError": self.last_startup_error(),
            "logPath": log_path,
            "quarantineDetected": self.quarantine_detected.load(Ordering::Acquire),
        })
    }

    pub async fn spawn(
        paths: &T3Paths,
        resource_dir: Option<PathBuf>,
        exposure: &BackendExposureConfig,
        os_control: Option<OsControlEnvConfig>,
    ) -> Result<Self, String> {
        let log_path_buf = backend_log_path(paths);
        let recent_stderr = Arc::new(StdMutex::new(VecDeque::new()));
        let last_startup_error = Arc::new(RwLock::new(None));
        let quarantine_detected = Arc::new(AtomicBool::new(false));
        let inner = Self::spawn_inner(
            paths,
            resource_dir,
            exposure,
            os_control.as_ref(),
            &log_path_buf,
            Arc::clone(&recent_stderr),
            Arc::clone(&last_startup_error),
            Arc::clone(&quarantine_detected),
        )
        .await?;
        Ok(Self {
            inner: Arc::new(RwLock::new(Some(inner))),
            restart_lock: Arc::new(Mutex::new(())),
            os_control,
            recent_stderr,
            last_startup_error,
            log_path: Arc::new(RwLock::new(Some(log_path_buf))),
            quarantine_detected,
        })
    }

    pub async fn restart(
        &self,
        paths: &T3Paths,
        resource_dir: Option<PathBuf>,
        exposure: &BackendExposureConfig,
    ) -> Result<(), String> {
        let _guard = self.restart_lock.lock().await;
        let previous = self
            .inner
            .write()
            .ok()
            .and_then(|mut guard| guard.take());
        if let Some(prev) = previous {
            Self::shutdown_inner(&prev).await;
        }

        let log_path_buf = backend_log_path(paths);
        if let Ok(mut guard) = self.log_path.write() {
            *guard = Some(log_path_buf.clone());
        }
        if let Ok(mut guard) = self.last_startup_error.write() {
            *guard = None;
        }
        self.quarantine_detected.store(false, Ordering::Release);
        if let Ok(mut guard) = self.recent_stderr.lock() {
            guard.clear();
        }

        let next = Self::spawn_inner(
            paths,
            resource_dir,
            exposure,
            self.os_control.as_ref(),
            &log_path_buf,
            Arc::clone(&self.recent_stderr),
            Arc::clone(&self.last_startup_error),
            Arc::clone(&self.quarantine_detected),
        )
        .await?;
        if let Ok(mut guard) = self.inner.write() {
            *guard = Some(next);
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn spawn_inner(
        paths: &T3Paths,
        resource_dir: Option<PathBuf>,
        exposure: &BackendExposureConfig,
        os_control: Option<&OsControlEnvConfig>,
        log_path: &Path,
        recent_stderr: Arc<StdMutex<VecDeque<String>>>,
        last_startup_error: Arc<RwLock<Option<String>>>,
        quarantine_detected: Arc<AtomicBool>,
    ) -> Result<Arc<BackendInner>, String> {
        let log_file = open_backend_log_file(log_path);
        let node_bin = resolve_node_binary(resource_dir.as_deref()).map_err(|err| {
            record_startup_error(&last_startup_error, &log_file, &err);
            err
        })?;
        let (server_entry, server_cwd) =
            resolve_server_entry(resource_dir.as_deref()).map_err(|err| {
                record_startup_error(&last_startup_error, &log_file, &err);
                err
            })?;
        let resource_monitor = resolve_resource_monitor(resource_dir.as_deref());
        let port = pick_available_port().map_err(|err| {
            record_startup_error(&last_startup_error, &log_file, &err);
            err
        })?;

        let bootstrap_secret = random_hex_32();
        let readiness_secret = random_hex_32();
        let initial_token = derive_desktop_bootstrap_token(&bootstrap_secret, current_epoch_ms());

        let tailscale_port = if exposure.tailscale_serve_port == 0 {
            443
        } else {
            exposure.tailscale_serve_port
        };

        let envelope = DesktopBackendBootstrapPayload {
            mode: "desktop",
            no_browser: true,
            port,
            t3_home: paths.base_dir.to_string_lossy().into_owned(),
            host: exposure.bind_host(),
            desktop_bootstrap_token: initial_token,
            desktop_bootstrap_secret: bootstrap_secret.clone(),
            desktop_readiness_secret: readiness_secret.clone(),
            shell_environment_prepared: false,
            tailscale_serve_enabled: exposure.tailscale_serve_enabled,
            tailscale_serve_port: tailscale_port,
            resource_monitor_path: resource_monitor
                .map(|p| p.to_string_lossy().into_owned()),
        };

        let envelope_line = serde_json::to_string(&envelope).map_err(|err| {
            let msg = format!("Failed to serialize bootstrap envelope: {err}");
            record_startup_error(&last_startup_error, &log_file, &msg);
            msg
        })?;

        let max_old_space_mb = resolve_node_max_old_space_mb(
            std::env::var("ORBIS_SERVER_MAX_OLD_SPACE_MB")
                .ok()
                .as_deref(),
        );
        let mut cmd = Command::new(&node_bin);
        cmd.arg(format!("--max-old-space-size={max_old_space_mb}"))
            .arg(&server_entry)
            .arg("--bootstrap-fd")
            .arg("0")
            .current_dir(&server_cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("PATH", augmented_gui_path_with_node(Some(&node_bin)))
            .env_remove("T3CODE_PORT")
            .env_remove("T3CODE_HOST")
            .env_remove("T3CODE_MODE")
            .env_remove("T3CODE_DEV_URL")
            .env_remove("T3CODE_NO_BROWSER")
            .env_remove("T3CODE_BOOTSTRAP_FD")
            .env_remove("ORBIS_OS_CONTROL_PORT")
            .env_remove("ORBIS_OS_CONTROL_SECRET");

        if std::env::var_os("UV_THREADPOOL_SIZE").is_none() {
            cmd.env("UV_THREADPOOL_SIZE", "4");
        }

        let compile_cache_dir = resolve_compile_cache_dir(&paths.base_dir);
        let _ = std::fs::create_dir_all(&compile_cache_dir);
        for (key, value) in default_turbo_node_env(&compile_cache_dir, |name| {
            std::env::var_os(name).is_some()
        }) {
            cmd.env(key, value);
        }

        if let Some(cfg) = os_control.filter(|c| c.port > 0 && !c.secret.is_empty()) {
            cmd.env("ORBIS_OS_CONTROL_PORT", cfg.port.to_string())
                .env("ORBIS_OS_CONTROL_SECRET", &cfg.secret);
        }

        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x0800_0000);

        let mut child = cmd.spawn().map_err(|err| {
            let is_quarantined =
                detect_macos_quarantine(&node_bin) || detect_macos_quarantine(&server_entry);
            let msg = if is_quarantined {
                quarantine_detected.store(true, Ordering::Release);
                format_quarantine_error(
                    &node_bin,
                    &server_entry,
                    &format!("Spawn error: {err}."),
                )
            } else {
                format!(
                    "Failed to spawn Orbis server (`{}` `{}`): {err}",
                    node_bin.display(),
                    server_entry.display()
                )
            };
            record_startup_error(&last_startup_error, &log_file, &msg);
            msg
        })?;

        let pid = child.id();
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(format!("{envelope_line}\n").as_bytes())
                .await
                .map_err(|err| {
                    let msg = format!("Failed to write server bootstrap envelope: {err}");
                    record_startup_error(&last_startup_error, &log_file, &msg);
                    msg
                })?;
            stdin.flush().await.map_err(|err| {
                let msg = format!("Failed to flush server bootstrap envelope: {err}");
                record_startup_error(&last_startup_error, &log_file, &msg);
                msg
            })?;
        }

        if let Some(stdout) = child.stdout.take() {
            let stdout_buf = Arc::clone(&recent_stderr);
            let stdout_log = log_file.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if should_capture_stdout_error_line(&line) {
                        push_recent_stderr(&stdout_buf, line.clone());
                    }
                    if should_log_stdout_line(&line) {
                        append_log_line(&stdout_log, "stdout", &line);
                    }
                    if cfg!(debug_assertions) {
                        eprintln!("[orbis-server] {line}");
                    }
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let stderr_buf = Arc::clone(&recent_stderr);
            let stderr_log = log_file.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    eprintln!("[orbis-server:err] {line}");
                    push_recent_stderr(&stderr_buf, line.clone());
                    append_log_line(&stderr_log, "stderr", &line);
                }
            });
        }

        let (ready_tx, ready_rx) = watch::channel(false);
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .no_proxy()
            .build()
            .map_err(|err| {
                let msg = format!("Failed to construct HTTP client: {err}");
                record_startup_error(&last_startup_error, &log_file, &msg);
                msg
            })?;

        let inner = Arc::new(BackendInner {
            port,
            http_base_url: format!("http://127.0.0.1:{port}/"),
            ws_base_url: format!("ws://127.0.0.1:{port}/"),
            bootstrap_secret,
            readiness_secret,
            node_bin,
            server_entry,
            child: Mutex::new(Some(child)),
            child_pid: Mutex::new(pid),
            bearer_token: Mutex::new(None),
            ready_tx,
            ready_rx,
            exited: AtomicBool::new(false),
            http,
            recent_stderr,
            last_startup_error,
            quarantine_detected,
            log_file,
        });

        let watcher = Arc::clone(&inner);
        tokio::spawn(async move {
            poll_until_ready(watcher).await;
        });

        Ok(inner)
    }

    pub async fn wait_until_ready(&self) -> Result<(), String> {
        let Some(inner) = self.current_inner() else {
            return Err(self
                .last_startup_error()
                .unwrap_or_else(|| "Local backend is disabled.".to_string()));
        };
        if *inner.ready_rx.borrow() {
            return Ok(());
        }
        let mut rx = inner.ready_rx.clone();
        let wait_result = tokio::time::timeout(READINESS_TIMEOUT, async move {
            loop {
                if *rx.borrow() {
                    return Ok(());
                }
                if inner.exited.load(Ordering::Acquire) {
                    let msg = if inner.quarantine_detected.load(Ordering::Acquire) {
                        inner
                            .last_startup_error
                            .read()
                            .ok()
                            .and_then(|g| g.clone())
                            .unwrap_or_else(|| {
                                format_quarantine_error(
                                    &inner.node_bin,
                                    &inner.server_entry,
                                    "Local backend exited before becoming ready.",
                                )
                            })
                    } else {
                        let base = inner
                            .last_startup_error
                            .read()
                            .ok()
                            .and_then(|g| g.clone())
                            .unwrap_or_else(|| {
                                append_stderr_context(
                                    "Local backend exited before becoming ready.",
                                    &inner.recent_stderr,
                                )
                            });
                        base
                    };
                    return Err(msg);
                }
                if rx.changed().await.is_err() {
                    return Err("Backend readiness channel closed.".to_string());
                }
            }
        })
        .await;

        match wait_result {
            Ok(result) => result,
            Err(_) => {
                let msg = append_stderr_context(
                    "Timed out waiting for local T3 server readiness.",
                    &self.recent_stderr,
                );
                if self.last_startup_error().is_none()
                    && let Ok(mut guard) = self.last_startup_error.write()
                {
                    *guard = Some(msg.clone());
                }
                Err(msg)
            }
        }
    }

    pub fn bootstraps(&self) -> Vec<LocalBootstrapEntry> {
        let Some(inner) = self.current_inner() else {
            return Vec::new();
        };
        let token = Some(derive_desktop_bootstrap_token(
            &inner.bootstrap_secret,
            current_epoch_ms(),
        ));
        vec![LocalBootstrapEntry {
            id: "primary".to_string(),
            label: "This device".to_string(),
            running_distro: None,
            http_base_url: Some(inner.http_base_url.clone()),
            ws_base_url: Some(inner.ws_base_url.clone()),
            bootstrap_token: token,
        }]
    }

    pub async fn get_bearer_token(&self) -> Result<String, String> {
        let Some(inner) = self.current_inner() else {
            return Err("Local backend is disabled.".to_string());
        };
        let mut guard = inner.bearer_token.lock().await;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }

        self.wait_until_ready().await?;

        let token_url = format!("http://127.0.0.1:{}/oauth/token", inner.port);
        let deadline = tokio::time::Instant::now() + BEARER_RETRY_TIMEOUT;

        loop {
            let subject_token =
                derive_desktop_bootstrap_token(&inner.bootstrap_secret, current_epoch_ms());
            let resp = inner
                .http
                .post(&token_url)
                .form(&[
                    (
                        "grant_type",
                        "urn:ietf:params:oauth:grant-type:token-exchange",
                    ),
                    ("subject_token", subject_token.as_str()),
                    (
                        "subject_token_type",
                        "urn:t3:params:oauth:token-type:environment-bootstrap",
                    ),
                    (
                        "requested_token_type",
                        "urn:ietf:params:oauth:token-type:access_token",
                    ),
                    ("client_label", "Orbis Desktop"),
                    ("client_device_type", "desktop"),
                ])
                .send()
                .await;

            match resp {
                Ok(r) if r.status().is_success() => {
                    let parsed = r
                        .json::<OAuthTokenResponse>()
                        .await
                        .map_err(|err| format!("Invalid /oauth/token response: {err}"))?;
                    *guard = Some(parsed.access_token.clone());
                    return Ok(parsed.access_token);
                }
                Ok(r) if matches!(r.status().as_u16(), 502 | 503 | 504) => {
                    if tokio::time::Instant::now() >= deadline {
                        return Err(format!(
                            "Timed out exchanging local bearer token (status {})",
                            r.status()
                        ));
                    }
                }
                Ok(r) => {
                    let status = r.status();
                    let body = r.text().await.unwrap_or_default();
                    return Err(format!(
                        "Local bearer token exchange failed with status {status}: {body}"
                    ));
                }
                Err(err) => {
                    if tokio::time::Instant::now() >= deadline {
                        return Err(format!(
                            "Timed out connecting for local bearer token: {err}"
                        ));
                    }
                }
            }

            tokio::time::sleep(BEARER_RETRY_INTERVAL).await;
        }
    }

    pub async fn shutdown(&self) {
        let current = self
            .inner
            .write()
            .ok()
            .and_then(|mut guard| guard.take());
        let Some(inner) = current else {
            return;
        };
        Self::shutdown_inner(&inner).await;
    }

    async fn shutdown_inner(inner: &BackendInner) {
        let pid = inner.child_pid.lock().await.take();
        let mut child_guard = inner.child.lock().await;
        let Some(mut child) = child_guard.take() else {
            return;
        };
        inner.exited.store(true, Ordering::Release);
        let _ = inner.ready_tx.send(false);

        #[cfg(unix)]
        if let Some(raw_pid) = pid {
            // Send SIGTERM only to the exact child PID we spawned.
            let _ = std::process::Command::new("/bin/kill")
                .args(["-TERM", &raw_pid.to_string()])
                .status();
        }
        #[cfg(target_os = "windows")]
        {
            if let Some(raw_pid) = pid {
                kill_windows_process_tree(raw_pid);
            }
            let _ = child.start_kill();
        }
        #[cfg(not(any(unix, target_os = "windows")))]
        {
            let _ = pid;
            let _ = child.start_kill();
        }

        match tokio::time::timeout(Duration::from_secs(3), child.wait()).await {
            Ok(_) => {}
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn kill_windows_process_tree(pid: u32) {
    use std::os::windows::process::CommandExt;

    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

impl Drop for BackendInner {
    fn drop(&mut self) {
        if let Ok(mut pid_guard) = self.child_pid.try_lock()
            && let Some(raw_pid) = pid_guard.take()
        {
            #[cfg(unix)]
            let _ = std::process::Command::new("/bin/kill")
                .args(["-TERM", &raw_pid.to_string()])
                .status();
            #[cfg(target_os = "windows")]
            kill_windows_process_tree(raw_pid);
            #[cfg(not(any(unix, target_os = "windows")))]
            let _ = raw_pid;
        }
    }
}

async fn poll_until_ready(inner: Arc<BackendInner>) {
    let deadline = tokio::time::Instant::now() + READINESS_TIMEOUT;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .unwrap_or_else(|_| inner.http.clone());

    loop {
        let early_exit_status = if let Ok(mut guard) = inner.child.try_lock()
            && let Some(child) = guard.as_mut()
            && let Ok(Some(status)) = child.try_wait()
        {
            Some(status)
        } else {
            None
        };
        if let Some(status) = early_exit_status {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let is_quarantined = detect_macos_quarantine(&inner.node_bin)
                || detect_macos_quarantine(&inner.server_entry);
            let msg = if is_quarantined {
                inner.quarantine_detected.store(true, Ordering::Release);
                format_quarantine_error(
                    &inner.node_bin,
                    &inner.server_entry,
                    &format!("Local backend exited early ({status})."),
                )
            } else {
                append_stderr_context(
                    &format!("Local backend exited before becoming ready ({status})."),
                    &inner.recent_stderr,
                )
            };
            record_startup_error(&inner.last_startup_error, &inner.log_file, &msg);
            inner.exited.store(true, Ordering::Release);
            let _ = inner.ready_tx.send(false);
            return;
        }

        let challenge = random_hex_32();
        let expected = derive_desktop_readiness_proof(&inner.readiness_secret, &challenge);
        let url = format!(
            "http://127.0.0.1:{}/.well-known/t3/desktop-readiness?challenge={challenge}",
            inner.port
        );

        if let Ok(resp) = client.get(&url).send().await
            && resp.status().is_success()
            && let Ok(body) = resp.text().await
            && constant_time_eq(body.trim(), &expected)
        {
            let _ = inner.ready_tx.send(true);
            return;
        }

        if tokio::time::Instant::now() >= deadline {
            let msg = append_stderr_context(
                "Timed out waiting for local T3 server readiness.",
                &inner.recent_stderr,
            );
            record_startup_error(&inner.last_startup_error, &inner.log_file, &msg);
            return;
        }

        tokio::time::sleep(READINESS_POLL_INTERVAL).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bootstrap_token_matches_typescript_implementation() {
        // Cross-checked against packages/shared/src/desktopBootstrapToken.ts
        let secret = "test-secret-0123456789abcdef";
        let now_ms = 1_796_300_000_123u64;
        assert_eq!(now_ms / DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS, 41_581);
        assert_eq!(
            derive_desktop_bootstrap_token(secret, now_ms),
            "129ebc82c97926ee78078de697a56afd6c623133ec26430e40d87726f683c53a"
        );
    }

    #[test]
    fn readiness_proof_matches_typescript_implementation() {
        // Cross-checked against packages/shared/src/desktopReadinessProof.ts
        let secret = "test-secret-0123456789abcdef";
        assert_eq!(
            derive_desktop_readiness_proof(secret, "abc123"),
            "27845de1ee2ff84c2ac56a83e57a2b7a2efd2ddb3473ebc456254d6e0e2fbbae"
        );
    }

    #[test]
    fn backend_exposure_config_selects_expected_bind_host() {
        let local = BackendExposureConfig {
            mode: "local-only".to_string(),
            tailscale_serve_enabled: false,
            tailscale_serve_port: 443,
        };
        assert_eq!(local.bind_host(), "127.0.0.1");

        let lan = BackendExposureConfig {
            mode: "network-accessible".to_string(),
            tailscale_serve_enabled: true,
            tailscale_serve_port: 8443,
        };
        assert_eq!(lan.bind_host(), "0.0.0.0");
    }

    #[test]
    fn failed_backend_exposes_diagnostics_and_startup_error() {
        let log_path = PathBuf::from("/tmp/orbis-test/logs/desktop-backend.log");
        let manager = BackendManager::failed(
            "[ORBIS_MACOS_QUARANTINE] test error".to_string(),
            Some(log_path.clone()),
            true,
        );
        assert_eq!(
            manager.last_startup_error().as_deref(),
            Some("[ORBIS_MACOS_QUARANTINE] test error")
        );
        assert_eq!(manager.port(), None);
        assert!(manager.bootstraps().is_empty());
        assert_eq!(
            manager.diagnostics(),
            serde_json::json!({
                "ready": false,
                "port": null,
                "lastError": "[ORBIS_MACOS_QUARANTINE] test error",
                "logPath": log_path.to_string_lossy(),
                "quarantineDetected": true,
            })
        );
    }

    #[tokio::test]
    async fn bootstraps_include_token_before_backend_is_ready() {
        let (ready_tx, ready_rx) = watch::channel(false);
        assert!(!*ready_rx.borrow());

        let inner = Arc::new(BackendInner {
            port: 3773,
            http_base_url: "http://127.0.0.1:3773/".to_string(),
            ws_base_url: "ws://127.0.0.1:3773/".to_string(),
            bootstrap_secret: "test-secret-0123456789abcdef".to_string(),
            readiness_secret: "readiness-secret".to_string(),
            node_bin: PathBuf::from("/usr/local/bin/node"),
            server_entry: PathBuf::from("/tmp/bin.mjs"),
            child: Mutex::new(None),
            child_pid: Mutex::new(None),
            bearer_token: Mutex::new(None),
            ready_tx,
            ready_rx,
            exited: AtomicBool::new(false),
            http: reqwest::Client::new(),
            recent_stderr: Arc::new(StdMutex::new(VecDeque::new())),
            last_startup_error: Arc::new(RwLock::new(None)),
            quarantine_detected: Arc::new(AtomicBool::new(false)),
            log_file: None,
        });

        let manager = BackendManager {
            inner: Arc::new(RwLock::new(Some(inner))),
            restart_lock: Arc::new(Mutex::new(())),
            os_control: None,
            recent_stderr: Arc::new(StdMutex::new(VecDeque::new())),
            last_startup_error: Arc::new(RwLock::new(None)),
            log_path: Arc::new(RwLock::new(None)),
            quarantine_detected: Arc::new(AtomicBool::new(false)),
        };

        let entries = manager.bootstraps();
        assert_eq!(entries.len(), 1);
        assert!(
            entries[0].bootstrap_token.as_ref().is_some_and(|t| !t.is_empty()),
            "bootstrapToken must be populated even while ready_rx is false"
        );
        assert_eq!(manager.diagnostics()["ready"], serde_json::json!(false));
        assert_eq!(manager.diagnostics()["port"], serde_json::json!(3773));
    }

    #[test]
    fn recent_stderr_caps_at_40_lines_and_formats_excerpt() {
        let buf = StdMutex::new(VecDeque::new());
        for i in 0..50 {
            push_recent_stderr(&buf, format!("err-{i}"));
        }
        let guard = buf.lock().expect("lock stderr buf");
        assert_eq!(guard.len(), MAX_RECENT_STDERR_LINES);
        assert_eq!(guard.front().map(String::as_str), Some("err-10"));
        assert_eq!(guard.back().map(String::as_str), Some("err-49"));
        drop(guard);

        let msg = append_stderr_context("Timed out.", &buf);
        assert!(msg.contains("Recent stderr:"));
        assert!(msg.contains("err-49"));
        assert!(!msg.contains("err-10"));
    }

    #[test]
    fn resolve_node_max_old_space_mb_defaults_clamps_and_handles_invalid() {
        assert_eq!(resolve_node_max_old_space_mb(None), 768);
        assert_eq!(resolve_node_max_old_space_mb(Some("1024")), 1024);
        assert_eq!(resolve_node_max_old_space_mb(Some("  1536  ")), 1536);
        assert_eq!(resolve_node_max_old_space_mb(Some("64")), 256);
        assert_eq!(resolve_node_max_old_space_mb(Some("16384")), 8192);
        assert_eq!(resolve_node_max_old_space_mb(Some("not-a-number")), 768);
        assert_eq!(resolve_node_max_old_space_mb(Some("")), 768);
    }

    #[test]
    fn resolve_compile_cache_dir_appends_cache_v8_compile_cache() {
        let base_dir = Path::new("/tmp/orbis-home");
        assert_eq!(
            resolve_compile_cache_dir(base_dir),
            PathBuf::from("/tmp/orbis-home")
                .join("cache")
                .join("v8-compile-cache")
        );
    }

    #[test]
    fn default_turbo_node_env_respects_existing_overrides() {
        let cache_dir = Path::new("/tmp/orbis-home/cache/v8-compile-cache");

        assert_eq!(
            default_turbo_node_env(cache_dir, |_| false),
            vec![
                ("NODE_COMPILE_CACHE", cache_dir.as_os_str().to_os_string()),
                ("ORBIS_SQLITE_READER_WORKER", OsString::from("0")),
            ]
        );

        assert_eq!(
            default_turbo_node_env(cache_dir, |name| name == "NODE_COMPILE_CACHE"),
            vec![("ORBIS_SQLITE_READER_WORKER", OsString::from("0"))]
        );

        assert_eq!(
            default_turbo_node_env(cache_dir, |name| name == "ORBIS_SQLITE_READER_WORKER"),
            vec![("NODE_COMPILE_CACHE", cache_dir.as_os_str().to_os_string())]
        );

        assert!(default_turbo_node_env(cache_dir, |_| true).is_empty());
    }

    #[test]
    fn should_capture_stdout_error_line_detects_effect_and_migration_errors() {
        assert!(should_capture_stdout_error_line(
            "timestamp=2026-12-25T00:00:00Z level=ERROR fiber=#0 cause=\"ERROR (#2): MigrationError: failed\""
        ));
        assert!(should_capture_stdout_error_line("ERROR (#2): MigrationError"));
        assert!(should_capture_stdout_error_line(
            "ServerAlreadyRunningError: another server owns the database"
        ));
        assert!(should_capture_stdout_error_line("FATAL: out of memory"));
        assert!(!should_capture_stdout_error_line(
            "timestamp=2026-12-25T00:00:00Z level=INFO message=\"Listening on 127.0.0.1:3773\""
        ));
        assert!(!should_capture_stdout_error_line(
            "Listening on http://127.0.0.1:3773"
        ));
    }
}
