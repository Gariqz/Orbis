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

pub fn node_binary_names_for_os(is_windows: bool) -> &'static [&'static str] {
    if is_windows {
        &["node.exe", "node"]
    } else {
        &["node"]
    }
}

pub fn resource_monitor_binary_name(is_windows: bool) -> &'static str {
    if is_windows {
        "t3-resource-monitor.exe"
    } else {
        "t3-resource-monitor"
    }
}

pub fn resolve_node_binary(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let env_override = std::env::var("T3CODE_NODE_BIN").ok();
    resolve_node_binary_with_override(resource_dir, env_override.as_deref())
}

fn resolve_node_binary_with_override(
    resource_dir: Option<&Path>,
    t3code_node_bin: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(explicit) = t3code_node_bin {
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

    if let Some(res_dir) = resource_dir {
        for bin_name in node_binary_names_for_os(cfg!(target_os = "windows")) {
            let candidate = res_dir.join("server").join(bin_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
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

    #[cfg(target_os = "windows")]
    for candidate in [
        std::env::var_os("ProgramFiles").map(|base| PathBuf::from(base).join("nodejs").join("node.exe")),
        std::env::var_os("ProgramFiles(x86)").map(|base| PathBuf::from(base).join("nodejs").join("node.exe")),
        std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("Programs").join("nodejs").join("node.exe")),
    ]
    .into_iter()
    .flatten()
    {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    if let Ok(path_env) = std::env::var("PATH") {
        let bin_names = node_binary_names_for_os(cfg!(target_os = "windows"));
        for dir in std::env::split_paths(&path_env) {
            for bin_name in bin_names {
                let candidate = dir.join(bin_name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }

    // GUI launches on macOS/Linux sometimes inherit a bare PATH without nvm/fnm/volta/homebrew shims.
    #[cfg(target_os = "macos")]
    for shell in login_shell_candidates(None, true) {
        if let Some(path) = probe_node_via_login_shell(&shell) {
            return Ok(path);
        }
    }

    #[cfg(target_os = "linux")]
    {
        let shell_env = std::env::var("SHELL").ok();
        for shell in login_shell_candidates(shell_env.as_deref(), false) {
            if let Some(path) = probe_node_via_login_shell(&shell) {
                return Ok(path);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        if let Ok(output) = std::process::Command::new("where.exe")
            .arg("node")
            .creation_flags(0x0800_0000)
            .output()
            && output.status.success()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines().map(str::trim).filter(|line| !line.is_empty()) {
                let path = PathBuf::from(line);
                if path.is_file() {
                    return Ok(path);
                }
            }
        }
    }

    Err(
        "Could not locate Node.js binary (`node`). Install Node >= 24.10 or set T3CODE_NODE_BIN."
            .to_string(),
    )
}

#[cfg(not(target_os = "windows"))]
fn login_shell_candidates(shell_env: Option<&str>, is_macos: bool) -> Vec<String> {
    if is_macos {
        return vec!["/bin/zsh".to_string()];
    }
    let mut candidates = Vec::new();
    if let Some(shell) = shell_env.map(str::trim).filter(|s| !s.is_empty()) {
        candidates.push(shell.to_string());
    }
    if !candidates.iter().any(|s| s == "/bin/sh") {
        candidates.push("/bin/sh".to_string());
    }
    candidates
}

#[cfg(not(target_os = "windows"))]
fn probe_node_via_login_shell(shell: &str) -> Option<PathBuf> {
    let output = std::process::Command::new(shell)
        .args(["-lc", "command -v node"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if resolved.is_empty() {
        return None;
    }
    let path = PathBuf::from(resolved);
    path.is_file().then_some(path)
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
    let binary_name = resource_monitor_binary_name(cfg!(target_os = "windows"));
    if let Some(res_dir) = resource_dir {
        let packaged = res_dir.join("server").join(binary_name);
        if packaged.is_file() {
            return Some(packaged);
        }
    }
    let repo_binary = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|native_dir| {
            native_dir
                .join("resource-monitor/target/release")
                .join(binary_name)
        })?;
    repo_binary.is_file().then_some(repo_binary)
}

#[allow(dead_code)]
pub fn augmented_gui_path() -> String {
    augmented_gui_path_with_node(None)
}

pub fn augmented_gui_path_with_node(node_bin: Option<&Path>) -> String {
    let existing = std::env::var("PATH").ok();
    augmented_gui_path_with_node_and_existing(node_bin, existing.as_deref())
}

fn augmented_gui_path_with_node_and_existing(
    node_bin: Option<&Path>,
    existing_path: Option<&str>,
) -> String {
    let mut entries: Vec<PathBuf> = Vec::new();
    let push_unique = |entries: &mut Vec<PathBuf>, candidate: PathBuf| {
        if !candidate.as_os_str().is_empty() && !entries.contains(&candidate) {
            entries.push(candidate);
        }
    };

    if let Some(node_dir) = node_bin.and_then(Path::parent) {
        push_unique(&mut entries, node_dir.to_path_buf());
    }

    #[cfg(not(target_os = "windows"))]
    {
        for dir in [
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/opt/homebrew/sbin"),
            PathBuf::from("/usr/local/bin"),
        ] {
            push_unique(&mut entries, dir);
        }
        if let Some(home) = dirs::home_dir() {
            push_unique(&mut entries, home.join(".local/bin"));
            push_unique(&mut entries, home.join(".cargo/bin"));
        }
        if let Some(existing) = existing_path {
            for p in std::env::split_paths(existing) {
                push_unique(&mut entries, p);
            }
        }
        std::env::join_paths(entries)
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|_| "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin".to_string())
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            push_unique(&mut entries, PathBuf::from(program_files).join("nodejs"));
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            push_unique(
                &mut entries,
                PathBuf::from(local_app_data).join("Programs").join("nodejs"),
            );
        }
        if let Some(home) = dirs::home_dir() {
            push_unique(&mut entries, home.join(".local").join("bin"));
            push_unique(&mut entries, home.join(".cargo").join("bin"));
        }
        if let Some(existing) = existing_path {
            for p in std::env::split_paths(existing) {
                push_unique(&mut entries, p);
            }
        }
        std::env::join_paths(entries)
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|_| existing_path.unwrap_or_default().to_string())
    }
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

    #[test]
    fn node_binary_names_and_resource_monitor_match_os() {
        assert_eq!(node_binary_names_for_os(true), &["node.exe", "node"]);
        assert_eq!(node_binary_names_for_os(false), &["node"]);
        assert_eq!(
            resource_monitor_binary_name(true),
            "t3-resource-monitor.exe"
        );
        assert_eq!(resource_monitor_binary_name(false), "t3-resource-monitor");
    }

    #[test]
    fn expand_tilde_handles_windows_backslashes() {
        let home = Path::new(r"C:\Users\tester");
        assert_eq!(expand_tilde("~", home), PathBuf::from(r"C:\Users\tester"));
        assert_eq!(
            expand_tilde(r"~\projects\app", home),
            home.join(r"projects\app")
        );
        assert_eq!(
            expand_tilde(r"D:\workspace\t3code", home),
            PathBuf::from(r"D:\workspace\t3code")
        );
    }

    #[test]
    fn resolve_node_binary_prefers_bundled_server_node_when_override_unset() {
        let temp_root = std::env::temp_dir().join(format!(
            "orbis-paths-test-{}",
            std::process::id()
        ));
        let server_dir = temp_root.join("server");
        std::fs::create_dir_all(&server_dir).expect("create temp server dir");
        let bin_name = node_binary_names_for_os(cfg!(target_os = "windows"))[0];
        let bundled_node = server_dir.join(bin_name);
        std::fs::write(&bundled_node, b"stub").expect("write stub node binary");

        let resolved = resolve_node_binary_with_override(Some(&temp_root), None)
            .expect("resolve bundled node");
        assert_eq!(resolved, bundled_node);

        if std::env::var_os("T3CODE_NODE_BIN").is_none() {
            let public_resolved =
                resolve_node_binary(Some(&temp_root)).expect("resolve public bundled node");
            assert_eq!(public_resolved, bundled_node);
        }

        let _ = std::fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn augmented_gui_path_with_node_prepends_without_duplicating() {
        let node_dir = if cfg!(target_os = "windows") {
            PathBuf::from(r"C:\Program Files\Orbis\resources\server")
        } else {
            PathBuf::from("/opt/homebrew/bin")
        };
        let node_bin = node_dir.join(node_binary_names_for_os(cfg!(target_os = "windows"))[0]);
        let extra_dir = if cfg!(target_os = "windows") {
            PathBuf::from(r"C:\Windows\System32")
        } else {
            PathBuf::from("/usr/bin")
        };
        let existing = std::env::join_paths([&node_dir, &extra_dir])
            .expect("join test PATH")
            .to_string_lossy()
            .into_owned();

        let augmented = augmented_gui_path_with_node_and_existing(Some(&node_bin), Some(&existing));
        let parts: Vec<PathBuf> = std::env::split_paths(&augmented).collect();

        assert_eq!(parts.first(), Some(&node_dir));
        assert_eq!(parts.iter().filter(|p| *p == &node_dir).count(), 1);
        assert!(parts.contains(&extra_dir));

        let unique_dir = if cfg!(target_os = "windows") {
            PathBuf::from(r"C:\Orbis\custom-node-dir")
        } else {
            PathBuf::from("/tmp/orbis-custom-node-dir")
        };
        let unique_node =
            unique_dir.join(node_binary_names_for_os(cfg!(target_os = "windows"))[0]);
        let public_augmented = augmented_gui_path_with_node(Some(&unique_node));
        let public_parts: Vec<PathBuf> = std::env::split_paths(&public_augmented).collect();
        assert_eq!(public_parts.first(), Some(&unique_dir));
        assert_eq!(public_parts.iter().filter(|p| *p == &unique_dir).count(), 1);
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn login_shell_candidates_uses_zsh_on_macos_and_shell_then_sh_on_linux() {
        assert_eq!(
            login_shell_candidates(Some("/usr/bin/bash"), true),
            vec!["/bin/zsh".to_string()]
        );
        assert_eq!(
            login_shell_candidates(Some("  /usr/bin/bash  "), false),
            vec!["/usr/bin/bash".to_string(), "/bin/sh".to_string()]
        );
        assert_eq!(
            login_shell_candidates(None, false),
            vec!["/bin/sh".to_string()]
        );
        assert_eq!(
            login_shell_candidates(Some(""), false),
            vec!["/bin/sh".to_string()]
        );
        assert_eq!(
            login_shell_candidates(Some("/bin/sh"), false),
            vec!["/bin/sh".to_string()]
        );
    }
}
