use serde::{Deserialize, Serialize};
use url::Url;

const MAX_TITLE_CHARS: usize = 200;
const MAX_BODY_CHARS: usize = 500;
const MAX_ACTIONS: usize = 4;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const MAX_ACTION_LABEL_CHARS: usize = 64;
const MAX_ACTION_URL_CHARS: usize = 2048;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationAction {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationActions {
    #[serde(default)]
    pub approve_url: Option<String>,
    #[serde(default)]
    pub deny_url: Option<String>,
    #[serde(default)]
    pub approve_label: Option<String>,
    #[serde(default)]
    pub deny_label: Option<String>,
    #[serde(default)]
    pub items: Vec<NotificationAction>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRequest {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub actions: Option<NotificationActions>,
}

pub fn validate_notification_action_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_ACTION_URL_CHARS {
        return Err("Notification action URL is empty or exceeds maximum length".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err("Notification action URL contains invalid whitespace or control characters".to_string());
    }
    let parsed = Url::parse(trimmed)
        .map_err(|err| format!("Notification action URL is invalid: {err}"))?;
    if !matches!(parsed.scheme(), "orbis" | "t3code") {
        return Err(format!(
            "Unsupported notification action URL scheme '{}'; only orbis:// and t3code:// are allowed",
            parsed.scheme()
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Notification action URL must not contain embedded credentials".to_string());
    }
    let normalized = parsed.to_string();
    if normalized.len() > MAX_ACTION_URL_CHARS {
        return Err("Notification action URL exceeds maximum length".to_string());
    }
    Ok(normalized)
}

pub fn resolve_notification_actions(
    actions: Option<&NotificationActions>,
) -> Result<Vec<NotificationAction>, String> {
    let Some(actions) = actions else {
        return Ok(Vec::new());
    };
    let mut resolved = Vec::new();
    if let Some(raw_approve) = actions
        .approve_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let label = actions
            .approve_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Approve")
            .to_string();
        resolved.push(NotificationAction {
            label,
            url: validate_notification_action_url(raw_approve)?,
        });
    }
    if let Some(raw_deny) = actions
        .deny_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let label = actions
            .deny_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Deny")
            .to_string();
        resolved.push(NotificationAction {
            label,
            url: validate_notification_action_url(raw_deny)?,
        });
    }
    for item in &actions.items {
        if resolved.len() >= MAX_ACTIONS {
            break;
        }
        let url = validate_notification_action_url(&item.url)?;
        let label = item.label.trim();
        resolved.push(NotificationAction {
            label: if label.is_empty() {
                "Open".to_string()
            } else {
                label.to_string()
            },
            url,
        });
    }
    resolved.truncate(MAX_ACTIONS);
    Ok(resolved)
}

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

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn format_windows_toast_script_with_actions(
    title: &str,
    body: &str,
    actions: &[NotificationAction],
) -> Result<String, String> {
    if actions.is_empty() {
        return Ok(format_windows_toast_script(title, body));
    }

    let title_xml = escape_xml_text(title, MAX_TITLE_CHARS);
    let body_xml = escape_xml_text(body, MAX_BODY_CHARS);
    let mut actions_xml = String::new();
    for action in actions.iter().take(MAX_ACTIONS) {
        let validated_url = validate_notification_action_url(&action.url)?;
        let label_raw = escape_xml_text(action.label.trim(), MAX_ACTION_LABEL_CHARS);
        let label_xml = if label_raw.is_empty() {
            "Open".to_string()
        } else {
            label_raw
        };
        let url_xml = escape_xml_text(&validated_url, MAX_ACTION_URL_CHARS);
        actions_xml.push_str(&format!(
            r#"<action content="{label_xml}" arguments="{url_xml}" activationType="protocol"/>"#
        ));
    }

    let xml = format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>{title_xml}</text><text>{body_xml}</text></binding></visual><actions>{actions_xml}</actions></toast>"#
    );
    let ps_xml = xml.replace('\'', "''");
    Ok(format!(
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null; $xml = New-Object Windows.Data.Xml.Dom.XmlDocument; $xml.LoadXml('{ps_xml}'); $toast = [Windows.UI.Notifications.ToastNotification]::new($xml); [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('com.t3tools.t3code.tauri').Show($toast)"
    ))
}

#[allow(dead_code)]
pub fn send_os_notification(title: &str, body: &str) -> Result<(), String> {
    send_os_notification_request(&NotificationRequest {
        title: title.to_string(),
        body: body.to_string(),
        actions: None,
    })
}

pub fn send_os_notification_request(request: &NotificationRequest) -> Result<(), String> {
    let resolved_actions = resolve_notification_actions(request.actions.as_ref())?;
    let title = request.title.as_str();
    let body = request.body.as_str();

    #[cfg(target_os = "macos")]
    {
        let _ = &resolved_actions;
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
        let _ = &resolved_actions;
        let truncated_title = truncate_chars(title, MAX_TITLE_CHARS);
        let truncated_body = truncate_chars(body, MAX_BODY_CHARS);
        match std::process::Command::new("notify-send")
            .args(["--", truncated_title.as_str(), truncated_body.as_str()])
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

        let script = format_windows_toast_script_with_actions(title, body, &resolved_actions)?;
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
        let _ = (title, body, resolved_actions);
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

    #[test]
    fn validate_notification_action_url_allows_only_orbis_and_t3code_schemes() {
        assert_eq!(
            validate_notification_action_url("  orbis://approval/approve?id=42&mode=safe  ")
                .expect("orbis URL should validate"),
            "orbis://approval/approve?id=42&mode=safe"
        );
        assert_eq!(
            validate_notification_action_url("t3code://approval/deny?id=42")
                .expect("t3code URL should validate"),
            "t3code://approval/deny?id=42"
        );

        assert!(validate_notification_action_url("").is_err());
        assert!(validate_notification_action_url("https://example.com").is_err());
        assert!(validate_notification_action_url("http://127.0.0.1:3773").is_err());
        assert!(validate_notification_action_url("javascript:alert(1)").is_err());
        assert!(validate_notification_action_url("file:///etc/passwd").is_err());
        assert!(validate_notification_action_url("ms-msdt:/id").is_err());
        assert!(validate_notification_action_url("orbis://user:pass@host/path").is_err());
        assert!(validate_notification_action_url("orbis://open\n;calc.exe").is_err());
        assert!(validate_notification_action_url("orbis://open with space").is_err());
    }

    #[test]
    fn windows_toast_script_with_actions_renders_escaped_protocol_actions_and_rejects_bad_urls() {
        let actions = vec![
            NotificationAction {
                label: "Approve & <Run> 'Now'".to_string(),
                url: "orbis://approval?id=1&token=abc".to_string(),
            },
            NotificationAction {
                label: "Deny".to_string(),
                url: "t3code://approval/deny?id=1".to_string(),
            },
        ];

        let script = format_windows_toast_script_with_actions("Title", "Body", &actions)
            .expect("valid actions should render toast script");
        assert!(script.contains(r#"<binding template="ToastGeneric">"#));
        assert!(script.contains(
            r#"<actions><action content="Approve &amp; &lt;Run&gt; &apos;Now&apos;" arguments="orbis://approval?id=1&amp;token=abc" activationType="protocol"/><action content="Deny" arguments="t3code://approval/deny?id=1" activationType="protocol"/></actions>"#
        ));

        let bad_actions = vec![NotificationAction {
            label: "Evil".to_string(),
            url: "https://evil.example/steal".to_string(),
        }];
        assert!(format_windows_toast_script_with_actions("Title", "Body", &bad_actions).is_err());
    }

    #[test]
    fn notification_request_deserializes_with_and_without_actions() {
        let legacy: NotificationRequest =
            serde_json::from_str(r#"{"title":"Done","body":"Finished"}"#)
                .expect("legacy payload without actions should deserialize");
        assert_eq!(legacy.title, "Done");
        assert_eq!(legacy.body, "Finished");
        assert_eq!(legacy.actions, None);

        let with_actions: NotificationRequest = serde_json::from_str(
            r#"{"title":"Approve?","body":"Run tool","actions":{"approveUrl":"orbis://approve/1","denyUrl":"t3code://deny/1"}}"#,
        )
        .expect("payload with actions should deserialize");
        let resolved = resolve_notification_actions(with_actions.actions.as_ref())
            .expect("valid action URLs should resolve");
        assert_eq!(resolved.len(), 2);
        assert_eq!(resolved[0].label, "Approve");
        assert_eq!(resolved[0].url, "orbis://approve/1");
        assert_eq!(resolved[1].label, "Deny");
        assert_eq!(resolved[1].url, "t3code://deny/1");
    }
}
