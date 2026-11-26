//! Desktop-account discovery. Never return credentials or equate a cache with live authorization.
use std::path::PathBuf;

fn workbuddy_app() -> Option<PathBuf> {
    let mut roots = vec![PathBuf::from("/Applications")];
    if let Some(home) = dirs::home_dir() { roots.push(home.join("Applications")); }
    roots.into_iter().map(|p| p.join("WorkBuddy.app")).find(|p| p.is_dir())
}

#[tauri::command]
pub fn desktop_account_status() -> serde_json::Value {
    let installed = cfg!(target_os = "macos") && workbuddy_app().is_some();
    let snapshot = dirs::home_dir().and_then(|home| {
        std::fs::read_to_string(home.join(".workbuddy/storage/skeleton/account-snapshot.json")).ok()
    }).and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
    let cached_login = snapshot.as_ref().and_then(|s| s.pointer("/primary/uid"))
        .and_then(|s| s.as_str()).is_some_and(|s| !s.is_empty());
    let directory = crate::data_dir().ok();
    let cli_ready = directory.as_ref().is_some_and(|p| p.join("workbuddy-cli/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy").is_file());
    let cli_version = directory.as_ref().and_then(|p| std::fs::read_to_string(p.join("workbuddy-cli/node_modules/@tencent-ai/codebuddy-code/package.json")).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|s| s.get("version").and_then(|v| v.as_str()).map(str::to_owned));
    serde_json::json!({"cli_ready": cli_ready, "cli_version": cli_version, "installed": installed, "cached_login": cached_login,
        "login_status": if cached_login {"cached"} else {"unknown"},
        "call_status": "unverified", "supported": cfg!(target_os = "macos"),
        "cli_login": crate::data_dir().ok().and_then(|p| std::fs::read_to_string(p.join("workbuddy-login-status.json")).ok())
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())})
}

#[tauri::command]
pub fn desktop_account_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if matches!(action.as_str(), "login" | "test" | "install") {
            if workbuddy_app().is_none() { return Err("请先下载并安装 WorkBuddy".into()); }
            let paths = crate::resolve_server_paths(&app)?;
            let python = paths.venv_dir.join("bin/python");
            let script = paths.server_dir.join("core/workbuddy_cli.py");
            if !python.is_file() || !script.is_file() { return Err("请先启动 Jerry 服务，完成运行环境准备".into()); }
            let mut command = std::process::Command::new(python);
            command.arg(script).env("CONTOP_DATA_DIR", crate::data_dir()?);
            if action == "test" { command.arg("--verify"); }
            if action == "install" { command.arg("--install"); }
            command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
                .spawn().map_err(|e| e.to_string())?;
            return Ok(());
        }
        let target = match action.as_str() {
            "quota" => workbuddy_app().ok_or("请先安装 WorkBuddy")?.to_string_lossy().into_owned(),
            "download" => "https://www.workbuddy.cn/".to_string(),
            _ => return Err("不支持的操作".into()),
        };
        let status = std::process::Command::new("/usr/bin/open").arg(target).status().map_err(|e| e.to_string())?;
        if status.success() { Ok(()) } else { Err("无法打开 WorkBuddy，请手动打开后登录".into()) }
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (app, action); Err("当前仅支持 macOS 桌面检测".into()) }
}
