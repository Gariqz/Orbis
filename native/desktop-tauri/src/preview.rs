use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use url::Url;

pub const MAX_PREVIEW_URL_CHARS: usize = 4096;
pub const MAX_PREVIEW_WINDOWS: usize = 6;
pub const MAX_PREVIEW_DIAGNOSTIC_ENTRIES: usize = 25;
pub const MAX_PREVIEW_DIAGNOSTIC_CHARS: usize = 500;
pub const MAX_PREVIEW_TAB_ID_CHARS: usize = 256;
pub const MAX_PICKED_ELEMENT_TAG_CHARS: usize = 64;
pub const MAX_PICKED_ELEMENT_TITLE_CHARS: usize = 512;
pub const MAX_PICKED_ELEMENT_SELECTOR_CHARS: usize = 1024;
pub const MAX_PICKED_ELEMENT_HTML_CHARS: usize = 4000;
pub const MAX_PICKED_ELEMENT_COMPONENT_CHARS: usize = 256;
pub const MAX_PICKED_ELEMENT_TEXT_SNIPPET_CHARS: usize = 300;
pub const MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS: usize = 256;
pub const MAX_PICKED_ELEMENT_STYLES_CHARS: usize = 4000;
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

pub fn select_lru_eviction_label<'a>(
    entries: impl IntoIterator<Item = (&'a str, u64)>,
    exclude_label: &str,
) -> Option<String> {
    entries
        .into_iter()
        .filter(|(label, _)| *label != exclude_label)
        .min_by(|(label_a, seq_a), (label_b, seq_b)| {
            seq_a.cmp(seq_b).then_with(|| label_a.cmp(label_b))
        })
        .map(|(label, _)| label.to_string())
}

#[derive(Debug, Clone)]
struct RegisteredPreviewWindow {
    entry: PreviewWindowEntry,
    last_used_seq: u64,
}

#[derive(Debug, Default)]
struct PreviewRegistryState {
    entries: HashMap<String, RegisteredPreviewWindow>,
    next_seq: u64,
}

#[derive(Debug, Default)]
pub struct PreviewWindowRegistry {
    inner: Mutex<PreviewRegistryState>,
}

impl PreviewWindowRegistry {
    pub fn upsert(&self, entry: PreviewWindowEntry) -> Result<PreviewWindowEntry, String> {
        self.upsert_with_eviction(entry).map(|(stored, _)| stored)
    }

    pub fn upsert_with_eviction(
        &self,
        entry: PreviewWindowEntry,
    ) -> Result<(PreviewWindowEntry, Vec<PreviewWindowEntry>), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Preview window registry mutex poisoned".to_string())?;

        guard.next_seq = guard.next_seq.saturating_add(1);
        let seq = guard.next_seq;

        let mut evicted = Vec::new();
        if !guard.entries.contains_key(&entry.label) {
            while guard.entries.len() >= MAX_PREVIEW_WINDOWS {
                let Some(oldest_label) = select_lru_eviction_label(
                    guard
                        .entries
                        .iter()
                        .map(|(label, reg)| (label.as_str(), reg.last_used_seq)),
                    &entry.label,
                ) else {
                    break;
                };
                if let Some(removed) = guard.entries.remove(&oldest_label) {
                    evicted.push(removed.entry);
                } else {
                    break;
                }
            }
        }

        guard.entries.insert(
            entry.label.clone(),
            RegisteredPreviewWindow {
                entry: entry.clone(),
                last_used_seq: seq,
            },
        );
        Ok((entry, evicted))
    }

    pub fn touch(&self, tab_id: &str) {
        let label = preview_window_label(tab_id);
        self.touch_by_label(&label);
    }

    pub fn touch_by_label(&self, label: &str) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        if !guard.entries.contains_key(label) {
            return;
        }
        guard.next_seq = guard.next_seq.saturating_add(1);
        let seq = guard.next_seq;
        if let Some(registered) = guard.entries.get_mut(label) {
            registered.last_used_seq = seq;
        }
    }

    pub fn remove(&self, tab_id: &str) -> Option<PreviewWindowEntry> {
        let label = preview_window_label(tab_id);
        self.remove_by_label(&label)
    }

    pub fn remove_by_label(&self, label: &str) -> Option<PreviewWindowEntry> {
        let Ok(mut guard) = self.inner.lock() else {
            return None;
        };
        guard.entries.remove(label).map(|reg| reg.entry)
    }

    pub fn get(&self, tab_id: &str) -> Option<PreviewWindowEntry> {
        let label = preview_window_label(tab_id);
        let Ok(guard) = self.inner.lock() else {
            return None;
        };
        guard.entries.get(&label).map(|reg| reg.entry.clone())
    }

    pub fn list(&self) -> Vec<PreviewWindowEntry> {
        let Ok(guard) = self.inner.lock() else {
            return Vec::new();
        };
        let mut entries: Vec<PreviewWindowEntry> = guard
            .entries
            .values()
            .map(|reg| reg.entry.clone())
            .collect();
        entries.sort_by(|a, b| a.label.cmp(&b.label));
        entries
    }

    pub fn drain_all(&self) -> Vec<PreviewWindowEntry> {
        let Ok(mut guard) = self.inner.lock() else {
            return Vec::new();
        };
        let mut entries: Vec<PreviewWindowEntry> = guard
            .entries
            .drain()
            .map(|(_, reg)| reg.entry)
            .collect();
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

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPickedElementBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPickedElementStyles {
    pub color: String,
    pub background: String,
    pub font: String,
    pub padding: String,
    pub margin: String,
    pub display: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPickedElementPayload {
    pub tab_id: String,
    pub page_url: String,
    pub page_title: Option<String>,
    pub tag_name: String,
    pub selector: Option<String>,
    pub html_preview: String,
    pub component_name: Option<String>,
    pub text_snippet: Option<String>,
    pub bounds: PreviewPickedElementBounds,
    pub computed_styles: PreviewPickedElementStyles,
    pub styles: String,
    pub picked_at: String,
}

pub fn validate_preview_tab_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Preview tabId cannot be empty".to_string());
    }
    if trimmed.chars().count() > MAX_PREVIEW_TAB_ID_CHARS {
        return Err(format!(
            "Preview tabId exceeds maximum length of {MAX_PREVIEW_TAB_ID_CHARS} characters"
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err("Preview tabId cannot contain control characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn sanitize_bounded_text(raw: &str, max_chars: usize, collapse_whitespace: bool) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| {
            if ch.is_control() {
                if ch == '\n' || ch == '\r' || ch == '\t' {
                    ' '
                } else {
                    '\0'
                }
            } else {
                ch
            }
        })
        .filter(|&ch| ch != '\0')
        .collect();

    if collapse_whitespace {
        let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
        collapsed.chars().take(max_chars).collect()
    } else {
        cleaned.trim().chars().take(max_chars).collect()
    }
}

fn sanitize_optional_bounded_text(
    raw: Option<String>,
    max_chars: usize,
    collapse_whitespace: bool,
) -> Option<String> {
    raw.map(|value| sanitize_bounded_text(&value, max_chars, collapse_whitespace))
        .filter(|value| !value.is_empty())
}

pub fn validate_picked_element_payload(
    tab_id: &str,
    payload: PreviewPickedElementPayload,
) -> Result<PreviewPickedElementPayload, String> {
    let clean_tab_id = validate_preview_tab_id(tab_id)?;
    let parsed_url = validate_preview_url(&payload.page_url)?;

    let tag_name = sanitize_bounded_text(&payload.tag_name, MAX_PICKED_ELEMENT_TAG_CHARS, true)
        .to_ascii_lowercase();
    if tag_name.is_empty() {
        return Err("Picked element tagName cannot be empty".to_string());
    }

    let bounds = payload.bounds;
    if !bounds.x.is_finite()
        || !bounds.y.is_finite()
        || !bounds.width.is_finite()
        || !bounds.height.is_finite()
    {
        return Err("Picked element bounds must be finite numbers".to_string());
    }
    if bounds.width < 0.0 || bounds.height < 0.0 {
        return Err("Picked element bounds width and height cannot be negative".to_string());
    }

    let normalize_zero = |value: f64| if value == 0.0 { 0.0 } else { value };
    let clean_bounds = PreviewPickedElementBounds {
        x: normalize_zero(bounds.x),
        y: normalize_zero(bounds.y),
        width: normalize_zero(bounds.width),
        height: normalize_zero(bounds.height),
    };

    let clean_computed = PreviewPickedElementStyles {
        color: sanitize_bounded_text(
            &payload.computed_styles.color,
            MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS,
            true,
        ),
        background: sanitize_bounded_text(
            &payload.computed_styles.background,
            MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS,
            true,
        ),
        font: sanitize_bounded_text(
            &payload.computed_styles.font,
            MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS,
            true,
        ),
        padding: sanitize_bounded_text(
            &payload.computed_styles.padding,
            MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS,
            true,
        ),
        margin: sanitize_bounded_text(
            &payload.computed_styles.margin,
            MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS,
            true,
        ),
        display: sanitize_bounded_text(
            &payload.computed_styles.display,
            MAX_PICKED_ELEMENT_STYLE_VALUE_CHARS,
            true,
        ),
    };

    let picked_at = {
        let trimmed = sanitize_bounded_text(&payload.picked_at, 64, true);
        if trimmed.is_empty() {
            "unknown".to_string()
        } else {
            trimmed
        }
    };

    Ok(PreviewPickedElementPayload {
        tab_id: clean_tab_id,
        page_url: parsed_url.to_string(),
        page_title: sanitize_optional_bounded_text(
            payload.page_title,
            MAX_PICKED_ELEMENT_TITLE_CHARS,
            true,
        ),
        tag_name,
        selector: sanitize_optional_bounded_text(
            payload.selector,
            MAX_PICKED_ELEMENT_SELECTOR_CHARS,
            true,
        ),
        html_preview: sanitize_bounded_text(
            &payload.html_preview,
            MAX_PICKED_ELEMENT_HTML_CHARS,
            false,
        ),
        component_name: sanitize_optional_bounded_text(
            payload.component_name,
            MAX_PICKED_ELEMENT_COMPONENT_CHARS,
            true,
        ),
        text_snippet: sanitize_optional_bounded_text(
            payload.text_snippet,
            MAX_PICKED_ELEMENT_TEXT_SNIPPET_CHARS,
            true,
        ),
        bounds: clean_bounds,
        computed_styles: clean_computed,
        styles: sanitize_bounded_text(&payload.styles, MAX_PICKED_ELEMENT_STYLES_CHARS, false),
        picked_at,
    })
}

pub fn build_preview_element_picker_script(tab_id: &str, active: bool) -> Result<String, String> {
    let clean_tab_id = validate_preview_tab_id(tab_id)?;
    if !active {
        return Ok(
            r#"(() => { try { window.__ORBIS_TAURI_ELEMENT_PICKER__?.teardown?.(); } catch {} })();"#
                .to_string(),
        );
    }

    let tab_id_literal =
        serde_json::to_string(&clean_tab_id).map_err(|err| format!("Failed to encode tabId: {err}"))?;
    let template = r#"(() => {
  try {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    try {
      window.__ORBIS_TAURI_ELEMENT_PICKER__?.teardown?.();
    } catch {}

    const tabId = __TAB_ID__;
    const OVERLAY_ATTR = "data-orbis-tauri-picker";
    const STYLE_ATTR = "data-orbis-tauri-picker-style";
    let cleaned = false;
    let hoveredElement = null;

    const styleEl = document.createElement("style");
    styleEl.setAttribute(STYLE_ATTR, "true");
    styleEl.textContent = `html, html *:not([${OVERLAY_ATTR}]):not([${OVERLAY_ATTR}] *) { cursor: crosshair !important; }`;
    (document.head || document.documentElement).appendChild(styleEl);

    const overlayRoot = document.createElement("div");
    overlayRoot.setAttribute(OVERLAY_ATTR, "true");
    overlayRoot.style.cssText =
      "position:fixed;inset:0;pointer-events:none;z-index:2147483647;margin:0;padding:0;border:0;background:transparent;";

    const highlightBox = document.createElement("div");
    highlightBox.setAttribute(OVERLAY_ATTR, "true");
    highlightBox.style.cssText =
      "position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #3b82f6;background:rgba(59,130,246,0.12);border-radius:3px;";

    const tooltip = document.createElement("div");
    tooltip.setAttribute(OVERLAY_ATTR, "true");
    tooltip.style.cssText =
      "position:fixed;display:none;pointer-events:none;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:6px;background:#0f172a;color:#f8fafc;padding:4px 8px;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 4px 14px rgba(0,0,0,0.35);border:1px solid rgba(148,163,184,0.28);";

    overlayRoot.appendChild(highlightBox);
    overlayRoot.appendChild(tooltip);
    (document.documentElement || document.body).appendChild(overlayRoot);

    const isPickerNode = (node) =>
      node instanceof Element &&
      (node.hasAttribute(OVERLAY_ATTR) || node.closest(`[${OVERLAY_ATTR}]`) !== null);

    const describeTagClass = (el) => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : "";
      const classes =
        typeof el.className === "string"
          ? el.className
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 2)
              .map((c) => `.${c}`)
              .join("")
          : "";
      return `${tag}${id}${classes}`;
    };

    const escapeCssIdent = (ident) => {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
        return CSS.escape(ident);
      }
      return String(ident).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
    };

    const buildSelector = (el) => {
      if (el.id) {
        const byId = `#${escapeCssIdent(el.id)}`;
        try {
          if (document.querySelectorAll(byId).length === 1) return byId;
        } catch {}
      }
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && cur !== document.documentElement && depth < 5) {
        const tag = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift(`${tag}#${escapeCssIdent(cur.id)}`);
          break;
        }
        let seg = tag;
        if (typeof cur.className === "string") {
          const classes = cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2);
          if (classes.length > 0) {
            seg += classes.map((c) => `.${escapeCssIdent(c)}`).join("");
          }
        }
        const parent = cur.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter(
            (child) => child.tagName === cur.tagName,
          );
          if (siblings.length > 1) {
            const idx = siblings.indexOf(cur) + 1;
            if (idx > 0) seg += `:nth-of-type(${idx})`;
          }
        }
        parts.unshift(seg);
        cur = parent;
        depth += 1;
      }
      return parts.join(" > ") || el.tagName.toLowerCase();
    };

    const readFiberName = (fiberType) => {
      if (!fiberType) return null;
      if (typeof fiberType === "function") {
        return fiberType.displayName || fiberType.name || null;
      }
      if (typeof fiberType === "object") {
        return (
          fiberType.displayName ||
          fiberType.name ||
          fiberType.render?.displayName ||
          fiberType.render?.name ||
          fiberType.type?.displayName ||
          fiberType.type?.name ||
          null
        );
      }
      return null;
    };

    const extractReactComponentName = (el) => {
      let node = el;
      let hops = 0;
      while (node && hops < 12) {
        try {
          const keys = Object.keys(node);
          const fiberKey = keys.find(
            (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
          );
          const propsKey = keys.find((k) => k.startsWith("__reactProps$"));
          let fiber = fiberKey ? node[fiberKey] : null;
          if (!fiber && propsKey && node[propsKey] && typeof node[propsKey] === "object") {
            const maybeOwner = node[propsKey]._owner || node[propsKey].__owner;
            if (maybeOwner) fiber = maybeOwner;
          }
          let cur = fiber;
          let depth = 0;
          while (cur && depth < 40) {
            const name = readFiberName(cur.type) || readFiberName(cur.elementType);
            if (typeof name === "string" && name.trim().length > 1 && name !== "Fragment") {
              return name.trim();
            }
            cur = cur.return;
            depth += 1;
          }
        } catch {}
        node = node.parentElement;
        hops += 1;
      }
      return null;
    };

    const extractComputedStyles = (el) => {
      const cs = window.getComputedStyle(el);
      const bg =
        cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent"
          ? cs.backgroundColor
          : cs.backgroundImage && cs.backgroundImage !== "none"
            ? cs.backgroundImage
            : cs.backgroundColor || "transparent";
      const font = `${cs.fontSize} ${cs.fontFamily}`.trim();
      const computedStyles = {
        color: cs.color || "",
        background: bg || "",
        font,
        padding: cs.padding || "",
        margin: cs.margin || "",
        display: cs.display || "",
      };
      const styles = [
        `color: ${computedStyles.color};`,
        `background: ${computedStyles.background};`,
        `font: ${computedStyles.font};`,
        `padding: ${computedStyles.padding};`,
        `margin: ${computedStyles.margin};`,
        `display: ${computedStyles.display};`,
      ].join("\n");
      return { computedStyles, styles };
    };

    const extractTextSnippet = (el) => {
      const raw = (el instanceof HTMLElement ? el.innerText : el.textContent) || el.textContent || "";
      const normalized = String(raw).replace(/\s+/g, " ").trim();
      return normalized ? normalized.slice(0, 200) : null;
    };

    const updateHighlight = (target) => {
      if (!target || !target.isConnected) {
        highlightBox.style.display = "none";
        tooltip.style.display = "none";
        return;
      }
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) {
        highlightBox.style.display = "none";
        tooltip.style.display = "none";
        return;
      }
      highlightBox.style.display = "block";
      highlightBox.style.left = `${rect.left}px`;
      highlightBox.style.top = `${rect.top}px`;
      highlightBox.style.width = `${rect.width}px`;
      highlightBox.style.height = `${rect.height}px`;

      const componentName = extractReactComponentName(target);
      const dims = `${Math.round(rect.width)}×${Math.round(rect.height)}`;
      const baseLabel = describeTagClass(target);
      tooltip.textContent = componentName
        ? `${componentName} · ${baseLabel}  ${dims}`
        : `${baseLabel}  ${dims}`;
      tooltip.style.display = "block";

      const tipRect = tooltip.getBoundingClientRect();
      const maxX = Math.max(4, window.innerWidth - tipRect.width - 8);
      const tipX = Math.min(Math.max(4, rect.left), maxX);
      const tipY = rect.top >= tipRect.height + 10 ? rect.top - tipRect.height - 6 : Math.min(window.innerHeight - tipRect.height - 4, rect.bottom + 6);
      tooltip.style.left = `${tipX}px`;
      tooltip.style.top = `${Math.max(4, tipY)}px`;
    };

    const pickTargetAt = (x, y) => {
      const candidates = document.elementsFromPoint(x, y);
      for (const el of candidates) {
        if (!isPickerNode(el) && el !== document.documentElement) {
          return el;
        }
      }
      return null;
    };

    const onPointerMove = (event) => {
      if (cleaned) return;
      const target = pickTargetAt(event.clientX, event.clientY);
      hoveredElement = target;
      updateHighlight(target);
    };

    const onViewportChange = () => {
      if (!cleaned && hoveredElement) {
        updateHighlight(hoveredElement);
      }
    };

    const teardown = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange, true);
      styleEl.remove();
      overlayRoot.remove();
      hoveredElement = null;
      if (window.__ORBIS_TAURI_ELEMENT_PICKER__?.teardown === teardown) {
        delete window.__ORBIS_TAURI_ELEMENT_PICKER__;
      }
    };

    const invokeHost = (cmd, args) => {
      try {
        const promise = window.__TAURI_INTERNALS__?.invoke(cmd, args);
        if (promise && typeof promise.catch === "function") {
          promise.catch(() => {});
        }
      } catch {}
    };

    const onPointerDown = (event) => {
      if (cleaned) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };

    const onClick = (event) => {
      if (cleaned) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const target = pickTargetAt(event.clientX, event.clientY) || hoveredElement;
      if (!target) {
        teardown();
        invokeHost("cancel_preview_element_pick", { tabId });
        return;
      }
      const rect = target.getBoundingClientRect();
      const { computedStyles, styles } = extractComputedStyles(target);
      const payload = {
        tabId,
        pageUrl: location.href,
        pageTitle: document.title ? document.title.trim() : null,
        tagName: target.tagName.toLowerCase(),
        selector: buildSelector(target),
        htmlPreview: String(target.outerHTML || "").slice(0, 1500),
        componentName: extractReactComponentName(target),
        textSnippet: extractTextSnippet(target),
        bounds: {
          x: Number.isFinite(rect.left) ? rect.left : 0,
          y: Number.isFinite(rect.top) ? rect.top : 0,
          width: Number.isFinite(rect.width) ? Math.max(0, rect.width) : 0,
          height: Number.isFinite(rect.height) ? Math.max(0, rect.height) : 0,
        },
        computedStyles,
        styles,
        pickedAt: new Date().toISOString(),
      };
      teardown();
      invokeHost("submit_preview_element_pick", { tabId, payload });
    };

    const onKeyDown = (event) => {
      if (cleaned) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        teardown();
        invokeHost("cancel_preview_element_pick", { tabId });
      }
    };

    window.__ORBIS_TAURI_ELEMENT_PICKER__ = { active: true, tabId, teardown };
    window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });
    window.addEventListener("resize", onViewportChange, { capture: true, passive: true });
  } catch {}
})();"#;
    Ok(template.replace("__TAB_ID__", &tab_id_literal))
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
    fn select_lru_eviction_label_picks_oldest_and_excludes_target() {
        let empty: [(&str, u64); 0] = [];
        assert_eq!(select_lru_eviction_label(empty, "preview-new"), None);

        let only_excluded = [("preview-new", 1)];
        assert_eq!(select_lru_eviction_label(only_excluded, "preview-new"), None);

        let entries = [
            ("preview-c", 30),
            ("preview-a", 10),
            ("preview-b", 20),
            ("preview-d", 10),
        ];
        // Ties on sequence break deterministically by label order.
        assert_eq!(
            select_lru_eviction_label(entries, "preview-c").as_deref(),
            Some("preview-a")
        );
        assert_eq!(
            select_lru_eviction_label(entries, "preview-a").as_deref(),
            Some("preview-d")
        );
    }

    #[test]
    fn registry_crud_and_lru_eviction() {
        let registry = PreviewWindowRegistry::default();
        assert_eq!(MAX_PREVIEW_WINDOWS, 6);

        for idx in 0..MAX_PREVIEW_WINDOWS {
            let tab_id = format!("tab-{idx}");
            let entry = PreviewWindowEntry {
                tab_id: tab_id.clone(),
                label: preview_window_label(&tab_id),
                url: format!("http://localhost:{}", 3000 + idx),
            };
            let (_, evicted) = registry
                .upsert_with_eviction(entry)
                .expect("initial insert should succeed");
            assert!(evicted.is_empty());
        }

        assert_eq!(registry.list().len(), MAX_PREVIEW_WINDOWS);

        // Updating/touching tab-0 makes tab-1 the least recently used.
        let updated = PreviewWindowEntry {
            tab_id: "tab-0".to_string(),
            label: preview_window_label("tab-0"),
            url: "http://localhost:4000".to_string(),
        };
        let (_, evicted) = registry
            .upsert_with_eviction(updated)
            .expect("updating existing entry should succeed");
        assert!(evicted.is_empty());
        assert_eq!(
            registry.get("tab-0").map(|e| e.url),
            Some("http://localhost:4000".to_string())
        );

        // Touching tab-1 promotes it past tab-2, making tab-2 the oldest inactive entry.
        registry.touch("tab-1");

        // Adding a 7th entry evicts tab-2 instead of failing.
        let overflow = PreviewWindowEntry {
            tab_id: "tab-overflow".to_string(),
            label: preview_window_label("tab-overflow"),
            url: "http://localhost:9999".to_string(),
        };
        let (stored, evicted) = registry
            .upsert_with_eviction(overflow)
            .expect("overflow should evict LRU instead of failing");
        assert_eq!(stored.tab_id, "tab-overflow");
        assert_eq!(evicted.len(), 1);
        assert_eq!(evicted[0].tab_id, "tab-2");
        assert!(registry.get("tab-2").is_none());
        assert!(registry.get("tab-0").is_some());
        assert!(registry.get("tab-1").is_some());
        assert!(registry.get("tab-overflow").is_some());
        assert_eq!(registry.list().len(), MAX_PREVIEW_WINDOWS);

        // Removing frees a slot and drain_all clears the rest.
        let removed = registry.remove("tab-0");
        assert!(removed.is_some());
        assert!(registry.get("tab-0").is_none());
        assert_eq!(registry.list().len(), MAX_PREVIEW_WINDOWS - 1);

        let drained = registry.drain_all();
        assert_eq!(drained.len(), MAX_PREVIEW_WINDOWS - 1);
        assert!(registry.list().is_empty());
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

    #[test]
    fn validate_preview_tab_id_rejects_empty_oversized_and_control_chars() {
        assert_eq!(validate_preview_tab_id("  tab-1 ").unwrap(), "tab-1");
        assert!(validate_preview_tab_id("").is_err());
        assert!(validate_preview_tab_id("   ").is_err());
        assert!(validate_preview_tab_id("tab\n1").is_err());
        assert!(validate_preview_tab_id("tab\0").is_err());
        let over_limit = "a".repeat(MAX_PREVIEW_TAB_ID_CHARS + 1);
        assert!(validate_preview_tab_id(&over_limit).is_err());
    }

    #[test]
    fn build_preview_element_picker_script_escapes_tab_id_and_supports_disable() {
        let malicious_tab_id = "tab-\"quoted\"-'single'\\slash";
        let enable_script = build_preview_element_picker_script(malicious_tab_id, true)
            .expect("enable script should build");
        assert!(enable_script.contains("__ORBIS_TAURI_ELEMENT_PICKER__"));
        assert!(enable_script.contains("__reactFiber$"));
        assert!(enable_script.contains("__reactProps$"));
        assert!(enable_script.contains("submit_preview_element_pick"));
        assert!(enable_script.contains("cancel_preview_element_pick"));
        assert!(enable_script.contains("Escape"));
        let expected_literal = serde_json::to_string(malicious_tab_id).unwrap();
        assert!(enable_script.contains(&format!("const tabId = {expected_literal};")));

        let disable_script =
            build_preview_element_picker_script("tab-1", false).expect("disable script should build");
        assert!(disable_script.contains("__ORBIS_TAURI_ELEMENT_PICKER__?.teardown?.()"));
        assert!(!disable_script.contains("submit_preview_element_pick"));

        assert!(build_preview_element_picker_script("   ", true).is_err());
    }

    #[test]
    fn validate_picked_element_payload_sanitizes_bounds_utf8_and_urls() {
        let raw = PreviewPickedElementPayload {
            tab_id: "ignored-raw".to_string(),
            page_url: "  http://localhost:3000/app?x=1  ".to_string(),
            page_title: Some("  My\nApp\u{0007}  ".to_string()),
            tag_name: "  BUTTON ".to_string(),
            selector: Some("  button.primary  ".to_string()),
            html_preview: "🔥".repeat(MAX_PICKED_ELEMENT_HTML_CHARS + 20),
            component_name: Some("  PrimaryButton ".to_string()),
            text_snippet: Some("  Save\n  changes  ".to_string()),
            bounds: PreviewPickedElementBounds {
                x: -0.0,
                y: 24.5,
                width: 120.0,
                height: 36.0,
            },
            computed_styles: PreviewPickedElementStyles {
                color: "rgb(255, 255, 255)".to_string(),
                background: "rgb(0, 0, 0)".to_string(),
                font: "14px Inter".to_string(),
                padding: "8px 12px".to_string(),
                margin: "0px".to_string(),
                display: "inline-flex".to_string(),
            },
            styles: "color: rgb(255, 255, 255);".to_string(),
            picked_at: "2026-12-26T00:00:00.000Z".to_string(),
        };

        let validated =
            validate_picked_element_payload("  tab-1 ", raw).expect("payload should validate");
        assert_eq!(validated.tab_id, "tab-1");
        assert_eq!(validated.page_url, "http://localhost:3000/app?x=1");
        assert_eq!(validated.page_title.as_deref(), Some("My App"));
        assert_eq!(validated.tag_name, "button");
        assert_eq!(validated.selector.as_deref(), Some("button.primary"));
        assert_eq!(
            validated.html_preview.chars().count(),
            MAX_PICKED_ELEMENT_HTML_CHARS
        );
        assert_eq!(validated.component_name.as_deref(), Some("PrimaryButton"));
        assert_eq!(validated.text_snippet.as_deref(), Some("Save changes"));
        assert_eq!(validated.bounds.x, 0.0);
        assert!(validated.bounds.x.is_sign_positive());
        assert_eq!(validated.computed_styles.display, "inline-flex");
    }

    #[test]
    fn validate_picked_element_payload_rejects_invalid_inputs() {
        let base = PreviewPickedElementPayload {
            tab_id: "tab-1".to_string(),
            page_url: "http://localhost:3000".to_string(),
            page_title: None,
            tag_name: "div".to_string(),
            selector: None,
            html_preview: "<div></div>".to_string(),
            component_name: None,
            text_snippet: None,
            bounds: PreviewPickedElementBounds {
                x: 0.0,
                y: 0.0,
                width: 10.0,
                height: 10.0,
            },
            computed_styles: PreviewPickedElementStyles::default(),
            styles: String::new(),
            picked_at: "2026-12-26T00:00:00.000Z".to_string(),
        };

        let mut bad_url = base.clone();
        bad_url.page_url = "javascript:alert(1)".to_string();
        assert!(validate_picked_element_payload("tab-1", bad_url).is_err());

        let mut bad_tag = base.clone();
        bad_tag.tag_name = "   ".to_string();
        assert!(validate_picked_element_payload("tab-1", bad_tag).is_err());

        let mut bad_nan = base.clone();
        bad_nan.bounds.x = f64::NAN;
        assert!(validate_picked_element_payload("tab-1", bad_nan).is_err());

        let mut bad_width = base;
        bad_width.bounds.width = -1.0;
        assert!(validate_picked_element_payload("tab-1", bad_width).is_err());
    }
}
