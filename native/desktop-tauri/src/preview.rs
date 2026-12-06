use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use url::Url;

pub const MAX_PREVIEW_URL_CHARS: usize = 4096;
pub const MAX_PREVIEW_WINDOWS: usize = 16;
const MAX_PREVIEW_LABEL_SLUG_CHARS: usize = 48;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewWindowEntry {
    pub tab_id: String,
    pub label: String,
    pub url: String,
}

pub fn validate_preview_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Preview URL cannot be empty".to_string());
    }
    if trimmed.chars().count() > MAX_PREVIEW_URL_CHARS {
        return Err(format!(
            "Preview URL exceeds maximum length of {MAX_PREVIEW_URL_CHARS} characters"
        ));
    }

    let parsed = Url::parse(trimmed).map_err(|err| format!("Invalid preview URL: {err}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(format!(
                "Unsupported preview URL scheme '{scheme}'; only http and https are allowed"
            ));
        }
    }

    if parsed.as_str().chars().count() > MAX_PREVIEW_URL_CHARS {
        return Err(format!(
            "Preview URL exceeds maximum length of {MAX_PREVIEW_URL_CHARS} characters"
        ));
    }

    Ok(parsed)
}

pub fn preview_window_label(tab_id: &str) -> String {
    let mut slug = String::new();
    let mut last_was_dash = false;

    for ch in tab_id.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_was_dash = false;
        } else if ch == '_' {
            if !slug.is_empty() {
                slug.push('_');
                last_was_dash = false;
            }
        } else if (ch == '-' || ch.is_whitespace() || ch == '/' || ch == ':' || ch == '.')
            && !slug.is_empty()
            && !last_was_dash
        {
            slug.push('-');
            last_was_dash = true;
        }

        if slug.len() >= MAX_PREVIEW_LABEL_SLUG_CHARS {
            break;
        }
    }

    let trimmed_slug = slug.trim_matches(|c| c == '-' || c == '_');
    if trimmed_slug.is_empty() {
        "preview-main".to_string()
    } else {
        format!("preview-{trimmed_slug}")
    }
}

#[derive(Debug, Default)]
pub struct PreviewWindowRegistry {
    inner: Mutex<HashMap<String, PreviewWindowEntry>>,
}

impl PreviewWindowRegistry {
    pub fn upsert(&self, entry: PreviewWindowEntry) -> Result<PreviewWindowEntry, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Preview window registry mutex poisoned".to_string())?;

        if !guard.contains_key(&entry.label) && guard.len() >= MAX_PREVIEW_WINDOWS {
            return Err(format!(
                "Maximum number of preview windows ({MAX_PREVIEW_WINDOWS}) reached"
            ));
        }

        guard.insert(entry.label.clone(), entry.clone());
        Ok(entry)
    }

    pub fn remove(&self, tab_id: &str) -> Option<PreviewWindowEntry> {
        let label = preview_window_label(tab_id);
        self.remove_by_label(&label)
    }

    pub fn remove_by_label(&self, label: &str) -> Option<PreviewWindowEntry> {
        let Ok(mut guard) = self.inner.lock() else {
            return None;
        };
        guard.remove(label)
    }

    pub fn get(&self, tab_id: &str) -> Option<PreviewWindowEntry> {
        let label = preview_window_label(tab_id);
        let Ok(guard) = self.inner.lock() else {
            return None;
        };
        guard.get(&label).cloned()
    }

    pub fn list(&self) -> Vec<PreviewWindowEntry> {
        let Ok(guard) = self.inner.lock() else {
            return Vec::new();
        };
        let mut entries: Vec<PreviewWindowEntry> = guard.values().cloned().collect();
        entries.sort_by(|a, b| a.label.cmp(&b.label));
        entries
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_preview_url_filters_schemes_and_trims() {
        let http = validate_preview_url("  http://localhost:3000/app?tab=1  ")
            .expect("http url should pass");
        assert_eq!(http.as_str(), "http://localhost:3000/app?tab=1");

        let https = validate_preview_url("https://example.com/preview")
            .expect("https url should pass");
        assert_eq!(https.as_str(), "https://example.com/preview");

        assert!(validate_preview_url("javascript:alert(1)").is_err());
        assert!(validate_preview_url("file:///etc/passwd").is_err());
        assert!(validate_preview_url("data:text/html,<h1>hi</h1>").is_err());
        assert!(validate_preview_url("   ").is_err());
        assert!(validate_preview_url("not a valid url").is_err());
    }

    #[test]
    fn validate_preview_url_enforces_length_cap() {
        let prefix = "https://example.com/";
        let at_limit = format!("{prefix}{}", "a".repeat(MAX_PREVIEW_URL_CHARS - prefix.len()));
        assert_eq!(at_limit.chars().count(), MAX_PREVIEW_URL_CHARS);
        assert!(validate_preview_url(&at_limit).is_ok());

        let over_limit = format!("{at_limit}b");
        assert!(validate_preview_url(&over_limit).is_err());
    }

    #[test]
    fn preview_window_label_sanitizes_and_defaults() {
        assert_eq!(preview_window_label(""), "preview-main");
        assert_eq!(preview_window_label("   "), "preview-main");
        assert_eq!(preview_window_label("!!!@@@"), "preview-main");
        assert_eq!(preview_window_label("Tab_1/Dev:3000"), "preview-tab_1-dev-3000");

        let long_id = "A".repeat(120);
        let label = preview_window_label(&long_id);
        assert!(label.starts_with("preview-"));
        assert_eq!(label.len(), "preview-".len() + MAX_PREVIEW_LABEL_SLUG_CHARS);
    }

    #[test]
    fn registry_crud_and_capacity_enforcement() {
        let registry = PreviewWindowRegistry::default();

        for idx in 0..MAX_PREVIEW_WINDOWS {
            let tab_id = format!("tab-{idx}");
            let entry = PreviewWindowEntry {
                tab_id: tab_id.clone(),
                label: preview_window_label(&tab_id),
                url: format!("http://localhost:{}", 3000 + idx),
            };
            assert!(registry.upsert(entry).is_ok());
        }

        assert_eq!(registry.list().len(), MAX_PREVIEW_WINDOWS);

        // Updating an existing entry succeeds even when full.
        let updated = PreviewWindowEntry {
            tab_id: "tab-0".to_string(),
            label: preview_window_label("tab-0"),
            url: "http://localhost:4000".to_string(),
        };
        assert!(registry.upsert(updated).is_ok());
        assert_eq!(
            registry.get("tab-0").map(|e| e.url),
            Some("http://localhost:4000".to_string())
        );

        // Adding a new entry past capacity fails.
        let overflow = PreviewWindowEntry {
            tab_id: "tab-overflow".to_string(),
            label: preview_window_label("tab-overflow"),
            url: "http://localhost:9999".to_string(),
        };
        assert!(registry.upsert(overflow).is_err());

        // Removing frees a slot.
        let removed = registry.remove("tab-0");
        assert!(removed.is_some());
        assert!(registry.get("tab-0").is_none());
        assert_eq!(registry.list().len(), MAX_PREVIEW_WINDOWS - 1);
    }
}
