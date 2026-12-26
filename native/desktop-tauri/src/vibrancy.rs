use tauri::Theme;

#[cfg(any(target_os = "macos", test))]
pub fn backdrop_needs_native_vibrancy(style: &str) -> bool {
    matches!(style, "macos-glass" | "macos-hud")
}

pub fn apply_macos_backdrop(window: &tauri::WebviewWindow, style: &str) {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{
            apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
        };
        if !backdrop_needs_native_vibrancy(style) {
            // Clear native NSVisualEffectView for "custom-image", "ambient", and "off"
            // while preserving macOS window transparency so CSS frosted backdrops render cleanly.
            let _ = clear_vibrancy(window);
            return;
        }
        match style {
            "macos-glass" => {
                let _ = apply_vibrancy(
                    window,
                    NSVisualEffectMaterial::UnderWindowBackground,
                    Some(NSVisualEffectState::FollowsWindowActiveState),
                    None,
                );
            }
            "macos-hud" => {
                let _ = apply_vibrancy(
                    window,
                    NSVisualEffectMaterial::HudWindow,
                    Some(NSVisualEffectState::FollowsWindowActiveState),
                    None,
                );
            }
            _ => {
                let _ = clear_vibrancy(window);
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, style);
    }
}

pub fn apply_window_theme(window: &tauri::WebviewWindow, theme: &str) {
    let target = match theme {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    };
    let _ = window.set_theme(target);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backdrop_needs_native_vibrancy_matches_native_styles_only() {
        assert!(backdrop_needs_native_vibrancy("macos-glass"));
        assert!(backdrop_needs_native_vibrancy("macos-hud"));
        assert!(!backdrop_needs_native_vibrancy("custom-image"));
        assert!(!backdrop_needs_native_vibrancy("ambient"));
        assert!(!backdrop_needs_native_vibrancy("off"));
        assert!(!backdrop_needs_native_vibrancy(""));
        assert!(!backdrop_needs_native_vibrancy("unknown"));
    }
}
