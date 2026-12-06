use std::sync::Mutex;

use url::Url;

const MAX_DEEP_LINK_LEN: usize = 4096;
const MAX_PENDING_DEEP_LINKS: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeepLinkEnqueueOutcome {
    Emit(String),
    Queued,
    Ignored,
}

pub fn normalize_deep_link_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DEEP_LINK_LEN {
        return None;
    }

    let parsed = Url::parse(trimmed).ok()?;
    match parsed.scheme() {
        "orbis" | "t3code" => {}
        _ => return None,
    }

    let normalized = parsed.to_string();
    if normalized.len() > MAX_DEEP_LINK_LEN {
        return None;
    }

    Some(normalized)
}

#[derive(Debug, Default)]
struct DeepLinkQueueInner {
    ready: bool,
    pending: Vec<String>,
}

#[derive(Debug, Default)]
pub struct DeepLinkQueue {
    inner: Mutex<DeepLinkQueueInner>,
}

impl DeepLinkQueue {
    pub fn enqueue(&self, raw: &str) -> DeepLinkEnqueueOutcome {
        let Some(normalized) = normalize_deep_link_url(raw) else {
            return DeepLinkEnqueueOutcome::Ignored;
        };

        let Ok(mut guard) = self.inner.lock() else {
            return DeepLinkEnqueueOutcome::Ignored;
        };

        if guard.ready {
            return DeepLinkEnqueueOutcome::Emit(normalized);
        }

        if guard.pending.len() >= MAX_PENDING_DEEP_LINKS {
            return DeepLinkEnqueueOutcome::Ignored;
        }

        guard.pending.push(normalized);
        DeepLinkEnqueueOutcome::Queued
    }

    pub fn mark_ready(&self) -> Vec<String> {
        let Ok(mut guard) = self.inner.lock() else {
            return Vec::new();
        };
        guard.ready = true;
        std::mem::take(&mut guard.pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_filters_allowed_schemes_and_bounds_length() {
        assert_eq!(
            normalize_deep_link_url("  orbis://open?thread=123  ").as_deref(),
            Some("orbis://open?thread=123")
        );
        assert_eq!(
            normalize_deep_link_url("t3code://workspace/abc").as_deref(),
            Some("t3code://workspace/abc")
        );
        assert_eq!(normalize_deep_link_url("javascript:alert(1)"), None);
        assert_eq!(normalize_deep_link_url("https://example.com/open"), None);
        assert_eq!(normalize_deep_link_url("file:///etc/passwd"), None);
        assert_eq!(normalize_deep_link_url("   "), None);

        let oversized = format!("orbis://open/{}", "a".repeat(MAX_DEEP_LINK_LEN));
        assert_eq!(normalize_deep_link_url(&oversized), None);
    }

    #[test]
    fn queue_buffers_until_ready_flushes_then_emits_live() {
        let queue = DeepLinkQueue::default();

        assert_eq!(
            queue.enqueue("orbis://open/one"),
            DeepLinkEnqueueOutcome::Queued
        );
        assert_eq!(
            queue.enqueue("https://evil.example"),
            DeepLinkEnqueueOutcome::Ignored
        );
        assert_eq!(
            queue.enqueue("t3code://open/two"),
            DeepLinkEnqueueOutcome::Queued
        );

        let flushed = queue.mark_ready();
        assert_eq!(
            flushed,
            vec![
                "orbis://open/one".to_string(),
                "t3code://open/two".to_string()
            ]
        );
        assert!(queue.mark_ready().is_empty());

        assert_eq!(
            queue.enqueue("orbis://open/live"),
            DeepLinkEnqueueOutcome::Emit("orbis://open/live".to_string())
        );
    }

    #[test]
    fn queue_caps_pending_entries_at_limit() {
        let queue = DeepLinkQueue::default();
        for i in 0..MAX_PENDING_DEEP_LINKS {
            assert_eq!(
                queue.enqueue(&format!("orbis://item/{i}")),
                DeepLinkEnqueueOutcome::Queued
            );
        }
        assert_eq!(
            queue.enqueue("orbis://item/overflow"),
            DeepLinkEnqueueOutcome::Ignored
        );
        assert_eq!(queue.mark_ready().len(), MAX_PENDING_DEEP_LINKS);
    }
}
