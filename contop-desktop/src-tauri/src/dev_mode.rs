//! Development-only reload/lifecycle helpers. Release builds ignore these env flags.
use std::path::Path;
use std::process::Command;

pub fn configure_reload(command: &mut Command, server_dir: &Path, enabled: bool) {
    if !cfg!(debug_assertions) || !enabled { return; }
    command.args(["--reload", "--reload-delay", "0.5", "--reload-dir"])
        .arg(server_dir);
    for excluded in [".venv", "tests", "__pycache__", ".pytest_cache", "*.log"] {
        command.args(["--reload-exclude", excluded]);
    }
}

pub fn setup_lifecycle(app: tauri::AppHandle) {
    #[cfg(all(debug_assertions, target_os = "macos"))]
    {
        let Some(file) = std::env::var_os("JERRY_DEV_SESSION_FILE") else { return; };
        let Ok(pid) = std::env::var("JERRY_DEV_LAUNCHER_PID").unwrap_or_default().parse::<i32>() else { return; };
        if pid <= 1 { return; }
        let file = std::path::PathBuf::from(file);
        std::thread::spawn(move || loop {
            let launcher_alive = unsafe { libc::kill(pid, 0) == 0 };
            if !file.is_file() || !launcher_alive {
                // app.exit runs the existing Exit cleanup for all owned sidecars.
                app.exit(0);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        });
    }
    #[cfg(not(all(debug_assertions, target_os = "macos")))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reload_is_opt_in_and_scoped_to_server_source() {
        let mut off = Command::new("uvicorn");
        configure_reload(&mut off, Path::new("/project/server"), false);
        assert_eq!(off.get_args().count(), 0);
        let mut on = Command::new("uvicorn");
        configure_reload(&mut on, Path::new("/project/server"), true);
        let args: Vec<_> = on.get_args().map(|v| v.to_string_lossy().to_string()).collect();
        if cfg!(debug_assertions) {
            assert_eq!(&args[..5], ["--reload", "--reload-delay", "0.5", "--reload-dir", "/project/server"]);
            assert!(args.contains(&".venv".to_string()));
        } else { assert!(args.is_empty()); }
    }
}
