const MAX_TITLE_CHARS: usize = 200;
const MAX_BODY_CHARS: usize = 500;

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

pub fn format_macos_notification_script(title: &str, body: &str) -> String {
    let title_esc = escape_applescript_text(title, MAX_TITLE_CHARS);
    let body_esc = escape_applescript_text(body, MAX_BODY_CHARS);
    format!(r#"display notification "{body_esc}" with title "{title_esc}""#)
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

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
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
}
