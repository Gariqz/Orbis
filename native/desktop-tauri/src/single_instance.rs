use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::backend::{constant_time_eq, random_hex_32};

const SINGLE_INSTANCE_LOCK_FILENAME: &str = "single-instance.json";
const MAX_WIRE_REQUEST_BYTES: usize = 16 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_millis(400);
const IO_TIMEOUT: Duration = Duration::from_millis(600);
const SHUTDOWN_WAKE_TIMEOUT: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SingleInstanceLock {
    pid: u32,
    port: u16,
    token: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SingleInstanceRequest {
    token: String,
    #[serde(default)]
    deep_links: Vec<String>,
}

/// Guard holding the single-instance loopback listener and lock file ownership.
pub struct SingleInstanceGuard {
    lock_path: PathBuf,
    token: String,
    port: u16,
    shutdown: Arc<AtomicBool>,
    cleaned: AtomicBool,
}

impl SingleInstanceGuard {
    /// Signals the listener to stop and removes the lock file if it still belongs to this instance.
    pub fn cleanup(&self) {
        self.shutdown.store(true, Ordering::Release);
        if self.cleaned.swap(true, Ordering::AcqRel) {
            return;
        }

        if let Ok(raw) = fs::read_to_string(&self.lock_path)
            && let Ok(existing) = serde_json::from_str::<SingleInstanceLock>(&raw)
            && constant_time_eq(&existing.token, &self.token)
        {
            let _ = fs::remove_file(&self.lock_path);
        }

        let addr = SocketAddr::from(([127, 0, 0, 1], self.port));
        let _ = TcpStream::connect_timeout(&addr, SHUTDOWN_WAKE_TIMEOUT);
    }
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        self.cleanup();
    }
}

/// Attempts to notify an already-running Orbis instance via `<state_dir>/single-instance.json`.
/// Returns `true` only if the existing instance verified the shared token and replied `"OK"`.
pub fn try_notify_existing_instance(state_dir: &Path, deep_links: &[String]) -> bool {
    let lock_path = state_dir.join(SINGLE_INSTANCE_LOCK_FILENAME);
    let Ok(raw) = fs::read_to_string(&lock_path) else {
        return false;
    };
    let Ok(lock) = serde_json::from_str::<SingleInstanceLock>(&raw) else {
        return false;
    };
    if lock.port == 0 || lock.token.is_empty() {
        return false;
    }

    let request = SingleInstanceRequest {
        token: lock.token,
        deep_links: deep_links.to_vec(),
    };
    let Ok(mut payload) = serde_json::to_string(&request) else {
        return false;
    };
    payload.push('\n');
    if payload.len() > MAX_WIRE_REQUEST_BYTES {
        return false;
    }

    let addr = SocketAddr::from(([127, 0, 0, 1], lock.port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));

    if stream.write_all(payload.as_bytes()).is_err() || stream.flush().is_err() {
        return false;
    }

    let mut response = String::new();
    let mut reader = BufReader::new(stream).take(64);
    if reader.read_line(&mut response).is_err() {
        return false;
    }

    response.trim() == "OK"
}

fn write_lock_file_atomically(
    state_dir: &Path,
    lock_path: &Path,
    lock: &SingleInstanceLock,
) -> std::io::Result<()> {
    let json = serde_json::to_vec(lock).map_err(std::io::Error::other)?;
    let tmp_name = format!(
        ".{SINGLE_INSTANCE_LOCK_FILENAME}.tmp.{}.{}",
        std::process::id(),
        &lock.token[..lock.token.len().min(8)]
    );
    let tmp_path = state_dir.join(tmp_name);

    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp_path)?;
        file.write_all(&json)?;
        file.flush()?;
        drop(file);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))?;
        }

        #[cfg(windows)]
        if let Err(_rename_err) = fs::rename(&tmp_path, lock_path) {
            let _ = fs::remove_file(lock_path);
            if fs::rename(&tmp_path, lock_path).is_err() {
                fs::write(lock_path, &json)?;
                let _ = fs::remove_file(&tmp_path);
            }
        }
        #[cfg(not(windows))]
        fs::rename(&tmp_path, lock_path)?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }

    write_result
}

fn handle_connection<F>(mut stream: TcpStream, expected_token: &str, on_activate: &F)
where
    F: Fn(Vec<String>) + Send + Sync + 'static,
{
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));

    let mut buf = Vec::with_capacity(512);
    {
        let reader_stream = match stream.try_clone() {
            Ok(cloned) => cloned,
            Err(_) => return,
        };
        let mut reader = BufReader::new(reader_stream).take((MAX_WIRE_REQUEST_BYTES + 1) as u64);
        if reader.read_until(b'\n', &mut buf).is_err() {
            return;
        }
    }

    if buf.is_empty() || buf.len() > MAX_WIRE_REQUEST_BYTES {
        return;
    }

    let Ok(line) = std::str::from_utf8(&buf) else {
        return;
    };
    let Ok(req) = serde_json::from_str::<SingleInstanceRequest>(line.trim_end()) else {
        return;
    };

    if req.token.is_empty() || !constant_time_eq(&req.token, expected_token) {
        return;
    }

    on_activate(req.deep_links);

    let _ = stream.write_all(b"OK\n");
    let _ = stream.flush();
}

/// Starts the loopback single-instance listener and writes `<state_dir>/single-instance.json`.
pub fn start_single_instance_listener<F>(
    state_dir: &Path,
    on_activate: F,
) -> std::io::Result<SingleInstanceGuard>
where
    F: Fn(Vec<String>) + Send + Sync + 'static,
{
    fs::create_dir_all(state_dir)?;

    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let token = random_hex_32();
    let lock_path = state_dir.join(SINGLE_INSTANCE_LOCK_FILENAME);
    let lock = SingleInstanceLock {
        pid: std::process::id(),
        port,
        token: token.clone(),
    };

    write_lock_file_atomically(state_dir, &lock_path, &lock)?;

    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_thread = Arc::clone(&shutdown);
    let expected_token = token.clone();

    std::thread::Builder::new()
        .name("orbis-single-instance".to_string())
        .spawn(move || {
            loop {
                if shutdown_thread.load(Ordering::Acquire) {
                    break;
                }
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        if shutdown_thread.load(Ordering::Acquire) {
                            break;
                        }
                        handle_connection(stream, &expected_token, &on_activate);
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })?;

    Ok(SingleInstanceGuard {
        lock_path,
        token,
        port,
        shutdown,
        cleaned: AtomicBool::new(false),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_state_dir(suffix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after unix epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "orbis-single-instance-test-{}-{}-{suffix}",
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).expect("create temp state dir");
        dir
    }

    #[test]
    fn primary_listener_accepts_secondary_and_forwards_deep_links() {
        let state_dir = make_temp_state_dir("primary-secondary");
        let received: Arc<Mutex<Vec<Vec<String>>>> = Arc::new(Mutex::new(Vec::new()));
        let received_cb = Arc::clone(&received);

        let guard = start_single_instance_listener(&state_dir, move |links| {
            received_cb.lock().expect("lock received").push(links);
        })
        .expect("start listener");

        let links = vec![
            "orbis://open?thread=abc".to_string(),
            "t3code://workspace/xyz".to_string(),
        ];
        assert!(try_notify_existing_instance(&state_dir, &links));

        let recorded = received.lock().expect("lock received");
        assert_eq!(recorded.as_slice(), &[links]);
        drop(recorded);

        guard.cleanup();
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[test]
    fn wrong_token_is_rejected_and_callback_is_not_called() {
        let state_dir_primary = make_temp_state_dir("wrong-token-primary");
        let state_dir_attacker = make_temp_state_dir("wrong-token-attacker");
        let called = Arc::new(AtomicBool::new(false));
        let called_cb = Arc::clone(&called);

        let guard = start_single_instance_listener(&state_dir_primary, move |_| {
            called_cb.store(true, Ordering::Release);
        })
        .expect("start listener");

        let wrong_lock = SingleInstanceLock {
            pid: std::process::id(),
            port: guard.port,
            token: "definitely-wrong-token".to_string(),
        };
        fs::write(
            state_dir_attacker.join(SINGLE_INSTANCE_LOCK_FILENAME),
            serde_json::to_vec(&wrong_lock).expect("serialize wrong lock"),
        )
        .expect("write wrong lock");

        assert!(!try_notify_existing_instance(
            &state_dir_attacker,
            &["orbis://open?thread=1".to_string()]
        ));
        assert!(!called.load(Ordering::Acquire));

        guard.cleanup();
        let _ = fs::remove_dir_all(&state_dir_primary);
        let _ = fs::remove_dir_all(&state_dir_attacker);
    }

    #[test]
    fn stale_lock_returns_false_and_new_primary_replaces_it() {
        let state_dir = make_temp_state_dir("stale-lock");
        let closed_listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let closed_port = closed_listener.local_addr().expect("local addr").port();
        drop(closed_listener);

        let stale_lock = SingleInstanceLock {
            pid: 999_999,
            port: closed_port,
            token: "stale-token-value".to_string(),
        };
        let lock_path = state_dir.join(SINGLE_INSTANCE_LOCK_FILENAME);
        fs::write(
            &lock_path,
            serde_json::to_vec(&stale_lock).expect("serialize stale lock"),
        )
        .expect("write stale lock");

        assert!(!try_notify_existing_instance(&state_dir, &[]));

        let guard = start_single_instance_listener(&state_dir, |_| {})
            .expect("new primary replaces stale lock");
        assert!(try_notify_existing_instance(
            &state_dir,
            &["orbis://open".to_string()]
        ));

        guard.cleanup();
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[test]
    fn cleanup_removes_matching_lock_only_and_preserves_replaced_lock() {
        let state_dir = make_temp_state_dir("cleanup-ownership");
        let lock_path = state_dir.join(SINGLE_INSTANCE_LOCK_FILENAME);

        let guard_a = start_single_instance_listener(&state_dir, |_| {}).expect("start primary A");
        assert!(lock_path.exists());

        let guard_b = start_single_instance_listener(&state_dir, |_| {}).expect("start primary B");
        assert!(lock_path.exists());

        // Primary A must NOT delete Primary B's lock file.
        guard_a.cleanup();
        assert!(lock_path.exists());

        // Primary B owns the current token, so its cleanup removes the lock file.
        guard_b.cleanup();
        assert!(!lock_path.exists());

        let _ = fs::remove_dir_all(&state_dir);
    }
}
