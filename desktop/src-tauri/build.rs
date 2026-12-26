fn main() {
    // Compiled in with option_env! (src/lib.rs, src/updates.rs): a change must rebuild the app.
    println!("cargo:rerun-if-env-changed=KAIREN_URL");
    println!("cargo:rerun-if-env-changed=KAIREN_UPDATER_PUBKEY");
    // `report_attention` is the only command the Kairen web app may call (capabilities/remote.json).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["report_attention"])))
        .expect("failed to run tauri-build");
}
