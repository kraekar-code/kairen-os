# Kairen for macOS

A thin [Tauri 2](https://tauri.app) shell around the deployed Kairen web app.
The windows load Kairen itself (the address in
`src-tauri/src/deployment.rs`, or `KAIREN_URL` at build time), so every
web deployment reaches the app without a new release. The shell only adds
what a browser tab cannot do:

| Feature | Where |
|---|---|
| Sign-in through the browser (Google refuses embedded web views) | `src-tauri/src/auth.rs`, Kairen's `src/lib/auth/desktop-handoff.ts` |
| Menu bar item: open Kairen, new idea, sign in, quit; the unread count next to it | `src-tauri/src/lib.rs`, `attention.rs` |
| ⌥⌘K anywhere: Pocket's capture in a small window | `src-tauri/src/lib.rs` |
| Dock badge and a notification when the unread count grows | `src-tauri/src/attention.rs`, Kairen's `desktop-bridge.ts` |
| Links that leave Kairen (GitHub, claude.ai, `claude-cli://`) open in macOS | `src-tauri/src/navigation.rs` |
| Closing the window keeps the app in the menu bar | `src-tauri/src/lib.rs` |
| Updates of the app itself: offered after launch, every 6 hours and from "Check for Updates…" | `src-tauri/src/updates.rs`, Kairen's `/api/desktop/update` |

## Security

The web app can call one native command, `report_attention` (its unread
count), and only from Kairen's origin (`src-tauri/capabilities/remote.json`).
No file, shell or opener access is exposed to the page: a script injected
into Kairen cannot reach the Mac.

## When to release

Only when something in `desktop/` changes. From Kairen, open **Mac app** in the
account menu (`/mac-app`): **Build version X.Y.Z** runs the **Desktop** workflow
with the version of the latest Kairen release, and **Download** serves the
newest `.dmg` through Kairen (the repository is private, so GitHub's
short-lived link is fetched with Kairen's GitHub credentials, which need
Actions read and write). Kairen finds the repository in
`KAIREN_DESKTOP_REPOSITORY` (owner/name), else in Vercel's Git variables.

Without Kairen, push a tag `desktop-vX.Y.Z` or run the workflow by hand with a
version: `.github/workflows/desktop.yml` builds an unsigned universal `.dmg`
and attaches it to the pre-release `desktop-vX.Y.Z` (a draft named after the
commit when no version is given). Keep the
web endpoints the shell calls (`/desktop/connect`, `/api/desktop/session`,
`report_attention`) backward compatible: installed apps keep their version.

The app is not signed by Apple yet. The first time, open it, choose **Done**,
then **System Settings → Privacy & Security → Open Anyway** (macOS 15 dropped
the right-click → Open shortcut). Signing and notarizing need an Apple
Developer account.

## Updates

Once installed, the app updates itself: it asks Kairen
(`/api/desktop/update?target=darwin&arch=…&current_version=…`) a little after
launch, every 6 hours and from **Check for Updates…** in the menu bar. Kairen
answers with the newest build when it is newer, and the app installs it after
the owner's yes, then relaunches. The update package (`.app.tar.gz`) is signed
with the updater key, and the app refuses one whose signature does not match
the public key compiled into it.

The key, made once on a Mac:

```bash
cd desktop && npx tauri signer generate -w ~/.tauri/kairen-updater.key
```

Then, in the repository's **Settings → Secrets and variables → Actions**:

- secret `TAURI_SIGNING_PRIVATE_KEY`: the content of `~/.tauri/kairen-updater.key`;
- secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password (empty if none);
- variable `KAIREN_UPDATER_PUBKEY`: the content of `~/.tauri/kairen-updater.key.pub`.

A build without them has no update package, and the app it makes never checks.
Losing the private key means installing the next build by hand once (with a
new key). The update check needs no session: it only tells about the newest
build of the app itself. The package download is behind the sign-in: the
updater sends the session cookie of the app's web view, so an app signed out of
Kairen cannot update. Builds from before this cookie was sent cannot either:
install the next one by hand once from the Mac app page.

## Develop

Building the app needs a Mac (macOS cannot be cross-compiled from Linux).

```bash
cd desktop
npm ci
npm run dev        # runs the shell against the deployed Kairen
npm run build      # .app and .dmg in src-tauri/target/release/bundle
```

Another deployment: build with `KAIREN_URL=https://… npm run build` and add
that origin to `src-tauri/capabilities/remote.json`.

The checks CI runs on a pull request that touches `desktop/`:

```bash
cd desktop/src-tauri
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```
