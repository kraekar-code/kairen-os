//! Signing in through the browser, PKCE-style (Kairen's
//! `src/lib/auth/desktop-handoff.ts`): the app keeps a verifier, the browser
//! confirms on Kairen and hands back `kairen://auth?code=…`, and the main
//! window trades code and verifier for its session cookie.

use std::sync::Mutex;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::{kairen_url, show_main};

/// The verifier of the sign-in in progress, if any; a link that arrives without one is ignored.
#[derive(Default)]
pub struct PendingSignIn(Mutex<Option<String>>);

pub fn new_verifier() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// S256: base64url(SHA-256(verifier)), what Kairen's `challengeOf` computes.
pub fn challenge_of(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn connect_url(kairen: &Url, challenge: &str) -> Url {
    let mut url = kairen.join("/desktop/connect").expect("a valid Kairen path");
    url.query_pairs_mut().append_pair("challenge", challenge);
    url
}

pub fn session_url(kairen: &Url, code: &str, verifier: &str) -> Url {
    let mut url = kairen.join("/api/desktop/session").expect("a valid Kairen path");
    url.query_pairs_mut().append_pair("code", code).append_pair("verifier", verifier);
    url
}

/// The code of a `kairen://auth?code=…` link, if that is what `url` is.
pub fn auth_code(url: &Url) -> Option<String> {
    if url.scheme() != "kairen" || url.host_str() != Some("auth") {
        return None;
    }
    url.query_pairs()
        .find(|(key, _)| key == "code")
        .map(|(_, value)| value.into_owned())
        .filter(|code| !code.is_empty())
}

/// Starts a sign-in: a fresh verifier, and Kairen's confirmation page in the browser.
pub fn start(app: &AppHandle) {
    let verifier = new_verifier();
    let url = connect_url(&kairen_url(), &challenge_of(&verifier));
    *app.state::<PendingSignIn>().0.lock().unwrap() = Some(verifier);
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
}

/// A `kairen://` link opened by the browser: finishes the sign-in it carries.
pub fn handle_link(app: &AppHandle, url: &Url) {
    let Some(code) = auth_code(url) else { return };
    let Some(verifier) = app.state::<PendingSignIn>().0.lock().unwrap().take() else {
        return;
    };
    if let Some(window) = show_main(app) {
        let _ = window.navigate(session_url(&kairen_url(), &code, &verifier));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_challenge_is_rfc_7636_s256() {
        // RFC 7636, appendix B.
        assert_eq!(
            challenge_of("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let verifier = new_verifier();
        assert_eq!(verifier.len(), 43);
        assert_eq!(challenge_of(&verifier).len(), 43);
    }

    #[test]
    fn only_kairen_auth_links_carry_a_code() {
        assert_eq!(auth_code(&Url::parse("kairen://auth?code=abc").unwrap()).as_deref(), Some("abc"));
        assert_eq!(auth_code(&Url::parse("kairen://auth?code=").unwrap()), None);
        assert_eq!(auth_code(&Url::parse("kairen://other?code=abc").unwrap()), None);
        assert_eq!(auth_code(&Url::parse("https://auth/?code=abc").unwrap()), None);
    }

    #[test]
    fn urls_carry_their_parameters_encoded() {
        let kairen = Url::parse("https://kairen.example").unwrap();
        assert_eq!(
            connect_url(&kairen, "abc").as_str(),
            "https://kairen.example/desktop/connect?challenge=abc"
        );
        assert_eq!(
            session_url(&kairen, "a+b", "v").as_str(),
            "https://kairen.example/api/desktop/session?code=a%2Bb&verifier=v"
        );
    }
}
