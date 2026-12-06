use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use url::Url;

pub const MAX_PREVIEW_URL_CHARS: usize = 4096;
pub const MAX_PREVIEW_WINDOWS: usize = 16;
pub const MAX_PREVIEW_DIAGNOSTIC_ENTRIES: usize = 25;
pub const MAX_PREVIEW_DIAGNOSTIC_CHARS: usize = 500;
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

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDiagnosticsSnapshot {
    pub console_errors: Vec<String>,
    pub failed_requests: Vec<String>,
}

#[derive(Debug, Default)]
pub struct PreviewDiagnosticsRegistry {
    inner: Mutex<HashMap<String, PreviewDiagnosticsSnapshot>>,
}

impl PreviewDiagnosticsRegistry {
    pub fn record(&self, tab_id: &str, kind: &str, message: &str) {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return;
        }
        let normalized: String = trimmed.chars().take(MAX_PREVIEW_DIAGNOSTIC_CHARS).collect();
        let label = preview_window_label(tab_id);

        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let snapshot = guard.entry(label).or_default();
        let bucket = if kind == "network" {
            &mut snapshot.failed_requests
        } else {
            &mut snapshot.console_errors
        };

        if bucket.iter().any(|existing| existing == &normalized) {
            return;
        }
        if bucket.len() >= MAX_PREVIEW_DIAGNOSTIC_ENTRIES {
            bucket.remove(0);
        }
        bucket.push(normalized);
    }

    pub fn get(&self, tab_id: &str) -> PreviewDiagnosticsSnapshot {
        let label = preview_window_label(tab_id);
        let Ok(guard) = self.inner.lock() else {
            return PreviewDiagnosticsSnapshot::default();
        };
        guard.get(&label).cloned().unwrap_or_default()
    }

    pub fn clear(&self, tab_id: &str) {
        let label = preview_window_label(tab_id);
        self.remove_by_label(&label);
    }

    pub fn remove_by_label(&self, label: &str) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        guard.remove(label);
    }
}

pub fn build_preview_diagnostics_init_script(tab_id: &str) -> String {
    let tab_id_literal = serde_json::to_string(tab_id).unwrap_or_else(|_| "\"main\"".to_string());
    let template = r#"(() => {
  try {
    if (typeof window === "undefined" || window.__ORBIS_TAURI_DIAG_INSTALLED__) return;
    window.__ORBIS_TAURI_DIAG_INSTALLED__ = true;

    const tabId = __TAB_ID__;
    const formatArg = (arg) => {
      if (typeof arg === "string") return arg;
      if (arg instanceof Error) {
        return arg.stack || `${arg.name}: ${arg.message}`;
      }
      if (arg === null || typeof arg !== "object") return String(arg);
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    };

    const report = (kind, message) => {
      try {
        const text = typeof message === "string" ? message.trim() : String(message ?? "").trim();
        if (!text) return;
        const promise = window.__TAURI_INTERNALS__?.invoke("record_preview_diagnostic", {
          tabId,
          kind,
          message: text,
        });
        if (promise && typeof promise.catch === "function") {
          promise.catch(() => {});
        }
      } catch {}
    };

    if (typeof console !== "undefined" && typeof console.error === "function") {
      const origConsoleError = console.error;
      console.error = function (...args) {
        try {
          const msg = args.map(formatArg).join(" ").trim();
          if (msg) report("console", msg);
        } catch {}
        return Reflect.apply(origConsoleError, this, args);
      };
    }

    window.addEventListener("error", (event) => {
      try {
        if (!event) return;
        const err = event.error;
        const base =
          err instanceof Error
            ? err.stack || `${err.name}: ${err.message}`
            : event.message || "Uncaught error";
        const loc = event.filename
          ? ` (${event.filename}${event.lineno ? `:${event.lineno}${event.colno ? `:${event.colno}` : ""}` : ""})`
          : "";
        report("console", `${base}${loc}`);
      } catch {}
    });

    window.addEventListener("unhandledrejection", (event) => {
      try {
        const reason = event ? event.reason : undefined;
        const msg =
          reason instanceof Error
            ? reason.stack || `${reason.name}: ${reason.message}`
            : formatArg(reason);
        report("console", msg ? `Unhandled rejection: ${msg}` : "Unhandled promise rejection");
      } catch {}
    });

    const resolveFetchTarget = (input, init) => {
      let method =
        (init && init.method) ||
        (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET");
      method = String(method || "GET").toUpperCase();
      let reqUrl = "";
      if (typeof input === "string") {
        reqUrl = input;
      } else if (typeof URL !== "undefined" && input instanceof URL) {
        reqUrl = input.href;
      } else if (typeof Request !== "undefined" && input instanceof Request) {
        reqUrl = input.url;
      } else if (input && typeof input.url === "string") {
        reqUrl = input.url;
      } else {
        reqUrl = String(input ?? "");
      }
      return { method, reqUrl };
    };

    if (typeof window.fetch === "function") {
      const origFetch = window.fetch;
      window.fetch = function (input, init) {
        const { method, reqUrl } = resolveFetchTarget(input, init);
        return Reflect.apply(origFetch, window, arguments).then(
          (response) => {
            try {
              if (response && typeof response.status === "number" && response.status >= 400) {
                const targetUrl = reqUrl || response.url || "(unknown)";
                report("network", `${method} ${targetUrl} -> HTTP ${response.status}`);
              }
            } catch {}
            return response;
          },
          (err) => {
            try {
              const errMsg = err instanceof Error ? err.message : String(err ?? "Network error");
              report("network", `${method} ${reqUrl || "(unknown)"} failed: ${errMsg}`);
            } catch {}
            throw err;
          },
        );
      };
    }

    if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, url) {
        try {
          this.__orbisDiagMethod = String(method || "GET").toUpperCase();
          this.__orbisDiagUrl = String(url ?? "");
        } catch {}
        return Reflect.apply(origOpen, this, arguments);
      };
      XMLHttpRequest.prototype.send = function () {
        try {
          if (!this.__orbisDiagBound) {
            this.__orbisDiagBound = true;
            this.addEventListener("load", () => {
              try {
                if (typeof this.status === "number" && this.status >= 400) {
                  const method = this.__orbisDiagMethod || "GET";
                  const reqUrl = this.responseURL || this.__orbisDiagUrl || "(unknown)";
                  report("network", `${method} ${reqUrl} -> HTTP ${this.status}`);
                }
              } catch {}
            });
            this.addEventListener("error", () => {
              try {
                const method = this.__orbisDiagMethod || "GET";
                const reqUrl = this.responseURL || this.__orbisDiagUrl || "(unknown)";
                report("network", `${method} ${reqUrl} failed: XMLHttpRequest error`);
              } catch {}
            });
          }
        } catch {}
        return Reflect.apply(origSend, this, arguments);
      };
    }
  } catch {}
})();"#;
    template.replace("__TAB_ID__", &tab_id_literal)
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

    #[test]
    fn diagnostics_registry_deduplicates_routes_and_ignores_empty() {
        let registry = PreviewDiagnosticsRegistry::default();

        registry.record("tab-1", "console", "   ");
        registry.record("tab-1", "network", "\n\t");
        registry.record("tab-1", "console", "  TypeError: boom  ");
        registry.record("tab-1", "console", "TypeError: boom");
        registry.record("tab-1", "custom", "Fallback console error");
        registry.record("tab-1", "network", "GET /api/fail -> HTTP 500");
        registry.record("tab-1", "network", "  GET /api/fail -> HTTP 500  ");

        let snapshot = registry.get("tab-1");
        assert_eq!(
            snapshot,
            PreviewDiagnosticsSnapshot {
                console_errors: vec![
                    "TypeError: boom".to_string(),
                    "Fallback console error".to_string(),
                ],
                failed_requests: vec!["GET /api/fail -> HTTP 500".to_string()],
            }
        );

        let serialized = serde_json::to_value(&snapshot).expect("snapshot should serialize");
        assert_eq!(
            serialized,
            serde_json::json!({
                "consoleErrors": ["TypeError: boom", "Fallback console error"],
                "failedRequests": ["GET /api/fail -> HTTP 500"],
            })
        );
    }

    #[test]
    fn diagnostics_registry_evicts_oldest_after_max_entries() {
        let registry = PreviewDiagnosticsRegistry::default();

        for idx in 0..(MAX_PREVIEW_DIAGNOSTIC_ENTRIES + 5) {
            registry.record("tab-evict", "console", &format!("console-{idx}"));
            registry.record("tab-evict", "network", &format!("network-{idx}"));
        }

        let snapshot = registry.get("tab-evict");
        assert_eq!(snapshot.console_errors.len(), MAX_PREVIEW_DIAGNOSTIC_ENTRIES);
        assert_eq!(snapshot.failed_requests.len(), MAX_PREVIEW_DIAGNOSTIC_ENTRIES);
        assert_eq!(snapshot.console_errors.first().map(String::as_str), Some("console-5"));
        assert_eq!(
            snapshot.console_errors.last().map(String::as_str),
            Some("console-29")
        );
        assert_eq!(snapshot.failed_requests.first().map(String::as_str), Some("network-5"));
        assert_eq!(
            snapshot.failed_requests.last().map(String::as_str),
            Some("network-29")
        );
    }

    #[test]
    fn diagnostics_registry_truncates_utf8_safely() {
        let registry = PreviewDiagnosticsRegistry::default();
        let long_utf8 = "🔥".repeat(MAX_PREVIEW_DIAGNOSTIC_CHARS + 20);

        registry.record("tab-utf8", "console", &long_utf8);
        let snapshot = registry.get("tab-utf8");
        assert_eq!(snapshot.console_errors.len(), 1);
        assert_eq!(
            snapshot.console_errors[0].chars().count(),
            MAX_PREVIEW_DIAGNOSTIC_CHARS
        );
        assert_eq!(
            snapshot.console_errors[0],
            "🔥".repeat(MAX_PREVIEW_DIAGNOSTIC_CHARS)
        );
    }

    #[test]
    fn diagnostics_registry_clear_and_remove_by_label() {
        let registry = PreviewDiagnosticsRegistry::default();
        registry.record("tab-a", "console", "Error A");
        registry.record("tab-b", "network", "GET /b -> HTTP 502");

        registry.clear("tab-a");
        assert_eq!(registry.get("tab-a"), PreviewDiagnosticsSnapshot::default());
        assert_eq!(
            registry.get("tab-b").failed_requests,
            vec!["GET /b -> HTTP 502".to_string()]
        );

        registry.remove_by_label(&preview_window_label("tab-b"));
        assert_eq!(registry.get("tab-b"), PreviewDiagnosticsSnapshot::default());
    }

    #[test]
    fn build_preview_diagnostics_init_script_escapes_tab_id_and_hooks_apis() {
        let malicious_tab_id = "tab-\"quoted\"-'single'\\slash\nline";
        let script = build_preview_diagnostics_init_script(malicious_tab_id);

        assert!(script.contains("__ORBIS_TAURI_DIAG_INSTALLED__"));
        assert!(script.contains("record_preview_diagnostic"));
        assert!(script.contains("console.error"));
        assert!(script.contains("unhandledrejection"));
        assert!(script.contains("window.fetch"));
        assert!(script.contains("XMLHttpRequest"));

        let expected_literal = serde_json::to_string(malicious_tab_id).unwrap();
        assert!(script.contains(&format!("const tabId = {expected_literal};")));
    }
}
