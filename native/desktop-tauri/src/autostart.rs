use std::path::Path;

pub const MINIMIZED_TO_TRAY_ARG: &str = "--minimized-to-tray";

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub fn escape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn escape_desktop_exec_quoted(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '$' => out.push_str("\\$"),
            '`' => out.push_str("\\`"),
            other => out.push(other),
        }
    }
    out
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub fn build_macos_plist(exe_path: &Path) -> String {
    let exe_escaped = escape_xml(&exe_path.to_string_lossy());
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
\t<key>Label</key>\n\
\t<string>com.orbis.desktop</string>\n\
\t<key>ProgramArguments</key>\n\
\t<array>\n\
\t\t<string>{exe_escaped}</string>\n\
\t\t<string>{MINIMIZED_TO_TRAY_ARG}</string>\n\
\t</array>\n\
\t<key>RunAtLoad</key>\n\
\t<true/>\n\
</dict>\n\
</plist>\n"
    )
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub fn build_linux_desktop_entry(exe_path: &Path) -> String {
    let exe_escaped = escape_desktop_exec_quoted(&exe_path.to_string_lossy());
    format!(
        "[Desktop Entry]\n\
Type=Application\n\
Version=1.0\n\
Name=Orbis\n\
Comment=Orbis Desktop\n\
Exec=\"{exe_escaped}\" {MINIMIZED_TO_TRAY_ARG}\n\
Terminal=false\n\
X-GNOME-Autostart-enabled=true\n"
    )
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub fn build_windows_run_value(exe_path: &Path) -> String {
    format!("\"{}\" {MINIMIZED_TO_TRAY_ARG}", exe_path.display())
}

#[cfg(target_os = "macos")]
mod platform {
    use std::fs;
    use std::path::{Path, PathBuf};

    use super::build_macos_plist;

    fn plist_path() -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| "Could not determine HOME directory for LaunchAgent.".to_string())?;
        Ok(home
            .join("Library")
            .join("LaunchAgents")
            .join("com.orbis.desktop.plist"))
    }

    pub fn is_enabled() -> bool {
        plist_path().is_ok_and(|path| path.is_file())
    }

    pub fn set_enabled(enabled: bool, exe_path: &Path) -> Result<(), String> {
        let path = plist_path()?;
        if enabled {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|err| {
                    format!(
                        "Failed to create LaunchAgents directory {}: {err}",
                        parent.display()
                    )
                })?;
            }
            let plist = build_macos_plist(exe_path);
            fs::write(&path, plist).map_err(|err| {
                format!("Failed to write LaunchAgent plist {}: {err}", path.display())
            })?;
        } else if let Err(err) = fs::remove_file(&path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            return Err(format!(
                "Failed to remove LaunchAgent plist {}: {err}",
                path.display()
            ));
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    use super::build_windows_run_value;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const RUN_KEY_PATH: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    const RUN_VALUE_NAME: &str = "Orbis";

    pub fn is_enabled() -> bool {
        Command::new("reg")
            .args(["query", RUN_KEY_PATH, "/v", RUN_VALUE_NAME])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    pub fn set_enabled(enabled: bool, exe_path: &Path) -> Result<(), String> {
        if enabled {
            let value_data = build_windows_run_value(exe_path);
            let output = Command::new("reg")
                .args([
                    "add",
                    RUN_KEY_PATH,
                    "/v",
                    RUN_VALUE_NAME,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &value_data,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|err| format!("Failed to invoke reg.exe: {err}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(if stderr.is_empty() {
                    "Failed to register Windows startup entry.".to_string()
                } else {
                    format!("Failed to register Windows startup entry: {stderr}")
                });
            }
        } else if is_enabled() {
            let output = Command::new("reg")
                .args(["delete", RUN_KEY_PATH, "/v", RUN_VALUE_NAME, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|err| format!("Failed to invoke reg.exe: {err}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(if stderr.is_empty() {
                    "Failed to remove Windows startup entry.".to_string()
                } else {
                    format!("Failed to remove Windows startup entry: {stderr}")
                });
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs;
    use std::path::{Path, PathBuf};

    use super::build_linux_desktop_entry;

    fn desktop_entry_path() -> Result<PathBuf, String> {
        let config_dir = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|v| !v.is_empty())
                    .map(|home| PathBuf::from(home).join(".config"))
            })
            .ok_or_else(|| "Could not determine config directory for autostart.".to_string())?;
        Ok(config_dir.join("autostart").join("orbis.desktop"))
    }

    pub fn is_enabled() -> bool {
        desktop_entry_path().is_ok_and(|path| path.is_file())
    }

    pub fn set_enabled(enabled: bool, exe_path: &Path) -> Result<(), String> {
        let path = desktop_entry_path()?;
        if enabled {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|err| {
                    format!(
                        "Failed to create autostart directory {}: {err}",
                        parent.display()
                    )
                })?;
            }
            let contents = build_linux_desktop_entry(exe_path);
            fs::write(&path, contents).map_err(|err| {
                format!("Failed to write autostart entry {}: {err}", path.display())
            })?;
        } else if let Err(err) = fs::remove_file(&path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            return Err(format!(
                "Failed to remove autostart entry {}: {err}",
                path.display()
            ));
        }
        Ok(())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod platform {
    use std::path::Path;

    pub fn is_enabled() -> bool {
        false
    }

    pub fn set_enabled(enabled: bool, _exe_path: &Path) -> Result<(), String> {
        if enabled {
            Err("Launch at login is unsupported on this platform.".to_string())
        } else {
            Ok(())
        }
    }
}

pub fn is_enabled() -> bool {
    platform::is_enabled()
}

pub fn set_enabled(enabled: bool, exe_path: &Path) -> Result<(), String> {
    platform::set_enabled(enabled, exe_path)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn escape_xml_escapes_all_reserved_characters() {
        assert_eq!(
            escape_xml(r#"A & B <tag attr="1" alt='2'>"#),
            "A &amp; B &lt;tag attr=&quot;1&quot; alt=&apos;2&apos;&gt;"
        );
    }

    #[test]
    fn build_macos_plist_includes_launch_agent_fields_and_escapes_path() {
        let exe = PathBuf::from("/Applications/Orbis & Co/Orbis<1>.app/Contents/MacOS/Orbis");
        let plist = build_macos_plist(&exe);
        assert!(plist.contains("<key>Label</key>\n\t<string>com.orbis.desktop</string>"));
        assert!(plist.contains("<key>RunAtLoad</key>\n\t<true/>"));
        assert!(plist.contains(
            "<string>/Applications/Orbis &amp; Co/Orbis&lt;1&gt;.app/Contents/MacOS/Orbis</string>"
        ));
        assert!(plist.contains("<string>--minimized-to-tray</string>"));
    }

    #[test]
    fn build_linux_desktop_entry_formats_and_escapes_exec_path() {
        let exe = PathBuf::from(r#"/opt/orbis "dev"/bin/$orbis"#);
        let desktop = build_linux_desktop_entry(&exe);
        assert!(desktop.starts_with("[Desktop Entry]\n"));
        assert!(desktop.contains("Type=Application\n"));
        assert!(desktop.contains("Name=Orbis\n"));
        assert!(desktop.contains(r#"Exec="/opt/orbis \"dev\"/bin/\$orbis" --minimized-to-tray"#));
        assert!(desktop.contains("X-GNOME-Autostart-enabled=true\n"));
    }

    #[test]
    fn build_windows_run_value_quotes_executable_with_minimized_arg() {
        let exe = PathBuf::from(r"C:\Program Files\Orbis\Orbis.exe");
        assert_eq!(
            build_windows_run_value(&exe),
            r#""C:\Program Files\Orbis\Orbis.exe" --minimized-to-tray"#
        );
    }
}
