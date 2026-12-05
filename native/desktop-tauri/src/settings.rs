use std::fs;
use std::path::Path;

use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::paths::T3Paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSettingsDocument {
    #[serde(default = "default_true")]
    local_environment_enabled: bool,
}

fn default_true() -> bool {
    true
}

impl Default for DesktopSettingsDocument {
    fn default() -> Self {
        Self {
            local_environment_enabled: true,
        }
    }
}

pub fn read_client_settings(path: &Path) -> Result<Option<Value>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(format!(
                "Failed to read client settings at {}: {err}",
                path.display()
            ));
        }
    };

    let parsed: Value = serde_json::from_str(&raw).map_err(|err| {
        format!(
            "Failed to parse client settings JSON at {}: {err}",
            path.display()
        )
    })?;

    if let Some(obj) = parsed.as_object()
        && let Some(inner) = obj.get("settings")
        && inner.is_object()
    {
        return Ok(Some(inner.clone()));
    }

    if parsed.is_object() {
        return Ok(Some(parsed));
    }

    Ok(None)
}

pub fn write_client_settings(path: &Path, settings: &Value) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(settings)
        .map_err(|err| format!("Failed to serialize client settings: {err}"))?;
    atomic_write_string(path, &format!("{serialized}\n"))
}

pub fn extract_macos_backdrop_style(settings: Option<&Value>) -> String {
    settings
        .and_then(Value::as_object)
        .and_then(|obj| obj.get("macosBackdropStyle"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| "macos-glass".to_string())
}

pub fn read_connection_catalog(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(content) => {
            let trimmed = content.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(content))
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!(
            "Failed to read connection catalog at {}: {err}",
            path.display()
        )),
    }
}

pub fn write_connection_catalog(path: &Path, catalog: &str) -> Result<(), String> {
    atomic_write_string(path, catalog)
}

pub fn read_local_environment_enabled(paths: &T3Paths) -> bool {
    let raw = match fs::read_to_string(&paths.desktop_settings_path) {
        Ok(content) => content,
        Err(_) => return true,
    };
    serde_json::from_str::<DesktopSettingsDocument>(&raw)
        .map(|doc| doc.local_environment_enabled)
        .unwrap_or(true)
}

pub fn write_local_environment_enabled(paths: &T3Paths, enabled: bool) -> Result<(), String> {
    let doc = DesktopSettingsDocument {
        local_environment_enabled: enabled,
    };
    let serialized = serde_json::to_string_pretty(&doc)
        .map_err(|err| format!("Failed to serialize desktop settings: {err}"))?;
    atomic_write_string(&paths.desktop_settings_path, &format!("{serialized}\n"))
}

pub fn read_host_environment_id(paths: &T3Paths) -> Option<String> {
    let raw = fs::read_to_string(&paths.environment_id_path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn atomic_write_string(target_path: &Path, contents: &str) -> Result<(), String> {
    let resolved = fs::canonicalize(target_path).unwrap_or_else(|_| target_path.to_path_buf());
    let parent = resolved
        .parent()
        .ok_or_else(|| format!("Target path has no parent directory: {}", resolved.display()))?;
    fs::create_dir_all(parent).map_err(|err| {
        format!(
            "Failed to create directory {}: {err}",
            parent.display()
        )
    })?;

    let mut rand_bytes = [0u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut rand_bytes);
    let suffix = hex::encode(rand_bytes);
    let file_name = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let temp_path = parent.join(format!("{file_name}.{}.{suffix}.tmp", std::process::id()));

    fs::write(&temp_path, contents).map_err(|err| {
        format!(
            "Failed to write temporary file {}: {err}",
            temp_path.display()
        )
    })?;

    if let Err(err) = fs::rename(&temp_path, &resolved) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!(
            "Failed to replace {}: {err}",
            resolved.display()
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn client_settings_round_trip_and_missing_file() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let settings_path = temp_dir.join("client-settings.json");
        assert!(read_client_settings(&settings_path).unwrap().is_none());

        let payload = json!({
            "macosBackdropStyle": "macos-hud",
            "theme": "dark"
        });
        write_client_settings(&settings_path, &payload).unwrap();

        let read_back = read_client_settings(&settings_path).unwrap().unwrap();
        assert_eq!(read_back, payload);
        assert_eq!(
            extract_macos_backdrop_style(Some(&read_back)),
            "macos-hud"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn client_settings_unwraps_legacy_envelope() {
        let temp_dir = std::env::temp_dir().join(format!(
            "t3-tauri-legacy-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let settings_path = temp_dir.join("client-settings.json");
        fs::write(
            &settings_path,
            r#"{"settings":{"theme":"light","macosBackdropStyle":"off"}}"#,
        )
        .unwrap();

        let decoded = read_client_settings(&settings_path).unwrap().unwrap();
        assert_eq!(decoded["theme"], "light");
        assert_eq!(extract_macos_backdrop_style(Some(&decoded)), "off");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn extract_macos_backdrop_style_handles_custom_image_and_ambient() {
        let custom_image = json!({
            "macosBackdropStyle": "custom-image",
            "macosBackdropBlur": 24
        });
        assert_eq!(
            extract_macos_backdrop_style(Some(&custom_image)),
            "custom-image"
        );

        let ambient = json!({
            "macosBackdropStyle": "ambient"
        });
        assert_eq!(extract_macos_backdrop_style(Some(&ambient)), "ambient");

        assert_eq!(extract_macos_backdrop_style(None), "macos-glass");
    }
}
