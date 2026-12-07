const MAX_TITLE_CHARS: usize = 200;
const MAX_BODY_CHARS: usize = 500;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn escape_applescript_text(input: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(input.len().min(max_chars));
    for ch in input.chars().take(max_chars) {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            '\t' => out.push(' '),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(target_os = "linux")]
fn truncate_chars(input: &str, max_chars: usize) -> String {
    input
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .take(max_chars)
        .collect()
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn format_macos_notification_script(title: &str, body: &str) -> String {
    let title_esc = escape_applescript_text(title, MAX_TITLE_CHARS);
    let body_esc = escape_applescript_text(body, MAX_BODY_CHARS);
    format!(r#"display notification "{body_esc}" with title "{title_esc}""#)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn escape_xml_text(input: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(input.len().min(max_chars));
    for ch in input.chars().take(max_chars) {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\n' | '\t' => out.push(ch),
            '\r' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn format_windows_toast_script(title: &str, body: &str) -> String {
    let title_xml = escape_xml_text(title, MAX_TITLE_CHARS);
    let body_xml = escape_xml_text(body, MAX_BODY_CHARS);
    let xml = format!(
        r#"<toast><visual><binding template="ToastText02"><text id="1">{title_xml}</text><text id="2">{body_xml}</text></binding></visual></toast>"#
    );
    let ps_xml = xml.replace('\'', "''");
    format!(
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null; $xml = New-Object Windows.Data.Xml.Dom.XmlDocument; $xml.LoadXml('{ps_xml}'); $toast = [Windows.UI.Notifications.ToastNotification]::new($xml); [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('com.t3tools.t3code.tauri').Show($toast)"
    )
}

pub fn send_os_notification(title: &str, body: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let script = format_macos_notification_script(title, body);
        match std::process::Command::new("osascript")
            .args(["-e", &script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .output()
        {
            Ok(output) if output.status.success() => Ok(()),
            Ok(output) => {
                let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
                if err.is_empty() {
                    Err(format!("osascript exited with status {}", output.status))
                } else {
                    Err(err)
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    }

    #[cfg(target_os = "linux")]
    {
        let truncated_title = truncate_chars(title, MAX_TITLE_CHARS);
        let truncated_body = truncate_chars(body, MAX_BODY_CHARS);
        match std::process::Command::new("notify-send")
            .args([truncated_title.as_str(), truncated_body.as_str()])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .output()
        {
            Ok(output) if output.status.success() => Ok(()),
            Ok(output) => {
                let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
                if err.is_empty() {
                    Err(format!("notify-send exited with status {}", output.status))
                } else {
                    Err(err)
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let script = format_windows_toast_script(title, body);
        match std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &script,
            ])
            .creation_flags(0x0800_0000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .output()
        {
            Ok(output) if output.status.success() => Ok(()),
            Ok(output) => {
                let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
                if err.is_empty() {
                    Err(format!("powershell.exe exited with status {}", output.status))
                } else {
                    Err(err)
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (title, body);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_escapes_quotes_backslashes_and_newlines() {
        let script = format_macos_notification_script(
            r#"Alert "Main"\C:"#,
            "Line 1\nLine 2\r\n\" & do shell script \"id\"",
        );
        assert_eq!(
            script,
            r#"display notification "Line 1\nLine 2\n\" & do shell script \"id\"" with title "Alert \"Main\"\\C:""#
        );
        assert!(!script.contains('\n'));
        assert!(!script.contains('\r'));
    }

    #[test]
    fn format_truncates_overly_long_inputs() {
        let long_title = "t".repeat(MAX_TITLE_CHARS + 50);
        let long_body = "b".repeat(MAX_BODY_CHARS + 100);
        let script = format_macos_notification_script(&long_title, &long_body);

        let expected_title = "t".repeat(MAX_TITLE_CHARS);
        let expected_body = "b".repeat(MAX_BODY_CHARS);
        assert_eq!(
            script,
            format!(r#"display notification "{expected_body}" with title "{expected_title}""#)
        );
    }

    #[test]
    fn windows_toast_script_escapes_xml_powershell_quotes_and_strips_controls() {
        let script = format_windows_toast_script(
            "Build <Done> & 'Ready'",
            "Line 1\r\nLine 2\t\"quoted\" \x07bell",
        );
        assert!(script.starts_with(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;"
        ));
        assert!(script.contains("<text id=\"1\">Build &lt;Done&gt; &amp; &apos;Ready&apos;</text>"));
        assert!(script.contains("<text id=\"2\">Line 1\nLine 2\t&quot;quoted&quot; bell</text>"));
        assert!(!script.contains('\r'));
        assert!(!script.contains('\x07'));
    }

    #[test]
    fn windows_toast_script_truncates_long_title_and_body() {
        let long_title = "t".repeat(MAX_TITLE_CHARS + 50);
        let long_body = "b".repeat(MAX_BODY_CHARS + 100);
        let script = format_windows_toast_script(&long_title, &long_body);

        let expected_title = "t".repeat(MAX_TITLE_CHARS);
        let expected_body = "b".repeat(MAX_BODY_CHARS);
        assert!(script.contains(&format!("<text id=\"1\">{expected_title}</text>")));
        assert!(script.contains(&format!("<text id=\"2\">{expected_body}</text>")));
    }
}
