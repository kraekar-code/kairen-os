//! Which navigations stay in the app's windows. Kairen itself stays; Google's
//! sign-in becomes the browser sign-in (`auth`); everything else (GitHub,
//! claude.ai, `claude-cli://`, mail links) opens in the system.

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::{auth, kairen_url};

/// Where a navigation goes, decided from its URL alone.
#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    /// Kairen, or the app's own pages: load it in the window.
    Stay,
    /// Google's sign-in, which refuses embedded web views.
    SignIn,
    /// Anything else: hand it to macOS.
    System,
}

pub fn route(kairen: &Url, target: &Url) -> Route {
    match target.scheme() {
        "about" | "blob" | "data" | "tauri" => return Route::Stay,
        _ => {}
    }
    if target.origin() == kairen.origin() {
        return Route::Stay;
    }
    if target.host_str() == Some("accounts.google.com") {
        return Route::SignIn;
    }
    Route::System
}

/// The windows' navigation policy: true lets the web view load `target`.
pub fn allow(app: &AppHandle, target: &Url) -> bool {
    match route(&kairen_url(), target) {
        Route::Stay => true,
        Route::SignIn => {
            auth::start(app);
            false
        }
        Route::System => {
            let _ = app.opener().open_url(target.as_str(), None::<&str>);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn kairen_stays_and_other_sites_leave() {
        let kairen = url("https://kairen.example.com");
        assert_eq!(route(&kairen, &url("https://kairen.example.com/projects/shop")), Route::Stay);
        assert_eq!(route(&kairen, &url("about:blank")), Route::Stay);
        assert_eq!(
            route(&kairen, &url("https://accounts.google.com/o/oauth2/v2/auth?x=1")),
            Route::SignIn
        );
        assert_eq!(route(&kairen, &url("https://github.com/acme/shop/pull/1")), Route::System);
        assert_eq!(route(&kairen, &url("claude-cli://open?repo=acme/shop&q=hi")), Route::System);
        assert_eq!(route(&kairen, &url("https://kairen.example.com.evil.example/")), Route::System);
        assert_eq!(
            route(&kairen, &url("http://kairen.example.com/")),
            Route::System,
            "another scheme is another origin"
        );
    }
}
