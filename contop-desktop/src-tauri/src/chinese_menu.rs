use tauri::{menu::{Menu, MenuItemKind}, AppHandle, Runtime};

// Keep Tauri's native menu IDs, actions and keyboard shortcuts intact.
fn label(text: &str) -> String {
    let plain = text.replace('&', "");
    let translated = match plain.as_str() {
        "File" => "文件", "Edit" => "编辑", "View" => "查看",
        "Window" => "窗口", "Help" => "帮助", "Services" => "服务",
        "Undo" => "撤销", "Redo" => "重做", "Cut" => "剪切",
        "Copy" => "复制", "Paste" => "粘贴", "Select All" => "全选",
        "Minimize" => "最小化", "Maximize" | "Zoom" => "缩放",
        "Close" | "Close Window" => "关闭窗口",
        "Toggle Full Screen" | "Enter Full Screen" => "切换全屏",
        "Hide Others" => "隐藏其他应用", "Show All" => "显示全部",
        "Hide" => "隐藏 jerry助手", "Quit" => "退出 jerry助手", "About" => "关于 jerry助手",
        _ => {
            for (prefix, chinese) in [("About ", "关于 "), ("Hide ", "隐藏 "), ("Quit ", "退出 ")] {
                if let Some(name) = plain.strip_prefix(prefix) { return format!("{chinese}{name}"); }
            }
            return text.to_owned();
        }
    };
    translated.to_owned()
}

fn translate<R: Runtime>(items: Vec<MenuItemKind<R>>) -> tauri::Result<()> {
    for item in items {
        match item {
            MenuItemKind::Submenu(menu) => { menu.set_text(label(&menu.text()?))?; translate(menu.items()?)?; }
            MenuItemKind::Predefined(item) => item.set_text(label(&item.text()?))?,
            MenuItemKind::MenuItem(item) => item.set_text(label(&item.text()?))?,
            MenuItemKind::Check(item) => item.set_text(label(&item.text()?))?,
            MenuItemKind::Icon(item) => item.set_text(label(&item.text()?))?,
        }
    }
    Ok(())
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    translate(menu.items()?)?;
    Ok(menu)
}
