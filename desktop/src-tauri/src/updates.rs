//! Updates of the app itself (the web app needs none: the windows load it).
//! Kairen answers `/api/desktop/update` with the newest build the Desktop
//! workflow made, signed with the updater key; the app checks a little after
//! launch, then every few hours, and on "Check for Updates…" in the menu bar.
//! Nothing installs without the owner's yes, and the app relaunches after.
//!
//! Builds without `KAIREN_UPDATER_PUBKEY` (the key's public half, set at
//! compile time by the workflow) cannot verify a package, so they never check.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;
use url::Url;

use crate::{kairen_url, MAIN};

/// The first automatic check waits for the window and the sign-in to settle.
const FIRST_CHECK: Duration = Duration::from_secs(30);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// One check at a time: two dialogs offering the same update would be noise.
static CHECKING: AtomicBool = AtomicBool::new(false);

/// The updater key's public half, when this build has one.
pub fn pubkey() -> Option<&'static str> {
    option_env!("KAIREN_UPDATER_PUBKEY").map(str::trim).filter(|key| !key.is_empty())
}

pub fn enabled() -> bool {
    pubkey().is_some()
}

/// Where the app asks; the updater fills in the `{{…}}` variables.
pub fn endpoint(kairen: &Url) -> Url {
    kairen
        .join("/api/desktop/update?target={{target}}&arch={{arch}}&current_version={{current_version}}")
        .expect("a valid Kairen path")
}

/// The `Cookie` header for Kairen's own cookies, the session's among them:
/// the package download is behind the sign-in. None when there are none.
pub fn cookie_header<'a>(cookies: impl IntoIterator<Item = (&'a str, &'a str)>) -> Option<String> {
    let header = cookies
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ");
    (!header.is_empty()).then_some(header)
}

/// The cookies the web views hold for Kairen (they share one store), read off
/// the main window, or any other when it is gone.
fn kairen_cookies(app: &AppHandle) -> Option<String> {
    let window = app
        .get_webview_window(MAIN)
        .or_else(|| app.webview_windows().into_values().next())?;
    let cookies = window.cookies_for_url(kairen_url()).ok()?;
    cookie_header(cookies.iter().map(|cookie| (cookie.name(), cookie.value())))
}

pub fn offer_message(version: &str, current: &str) -> String {
    format!("Kairen {version} is available (you have {current}). Install it now? Kairen relaunches when it is done.")
}

/// Checks a little after launch, then every few hours, in the background.
pub fn schedule(app: &AppHandle) {
    if !enabled() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        loop {
            tauri::async_runtime::block_on(check(&app, false));
            std::thread::sleep(EVERY);
        }
    });
}

/// "Check for Updates…" in the menu bar: says so when there is nothing new, or when the check fails.
pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { check(&app, true).await });
}

async fn check(app: &AppHandle, interactive: bool) {
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(error) = run(app, interactive).await {
        eprintln!("kairen: the update check failed: {error}");
        if interactive {
            app.dialog()
                .message(format!("Kairen could not check for updates: {error}"))
                .title("Check for Updates")
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    CHECKING.store(false, Ordering::SeqCst);
}

async fn run(app: &AppHandle, interactive: bool) -> Result<(), String> {
    let Some(key) = pubkey() else {
        return Err("this build of Kairen cannot verify updates; download the newest one from the Mac app page".into());
    };
    let current = app.package_info().version.to_string();
    let mut builder = app.updater_builder().pubkey(key);
    if let Some(cookies) = kairen_cookies(app) {
        // Sent on the check and the download; reqwest drops it on the redirect to GitHub.
        builder = builder.header("Cookie", cookies).map_err(|error| error.to_string())?;
    }
    let updater = builder
        .endpoints(vec![endpoint(&kairen_url())])
        .and_then(|builder| builder.build())
        .map_err(|error| error.to_string())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        if interactive {
            app.dialog()
                .message(format!("Kairen {current} is the newest version."))
                .title("Check for Updates")
                .show(|_| {});
        }
        return Ok(());
    };
    let install = app
        .dialog()
        .message(offer_message(&update.version, &current))
        .title("Update Kairen")
        .buttons(MessageDialogButtons::OkCancelCustom("Install and Relaunch".into(), "Later".into()))
        .blocking_show();
    if !install {
        return Ok(());
    }
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_endpoint_is_on_kairen_with_the_updater_variables() {
        let url = endpoint(&Url::parse("https://kairen.example.com").unwrap());
        assert_eq!(url.host_str(), Some("kairen.example.com"));
        assert_eq!(url.path(), "/api/desktop/update");
        let query = url.query().unwrap();
        for variable in ["target", "arch", "current_version"] {
            assert!(query.contains(&format!("{variable}=")), "{query}");
        }
        // The updater substitutes the variables in the URL's text, encoded or not.
        let text = url.as_str();
        assert!(
            text.contains("{{current_version}}") || text.contains("%7B%7Bcurrent_version%7D%7D"),
            "{text}"
        );
    }

    #[test]
    fn the_cookie_header_joins_every_cookie() {
        assert_eq!(cookie_header([]), None);
        assert_eq!(
            cookie_header([("__Secure-authjs.session-token.0", "a"), ("__Secure-authjs.session-token.1", "b")]).as_deref(),
            Some("__Secure-authjs.session-token.0=a; __Secure-authjs.session-token.1=b")
        );
    }

    #[test]
    fn the_offer_names_both_versions() {
        let message = offer_message("0.46.0", "0.45.1");
        assert!(message.contains("0.46.0") && message.contains("0.45.1"));
    }
}
