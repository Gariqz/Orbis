use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::Url;

type HmacSha256 = Hmac<Sha256>;

pub const MAX_REQUEST_HEAD_BYTES: usize = 16 * 1024;
pub const MAX_REQUEST_BODY_BYTES: usize = 256 * 1024;
pub const MAX_SCREENSHOT_BYTES: usize = 5 * 1024 * 1024;
pub const HMAC_REPLAY_WINDOW_SECS: u64 = 60;
pub const OS_CONTROL_KILL_SWITCH_SHORTCUT: &str = "CmdOrCtrl+Shift+Escape";
pub const OS_CONTROL_ABORTED_EVENT: &str = "orbis:os-control-aborted";
const HEADER_TIMESTAMP: &str = "x-orbis-timestamp";
const HEADER_SIGNATURE: &str = "x-orbis-signature";
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(5);
const OS_COMMAND_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OsControlStatus {
    pub available: bool,
    pub platform: String,
    pub aborted: bool,
    pub screen_locked: bool,
    pub accessibility_granted: bool,
    pub screen_recording_granted: bool,
    pub microphone_granted: bool,
    pub loopback_port: Option<u16>,
}

#[derive(Clone)]
pub struct OsControlState {
    pub aborted: Arc<AtomicBool>,
    pub loopback_port: u16,
    pub hmac_secret: String,
}

impl OsControlState {
    pub fn new(loopback_port: u16) -> Self {
        Self {
            aborted: Arc::new(AtomicBool::new(false)),
            loopback_port,
            hmac_secret: generate_hmac_secret(),
        }
    }

    pub fn abort(&self) {
        self.aborted.store(true, Ordering::Release);
    }

    pub fn reset_abort(&self) {
        self.aborted.store(false, Ordering::Release);
    }

    pub fn is_aborted(&self) -> bool {
        self.aborted.load(Ordering::Acquire)
    }

    pub fn status(&self) -> OsControlStatus {
        let probes = probe_platform_status();
        OsControlStatus {
            available: self.loopback_port > 0,
            platform: detect_platform().to_string(),
            aborted: self.is_aborted(),
            screen_locked: probes.screen_locked,
            accessibility_granted: probes.accessibility_granted,
            screen_recording_granted: probes.screen_recording_granted,
            microphone_granted: probes.microphone_granted,
            loopback_port: (self.loopback_port > 0).then_some(self.loopback_port),
        }
    }
}

pub fn detect_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

pub fn current_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn generate_hmac_secret() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn sign_request(secret: &str, timestamp_secs: u64, body: &[u8]) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(timestamp_secs.to_string().as_bytes());
    mac.update(b"\n");
    mac.update(body);
    hex::encode(mac.finalize().into_bytes())
}

pub fn constant_time_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_request_signature(
    secret: &str,
    timestamp_header: Option<&str>,
    signature_header: Option<&str>,
    body: &[u8],
    now_secs: u64,
) -> Result<(), &'static str> {
    if secret.is_empty() {
        return Err("Server HMAC secret is not configured");
    }

    let ts_raw = timestamp_header
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Missing timestamp header")?;
    let ts: u64 = ts_raw.parse().map_err(|_| "Invalid timestamp header")?;

    if now_secs.abs_diff(ts) > HMAC_REPLAY_WINDOW_SECS {
        return Err("Request timestamp outside replay window");
    }

    let sig_raw = signature_header
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Missing signature header")?;
    let sig_hex = sig_raw
        .strip_prefix("sha256=")
        .or_else(|| sig_raw.strip_prefix("SHA256="))
        .unwrap_or(sig_raw);
    let provided_bytes = hex::decode(sig_hex).map_err(|_| "Invalid signature encoding")?;
    if provided_bytes.len() != 32 {
        return Err("Invalid signature length");
    }

    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(ts.to_string().as_bytes());
    mac.update(b"\n");
    mac.update(body);
    let expected_bytes = mac.finalize().into_bytes();

    if !constant_time_eq_bytes(&provided_bytes, expected_bytes.as_slice()) {
        return Err("Invalid request signature");
    }

    Ok(())
}

const SENSITIVE_SUBSTRINGS: &[&str] = &[
    "1password",
    "onepassword",
    "bitwarden",
    "keepass",
    "lastpass",
    "dashlane",
    "keychain",
    "passwords",
    "password manager",
    "enpass",
    "nordpass",
    "roboform",
    "keepersecurity",
    "protonpass",
    "proton pass",
    "authenticator",
    "online banking",
    "internet banking",
    "mobile banking",
    "ibanking",
    "bank of america",
    "bankofamerica",
    "wells fargo",
    "wellsfargo",
    "chase bank",
    "citibank",
    "capital one",
    "capitalone",
    "charles schwab",
    "klikbca",
    "mybca",
    "livin",
    "brimo",
    "bni mobile",
    "paypal",
    "venmo",
    "revolut",
    "coinbase",
    "binance",
    "kraken",
    "metamask",
    "phantom wallet",
    "ledger live",
    "trezor",
    "exodus",
    "trust wallet",
    "seed phrase",
    "recovery phrase",
    "crypto wallet",
    "hardware wallet",
];

const SENSITIVE_HOST_DOMAINS: &[&str] = &[
    "1password.com",
    "bitwarden.com",
    "lastpass.com",
    "dashlane.com",
    "keepass.info",
    "passwords.google.com",
    "chase.com",
    "bankofamerica.com",
    "wellsfargo.com",
    "citibank.com",
    "citi.com",
    "capitalone.com",
    "hsbc.com",
    "barclays.co.uk",
    "paypal.com",
    "venmo.com",
    "wise.com",
    "revolut.com",
    "schwab.com",
    "fidelity.com",
    "vanguard.com",
    "robinhood.com",
    "coinbase.com",
    "binance.com",
    "kraken.com",
    "metamask.io",
    "phantom.app",
    "ledger.com",
    "trezor.io",
];

fn host_matches_domain(host: &str, domain: &str) -> bool {
    host == domain
        || host
            .strip_suffix(domain)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

pub fn is_sensitive_target(
    app_name: Option<&str>,
    window_title: Option<&str>,
    url: Option<&str>,
) -> bool {
    for raw in [app_name, window_title, url].into_iter().flatten() {
        let lower = raw.trim().to_ascii_lowercase();
        if lower.is_empty() {
            continue;
        }
        if SENSITIVE_SUBSTRINGS.iter().any(|cue| lower.contains(cue)) {
            return true;
        }
    }

    if let Some(raw_url) = url.map(str::trim).filter(|s| !s.is_empty())
        && let Ok(parsed) = Url::parse(raw_url)
        && let Some(host) = parsed.host_str()
    {
        let normalized_host = host.trim_end_matches('.').to_ascii_lowercase();
        if SENSITIVE_HOST_DOMAINS
            .iter()
            .any(|domain| host_matches_domain(&normalized_host, domain))
        {
            return true;
        }
    }

    false
}

pub fn validate_open_url(raw_url: &str) -> Result<Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("URL contains invalid control characters".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|err| format!("Invalid URL: {err}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!(
                "Unsupported URL scheme '{other}': only http and https are allowed"
            ));
        }
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err("URL must include a valid host".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials are not allowed".to_string());
    }
    Ok(parsed)
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum OsControlAction {
    #[serde(rename_all = "camelCase")]
    OpenApp {
        #[serde(alias = "app", alias = "name")]
        app_name: String,
    },
    #[serde(rename_all = "camelCase")]
    OpenUrl { url: String },
    #[serde(rename_all = "camelCase")]
    FocusWindow {
        #[serde(default, alias = "app")]
        app_name: Option<String>,
        #[serde(default)]
        window_title: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RunShortcut {
        #[serde(alias = "shortcutName")]
        name: String,
        #[serde(default)]
        input: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    GetFrontmostApp,
    #[serde(rename_all = "camelCase")]
    ListWindows,
    #[serde(rename_all = "camelCase")]
    InspectUiTree {
        #[serde(default, alias = "app")]
        app_name: Option<String>,
        #[serde(default)]
        max_depth: Option<u8>,
        #[serde(default)]
        max_nodes: Option<u16>,
    },
    #[serde(rename_all = "camelCase")]
    Click {
        x: f64,
        y: f64,
        #[serde(default)]
        button: Option<String>,
        #[serde(default)]
        click_count: Option<u8>,
    },
    #[serde(rename_all = "camelCase")]
    Scroll {
        #[serde(default)]
        delta_x: f64,
        #[serde(default)]
        delta_y: f64,
        #[serde(default)]
        x: Option<f64>,
        #[serde(default)]
        y: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    PressKey {
        key: String,
        #[serde(default)]
        modifiers: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    TypeText { text: String },
    #[serde(rename_all = "camelCase")]
    CaptureScreenshot,
    #[serde(rename_all = "camelCase")]
    OpenPermissionPane { pane: String },
}

#[derive(Debug, PartialEq, Eq)]
pub struct ParsedRequestHead {
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    pub content_length: usize,
    pub body_start: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub struct HttpParseError {
    pub status: u16,
    pub message: &'static str,
}

pub fn parse_http_request_head(raw: &[u8]) -> Result<ParsedRequestHead, HttpParseError> {
    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or(HttpParseError {
            status: 400,
            message: "Malformed HTTP headers",
        })?;
    let head_str = std::str::from_utf8(&raw[..header_end]).map_err(|_| HttpParseError {
        status: 400,
        message: "Non-UTF8 HTTP headers",
    })?;

    let mut lines = head_str.split("\r\n");
    let request_line = lines.next().ok_or(HttpParseError {
        status: 400,
        message: "Missing request line",
    })?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .filter(|s| !s.is_empty())
        .ok_or(HttpParseError {
            status: 400,
            message: "Missing HTTP method",
        })?
        .to_ascii_uppercase();
    let target = parts
        .next()
        .filter(|s| !s.is_empty())
        .ok_or(HttpParseError {
            status: 400,
            message: "Missing request target",
        })?;
    let version = parts.next().ok_or(HttpParseError {
        status: 400,
        message: "Missing HTTP version",
    })?;
    if !version.starts_with("HTTP/1.") {
        return Err(HttpParseError {
            status: 400,
            message: "Unsupported HTTP version",
        });
    }
    if parts.next().is_some() {
        return Err(HttpParseError {
            status: 400,
            message: "Malformed request line",
        });
    }

    let path = target.split('?').next().unwrap_or(target).to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (name, val) = line.split_once(':').ok_or(HttpParseError {
            status: 400,
            message: "Malformed HTTP header",
        })?;
        let key = name.trim().to_ascii_lowercase();
        if key.is_empty() {
            return Err(HttpParseError {
                status: 400,
                message: "Empty HTTP header name",
            });
        }
        headers.insert(key, val.trim().to_string());
    }

    if let Some(te) = headers.get("transfer-encoding")
        && !te.is_empty()
    {
        return Err(HttpParseError {
            status: 501,
            message: "Transfer-Encoding is not supported",
        });
    }

    let content_length = match headers.get("content-length") {
        Some(raw_len) => {
            let parsed = raw_len.parse::<usize>().map_err(|_| HttpParseError {
                status: 400,
                message: "Invalid Content-Length header",
            })?;
            if parsed > MAX_REQUEST_BODY_BYTES {
                return Err(HttpParseError {
                    status: 413,
                    message: "Request body exceeds 256 KiB limit",
                });
            }
            parsed
        }
        None => 0,
    };

    Ok(ParsedRequestHead {
        method,
        path,
        headers,
        content_length,
        body_start: header_end + 4,
    })
}

pub fn start_os_control_server() -> Result<OsControlState, String> {
    let std_listener = std::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .map_err(|err| format!("Failed to bind OS control loopback listener: {err}"))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|err| format!("Failed to configure OS control listener nonblocking: {err}"))?;
    let port = std_listener
        .local_addr()
        .map_err(|err| format!("Failed to read OS control listener address: {err}"))?
        .port();

    let state = OsControlState::new(port);
    let server_state = state.clone();

    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(std_listener) else {
            return;
        };
        serve_loop(listener, server_state).await;
    });

    Ok(state)
}

async fn serve_loop(listener: TcpListener, state: OsControlState) {
    loop {
        let Ok((stream, _peer)) = listener.accept().await else {
            continue;
        };
        let conn_state = state.clone();
        tauri::async_runtime::spawn(async move {
            handle_connection(stream, conn_state).await;
        });
    }
}

async fn handle_connection(mut stream: TcpStream, state: OsControlState) {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];

    let head = loop {
        match tokio::time::timeout(HTTP_READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) => {
                let _ = write_json_response(&mut stream, 400, &json!({ "error": "Unexpected EOF" }))
                    .await;
                return;
            }
            Ok(Ok(n)) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match parse_http_request_head(&buf) {
                        Ok(parsed) => break parsed,
                        Err(err) => {
                            let _ = write_json_response(
                                &mut stream,
                                err.status,
                                &json!({ "error": err.message }),
                            )
                            .await;
                            return;
                        }
                    }
                }
                if buf.len() > MAX_REQUEST_HEAD_BYTES {
                    let _ = write_json_response(
                        &mut stream,
                        431,
                        &json!({ "error": "Request headers too large" }),
                    )
                    .await;
                    return;
                }
            }
            Ok(Err(_)) | Err(_) => return,
        }
    };

    let mut body = Vec::with_capacity(head.content_length);
    let buffered_body = &buf[head.body_start..];
    if buffered_body.len() >= head.content_length {
        body.extend_from_slice(&buffered_body[..head.content_length]);
    } else {
        body.extend_from_slice(buffered_body);
        while body.len() < head.content_length {
            let remaining = head.content_length - body.len();
            let to_read = remaining.min(chunk.len());
            match tokio::time::timeout(HTTP_READ_TIMEOUT, stream.read(&mut chunk[..to_read])).await
            {
                Ok(Ok(0)) | Ok(Err(_)) | Err(_) => {
                    let _ = write_json_response(
                        &mut stream,
                        400,
                        &json!({ "error": "Incomplete request body" }),
                    )
                    .await;
                    return;
                }
                Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
            }
        }
    }

    let (status, payload) = dispatch_request(&state, &head, &body, current_epoch_secs()).await;
    let _ = write_json_response(&mut stream, status, &payload).await;
}

pub async fn dispatch_request(
    state: &OsControlState,
    head: &ParsedRequestHead,
    body: &[u8],
    now_secs: u64,
) -> (u16, Value) {
    let ts_header = head.headers.get(HEADER_TIMESTAMP).map(String::as_str);
    let sig_header = head.headers.get(HEADER_SIGNATURE).map(String::as_str);

    if let Err(reason) =
        verify_request_signature(&state.hmac_secret, ts_header, sig_header, body, now_secs)
    {
        return (401, json!({ "ok": false, "code": "UNAUTHORIZED", "error": reason }));
    }

    match (head.method.as_str(), head.path.as_str()) {
        ("GET", "/status") => {
            let state_clone = state.clone();
            let status = tokio::task::spawn_blocking(move || state_clone.status())
                .await
                .unwrap_or_else(|_| OsControlStatus {
                    available: state.loopback_port > 0,
                    platform: detect_platform().to_string(),
                    aborted: state.is_aborted(),
                    screen_locked: false,
                    accessibility_granted: false,
                    screen_recording_granted: false,
                    microphone_granted: false,
                    loopback_port: (state.loopback_port > 0).then_some(state.loopback_port),
                });
            (200, serde_json::to_value(status).unwrap_or_else(|_| json!({})))
        }
        ("POST", "/abort") => {
            state.abort();
            (200, json!({ "aborted": true }))
        }
        ("POST", "/reset-abort") => {
            state.reset_abort();
            (200, json!({ "aborted": false }))
        }
        ("POST", "/execute") => {
            if state.is_aborted() {
                return (
                    423,
                    json!({
                        "ok": false,
                        "code": "ABORTED",
                        "error": "OS control is aborted via emergency kill-switch."
                    }),
                );
            }

            let action: OsControlAction = match serde_json::from_slice(body) {
                Ok(parsed) => parsed,
                Err(err) => {
                    return (
                        400,
                        json!({
                            "ok": false,
                            "code": "INVALID_REQUEST",
                            "error": format!("Invalid execute payload: {err}")
                        }),
                    );
                }
            };

            let state_clone = state.clone();
            match tokio::task::spawn_blocking(move || execute_action(&state_clone, action)).await {
                Ok(res) => res,
                Err(err) => (
                    500,
                    json!({
                        "ok": false,
                        "code": "EXECUTION_PANIC",
                        "error": format!("OS executor task failed: {err}")
                    }),
                ),
            }
        }
        _ => (404, json!({ "ok": false, "code": "NOT_FOUND", "error": "Not found" })),
    }
}

fn status_phrase(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        423 => "Locked",
        431 => "Request Header Fields Too Large",
        501 => "Not Implemented",
        _ => "Internal Server Error",
    }
}

async fn write_json_response(
    stream: &mut TcpStream,
    status: u16,
    payload: &Value,
) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        status,
        status_phrase(status),
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(&body).await?;
    stream.flush().await
}

pub fn register_kill_switch(app: &AppHandle) {
    let Some(gs) = app.try_state::<GlobalShortcut<Wry>>() else {
        return;
    };
    if gs.is_registered(OS_CONTROL_KILL_SWITCH_SHORTCUT) {
        return;
    }
    let app_handle = app.clone();
    let _ = gs.on_shortcut(OS_CONTROL_KILL_SWITCH_SHORTCUT, move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            if let Some(state) = app_handle.try_state::<OsControlState>() {
                state.abort();
            }
            let _ = app_handle.emit(OS_CONTROL_ABORTED_EVENT, json!({ "aborted": true }));
        }
    });
}

pub fn resolve_permission_pane_url(pane: &str) -> Option<&'static str> {
    let normalized = pane.trim().to_ascii_lowercase();
    #[cfg(target_os = "macos")]
    {
        match normalized.as_str() {
            "accessibility" => {
                Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            }
            "screen-recording" | "screen_recording" | "screenrecording" => {
                Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            }
            "microphone" => {
                Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
            }
            "automation" => {
                Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
            }
            "full-disk-access" | "full_disk_access" => {
                Some("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
            }
            _ => None,
        }
    }
    #[cfg(target_os = "windows")]
    {
        match normalized.as_str() {
            "microphone" => Some("ms-settings:privacy-microphone"),
            "accessibility" => Some("ms-settings:easeofaccess"),
            "screen-recording" | "screen_recording" | "screenrecording" => {
                Some("ms-settings:privacy-graphicscaptureprogrammatic")
            }
            "automation" => Some("ms-settings:privacy"),
            _ => None,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = normalized;
        None
    }
}

pub fn open_permission_pane(pane: &str) -> Result<bool, String> {
    let url = resolve_permission_pane_url(pane).ok_or_else(|| {
        format!(
            "Unsupported permission pane '{pane}' on platform {}",
            detect_platform()
        )
    })?;

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|err| format!("Failed to open macOS System Settings pane: {err}"))?;
        if status.success() {
            Ok(true)
        } else {
            Err(format!("Failed to open System Settings pane '{pane}'"))
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        std::process::Command::new("explorer.exe")
            .arg(url)
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to open Windows Settings pane: {err}"))?;
        Ok(true)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = url;
        Err("Permission pane links are unsupported on this platform".to_string())
    }
}

struct PlatformStatusProbes {
    screen_locked: bool,
    accessibility_granted: bool,
    screen_recording_granted: bool,
    microphone_granted: bool,
}

fn probe_platform_status() -> PlatformStatusProbes {
    #[cfg(target_os = "macos")]
    {
        PlatformStatusProbes {
            screen_locked: macos_is_screen_locked(),
            accessibility_granted: macos_accessibility_granted(),
            screen_recording_granted: macos_screen_recording_granted(),
            microphone_granted: macos_microphone_granted(),
        }
    }
    #[cfg(target_os = "windows")]
    {
        PlatformStatusProbes {
            screen_locked: windows_is_screen_locked(),
            accessibility_granted: true,
            screen_recording_granted: true,
            microphone_granted: true,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        PlatformStatusProbes {
            screen_locked: false,
            accessibility_granted: false,
            screen_recording_granted: false,
            microphone_granted: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrontmostAppInfo {
    app_name: String,
    #[serde(default)]
    bundle_id: String,
    #[serde(default)]
    window_title: String,
}

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn run_command_with_timeout(
    mut cmd: std::process::Command,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd.spawn().map_err(|err| format!("Failed to spawn process: {err}"))?;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                return child
                    .wait_with_output()
                    .map_err(|err| format!("Failed to collect process output: {err}"));
            }
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("OS command timed out".to_string());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Process wait error: {err}"));
            }
        }
    }
}

fn execute_action(state: &OsControlState, action: OsControlAction) -> (u16, Value) {
    if state.is_aborted() {
        return (
            423,
            json!({
                "ok": false,
                "code": "ABORTED",
                "error": "OS control is aborted via emergency kill-switch."
            }),
        );
    }

    if is_screen_locked() {
        return (
            423,
            json!({
                "ok": false,
                "code": "SCREEN_LOCKED",
                "error": "Cannot execute OS actions while screen is locked."
            }),
        );
    }

    match action {
        OsControlAction::OpenPermissionPane { pane } => match open_permission_pane(&pane) {
            Ok(opened) => (200, json!({ "ok": true, "opened": opened, "pane": pane })),
            Err(err) => (
                400,
                json!({ "ok": false, "code": "UNSUPPORTED_OR_FAILED", "error": err }),
            ),
        },
        OsControlAction::OpenUrl { url } => {
            let parsed = match validate_open_url(&url) {
                Ok(u) => u,
                Err(err) => {
                    return (
                        400,
                        json!({ "ok": false, "code": "INVALID_URL", "error": err }),
                    );
                }
            };
            if is_sensitive_target(None, None, Some(parsed.as_str())) {
                return sensitive_target_error();
            }
            match platform_open_url(parsed.as_str()) {
                Ok(()) => (200, json!({ "ok": true, "url": parsed.as_str() })),
                Err(err) => action_failed_error(err),
            }
        }
        OsControlAction::OpenApp { app_name } => {
            let trimmed = app_name.trim();
            if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
                return (
                    400,
                    json!({ "ok": false, "code": "INVALID_ARGUMENT", "error": "Invalid appName" }),
                );
            }
            if is_sensitive_target(Some(trimmed), None, None) {
                return sensitive_target_error();
            }
            match platform_open_app(trimmed) {
                Ok(()) => (200, json!({ "ok": true, "appName": trimmed })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::FocusWindow {
            app_name,
            window_title,
        } => {
            let app_trimmed = app_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let title_trimmed = window_title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if app_trimmed.is_none() && title_trimmed.is_none() {
                return (
                    400,
                    json!({
                        "ok": false,
                        "code": "INVALID_ARGUMENT",
                        "error": "focus_window requires appName or windowTitle"
                    }),
                );
            }
            if is_sensitive_target(app_trimmed, title_trimmed, None) {
                return sensitive_target_error();
            }
            match platform_focus_window(app_trimmed, title_trimmed) {
                Ok(()) => (
                    200,
                    json!({ "ok": true, "appName": app_trimmed, "windowTitle": title_trimmed }),
                ),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::RunShortcut { name, input } => {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
                return (
                    400,
                    json!({ "ok": false, "code": "INVALID_ARGUMENT", "error": "Invalid shortcut name" }),
                );
            }
            if is_sensitive_target(Some(trimmed), None, None) {
                return sensitive_target_error();
            }
            match platform_run_shortcut(trimmed, input.as_deref()) {
                Ok(output) => (200, json!({ "ok": true, "name": trimmed, "output": output })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::GetFrontmostApp => {
            let info = match platform_get_frontmost_app() {
                Ok(info) => info,
                Err(err) => return err.into_response(),
            };
            if is_sensitive_target(
                Some(&info.app_name),
                Some(&info.window_title),
                None,
            ) {
                return sensitive_target_error();
            }
            (200, json!({ "ok": true, "frontmost": info }))
        }
        OsControlAction::ListWindows => {
            if let Ok(front) = platform_get_frontmost_app()
                && is_sensitive_target(Some(&front.app_name), Some(&front.window_title), None)
            {
                return sensitive_target_error();
            }
            match platform_list_windows() {
                Ok(windows) => (200, json!({ "ok": true, "windows": windows })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::InspectUiTree {
            app_name,
            max_depth,
            max_nodes,
        } => {
            if let Some(target) = app_name.as_deref()
                && is_sensitive_target(Some(target), None, None)
            {
                return sensitive_target_error();
            }
            if let Ok(front) = platform_get_frontmost_app()
                && is_sensitive_target(Some(&front.app_name), Some(&front.window_title), None)
            {
                return sensitive_target_error();
            }
            let depth = max_depth.unwrap_or(4).clamp(1, 6);
            let nodes = max_nodes.unwrap_or(120).clamp(1, 300);
            match platform_inspect_ui_tree(app_name.as_deref(), depth, nodes) {
                Ok(tree) => (200, json!({ "ok": true, "tree": tree })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::Click {
            x,
            y,
            button,
            click_count,
        } => {
            if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 {
                return (
                    400,
                    json!({ "ok": false, "code": "INVALID_ARGUMENT", "error": "Coordinates must be finite non-negative numbers" }),
                );
            }
            if let Err(resp) = check_frontmost_not_sensitive() {
                return resp;
            }
            let btn = button.as_deref().unwrap_or("left").trim().to_ascii_lowercase();
            let count = click_count.unwrap_or(if btn == "double" { 2 } else { 1 }).clamp(1, 2);
            match platform_click(x, y, &btn, count) {
                Ok(()) => (200, json!({ "ok": true, "x": x, "y": y, "button": btn, "clickCount": count })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::Scroll {
            delta_x,
            delta_y,
            x,
            y,
        } => {
            if !delta_x.is_finite() || !delta_y.is_finite() {
                return (
                    400,
                    json!({ "ok": false, "code": "INVALID_ARGUMENT", "error": "Scroll deltas must be finite numbers" }),
                );
            }
            if let (Some(px), Some(py)) = (x, y)
                && (!px.is_finite() || !py.is_finite() || px < 0.0 || py < 0.0)
            {
                return (
                    400,
                    json!({ "ok": false, "code": "INVALID_ARGUMENT", "error": "Coordinates must be finite non-negative numbers" }),
                );
            }
            if let Err(resp) = check_frontmost_not_sensitive() {
                return resp;
            }
            match platform_scroll(delta_x, delta_y, x, y) {
                Ok(()) => (200, json!({ "ok": true, "deltaX": delta_x, "deltaY": delta_y })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::PressKey { key, modifiers } => {
            if let Err(resp) = check_frontmost_not_sensitive() {
                return resp;
            }
            match platform_press_key(&key, &modifiers) {
                Ok(()) => (200, json!({ "ok": true, "key": key, "modifiers": modifiers })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::TypeText { text } => {
            if text.is_empty() {
                return (200, json!({ "ok": true, "typed": 0 }));
            }
            if let Err(resp) = check_frontmost_not_sensitive() {
                return resp;
            }
            if platform_is_focused_element_password() {
                return (
                    403,
                    json!({
                        "ok": false,
                        "code": "SENSITIVE_TARGET",
                        "error": "Blocked typing into a secure password field."
                    }),
                );
            }
            let len = text.chars().count();
            match platform_type_text(&text) {
                Ok(()) => (200, json!({ "ok": true, "typed": len })),
                Err(err) => err.into_response(),
            }
        }
        OsControlAction::CaptureScreenshot => {
            if let Err(resp) = check_frontmost_not_sensitive() {
                return resp;
            }
            match platform_capture_screenshot() {
                Ok(shot) => (200, json!({ "ok": true, "screenshot": shot })),
                Err(err) => err.into_response(),
            }
        }
    }
}

#[allow(dead_code)]
enum PlatformActionError {
    InvalidArgument(String),
    Unsupported(String),
    Failed(String),
}

impl PlatformActionError {
    fn into_response(self) -> (u16, Value) {
        match self {
            Self::InvalidArgument(msg) => (
                400,
                json!({ "ok": false, "code": "INVALID_ARGUMENT", "error": msg }),
            ),
            Self::Unsupported(msg) => (
                501,
                json!({ "ok": false, "code": "UNSUPPORTED_PLATFORM", "error": msg }),
            ),
            Self::Failed(msg) => action_failed_error(msg),
        }
    }
}

fn sensitive_target_error() -> (u16, Value) {
    (
        403,
        json!({
            "ok": false,
            "code": "SENSITIVE_TARGET",
            "error": "Blocked by sensitive target policy."
        }),
    )
}

fn action_failed_error(msg: String) -> (u16, Value) {
    (
        500,
        json!({ "ok": false, "code": "ACTION_FAILED", "error": msg }),
    )
}

fn check_frontmost_not_sensitive() -> Result<(), (u16, Value)> {
    if let Ok(front) = platform_get_frontmost_app()
        && is_sensitive_target(Some(&front.app_name), Some(&front.window_title), None)
    {
        return Err(sensitive_target_error());
    }
    Ok(())
}

fn is_screen_locked() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos_is_screen_locked()
    }
    #[cfg(target_os = "windows")]
    {
        windows_is_screen_locked()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

fn platform_open_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let output = run_command_with_timeout(
            {
                let mut c = std::process::Command::new("powershell.exe");
                c.args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Process -FilePath $env:ORBIS_TARGET_URL",
                ])
                .env("ORBIS_TARGET_URL", url)
                .creation_flags(0x0800_0000);
                c
            },
            OS_COMMAND_TIMEOUT,
        )?;
        return if output.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
        };
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = std::process::Command::new(program);
        cmd.arg(url);
        let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)?;
        if output.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(if stderr.is_empty() {
                format!("{program} exited with status {}", output.status)
            } else {
                stderr
            })
        }
    }
}

fn platform_open_app(app_name: &str) -> Result<(), PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        cmd.arg("-a").arg(app_name);
        let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)
            .map_err(PlatformActionError::Failed)?;
        if output.status.success() {
            Ok(())
        } else {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(PlatformActionError::Failed(if err.is_empty() {
                format!("Failed to open app '{app_name}'")
            } else {
                err
            }))
        }
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Process -FilePath $env:ORBIS_TARGET_APP",
        ])
        .env("ORBIS_TARGET_APP", app_name);
        let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)
            .map_err(PlatformActionError::Failed)?;
        if output.status.success() {
            Ok(())
        } else {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(PlatformActionError::Failed(if err.is_empty() {
                format!("Failed to start app '{app_name}'")
            } else {
                err
            }))
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app_name;
        Err(PlatformActionError::Unsupported(
            "open_app is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_focus_window(
    app_name: Option<&str>,
    window_title: Option<&str>,
) -> Result<(), PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"
function run(argv) {
  const targetApp = (argv[0] || "").trim().toLowerCase();
  const targetTitle = (argv[1] || "").trim().toLowerCase();
  const se = Application("System Events");
  const procs = se.processes.whose({ backgroundOnly: false })();
  for (let i = 0; i < procs.length; i += 1) {
    const p = procs[i];
    let name = "";
    try { name = String(p.name() || ""); } catch (e) {}
    if (targetApp && name.toLowerCase() !== targetApp && !name.toLowerCase().includes(targetApp)) {
      continue;
    }
    if (targetTitle) {
      let wins = [];
      try { wins = p.windows(); } catch (e) { wins = []; }
      for (let j = 0; j < wins.length; j += 1) {
        let title = "";
        try { title = String(wins[j].name() || ""); } catch (e) {}
        if (title.toLowerCase().includes(targetTitle)) {
          p.frontmost = true;
          try { wins[j].actions["AXRaise"].perform(); } catch (e) {}
          return "ok";
        }
      }
    } else if (targetApp) {
      p.frontmost = true;
      return "ok";
    }
  }
  throw new Error("Matching window or application not found");
}
"#;
        macos_run_jxa(
            script,
            &[app_name.unwrap_or(""), window_title.unwrap_or("")],
        )
        .map(|_| ())
        .map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$targetApp = ($env:ORBIS_FOCUS_APP).Trim().ToLowerInvariant()
$targetTitle = ($env:ORBIS_FOCUS_TITLE).Trim().ToLowerInvariant()
$match = Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and
  (-not $targetApp -or $_.ProcessName.ToLowerInvariant().Contains($targetApp)) -and
  (-not $targetTitle -or $_.MainWindowTitle.ToLowerInvariant().Contains($targetTitle))
} | Select-Object -First 1
if (-not $match) { throw "Matching window or application not found" }
[void][WinFocus]::ShowWindow($match.MainWindowHandle, 9)
[void][WinFocus]::SetForegroundWindow($match.MainWindowHandle)
"#;
        run_windows_powershell(
            script,
            &[
                ("ORBIS_FOCUS_APP", app_name.unwrap_or("")),
                ("ORBIS_FOCUS_TITLE", window_title.unwrap_or("")),
            ],
        )
        .map(|_| ())
        .map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app_name, window_title);
        Err(PlatformActionError::Unsupported(
            "focus_window is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_run_shortcut(name: &str, input: Option<&str>) -> Result<String, PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        let mut _temp_input_guard: Option<TempFileGuard> = None;
        let mut cmd = std::process::Command::new("shortcuts");
        cmd.arg("run").arg(name);
        if let Some(text) = input {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let input_path = std::env::temp_dir()
                .join(format!("orbis-shortcut-in-{}-{nanos}.txt", std::process::id()));
            std::fs::write(&input_path, text.as_bytes())
                .map_err(|err| PlatformActionError::Failed(format!("Failed to stage shortcut input: {err}")))?;
            cmd.arg("-i").arg(&input_path);
            _temp_input_guard = Some(TempFileGuard(input_path));
        }
        let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)
            .map_err(PlatformActionError::Failed)?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        } else {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(PlatformActionError::Failed(if err.is_empty() {
                format!("Shortcut '{name}' failed")
            } else {
                err
            }))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (name, input);
        Err(PlatformActionError::Unsupported(
            "Apple Shortcuts are only supported on macOS".to_string(),
        ))
    }
}

fn platform_get_frontmost_app() -> Result<FrontmostAppInfo, PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_get_frontmost_app().map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        windows_get_frontmost_app().map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err(PlatformActionError::Unsupported(
            "get_frontmost_app is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_list_windows() -> Result<Vec<Value>, PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_list_windows().map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        windows_list_windows().map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err(PlatformActionError::Unsupported(
            "list_windows is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_inspect_ui_tree(
    app_name: Option<&str>,
    max_depth: u8,
    max_nodes: u16,
) -> Result<Value, PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_inspect_ui_tree(app_name, max_depth, max_nodes).map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        windows_inspect_ui_tree(app_name, max_depth, max_nodes).map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app_name, max_depth, max_nodes);
        Err(PlatformActionError::Unsupported(
            "inspect_ui_tree is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_click(x: f64, y: f64, button: &str, click_count: u8) -> Result<(), PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_click(x, y, button, click_count)
    }
    #[cfg(target_os = "windows")]
    {
        windows_click(x, y, button, click_count)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (x, y, button, click_count);
        Err(PlatformActionError::Unsupported(
            "click is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_scroll(
    delta_x: f64,
    delta_y: f64,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_scroll(delta_x, delta_y, x, y).map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        windows_scroll(delta_x, delta_y, x, y).map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (delta_x, delta_y, x, y);
        Err(PlatformActionError::Unsupported(
            "scroll is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_press_key(key: &str, modifiers: &[String]) -> Result<(), PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_press_key(key, modifiers)
    }
    #[cfg(target_os = "windows")]
    {
        windows_press_key(key, modifiers)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (key, modifiers);
        Err(PlatformActionError::Unsupported(
            "press_key is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_is_focused_element_password() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos_is_focused_element_password()
    }
    #[cfg(target_os = "windows")]
    {
        windows_is_focused_element_password()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

fn platform_type_text(text: &str) -> Result<(), PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_type_text(text).map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        windows_type_text(text).map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = text;
        Err(PlatformActionError::Unsupported(
            "type_text is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn platform_capture_screenshot() -> Result<Value, PlatformActionError> {
    #[cfg(target_os = "macos")]
    {
        macos_capture_screenshot().map_err(PlatformActionError::Failed)
    }
    #[cfg(target_os = "windows")]
    {
        windows_capture_screenshot().map_err(PlatformActionError::Failed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err(PlatformActionError::Unsupported(
            "capture_screenshot is unsupported on Linux desktop runtime".to_string(),
        ))
    }
}

fn read_screenshot_file_base64(path: &std::path::Path) -> Result<Value, String> {
    let meta = std::fs::metadata(path)
        .map_err(|err| format!("Failed to stat screenshot file: {err}"))?;
    if meta.len() as usize > MAX_SCREENSHOT_BYTES {
        return Err(format!(
            "Screenshot exceeds maximum {} byte cap",
            MAX_SCREENSHOT_BYTES
        ));
    }
    let bytes = std::fs::read(path)
        .map_err(|err| format!("Failed to read screenshot file: {err}"))?;
    if bytes.len() > MAX_SCREENSHOT_BYTES {
        return Err(format!(
            "Screenshot exceeds maximum {} byte cap",
            MAX_SCREENSHOT_BYTES
        ));
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(json!({
        "mimeType": "image/png",
        "sizeBytes": bytes.len(),
        "dataBase64": encoded,
    }))
}

#[cfg(target_os = "macos")]
fn macos_accessibility_granted() -> bool {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    unsafe { AXIsProcessTrusted() }
}

#[cfg(target_os = "macos")]
fn macos_screen_recording_granted() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }
    unsafe { CGPreflightScreenCaptureAccess() }
}

#[cfg(target_os = "macos")]
fn macos_microphone_granted() -> bool {
    let mut cmd = std::process::Command::new("osascript");
    cmd.args([
        "-l",
        "JavaScript",
        "-e",
        r#"ObjC.import("Foundation"); ObjC.import("AVFoundation"); var c = $.NSClassFromString("AVCaptureDevice"); c ? String(c.authorizationStatusForMediaType("soun")) : "0""#,
    ]);
    let Ok(output) = run_command_with_timeout(cmd, Duration::from_secs(3)) else {
        return false;
    };
    output.status.success() && String::from_utf8_lossy(&output.stdout).trim() == "3"
}

#[cfg(target_os = "macos")]
fn macos_is_screen_locked() -> bool {
    let mut cmd = std::process::Command::new("ioreg");
    cmd.args(["-n", "Root", "-d1"]);
    let Ok(output) = run_command_with_timeout(cmd, Duration::from_secs(3)) else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let normalized: String = stdout
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '"')
        .collect();
    normalized.contains("CGSSessionScreenIsLocked=Yes")
        || normalized.contains("CGSSessionScreenIsLocked=true")
}

#[cfg(target_os = "macos")]
fn macos_run_jxa(script: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("osascript");
    cmd.args(["-l", "JavaScript", "-e", script, "--"]);
    for arg in args {
        cmd.arg(arg);
    }
    let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            "osascript JXA execution failed".to_string()
        } else {
            stderr
        })
    }
}

#[cfg(target_os = "macos")]
fn macos_get_frontmost_app() -> Result<FrontmostAppInfo, String> {
    let script = r#"
function run() {
  const se = Application("System Events");
  const procs = se.processes.whose({ frontmost: true })();
  if (!procs || procs.length === 0) {
    return JSON.stringify({ appName: "", bundleId: "", windowTitle: "" });
  }
  const p = procs[0];
  let appName = "";
  let bundleId = "";
  let windowTitle = "";
  try { appName = String(p.name() || ""); } catch (e) {}
  try { bundleId = String(p.bundleIdentifier() || ""); } catch (e) {}
  try {
    const wins = p.windows();
    if (wins && wins.length > 0) windowTitle = String(wins[0].name() || "");
  } catch (e) {}
  return JSON.stringify({ appName, bundleId, windowTitle });
}
"#;
    let raw = macos_run_jxa(script, &[])?;
    serde_json::from_str(&raw).map_err(|err| format!("Failed to parse frontmost app JSON: {err}"))
}

#[cfg(target_os = "macos")]
fn macos_list_windows() -> Result<Vec<Value>, String> {
    let script = r#"
function run() {
  const se = Application("System Events");
  const procs = se.processes.whose({ backgroundOnly: false })();
  const out = [];
  for (let i = 0; i < procs.length; i += 1) {
    const p = procs[i];
    let appName = "";
    let bundleId = "";
    let frontmost = false;
    try { appName = String(p.name() || ""); } catch (e) {}
    try { bundleId = String(p.bundleIdentifier() || ""); } catch (e) {}
    try { frontmost = Boolean(p.frontmost()); } catch (e) {}
    let wins = [];
    try { wins = p.windows(); } catch (e) { wins = []; }
    for (let j = 0; j < wins.length; j += 1) {
      const w = wins[j];
      let title = "";
      let position = null;
      let size = null;
      try { title = String(w.name() || ""); } catch (e) {}
      try { position = w.position(); } catch (e) {}
      try { size = w.size(); } catch (e) {}
      out.push({ appName, bundleId, title, frontmost, position, size });
    }
  }
  return JSON.stringify(out);
}
"#;
    let raw = macos_run_jxa(script, &[])?;
    let items: Vec<Value> =
        serde_json::from_str(&raw).map_err(|err| format!("Failed to parse windows JSON: {err}"))?;
    Ok(items
        .into_iter()
        .filter(|item| {
            let app_name = item.get("appName").and_then(Value::as_str);
            let title = item.get("title").and_then(Value::as_str);
            !is_sensitive_target(app_name, title, None)
        })
        .collect())
}

#[cfg(target_os = "macos")]
fn macos_inspect_ui_tree(
    app_name: Option<&str>,
    max_depth: u8,
    max_nodes: u16,
) -> Result<Value, String> {
    let script = r#"
function run(argv) {
  const targetApp = (argv[0] || "").trim();
  const maxDepth = Math.max(1, Math.min(6, Number(argv[1] || 4)));
  const maxNodes = Math.max(1, Math.min(300, Number(argv[2] || 120)));
  const se = Application("System Events");
  let proc = null;
  if (targetApp) {
    const matched = se.processes.whose({ name: targetApp })();
    if (matched && matched.length > 0) proc = matched[0];
  } else {
    const front = se.processes.whose({ frontmost: true })();
    if (front && front.length > 0) proc = front[0];
  }
  if (!proc) {
    return JSON.stringify({ appName: targetApp || "", windowTitle: "", hasSecureField: false, nodes: [] });
  }
  let resolvedApp = "";
  let windowTitle = "";
  try { resolvedApp = String(proc.name() || ""); } catch (e) {}
  let roots = [];
  try {
    const wins = proc.windows();
    if (wins && wins.length > 0) {
      try { windowTitle = String(wins[0].name() || ""); } catch (e) {}
      roots = [wins[0]];
    } else {
      roots = proc.uiElements();
    }
  } catch (e) {
    roots = [];
  }

  let count = 0;
  let hasSecureField = false;
  function walk(el, depth) {
    if (!el || depth > maxDepth || count >= maxNodes) return null;
    count += 1;
    let role = "";
    let subrole = "";
    let title = "";
    let desc = "";
    let enabled = true;
    let position = null;
    let size = null;
    try { role = String(el.role() || ""); } catch (e) {}
    try { subrole = String(el.subrole() || ""); } catch (e) {}
    try { title = String(el.title() || ""); } catch (e) {}
    try { desc = String(el.description() || ""); } catch (e) {}
    try { enabled = Boolean(el.enabled()); } catch (e) {}
    try { position = el.position(); } catch (e) {}
    try { size = el.size(); } catch (e) {}

    const isPassword = role === "AXSecureTextField" || subrole === "AXSecureTextField";
    if (isPassword) hasSecureField = true;

    let value = null;
    if (!isPassword) {
      try {
        const rawVal = el.value();
        if (rawVal !== undefined && rawVal !== null) {
          value = String(rawVal).slice(0, 200);
        }
      } catch (e) {}
    }

    const children = [];
    if (depth < maxDepth && count < maxNodes) {
      let uiChildren = [];
      try { uiChildren = el.uiElements(); } catch (e) { uiChildren = []; }
      for (let i = 0; i < uiChildren.length && count < maxNodes; i += 1) {
        const child = walk(uiChildren[i], depth + 1);
        if (child) children.push(child);
      }
    }

    return { role, subrole, title, description: desc, enabled, isPassword, value, position, size, children };
  }

  const nodes = [];
  for (let i = 0; i < roots.length && count < maxNodes; i += 1) {
    const node = walk(roots[i], 0);
    if (node) nodes.push(node);
  }

  return JSON.stringify({ appName: resolvedApp, windowTitle, hasSecureField, nodes });
}
"#;
    let depth_s = max_depth.to_string();
    let nodes_s = max_nodes.to_string();
    let raw = macos_run_jxa(script, &[app_name.unwrap_or(""), &depth_s, &nodes_s])?;
    let mut parsed: Value =
        serde_json::from_str(&raw).map_err(|err| format!("Failed to parse UI tree JSON: {err}"))?;
    let resolved_app = parsed.get("appName").and_then(Value::as_str);
    let win_title = parsed.get("windowTitle").and_then(Value::as_str);
    if is_sensitive_target(resolved_app, win_title, None) {
        return Err("Blocked UI inspection of sensitive target".to_string());
    }
    if let Some(obj) = parsed.as_object_mut() {
        obj.entry("nodes").or_insert_with(|| json!([]));
    }
    Ok(parsed)
}

#[cfg(target_os = "macos")]
fn macos_is_focused_element_password() -> bool {
    let script = r#"
function run() {
  const se = Application("System Events");
  const front = se.processes.whose({ frontmost: true })();
  if (!front || front.length === 0) return "false";
  try {
    const focused = front[0].properties().focusedUIElement;
    if (!focused) return "false";
    const role = String(focused.role() || "");
    let subrole = "";
    try { subrole = String(focused.subrole() || ""); } catch (e) {}
    return (role === "AXSecureTextField" || subrole === "AXSecureTextField") ? "true" : "false";
  } catch (e) {
    return "false";
  }
}
"#;
    macos_run_jxa(script, &[]).is_ok_and(|out| out.trim() == "true")
}

#[cfg(target_os = "macos")]
fn macos_click(
    x: f64,
    y: f64,
    button: &str,
    click_count: u8,
) -> Result<(), PlatformActionError> {
    if !matches!(button, "left" | "right" | "double") {
        return Err(PlatformActionError::InvalidArgument(format!(
            "Unsupported mouse button '{button}'"
        )));
    }
    let script = r#"
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const button = String(argv[2] || "left");
  const count = Math.max(1, Math.min(2, Number(argv[3] || 1)));
  const pt = $.CGPointMake(x, y);
  const isRight = button === "right";
  const downType = isRight ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown;
  const upType = isRight ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp;
  const mouseBtn = isRight ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft;

  const moveEvt = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, mouseBtn);
  $.CGEventPost($.kCGHIDEventTap, moveEvt);

  for (let i = 1; i <= count; i += 1) {
    const downEvt = $.CGEventCreateMouseEvent(null, downType, pt, mouseBtn);
    $.CGEventSetIntegerValueField(downEvt, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, downEvt);

    const upEvt = $.CGEventCreateMouseEvent(null, upType, pt, mouseBtn);
    $.CGEventSetIntegerValueField(upEvt, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, upEvt);
  }
  return "ok";
}
"#;
    let xs = x.to_string();
    let ys = y.to_string();
    let cs = click_count.to_string();
    macos_run_jxa(script, &[&xs, &ys, button, &cs])
        .map(|_| ())
        .map_err(PlatformActionError::Failed)
}

#[cfg(target_os = "macos")]
fn macos_scroll(
    delta_x: f64,
    delta_y: f64,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    let script = r#"
function run(argv) {
  ObjC.import("CoreGraphics");
  const dx = Math.round(Number(argv[0] || 0));
  const dy = Math.round(Number(argv[1] || 0));
  const hasPos = argv[2] !== "" && argv[3] !== "";
  if (hasPos) {
    const pt = $.CGPointMake(Number(argv[2]), Number(argv[3]));
    const moveEvt = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
    $.CGEventPost($.kCGHIDEventTap, moveEvt);
  }
  const scrollEvt = $.CGEventCreateScrollWheelEvent(null, 0, 2, dy, dx);
  $.CGEventPost($.kCGHIDEventTap, scrollEvt);
  return "ok";
}
"#;
    let dxs = delta_x.to_string();
    let dys = delta_y.to_string();
    let xs = x.map(|v| v.to_string()).unwrap_or_default();
    let ys = y.map(|v| v.to_string()).unwrap_or_default();
    macos_run_jxa(script, &[&dxs, &dys, &xs, &ys]).map(|_| ())
}

#[cfg(target_os = "macos")]
fn macos_key_code(name: &str) -> Option<u16> {
    match name {
        "return" | "enter" => Some(36),
        "tab" => Some(48),
        "space" => Some(49),
        "backspace" | "delete" => Some(51),
        "escape" | "esc" => Some(53),
        "forward_delete" | "del" => Some(117),
        "home" => Some(115),
        "end" => Some(119),
        "pageup" | "page_up" => Some(116),
        "pagedown" | "page_down" => Some(121),
        "left" | "arrowleft" => Some(123),
        "right" | "arrowright" => Some(124),
        "down" | "arrowdown" => Some(125),
        "up" | "arrowup" => Some(126),
        "f1" => Some(122),
        "f2" => Some(120),
        "f3" => Some(99),
        "f4" => Some(118),
        "f5" => Some(96),
        "f6" => Some(97),
        "f7" => Some(98),
        "f8" => Some(100),
        "f9" => Some(101),
        "f10" => Some(109),
        "f11" => Some(103),
        "f12" => Some(111),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn macos_press_key(key: &str, modifiers: &[String]) -> Result<(), PlatformActionError> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err(PlatformActionError::InvalidArgument(
            "Key cannot be empty".to_string(),
        ));
    }

    let mut mod_mask: u64 = 0;
    for m in modifiers {
        match m.trim().to_ascii_lowercase().as_str() {
            "cmd" | "command" | "meta" | "super" => mod_mask |= 1 << 0,
            "ctrl" | "control" => mod_mask |= 1 << 1,
            "alt" | "option" => mod_mask |= 1 << 2,
            "shift" => mod_mask |= 1 << 3,
            other => {
                return Err(PlatformActionError::InvalidArgument(format!(
                    "Unsupported modifier '{other}'"
                )));
            }
        }
    }

    let lower = trimmed.to_ascii_lowercase();
    let (mode, val) = if let Some(code) = macos_key_code(&lower) {
        ("code", code.to_string())
    } else {
        let mut chars = trimmed.chars();
        let ch = chars.next().ok_or_else(|| {
            PlatformActionError::InvalidArgument("Key cannot be empty".to_string())
        })?;
        if chars.next().is_some() || !ch.is_ascii_graphic() {
            return Err(PlatformActionError::InvalidArgument(format!(
                "Unsupported key '{trimmed}'"
            )));
        }
        ("char", ch.to_string())
    };

    let applescript = r#"
on run argv
  set mode to item 1 of argv
  set keyVal to item 2 of argv
  set modMask to (item 3 of argv) as integer
  set modList to {}
  if (modMask mod 2) = 1 then set end of modList to command down
  if ((modMask div 2) mod 2) = 1 then set end of modList to control down
  if ((modMask div 4) mod 2) = 1 then set end of modList to option down
  if ((modMask div 8) mod 2) = 1 then set end of modList to shift down
  tell application "System Events"
    if mode is "code" then
      key code (keyVal as integer) using modList
    else
      keystroke keyVal using modList
    end if
  end tell
end run
"#;

    let mut cmd = std::process::Command::new("osascript");
    cmd.args(["-e", applescript, mode, &val, &mod_mask.to_string()]);
    let output =
        run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT).map_err(PlatformActionError::Failed)?;
    if output.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(PlatformActionError::Failed(if err.is_empty() {
            "Failed to press key".to_string()
        } else {
            err
        }))
    }
}

#[cfg(target_os = "macos")]
fn write_pbcopy(bytes: &[u8]) -> Result<(), String> {
    let mut child = std::process::Command::new("pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("Failed to spawn pbcopy: {err}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        stdin
            .write_all(bytes)
            .map_err(|err| format!("Failed to write to pbcopy: {err}"))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|err| format!("Failed waiting for pbcopy: {err}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

#[cfg(target_os = "macos")]
fn macos_type_text(text: &str) -> Result<(), String> {
    let prior_clipboard = std::process::Command::new("pbpaste")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| out.stdout);

    struct ClipboardRestoreGuard(Option<Vec<u8>>);
    impl Drop for ClipboardRestoreGuard {
        fn drop(&mut self) {
            if let Some(prev) = self.0.take() {
                let _ = write_pbcopy(&prev);
            }
        }
    }

    write_pbcopy(text.as_bytes())?;
    let _restore_guard = ClipboardRestoreGuard(prior_clipboard);

    let mut cmd = std::process::Command::new("osascript");
    cmd.args([
        "-e",
        r#"tell application "System Events" to keystroke "v" using command down"#,
    ]);
    let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)?;
    std::thread::sleep(Duration::from_millis(60));

    if output.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            "Failed to paste text via Cmd+V".to_string()
        } else {
            err
        })
    }
}

#[cfg(target_os = "macos")]
fn macos_capture_screenshot() -> Result<Value, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp_path =
        std::env::temp_dir().join(format!("orbis-screenshot-{}-{nanos}.png", std::process::id()));
    let _guard = TempFileGuard(temp_path.clone());

    let mut cmd = std::process::Command::new("screencapture");
    cmd.arg("-x").arg(&temp_path);
    let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "screencapture failed".to_string()
        } else {
            err
        });
    }
    read_screenshot_file_base64(&temp_path)
}

#[cfg(target_os = "windows")]
fn run_windows_powershell(script: &str, env_vars: &[(&str, &str)]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    for (k, v) in env_vars {
        cmd.env(k, v);
    }
    let output = run_command_with_timeout(cmd, OS_COMMAND_TIMEOUT)?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            "PowerShell command failed".to_string()
        } else {
            err
        })
    }
}

#[cfg(target_os = "windows")]
fn windows_is_screen_locked() -> bool {
    let script = r#"
$locked = Get-Process -Name LogonUI -ErrorAction SilentlyContinue
if ($locked) { "true" } else { "false" }
"#;
    run_windows_powershell(script, &[]).is_ok_and(|out| out.trim() == "true")
}

#[cfg(target_os = "windows")]
fn windows_get_frontmost_app() -> Result<FrontmostAppInfo, String> {
    let script = r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WinFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
$hwnd = [WinFg]::GetForegroundWindow()
$pidOut = [uint32]0
[void][WinFg]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
$sb = New-Object System.Text.StringBuilder 512
[void][WinFg]::GetWindowText($hwnd, $sb, 512)
$proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
@{
  appName = if ($proc) { $proc.ProcessName } else { "" }
  bundleId = ""
  windowTitle = $sb.ToString()
} | ConvertTo-Json -Compress
"#;
    let raw = run_windows_powershell(script, &[])?;
    serde_json::from_str(&raw).map_err(|err| format!("Failed to parse foreground app JSON: {err}"))
}

#[cfg(target_os = "windows")]
fn windows_list_windows() -> Result<Vec<Value>, String> {
    let script = r#"
Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } | ForEach-Object {
  @{
    appName = $_.ProcessName
    title = $_.MainWindowTitle
    pid = $_.Id
  }
} | ConvertTo-Json -Compress
"#;
    let raw = run_windows_powershell(script, &[])?;
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|err| format!("Failed to parse windows JSON: {err}"))?;
    let list = match parsed {
        Value::Array(arr) => arr,
        single @ Value::Object(_) => vec![single],
        _ => Vec::new(),
    };
    Ok(list
        .into_iter()
        .filter(|item| {
            let app_name = item.get("appName").and_then(Value::as_str);
            let title = item.get("title").and_then(Value::as_str);
            !is_sensitive_target(app_name, title, None)
        })
        .collect())
}

#[cfg(target_os = "windows")]
fn windows_inspect_ui_tree(
    app_name: Option<&str>,
    max_depth: u8,
    max_nodes: u16,
) -> Result<Value, String> {
    let script = r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinUia {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$targetApp = $env:ORBIS_UIA_APP
$maxDepth = [int]$env:ORBIS_UIA_DEPTH
$maxNodes = [int]$env:ORBIS_UIA_NODES
$rootEl = $null
if ($targetApp) {
  $proc = Get-Process -Name $targetApp -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($proc) { $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle) }
} else {
  $hwnd = [WinUia]::GetForegroundWindow()
  if ($hwnd -ne [IntPtr]::Zero) { $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd) }
}
if (-not $rootEl) {
  @{ appName = ""; windowTitle = ""; hasSecureField = $false; nodes = @() } | ConvertTo-Json -Compress
  exit 0
}
$script:count = 0
$script:hasSecure = $false
function Walk-El($el, $depth) {
  if ($null -eq $el -or $depth -gt $maxDepth -or $script:count -ge $maxNodes) { return $null }
  $script:count++
  $cur = $el.Current
  $isPw = [bool]$cur.IsPassword
  if ($isPw) { $script:hasSecure = $true }
  $val = $null
  if (-not $isPw) {
    try {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $s = [string]$vp.Current.Value
        if ($s.Length -gt 200) { $s = $s.Substring(0, 200) }
        $val = $s
      }
    } catch {}
  }
  $children = @()
  if ($depth -lt $maxDepth -and $script:count -lt $maxNodes) {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $c = $walker.GetFirstChild($el)
    while ($null -ne $c -and $script:count -lt $maxNodes) {
      $n = Walk-El $c ($depth + 1)
      if ($null -ne $n) { $children += $n }
      $c = $walker.GetNextSibling($c)
    }
  }
  return @{
    role = $cur.ControlType.ProgrammaticName
    title = $cur.Name
    enabled = $cur.IsEnabled
    isPassword = $isPw
    value = $val
    children = $children
  }
}
$rootNode = Walk-El $rootEl 0
@{
  appName = $targetApp
  windowTitle = $rootEl.Current.Name
  hasSecureField = $script:hasSecure
  nodes = if ($rootNode) { @($rootNode) } else { @() }
} | ConvertTo-Json -Depth 10 -Compress
"#;
    let depth_s = max_depth.to_string();
    let nodes_s = max_nodes.to_string();
    let raw = run_windows_powershell(
        script,
        &[
            ("ORBIS_UIA_APP", app_name.unwrap_or("")),
            ("ORBIS_UIA_DEPTH", &depth_s),
            ("ORBIS_UIA_NODES", &nodes_s),
        ],
    )?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|err| format!("Failed to parse UIA JSON: {err}"))?;
    let win_title = parsed.get("windowTitle").and_then(Value::as_str);
    if is_sensitive_target(app_name, win_title, None) {
        return Err("Blocked UI inspection of sensitive target".to_string());
    }
    Ok(parsed)
}

#[cfg(target_os = "windows")]
fn windows_is_focused_element_password() -> bool {
    let script = r#"
Add-Type -AssemblyName UIAutomationClient
$focused = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($focused -and $focused.Current.IsPassword) { "true" } else { "false" }
"#;
    run_windows_powershell(script, &[]).is_ok_and(|out| out.trim() == "true")
}

#[cfg(target_os = "windows")]
fn windows_click(
    x: f64,
    y: f64,
    button: &str,
    click_count: u8,
) -> Result<(), PlatformActionError> {
    if !matches!(button, "left" | "right" | "double") {
        return Err(PlatformActionError::InvalidArgument(format!(
            "Unsupported mouse button '{button}'"
        )));
    }
    let script = r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
$x = [int][double]$env:ORBIS_CLICK_X
$y = [int][double]$env:ORBIS_CLICK_Y
$btn = $env:ORBIS_CLICK_BTN
$count = [int]$env:ORBIS_CLICK_COUNT
[void][WinMouse]::SetCursorPos($x, $y)
$down = if ($btn -eq "right") { 0x0008 } else { 0x0002 }
$up = if ($btn -eq "right") { 0x0010 } else { 0x0004 }
for ($i = 0; $i -lt $count; $i++) {
  [WinMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  [WinMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
}
"#;
    let xs = x.to_string();
    let ys = y.to_string();
    let cs = click_count.to_string();
    run_windows_powershell(
        script,
        &[
            ("ORBIS_CLICK_X", &xs),
            ("ORBIS_CLICK_Y", &ys),
            ("ORBIS_CLICK_BTN", button),
            ("ORBIS_CLICK_COUNT", &cs),
        ],
    )
    .map(|_| ())
    .map_err(PlatformActionError::Failed)
}

#[cfg(target_os = "windows")]
fn windows_scroll(
    delta_x: f64,
    delta_y: f64,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    let script = r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinScroll {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}
"@
if ($env:ORBIS_SCROLL_X -and $env:ORBIS_SCROLL_Y) {
  [void][WinScroll]::SetCursorPos([int][double]$env:ORBIS_SCROLL_X, [int][double]$env:ORBIS_SCROLL_Y)
}
$dy = [int][double]$env:ORBIS_SCROLL_DY
$dx = [int][double]$env:ORBIS_SCROLL_DX
if ($dy -ne 0) { [WinScroll]::mouse_event(0x0800, 0, 0, $dy, [UIntPtr]::Zero) }
if ($dx -ne 0) { [WinScroll]::mouse_event(0x01000, 0, 0, $dx, [UIntPtr]::Zero) }
"#;
    let dxs = delta_x.to_string();
    let dys = delta_y.to_string();
    let xs = x.map(|v| v.to_string()).unwrap_or_default();
    let ys = y.map(|v| v.to_string()).unwrap_or_default();
    run_windows_powershell(
        script,
        &[
            ("ORBIS_SCROLL_DX", &dxs),
            ("ORBIS_SCROLL_DY", &dys),
            ("ORBIS_SCROLL_X", &xs),
            ("ORBIS_SCROLL_Y", &ys),
        ],
    )
    .map(|_| ())
}

#[cfg(target_os = "windows")]
fn windows_press_key(key: &str, modifiers: &[String]) -> Result<(), PlatformActionError> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err(PlatformActionError::InvalidArgument(
            "Key cannot be empty".to_string(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "return" | "enter" => "{ENTER}",
        "tab" => "{TAB}",
        "escape" | "esc" => "{ESC}",
        "space" => " ",
        "backspace" => "{BACKSPACE}",
        "delete" | "del" | "forward_delete" => "{DELETE}",
        "home" => "{HOME}",
        "end" => "{END}",
        "pageup" | "page_up" => "{PGUP}",
        "pagedown" | "page_down" => "{PGDN}",
        "left" | "arrowleft" => "{LEFT}",
        "right" | "arrowright" => "{RIGHT}",
        "up" | "arrowup" => "{UP}",
        "down" | "arrowdown" => "{DOWN}",
        "f1" => "{F1}",
        "f2" => "{F2}",
        "f3" => "{F3}",
        "f4" => "{F4}",
        "f5" => "{F5}",
        "f6" => "{F6}",
        "f7" => "{F7}",
        "f8" => "{F8}",
        "f9" => "{F9}",
        "f10" => "{F10}",
        "f11" => "{F11}",
        "f12" => "{F12}",
        _ => {
            let mut chars = trimmed.chars();
            let ch = chars.next().ok_or_else(|| {
                PlatformActionError::InvalidArgument("Key cannot be empty".to_string())
            })?;
            if chars.next().is_some() || !ch.is_ascii_alphanumeric() {
                return Err(PlatformActionError::InvalidArgument(format!(
                    "Unsupported key '{trimmed}'"
                )));
            }
            return send_windows_keys(trimmed, modifiers);
        }
    };
    send_windows_keys(mapped, modifiers)
}

#[cfg(target_os = "windows")]
fn send_windows_keys(key_token: &str, modifiers: &[String]) -> Result<(), PlatformActionError> {
    let mut prefix = String::new();
    for m in modifiers {
        match m.trim().to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "cmd" | "command" => prefix.push('^'),
            "alt" | "option" => prefix.push('%'),
            "shift" => prefix.push('+'),
            other => {
                return Err(PlatformActionError::InvalidArgument(format!(
                    "Unsupported modifier '{other}'"
                )));
            }
        }
    }
    let sequence = format!("{prefix}{key_token}");
    let script = r#"
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:ORBIS_SEND_KEYS)
"#;
    run_windows_powershell(script, &[("ORBIS_SEND_KEYS", &sequence)])
        .map(|_| ())
        .map_err(PlatformActionError::Failed)
}

#[cfg(target_os = "windows")]
fn windows_type_text(text: &str) -> Result<(), String> {
    let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$prev = $null
try { $prev = Get-Clipboard -Raw -ErrorAction SilentlyContinue } catch {}
try {
  Set-Clipboard -Value $env:ORBIS_TYPE_TEXT
  [System.Windows.Forms.SendKeys]::SendWait("^v")
  Start-Sleep -Milliseconds 60
} finally {
  if ($null -ne $prev) {
    try { Set-Clipboard -Value $prev } catch {}
  }
}
"#;
    run_windows_powershell(script, &[("ORBIS_TYPE_TEXT", text)]).map(|_| ())
}

#[cfg(target_os = "windows")]
fn windows_capture_screenshot() -> Result<Value, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp_path =
        std::env::temp_dir().join(format!("orbis-screenshot-{}-{nanos}.png", std::process::id()));
    let _guard = TempFileGuard(temp_path.clone());

    let script = r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
try {
  $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bmp.Save($env:ORBIS_SCREENSHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $g.Dispose()
  $bmp.Dispose()
}
"#;
    let path_str = temp_path.to_string_lossy().into_owned();
    run_windows_powershell(script, &[("ORBIS_SCREENSHOT_PATH", &path_str)])?;
    read_screenshot_file_base64(&temp_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_signing_and_verification_handles_valid_tampered_and_expired() {
        let secret = generate_hmac_secret();
        assert_eq!(secret.len(), 64);

        let body = br#"{"action":"get_frontmost_app"}"#;
        let now = 1_750_000_100u64;
        let ts_str = now.to_string();
        let sig = sign_request(&secret, now, body);

        assert!(
            verify_request_signature(&secret, Some(&ts_str), Some(&sig), body, now).is_ok()
        );
        assert!(
            verify_request_signature(
                &secret,
                Some(&ts_str),
                Some(&format!("sha256={sig}")),
                body,
                now + 59
            )
            .is_ok()
        );

        // Tampered body or wrong secret must fail.
        assert!(
            verify_request_signature(
                &secret,
                Some(&ts_str),
                Some(&sig),
                br#"{"action":"click","x":1,"y":2}"#,
                now
            )
            .is_err()
        );
        assert!(
            verify_request_signature("wrong-secret", Some(&ts_str), Some(&sig), body, now)
                .is_err()
        );

        // Missing headers must fail.
        assert!(verify_request_signature(&secret, None, Some(&sig), body, now).is_err());
        assert!(verify_request_signature(&secret, Some(&ts_str), None, body, now).is_err());

        // Expired or far-future timestamps outside 60s window must fail.
        assert!(
            verify_request_signature(&secret, Some(&ts_str), Some(&sig), body, now + 61).is_err()
        );
        assert!(
            verify_request_signature(&secret, Some(&ts_str), Some(&sig), body, now - 61).is_err()
        );
    }

    #[test]
    fn sensitive_target_blocklist_catches_password_managers_banking_and_crypto() {
        assert!(is_sensitive_target(Some("1Password"), None, None));
        assert!(is_sensitive_target(Some("Bitwarden"), None, None));
        assert!(is_sensitive_target(Some("KeePassXC"), None, None));
        assert!(is_sensitive_target(Some("LastPass"), None, None));
        assert!(is_sensitive_target(Some("Dashlane"), None, None));
        assert!(is_sensitive_target(Some("Keychain Access"), None, None));
        assert!(is_sensitive_target(Some("Passwords"), None, None));
        assert!(is_sensitive_target(
            Some("Google Chrome"),
            Some("Online Banking - Login"),
            None
        ));
        assert!(is_sensitive_target(
            Some("Safari"),
            Some("MetaMask Wallet"),
            Some("https://app.coinbase.com/portfolio")
        ));
        assert!(is_sensitive_target(
            None,
            None,
            Some("https://vault.bitwarden.com/#/vault")
        ));

        assert!(!is_sensitive_target(
            Some("Visual Studio Code"),
            Some("os_control.rs - t3code"),
            Some("https://github.com/t3dotgg/t3code")
        ));
        assert!(!is_sensitive_target(
            Some("Terminal"),
            Some("zsh"),
            Some("http://127.0.0.1:3773")
        ));
    }

    #[test]
    fn validate_open_url_allows_only_http_and_https() {
        assert!(validate_open_url("https://example.com/path?a=1").is_ok());
        assert!(validate_open_url("http://127.0.0.1:3000").is_ok());

        assert!(validate_open_url("").is_err());
        assert!(validate_open_url("javascript:alert(1)").is_err());
        assert!(validate_open_url("file:///etc/passwd").is_err());
        assert!(validate_open_url("data:text/html,<script>alert(1)</script>").is_err());
        assert!(validate_open_url("ftp://example.com/file").is_err());
        assert!(validate_open_url("https://user:pass@example.com").is_err());
        assert!(validate_open_url("https://").is_err());
        assert!(validate_open_url("http://").is_err());
    }

    #[test]
    fn abort_flag_toggles_atomically() {
        let state = OsControlState::new(41234);
        assert!(!state.is_aborted());
        state.abort();
        assert!(state.is_aborted());
        state.reset_abort();
        assert!(!state.is_aborted());
    }

    #[test]
    fn http_request_parser_validates_headers_and_body_cap() {
        let raw = b"POST /execute?v=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: 123\r\nContent-Length: 15\r\n\r\n{\"ok\":true}";
        let parsed = parse_http_request_head(raw).expect("valid http head");
        assert_eq!(parsed.method, "POST");
        assert_eq!(parsed.path, "/execute");
        assert_eq!(parsed.content_length, 15);
        assert_eq!(
            parsed.headers.get("x-orbis-timestamp").map(String::as_str),
            Some("123")
        );

        let oversized = format!(
            "POST /execute HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {}\r\n\r\n",
            MAX_REQUEST_BODY_BYTES + 1
        );
        let err = parse_http_request_head(oversized.as_bytes()).expect_err("oversized must fail");
        assert_eq!(err.status, 413);

        let chunked = b"POST /execute HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n";
        let err = parse_http_request_head(chunked).expect_err("chunked must fail");
        assert_eq!(err.status, 501);
    }

    #[test]
    fn os_control_status_serializes_expected_camel_case_keys() {
        let status = OsControlStatus {
            available: true,
            platform: "darwin".to_string(),
            aborted: false,
            screen_locked: false,
            accessibility_granted: true,
            screen_recording_granted: true,
            microphone_granted: false,
            loopback_port: Some(54321),
        };
        let value = serde_json::to_value(&status).expect("serialize status");
        assert_eq!(value["available"], true);
        assert_eq!(value["platform"], "darwin");
        assert_eq!(value["aborted"], false);
        assert_eq!(value["screenLocked"], false);
        assert_eq!(value["accessibilityGranted"], true);
        assert_eq!(value["screenRecordingGranted"], true);
        assert_eq!(value["microphoneGranted"], false);
        assert_eq!(value["loopbackPort"], 54321);
    }

    #[test]
    fn execute_action_deserializes_variants() {
        let open_app: OsControlAction =
            serde_json::from_str(r#"{"action":"open_app","appName":"Safari"}"#)
                .expect("open_app");
        assert!(matches!(open_app, OsControlAction::OpenApp { app_name } if app_name == "Safari"));

        let click: OsControlAction =
            serde_json::from_str(r#"{"action":"click","x":120.5,"y":340,"button":"right"}"#)
                .expect("click");
        assert!(matches!(click, OsControlAction::Click { x, y, .. } if x == 120.5 && y == 340.0));

        let ui_tree: OsControlAction = serde_json::from_str(
            r#"{"action":"inspect_ui_tree","appName":"Notes","maxDepth":3,"maxNodes":50}"#,
        )
        .expect("inspect_ui_tree");
        assert!(matches!(
            ui_tree,
            OsControlAction::InspectUiTree {
                max_depth: Some(3),
                max_nodes: Some(50),
                ..
            }
        ));
    }

    #[test]
    fn dispatch_request_enforces_hmac_abort_and_guards() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("build tokio runtime");
        rt.block_on(async {
            let state = OsControlState::new(50123);
            let now = 1_750_000_000u64;

            let status_head = parse_http_request_head(
                b"GET /status HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            )
            .expect("parse GET /status");
            let (code, _) = dispatch_request(&state, &status_head, b"", now).await;
            assert_eq!(code, 401);

            let abort_body = b"";
            let sig = sign_request(&state.hmac_secret, now, abort_body);
            let abort_raw = format!(
                "POST /abort HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: {now}\r\nX-Orbis-Signature: {sig}\r\n\r\n"
            );
            let abort_head =
                parse_http_request_head(abort_raw.as_bytes()).expect("parse POST /abort");
            let (code, body) = dispatch_request(&state, &abort_head, abort_body, now).await;
            assert_eq!(code, 200);
            assert_eq!(body["aborted"], true);
            assert!(state.is_aborted());

            let exec_body = br#"{"action":"open_url","url":"https://example.com"}"#;
            let exec_sig = sign_request(&state.hmac_secret, now, exec_body);
            let exec_raw = format!(
                "POST /execute HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: {now}\r\nX-Orbis-Signature: {exec_sig}\r\nContent-Length: {}\r\n\r\n",
                exec_body.len()
            );
            let exec_head =
                parse_http_request_head(exec_raw.as_bytes()).expect("parse POST /execute");
            let (code, resp) = dispatch_request(&state, &exec_head, exec_body, now).await;
            assert_eq!(code, 423);
            assert_eq!(resp["code"], "ABORTED");

            let reset_sig = sign_request(&state.hmac_secret, now, b"");
            let reset_raw = format!(
                "POST /reset-abort HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: {now}\r\nX-Orbis-Signature: {reset_sig}\r\n\r\n"
            );
            let reset_head =
                parse_http_request_head(reset_raw.as_bytes()).expect("parse POST /reset-abort");
            let (code, resp) = dispatch_request(&state, &reset_head, b"", now).await;
            assert_eq!(code, 200);
            assert_eq!(resp["aborted"], false);
            assert!(!state.is_aborted());

            // Sensitive URL and invalid scheme are rejected cleanly without spawning anything.
            let bad_url_body = br#"{"action":"open_url","url":"javascript:alert(1)"}"#;
            let bad_sig = sign_request(&state.hmac_secret, now, bad_url_body);
            let bad_raw = format!(
                "POST /execute HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: {now}\r\nX-Orbis-Signature: {bad_sig}\r\nContent-Length: {}\r\n\r\n",
                bad_url_body.len()
            );
            let bad_head = parse_http_request_head(bad_raw.as_bytes()).expect("parse bad url");
            let (code, resp) = dispatch_request(&state, &bad_head, bad_url_body, now).await;
            assert_eq!(code, 400);
            assert_eq!(resp["code"], "INVALID_URL");

            let sens_body = br#"{"action":"open_app","appName":"1Password"}"#;
            let sens_sig = sign_request(&state.hmac_secret, now, sens_body);
            let sens_raw = format!(
                "POST /execute HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: {now}\r\nX-Orbis-Signature: {sens_sig}\r\nContent-Length: {}\r\n\r\n",
                sens_body.len()
            );
            let sens_head =
                parse_http_request_head(sens_raw.as_bytes()).expect("parse sensitive app");
            let (code, resp) = dispatch_request(&state, &sens_head, sens_body, now).await;
            assert_eq!(code, 403);
            assert_eq!(resp["code"], "SENSITIVE_TARGET");
        });
    }

    #[test]
    fn loopback_tcp_server_rejects_unsigned_and_handles_signed_abort() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("build tokio runtime");
        rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind loopback");
            let port = listener.local_addr().expect("local addr").port();
            let state = OsControlState::new(port);
            let server_state = state.clone();

            let server_handle = tokio::spawn(async move {
                for _ in 0..2 {
                    if let Ok((stream, _)) = listener.accept().await {
                        handle_connection(stream, server_state.clone()).await;
                    }
                }
            });

            // 1. Unsigned GET /status -> 401
            let mut client1 = TcpStream::connect(("127.0.0.1", port))
                .await
                .expect("connect 1");
            client1
                .write_all(b"GET /status HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .expect("write 1");
            let mut resp1 = Vec::new();
            client1.read_to_end(&mut resp1).await.expect("read 1");
            let resp1_str = String::from_utf8_lossy(&resp1);
            assert!(resp1_str.starts_with("HTTP/1.1 401 Unauthorized\r\n"));

            // 2. Signed POST /abort -> 200
            let now = current_epoch_secs();
            let sig = sign_request(&state.hmac_secret, now, b"");
            let req2 = format!(
                "POST /abort HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Orbis-Timestamp: {now}\r\nX-Orbis-Signature: {sig}\r\n\r\n"
            );
            let mut client2 = TcpStream::connect(("127.0.0.1", port))
                .await
                .expect("connect 2");
            client2.write_all(req2.as_bytes()).await.expect("write 2");
            let mut resp2 = Vec::new();
            client2.read_to_end(&mut resp2).await.expect("read 2");
            let resp2_str = String::from_utf8_lossy(&resp2);
            assert!(resp2_str.starts_with("HTTP/1.1 200 OK\r\n"));
            assert!(resp2_str.contains(r#""aborted":true"#));
            assert!(state.is_aborted());

            let _ = server_handle.await;
        });
    }
}
