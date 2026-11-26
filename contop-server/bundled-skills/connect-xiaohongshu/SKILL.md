---
name: connect-xiaohongshu
description: 使用本机小红书 MCP 扫码登录、保存会话和检查登录状态；不发布笔记。
---

调用 `connect_xiaohongshu(action="open")`，获取小红书 MCP 登录二维码。
二维码只显示在 jerry助手 的「连接」页，不进入模型消息。请用户用实体手机小红书 App 扫码确认。
扫码成功后 MCP 自动把会话保存在 jerry助手 本地数据目录，后续重启复用，不需每次扫码。
用户说完成后调用 `action="check"`，MCP 使用保存的会话检查实际登录，客户端同步更新。
只有返回 `state=connected` 才能确认登录。`waiting_scan`、`needs_user`、`unknown` 都不是已登录。
`action="refresh"` 明确重新生成二维码；不要循环刷新使用户正在扫描的二维码失效。
`browser_mode=xiaohongshu_mcp` 时不调用 `report`，不自行把 Chrome 的登录结果回传成 MCP 登录。

Chrome 与 MCP 是不同会话。第一次切换 MCP 可能需要重新扫码一次，不读取或搬运 Chrome Cookie。
重启后客户端保存上次检查结果，但显示「待验证」，应通过 check 确认当前会话仍有效。
不能读取 Cookie 文件、密码、验证码，不把本地凭据发给模型或第三方。
本连接仅开放登录和检查能力，不发布、评论、点赞或修改账号内容。

如果未安装 MCP、返回旧的 `browser_mode=current_chrome`，说明仍使用旧的日常 Chrome 检查路线。
应如实说明 MCP 未接入，不能声称已保存 MCP 会话。安装入口是项目 scripts/setup-xiaohongshu-mcp.py。
等待扫码或安全验证时请用户在手机/官网完成，不代替用户确认协议或验证。
