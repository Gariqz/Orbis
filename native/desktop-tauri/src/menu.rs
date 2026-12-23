use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Wry};

pub const MENU_ACTION_EVENT: &str = "t3:menu-action";
pub const TRAY_QUICK_VOICE_CAPTURE_ID: &str = "tray-quick-voice-capture";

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
