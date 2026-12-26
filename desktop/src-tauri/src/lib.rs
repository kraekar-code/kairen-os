//! Kairen for macOS: a thin Tauri shell around the deployed Kairen web app.
//!
//! The windows load Kairen itself (`KAIREN_URL`), so every web deployment
//! reaches the app without a release. The shell only adds what a browser tab
//! cannot do:
//!
//! - sign-in through the browser (`auth`), since Google refuses its sign-in
//!   inside an embedded web view;
//! - a menu bar item and a global shortcut (⌥⌘K) that opens Pocket's capture;
//! - native notifications, the Dock badge and the menu bar count, from the
//!   unread count the web app reports (`report_attention`);
//! - links that leave Kairen (GitHub, claude.ai, `claude-cli://`) open in the
//!   system, not inside the app;
//! - updates of the app itself, offered from Kairen (`updates`).

mod attention;
mod auth;
mod deployment;
mod navigation;
mod updates;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use url::Url;

pub use deployment::DEFAULT_KAIREN_URL;

pub fn kairen_url() -> Url {
    let raw = option_env!("KAIREN_URL").unwrap_or(DEFAULT_KAIREN_URL);
    Url::parse(raw).expect("KAIREN_URL is not a valid URL")
}

pub const MAIN: &str = "main";
pub const CAPTURE: &str = "capture";

/// Runs before Kairen's own scripts in every window: marks the page as the
/// app, and turns `target="_blank"` links into plain navigations so the
/// navigation policy sends them to the system browser (a web view drops them).
const INIT_SCRIPT: &str = r#"
window.__KAIREN_DESKTOP__ = true;
document.addEventListener("click", (event) => {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!link || link.target !== "_blank") return;
  event.preventDefault();
  window.location.href = link.href;
}, true);
"#;

fn window_builder<'a>(app: &'a AppHandle, label: &'a str, path: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let url = kairen_url().join(path).expect("a valid Kairen path");
    let handle = app.clone();
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .initialization_script(INIT_SCRIPT)
        .on_navigation(move |target| navigation::allow(&handle, target))
}

/// The main window, created on first use and shown again afterwards.
pub fn show_main(app: &AppHandle) -> Option<WebviewWindow> {
    let window = match app.get_webview_window(MAIN) {
        Some(window) => window,
        None => window_builder(app, MAIN, "/")
            .title("Kairen")
            .inner_size(1280.0, 840.0)
            .min_inner_size(720.0, 520.0)
            .build()
            .ok()?,
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    Some(window)
}

/// Pocket's capture screen in a small window above the others: an idea in two seconds.
fn show_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(CAPTURE) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = window_builder(app, CAPTURE, "/m/capture")
        .title("New idea")
        .inner_size(440.0, 640.0)
        .resizable(false)
        .always_on_top(true)
        .center()
        .build();
}

fn capture_shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::ALT | Modifiers::SUPER), Code::KeyK)
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Kairen", true, None::<&str>)?;
    let idea = MenuItem::with_id(app, "idea", "New idea…", true, Some("Alt+Super+K"))?;
    let sign_in = MenuItem::with_id(app, "sign_in", "Sign in with the browser…", true, None::<&str>)?;
    let check_updates = MenuItem::with_id(app, "check_updates", "Check for Updates…", updates::enabled(), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Kairen", true, Some("Super+Q"))?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &idea,
            &PredefinedMenuItem::separator(app)?,
            &sign_in,
            &check_updates,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id(attention::TRAY)
        .menu(&menu)
        .tooltip("Kairen")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                show_main(app);
            }
            "idea" => show_capture(app),
            "sign_in" => auth::start(app),
            "check_updates" => updates::check_now(app),
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone()).icon_as_template(false);
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // A second launch, or a kairen:// link on Windows and Linux, reaches the running app.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed && *shortcut == capture_shortcut() {
                        show_capture(app);
                    }
                })
                .build(),
        )
        .manage(auth::PendingSignIn::default())
        .manage(attention::Attention::default())
        .invoke_handler(tauri::generate_handler![attention::report_attention])
        .setup(|app| {
            let handle = app.handle().clone();
            let links = handle.clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    auth::handle_link(&links, &url);
                }
            });
            if let Err(error) = handle.global_shortcut().register(capture_shortcut()) {
                eprintln!("kairen: ⌥⌘K is taken by another app: {error}");
            }
            build_tray(&handle)?;
            show_main(&handle);
            updates::schedule(&handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Kairen");

    app.run(|app, event| match event {
        // Closing the main window hides it: the app stays in the menu bar and keeps notifying.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if label == MAIN => {
            api.prevent_close();
            if let Some(window) = app.get_webview_window(MAIN) {
                let _ = window.hide();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            show_main(app);
        }
        _ => {}
    });
}
