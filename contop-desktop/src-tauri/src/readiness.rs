//! Non-prompting checks only: never request TCC access or capture/control the screen.

#[tauri::command]
pub fn desktop_readiness() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "macos")]
    let (screen_recording, accessibility) = unsafe {
        (CGPreflightScreenCaptureAccess(), AXIsProcessTrusted())
    };
    #[cfg(not(target_os = "macos"))]
    let (screen_recording, accessibility) = (false, false);

    Ok(serde_json::json!({
        "platform": std::env::consts::OS,
        "data_dir": crate::data_dir()?.to_string_lossy(),
        "desktop_screen_recording": screen_recording,
        "desktop_accessibility": accessibility,
        // TCC can attribute the Python sidecar differently. Never infer its access
        // from the GUI process, or infer computer-use readiness from /health.
        "backend_permissions": "unverified",
        "manual_setup": cfg!(target_os = "macos"),
    }))
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}
