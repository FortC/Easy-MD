//! 系统托盘：驻留图标 + 右键菜单（打开主窗口 / 退出）。
//! 菜单文案跟随界面语言（settings.language），保存设置时经 refresh_menu 重建。

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub const TRAY_ID: &str = "main-tray";

pub fn setup(app: &tauri::App) -> tauri::Result<()> {
    let menu = build_menu(app.app_handle())?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().expect("缺少默认窗口图标").clone())
        .tooltip("EasyMD")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "quit" => {
                // 经前端走一遍落盘流程（未保存内容），前端完成后销毁窗口退出；
                // 前端无响应时兜底强制退出
                use tauri::Emitter;
                let _ = app.emit("tray-quit", ());
                let ah = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    ah.exit(0);
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // 左键单击 = 显示主窗口；右键由系统弹出菜单
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// 按当前语言重建托盘菜单（设置保存后调用，切换语言即时生效）
pub fn refresh_menu(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_menu(app) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let en = crate::config::load_settings(app).language == "en";
    let show = MenuItem::with_id(
        app,
        "show",
        if en { "Show EasyMD" } else { "打开 EasyMD" },
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        if en { "Quit" } else { "退出" },
        true,
        None::<&str>,
    )?;
    Menu::with_items(app, &[&show, &quit])
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
