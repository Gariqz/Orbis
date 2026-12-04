use tauri::Theme;

pub fn apply_macos_backdrop(window: &tauri::WebviewWindow, style: &str) {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{
            apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
        };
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
