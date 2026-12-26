//! The unread count the Kairen web app reports (its notification bell): the
//! Dock badge, the count next to the menu bar icon, and a notification when
//! it grows.

use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::MAIN;

pub const TRAY: &str = "kairen";

/// The last count reported; None until the first report, which never notifies.
#[derive(Default)]
pub struct Attention(Mutex<Option<u32>>);

/// Whether going from `previous` to `unread` deserves a notification: only a rise after the first report.
pub fn should_notify(previous: Option<u32>, unread: u32) -> bool {
    matches!(previous, Some(before) if unread > before)
}

/// Neutral on purpose, like Kairen's Web Push: no titles or details on a lock screen.
pub fn notification_body(unread: u32) -> String {
    match unread {
        1 => "1 thing waits for you".to_string(),
        n => format!("{n} things wait for you"),
    }
}

/// Called by the web app (`report_attention` in `capabilities/remote.json`) with the bell's count.
#[tauri::command]
pub fn report_attention(app: AppHandle, state: State<'_, Attention>, unread: u32) {
    let previous = state.0.lock().unwrap().replace(unread);
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.set_badge_count(if unread > 0 { Some(unread as i64) } else { None });
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_title(if unread > 0 { Some(unread.to_string()) } else { None });
    }
    if should_notify(previous, unread) {
        let _ = app
            .notification()
            .builder()
            .title("Kairen needs you")
            .body(notification_body(unread))
            .show();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_rise_after_the_first_report_notifies() {
        assert!(!should_notify(None, 3), "launching with 3 unread is not news");
        assert!(should_notify(Some(1), 2));
        assert!(!should_notify(Some(2), 2));
        assert!(!should_notify(Some(3), 1));
        assert_eq!(notification_body(1), "1 thing waits for you");
        assert_eq!(notification_body(4), "4 things wait for you");
    }
}
