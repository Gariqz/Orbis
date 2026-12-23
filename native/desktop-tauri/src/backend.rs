use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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

fn random_hex_32() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn constant_time_eq(a: &str, b: &str) -> bool {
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
    child: Mutex<Option<Child>>,
    child_pid: Mutex<Option<u32>>,
    bearer_token: Mutex<Option<String>>,
    ready_tx: watch::Sender<bool>,
    ready_rx: watch::Receiver<bool>,
    exited: AtomicBool,
    http: reqwest::Client,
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
}

impl BackendManager {
    pub fn disabled() -> Self {
        Self {
            inner: Arc::new(RwLock::new(None)),
            restart_lock: Arc::new(Mutex::new(())),
            os_control: None,
        }
    }

    fn current_inner(&self) -> Option<Arc<BackendInner>> {
        self.inner.read().ok().and_then(|guard| guard.clone())
    }

    pub fn port(&self) -> Option<u16> {
        self.current_inner().map(|inner| inner.port)
    }

    pub async fn spawn(
        paths: &T3Paths,
        resource_dir: Option<PathBuf>,
        exposure: &BackendExposureConfig,
        os_control: Option<OsControlEnvConfig>,
    ) -> Result<Self, String> {
        let inner = Self::spawn_inner(paths, resource_dir, exposure, os_control.as_ref()).await?;
        Ok(Self {
            inner: Arc::new(RwLock::new(Some(inner))),
            restart_lock: Arc::new(Mutex::new(())),
            os_control,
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
        let next =
            Self::spawn_inner(paths, resource_dir, exposure, self.os_control.as_ref()).await?;
        if let Ok(mut guard) = self.inner.write() {
            *guard = Some(next);
        }
        Ok(())
    }

    async fn spawn_inner(
        paths: &T3Paths,
        resource_dir: Option<PathBuf>,
        exposure: &BackendExposureConfig,
        os_control: Option<&OsControlEnvConfig>,
    ) -> Result<Arc<BackendInner>, String> {
        let node_bin = resolve_node_binary(resource_dir.as_deref())?;
        let (server_entry, server_cwd) = resolve_server_entry(resource_dir.as_deref())?;
        let resource_monitor = resolve_resource_monitor(resource_dir.as_deref());
        let port = pick_available_port()?;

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

        let envelope_line = serde_json::to_string(&envelope)
            .map_err(|err| format!("Failed to serialize bootstrap envelope: {err}"))?;

        let mut cmd = Command::new(&node_bin);
        cmd.arg(&server_entry)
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

        if let Some(cfg) = os_control.filter(|c| c.port > 0 && !c.secret.is_empty()) {
            cmd.env("ORBIS_OS_CONTROL_PORT", cfg.port.to_string())
                .env("ORBIS_OS_CONTROL_SECRET", &cfg.secret);
        }

        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x0800_0000);

        let mut child = cmd.spawn().map_err(|err| {
            format!(
                "Failed to spawn T3 server (`{}` `{}`): {err}",
                node_bin.display(),
                server_entry.display()
            )
        })?;

        let pid = child.id();
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(format!("{envelope_line}\n").as_bytes())
                .await
                .map_err(|err| format!("Failed to write server bootstrap envelope: {err}"))?;
            stdin
                .flush()
                .await
                .map_err(|err| format!("Failed to flush server bootstrap envelope: {err}"))?;
        }

        if let Some(stdout) = child.stdout.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if cfg!(debug_assertions) {
                        eprintln!("[t3-server] {line}");
                    }
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    eprintln!("[t3-server:err] {line}");
                }
            });
        }

        let (ready_tx, ready_rx) = watch::channel(false);
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .no_proxy()
            .build()
            .map_err(|err| format!("Failed to construct HTTP client: {err}"))?;

        let inner = Arc::new(BackendInner {
            port,
            http_base_url: format!("http://127.0.0.1:{port}/"),
            ws_base_url: format!("ws://127.0.0.1:{port}/"),
            bootstrap_secret,
            readiness_secret,
            child: Mutex::new(Some(child)),
            child_pid: Mutex::new(pid),
            bearer_token: Mutex::new(None),
            ready_tx,
            ready_rx,
            exited: AtomicBool::new(false),
            http,
        });

        let watcher = Arc::clone(&inner);
        tokio::spawn(async move {
            poll_until_ready(watcher).await;
        });

        Ok(inner)
    }

    pub async fn wait_until_ready(&self) -> Result<(), String> {
        let Some(inner) = self.current_inner() else {
            return Err("Local backend is disabled.".to_string());
        };
        if *inner.ready_rx.borrow() {
            return Ok(());
        }
        let mut rx = inner.ready_rx.clone();
        tokio::time::timeout(READINESS_TIMEOUT, async move {
            loop {
                if *rx.borrow() {
                    return Ok(());
                }
                if inner.exited.load(Ordering::Acquire) {
                    return Err("Local backend exited before becoming ready.".to_string());
                }
                if rx.changed().await.is_err() {
                    return Err("Backend readiness channel closed.".to_string());
                }
            }
        })
        .await
        .map_err(|_| "Timed out waiting for local T3 server readiness.".to_string())?
    }

    pub fn bootstraps(&self) -> Vec<LocalBootstrapEntry> {
        let Some(inner) = self.current_inner() else {
            return Vec::new();
        };
        let ready = *inner.ready_rx.borrow();
        let token = ready.then(|| {
            derive_desktop_bootstrap_token(&inner.bootstrap_secret, current_epoch_ms())
        });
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
        if let Ok(mut guard) = inner.child.try_lock()
            && let Some(child) = guard.as_mut()
            && let Ok(Some(_status)) = child.try_wait()
        {
            inner.exited.store(true, Ordering::Release);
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
}
