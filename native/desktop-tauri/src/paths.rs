use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct T3Paths {
    pub home_dir: PathBuf,
    pub base_dir: PathBuf,
    pub client_settings_path: PathBuf,
    pub desktop_settings_path: PathBuf,
    pub connection_catalog_path: PathBuf,
    pub environment_id_path: PathBuf,
}

pub fn resolve_base_and_state_dir(
    home_dir: &Path,
    t3_home_env: Option<&str>,
    is_debug: bool,
) -> (PathBuf, PathBuf) {
    let base_dir = match t3_home_env.map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => expand_tilde(custom, home_dir),
        None if is_debug => home_dir.join(".t3").join("tauri-dev"),
        None => home_dir.join(".t3"),
    };
    let state_dir = base_dir.join("userdata");
    (base_dir, state_dir)
}

pub fn expand_tilde(raw: &str, home_dir: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home_dir.to_path_buf();
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        return home_dir.join(rest);
    }
    PathBuf::from(trimmed)
}

impl T3Paths {
    pub fn resolve() -> Result<Self, String> {
        let home_dir =
            dirs::home_dir().ok_or_else(|| "Could not determine home directory".to_string())?;
        let t3_home_env = std::env::var("T3CODE_HOME").ok();
        let (base_dir, state_dir) =
            resolve_base_and_state_dir(&home_dir, t3_home_env.as_deref(), cfg!(debug_assertions));

        Ok(Self {
            home_dir,
            base_dir,
            client_settings_path: state_dir.join("client-settings.json"),
            desktop_settings_path: state_dir.join("desktop-settings-tauri.json"),
            // Never touch Electron's safeStorage-encrypted `connection-catalog.json`.
            connection_catalog_path: state_dir.join("connection-catalog-tauri.json"),
            environment_id_path: state_dir.join("environment-id"),
        })
    }
}

pub fn resolve_node_binary() -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("T3CODE_NODE_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.is_file() {
                return Ok(path);
            }
            return Err(format!(
                "T3CODE_NODE_BIN points to a missing file: {}",
                path.display()
            ));
        }
    }

    for candidate in [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return Ok(path);
        }
    }

    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let candidate = dir.join("node");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    // GUI launches on macOS sometimes inherit a bare PATH without nvm/fnm/volta/homebrew shims.
    if let Ok(output) = std::process::Command::new("/bin/zsh")
        .args(["-lc", "command -v node"])
        .output()
        && output.status.success()
    {
        let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !resolved.is_empty() {
            let path = PathBuf::from(resolved);
            if path.is_file() {
                return Ok(path);
            }
        }
    }

    Err(
        "Could not locate Node.js binary (`node`). Install Node >= 24.10 or set T3CODE_NODE_BIN."
            .to_string(),
    )
}

pub fn resolve_server_entry(resource_dir: Option<&Path>) -> Result<(PathBuf, PathBuf), String> {
    if let Ok(explicit) = std::env::var("T3CODE_SERVER_ENTRY") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let entry = PathBuf::from(trimmed);
            if entry.is_file() {
                let cwd = entry
                    .parent()
                    .and_then(Path::parent)
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| PathBuf::from("."));
                return Ok((entry, cwd));
            }
        }
    }

    if let Some(res_dir) = resource_dir {
        let packaged_entry = res_dir.join("server").join("dist").join("bin.mjs");
        if packaged_entry.is_file() {
            let cwd = dirs::home_dir().unwrap_or_else(|| res_dir.to_path_buf());
            return Ok((packaged_entry, cwd));
        }
    }

    // Dev fallback relative to Cargo manifest directory (`native/desktop-tauri`).
    let manifest_repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf);
    if let Some(repo_root) = manifest_repo_root {
        let dev_entry = repo_root.join("apps/server/dist/bin.mjs");
        if dev_entry.is_file() {
            return Ok((dev_entry, repo_root));
        }
    }

    Err(
        "Could not find bundled `server/dist/bin.mjs` or repo `apps/server/dist/bin.mjs`. Run `vp run stage:tauri` first."
            .to_string(),
    )
}

pub fn resolve_resource_monitor(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(res_dir) = resource_dir {
        let packaged = res_dir.join("server").join("t3-resource-monitor");
        if packaged.is_file() {
            return Some(packaged);
        }
    }
    let repo_binary = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|native_dir| {
            native_dir.join("resource-monitor/target/release/t3-resource-monitor")
        })?;
    repo_binary.is_file().then_some(repo_binary)
}

pub fn augmented_gui_path() -> String {
    let mut entries: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = dirs::home_dir() {
        entries.push(home.join(".local/bin"));
        entries.push(home.join(".cargo/bin"));
    }
    if let Ok(existing) = std::env::var("PATH") {
        for p in std::env::split_paths(&existing) {
            if !entries.contains(&p) {
                entries.push(p);
            }
        }
    }
    std::env::join_paths(entries)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_paths_respects_t3code_home_override() {
        let home = Path::new("/Users/tester");
        let (base, state) =
            resolve_base_and_state_dir(home, Some("  /tmp/custom-t3  "), true);
        assert_eq!(base, PathBuf::from("/tmp/custom-t3"));
        assert_eq!(state, PathBuf::from("/tmp/custom-t3/userdata"));
    }

    #[test]
    fn resolve_paths_separates_debug_from_release() {
        let home = Path::new("/Users/tester");
        let (dbg_base, dbg_state) = resolve_base_and_state_dir(home, None, true);
        assert_eq!(dbg_base, PathBuf::from("/Users/tester/.t3/tauri-dev"));
        assert_eq!(
            dbg_state,
            PathBuf::from("/Users/tester/.t3/tauri-dev/userdata")
        );

        let (rel_base, rel_state) = resolve_base_and_state_dir(home, Some(""), false);
        assert_eq!(rel_base, PathBuf::from("/Users/tester/.t3"));
        assert_eq!(rel_state, PathBuf::from("/Users/tester/.t3/userdata"));
    }

    #[test]
    fn expand_tilde_handles_home_prefixes() {
        let home = Path::new("/Users/tester");
        assert_eq!(expand_tilde("~", home), PathBuf::from("/Users/tester"));
        assert_eq!(
            expand_tilde("~/projects/app", home),
            PathBuf::from("/Users/tester/projects/app")
        );
        assert_eq!(
            expand_tilde("/var/tmp/x", home),
            PathBuf::from("/var/tmp/x")
        );
    }
}
