use serde::{Deserialize, Serialize};
use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Wry};

pub const MENU_ACTION_EVENT: &str = "t3:menu-action";
pub const TRAY_QUICK_VOICE_CAPTURE_ID: &str = "tray-quick-voice-capture";
pub const TRAY_FLEET_SUMMARY_ID: &str = "tray-fleet-summary";
pub const TRAY_FLEET_ACTIVE_ID: &str = "tray-fleet-active";
pub const TRAY_FLEET_WAITING_ID: &str = "tray-fleet-waiting";
pub const TRAY_FLEET_REVIEW_ID: &str = "tray-fleet-review";
pub const TRAY_FLEET_ITEM_ID_PREFIX: &str = "tray-fleet-item-";
pub const MAX_FLEET_TRAY_THREAD_ITEMS: usize = 6;
const MAX_FLEET_TRAY_TITLE_CHARS: usize = 48;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FleetTrayCounts {
    pub active: usize,
    pub waiting: usize,
    pub needs_review: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FleetTrayThreadItem {
    pub id: String,
    #[serde(alias = "threadId")]
    pub thread_id: Option<String>,
    #[serde(alias = "environmentId")]
    pub environment_id: Option<String>,
    pub title: String,
    #[serde(alias = "status")]
    pub state: String,
    pub route: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FleetTrayState {
    pub active: usize,
    pub waiting: usize,
    #[serde(alias = "approvals", alias = "pendingApprovals")]
    pub needs_review: usize,
    #[serde(alias = "threads")]
    pub items: Vec<FleetTrayThreadItem>,
}

impl FleetTrayState {
    pub fn counts(&self) -> FleetTrayCounts {
        FleetTrayCounts {
            active: self.active,
            waiting: self.waiting,
            needs_review: self.needs_review,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FleetTrayItemSpec {
    pub id: &'static str,
    pub label: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FleetTrayThreadSpec {
    pub id: String,
    pub label: String,
    pub route: String,
}

pub fn format_fleet_tray_label(counts: FleetTrayCounts) -> String {
    let mut segments = Vec::new();
    if counts.active > 0 {
        segments.push(format!("{} active", counts.active));
    }
    if counts.waiting > 0 {
        segments.push(format!("{} waiting", counts.waiting));
    }
    if counts.needs_review > 0 {
        segments.push(format!("{} needs review", counts.needs_review));
    }
    if segments.is_empty() {
        "Fleet: Idle".to_string()
    } else {
        format!("Fleet: {}", segments.join(" · "))
    }
}

pub fn build_fleet_tray_item_specs(counts: FleetTrayCounts) -> Vec<FleetTrayItemSpec> {
    let mut items = vec![FleetTrayItemSpec {
        id: TRAY_FLEET_SUMMARY_ID,
        label: format_fleet_tray_label(counts),
        enabled: false,
    }];
    if counts.active > 0 || counts.waiting > 0 || counts.needs_review > 0 {
        items.push(FleetTrayItemSpec {
            id: TRAY_FLEET_ACTIVE_ID,
            label: format!("Active Threads: {}", counts.active),
            enabled: counts.active > 0,
        });
        items.push(FleetTrayItemSpec {
            id: TRAY_FLEET_WAITING_ID,
            label: format!("Waiting for Input: {}", counts.waiting),
            enabled: counts.waiting > 0,
        });
        items.push(FleetTrayItemSpec {
            id: TRAY_FLEET_REVIEW_ID,
            label: format!("Needs Review: {}", counts.needs_review),
            enabled: counts.needs_review > 0,
        });
    }
    items
}

pub fn resolve_fleet_thread_route(
    item: &FleetTrayThreadItem,
    fallback_env_id: Option<&str>,
) -> String {
    if let Some(route) = item
        .route
        .as_deref()
        .map(str::trim)
        .filter(|r| r.starts_with('/'))
    {
        return route.to_string();
    }
    let thread_id = item
        .thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let raw = item.id.trim();
            (!raw.is_empty()).then_some(raw)
        });
    let env_id = item
        .environment_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| fallback_env_id.map(str::trim).filter(|s| !s.is_empty()));
    match (env_id, thread_id) {
        (Some(env), Some(tid)) => format!("/{env}/{tid}"),
        _ => "/board".to_string(),
    }
}

fn sanitize_tray_title(raw: &str, max_chars: usize) -> String {
    let cleaned = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let count = cleaned.chars().count();
    if count == 0 {
        "Untitled thread".to_string()
    } else if count <= max_chars {
        cleaned
    } else {
        let prefix: String = cleaned.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{prefix}…")
    }
}

pub fn build_fleet_thread_item_specs(
    items: &[FleetTrayThreadItem],
    fallback_env_id: Option<&str>,
) -> Vec<FleetTrayThreadSpec> {
    items
        .iter()
        .take(MAX_FLEET_TRAY_THREAD_ITEMS)
        .enumerate()
        .map(|(idx, item)| {
            let title = sanitize_tray_title(&item.title, MAX_FLEET_TRAY_TITLE_CHARS);
            let normalized_state = item.state.trim().to_ascii_lowercase();
            let suffix = match normalized_state.as_str() {
                "waiting" | "input" | "waiting-for-input" | "waiting_for_input" => " · waiting",
                "needs-review" | "needs_review" | "review" | "approval" | "pending-approval" => {
                    " · review"
                }
                "active" | "running" | "working" => " · active",
                _ => "",
            };
            FleetTrayThreadSpec {
                id: format!("{TRAY_FLEET_ITEM_ID_PREFIX}{idx}"),
                label: format!("  {title}{suffix}"),
                route: resolve_fleet_thread_route(item, fallback_env_id),
            }
        })
        .collect()
}

pub fn build_fleet_tray_items(
    app: &AppHandle,
    counts: FleetTrayCounts,
) -> tauri::Result<Vec<MenuItem<Wry>>> {
    build_fleet_tray_item_specs(counts)
        .into_iter()
        .map(|spec| {
            MenuItemBuilder::with_id(spec.id, spec.label)
                .enabled(spec.enabled)
                .build(app)
        })
        .collect()
}

pub fn build_fleet_thread_tray_items(
    app: &AppHandle,
    items: &[FleetTrayThreadItem],
    fallback_env_id: Option<&str>,
) -> tauri::Result<(Vec<MenuItem<Wry>>, Vec<(String, String)>)> {
    let specs = build_fleet_thread_item_specs(items, fallback_env_id);
    let mut menu_items = Vec::with_capacity(specs.len());
    let mut routes = Vec::with_capacity(specs.len());
    for spec in specs {
        let item = MenuItemBuilder::with_id(&spec.id, &spec.label).build(app)?;
        menu_items.push(item);
        routes.push((spec.id, spec.route));
    }
    Ok((menu_items, routes))
}

pub fn build_quick_voice_capture_tray_item(app: &AppHandle) -> tauri::Result<MenuItem<Wry>> {
    MenuItemBuilder::with_id(TRAY_QUICK_VOICE_CAPTURE_ID, "Quick Voice Capture").build(app)
}

pub fn install_app_menu(app: &AppHandle) -> tauri::Result<()> {
    let settings_item = MenuItemBuilder::with_id("open-settings", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let paste_as_text_item = MenuItemBuilder::with_id("paste-as-text", "Paste as Text")
        .accelerator("CmdOrCtrl+Shift+V")
        .build(app)?;

    // macOS WKWebView drops Cmd+C/V/X/A/Z unless an Edit menu with predefined selectors is installed.
    let edit_submenu = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&paste_as_text_item)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;

    let toggle_sidebar_item = MenuItemBuilder::with_id("sidebar.toggle", "Toggle Sidebar")
        .accelerator("CmdOrCtrl+B")
        .build(app)?;

    let reload_item = MenuItemBuilder::with_id("view.reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;

    let force_reload_item = MenuItemBuilder::with_id("view.force-reload", "Force Reload")
        .accelerator("Shift+CmdOrCtrl+R")
        .build(app)?;

    #[cfg(target_os = "macos")]
    let devtools_accelerator = "Alt+Command+I";
    #[cfg(not(target_os = "macos"))]
    let devtools_accelerator = "Ctrl+Shift+I";

    let toggle_devtools_item =
        MenuItemBuilder::with_id("view.toggle-devtools", "Toggle Developer Tools")
            .accelerator(devtools_accelerator)
            .build(app)?;

    let zoom_reset_item = MenuItemBuilder::with_id("view.zoom-reset", "Actual Size")
        .accelerator("CmdOrCtrl+0")
        .build(app)?;

    let zoom_in_item = MenuItemBuilder::with_id("view.zoom-in", "Zoom In")
        .accelerator("CmdOrCtrl+=")
        .build(app)?;

    let zoom_out_item = MenuItemBuilder::with_id("view.zoom-out", "Zoom Out")
        .accelerator("CmdOrCtrl+-")
        .build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "View")
        .item(&toggle_sidebar_item)
        .separator()
        .item(&reload_item)
        .item(&force_reload_item)
        .item(&toggle_devtools_item)
        .separator()
        .item(&zoom_reset_item)
        .item(&zoom_in_item)
        .item(&zoom_out_item)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .build()?;

    let help_check_updates_item =
        MenuItemBuilder::with_id("check-for-updates", "Check for Updates…").build(app)?;
    let help_submenu = SubmenuBuilder::new(app, "Help")
        .item(&help_check_updates_item)
        .build()?;

    #[cfg(target_os = "macos")]
    let menu = {
        let app_name = app.package_info().name.clone();
        let app_check_updates_item =
            MenuItemBuilder::with_id("check-for-updates", "Check for Updates…").build(app)?;
        let quit_item = MenuItemBuilder::with_id("orbis-quit", format!("Quit {app_name}"))
            .accelerator("CmdOrCtrl+Q")
            .build(app)?;

        let app_submenu = SubmenuBuilder::new(app, &app_name)
            .item(&PredefinedMenuItem::about(app, Some(&app_name), None)?)
            .item(&app_check_updates_item)
            .separator()
            .item(&settings_item)
            .separator()
            .item(&PredefinedMenuItem::services(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, None)?)
            .item(&PredefinedMenuItem::hide_others(app, None)?)
            .item(&PredefinedMenuItem::show_all(app, None)?)
            .separator()
            .item(&quit_item)
            .build()?;

        let file_submenu = SubmenuBuilder::new(app, "File")
            .item(&PredefinedMenuItem::close_window(app, None)?)
            .build()?;

        MenuBuilder::new(app)
            .item(&app_submenu)
            .item(&file_submenu)
            .item(&edit_submenu)
            .item(&view_submenu)
            .item(&window_submenu)
            .item(&help_submenu)
            .build()?
    };

    #[cfg(not(target_os = "macos"))]
    let menu = {
        #[cfg(target_os = "windows")]
        let quit_label = "Exit";
        #[cfg(not(target_os = "windows"))]
        let quit_label = "Quit";

        let quit_item = MenuItemBuilder::with_id("orbis-quit", quit_label)
            .accelerator("CmdOrCtrl+Q")
            .build(app)?;

        let file_submenu = SubmenuBuilder::new(app, "File")
            .item(&settings_item)
            .separator()
            .item(&PredefinedMenuItem::close_window(app, None)?)
            .item(&quit_item)
            .build()?;

        MenuBuilder::new(app)
            .item(&file_submenu)
            .item(&edit_submenu)
            .item(&view_submenu)
            .item(&window_submenu)
            .item(&help_submenu)
            .build()?
    };

    app.set_menu(menu)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_fleet_tray_label_handles_idle_and_mixed_counts() {
        assert_eq!(format_fleet_tray_label(FleetTrayCounts::default()), "Fleet: Idle");
        assert_eq!(
            format_fleet_tray_label(FleetTrayCounts {
                active: 3,
                waiting: 0,
                needs_review: 0,
            }),
            "Fleet: 3 active"
        );
        assert_eq!(
            format_fleet_tray_label(FleetTrayCounts {
                active: 2,
                waiting: 1,
                needs_review: 4,
            }),
            "Fleet: 2 active · 1 waiting · 4 needs review"
        );
    }

    #[test]
    fn build_fleet_tray_item_specs_omits_breakdown_when_idle() {
        let specs = build_fleet_tray_item_specs(FleetTrayCounts::default());
        assert_eq!(
            specs,
            vec![FleetTrayItemSpec {
                id: TRAY_FLEET_SUMMARY_ID,
                label: "Fleet: Idle".to_string(),
                enabled: false,
            }]
        );
    }

    #[test]
    fn build_fleet_tray_item_specs_includes_enabled_action_rows_when_busy() {
        let specs = build_fleet_tray_item_specs(FleetTrayCounts {
            active: 2,
            waiting: 0,
            needs_review: 1,
        });
        assert_eq!(
            specs,
            vec![
                FleetTrayItemSpec {
                    id: TRAY_FLEET_SUMMARY_ID,
                    label: "Fleet: 2 active · 1 needs review".to_string(),
                    enabled: false,
                },
                FleetTrayItemSpec {
                    id: TRAY_FLEET_ACTIVE_ID,
                    label: "Active Threads: 2".to_string(),
                    enabled: true,
                },
                FleetTrayItemSpec {
                    id: TRAY_FLEET_WAITING_ID,
                    label: "Waiting for Input: 0".to_string(),
                    enabled: false,
                },
                FleetTrayItemSpec {
                    id: TRAY_FLEET_REVIEW_ID,
                    label: "Needs Review: 1".to_string(),
                    enabled: true,
                },
            ]
        );
    }

    #[test]
    fn fleet_thread_items_resolve_routes_and_sanitize_titles() {
        let items = vec![
            FleetTrayThreadItem {
                id: "t1".to_string(),
                thread_id: Some("t1".to_string()),
                environment_id: None,
                title: "  Fix\nlogin\tbug  ".to_string(),
                state: "active".to_string(),
                route: None,
            },
            FleetTrayThreadItem {
                id: "t2".to_string(),
                thread_id: None,
                environment_id: Some("env-2".to_string()),
                title: "Approve deploy".to_string(),
                state: "needs-review".to_string(),
                route: Some("/env-2/t2".to_string()),
            },
            FleetTrayThreadItem {
                id: "".to_string(),
                thread_id: None,
                environment_id: None,
                title: "".to_string(),
                state: "waiting".to_string(),
                route: None,
            },
        ];
        let specs = build_fleet_thread_item_specs(&items, Some("env-local"));
        assert_eq!(specs.len(), 3);
        assert_eq!(specs[0].id, "tray-fleet-item-0");
        assert_eq!(specs[0].label, "  Fix login bug · active");
        assert_eq!(specs[0].route, "/env-local/t1");
        assert_eq!(specs[1].id, "tray-fleet-item-1");
        assert_eq!(specs[1].label, "  Approve deploy · review");
        assert_eq!(specs[1].route, "/env-2/t2");
        assert_eq!(specs[2].id, "tray-fleet-item-2");
        assert_eq!(specs[2].label, "  Untitled thread · waiting");
        assert_eq!(specs[2].route, "/board");
    }
}
