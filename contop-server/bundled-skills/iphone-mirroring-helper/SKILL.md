---
name: iphone-mirroring-helper
description: 在用户要求时打开 Mac 的 iPhone 镜像并辅助查看连接状态；不处理扫码相机、手机解锁或验证码。
---

优先调用 launch_app 打开 macOS 的 iPhone 镜像（bundle ID com.apple.ScreenContinuity）；
若应用启动工具无法定位，使用 Spotlight 搜索「iPhone 镜像」并打开真实结果。
用窗口列表确认应用出现，不能仅凭发出启动指令就宣称手机已连接。
遇到手机使用中、需解锁、需认证，说明界面要求并等待用户操作。

Apple 官方限制：iPhone 镜像不支持手机相机和麦克风。
因此不能在镜像中执行小红书/QQ 的扫码相机。网站扫码应在 jerry助手 显示真实二维码，
用户使用实体手机完成；不得声称镜像能自动扫码。
参考：https://support.apple.com/en-us/120421
