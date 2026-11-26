> 当前应用显示名称为 **jerry助手**（2026-10-22）。Mac 产物为 `jerry助手.app`；iOS 保留内部产物名 `Dodo.app`，桌面显示名为 `jerry助手`。历史记录中的旧名不代表当前显示名称。

# Dodo 嘟嘟 Android 开发包

必须使用包含 `react-native-webrtc` 的原生开发构建；Expo Go 无法加载该原生模块。
应用标识为 `com.sprix.privatecomputer`，不覆盖 Contop。OTA 已禁用，无上游 Expo 账号或项目归属。

## 构建

在 `contop-mobile` 目录运行：

```sh
bash scripts/android-dev.sh build
```

脚本只在本次进程设置 Java 21、SDK 路径与 Gradle 缓存，使用仓库下的
`.toolchains/android-sdk` 和 `.toolchains/gradle`。不会安装 APK 或启动真实设备。
SDK 用户缓存也通过进程内 `ANDROID_USER_HOME` 放在项目 SDK 的 `user/` 下。
脚本用受版本控制的 `android-local-java.gradle` 将 Foojay 插件解析固定为 1.0.0，
修复 RN 0.83 内置 0.5.0 与 Gradle 9 不兼容的问题，不手改 `node_modules`。
本机只有 Java 21 时，该初始化文件仅覆盖 RN 构建插件的
JDK 17 工具链请求，保留其 Java/Kotlin 字节码目标 11，避免 RN 0.83 的旧 Foojay
解析器在 Gradle 9 上触发 `IBM_SEMERU` 错误。额外 JDK 自动下载被禁用，
Gradle worker 限为 2；不修改全局 Java 或 `node_modules`。
上游问题与修复依据：[RN 回迁问题](https://github.com/reactwg/react-native-releases/issues/1349)、
[Foojay 1.0.0](https://plugins.gradle.org/plugin/org.gradle.toolchains.foojay-resolver/1.0.0)。
输出 `android/app/build/outputs/apk/release/app-release.apk`（ARM64）。
构建使用 `assembleRelease` 内嵌 JS，无需 Metro，但仅采用 Expo 默认的本地 **debug 签名**。
脚本构建前确认 release 变体仍使用 debug 签名；不是生产签名、商店发布包，不上传任何平台。
`run` 命令用于另外的 debug 开发包，仍需要 Metro，不代表安装上述独立测试包。

生产代码检查：`npm run typecheck:app`。`tsconfig.app.json` 排除测试夹具；
完整 `tsconfig.json` 仍保留原有测试类型错误，不能声称全仓类型检查通过。
主配置与 Metro 已有兼容逻辑对应：Anthropic 映射到实际 dist 入口，
关闭 exports 映射限制以解析 WebRTC 的 event-target-shim/index；没有 `any` 占位声明。
OpenAI 语音转写改为原生临时 WAV 文件的 multipart 上传，完成/失败均清理临时文件。
旧 OpenRouter 语音选择明确提示此版本不支持；文字/执行模型不受此限制。

SDK 需先由用户阅读并接受 Android SDK 许可。官方工具下载入口：
https://developer.android.com/studio#command-line-tools-only
当前已核验 Mac ARM 工具文件为 `commandlinetools-mac_arm64-15859902_latest.zip`，
SHA-256 为 `835b62a26162b229b441d1f6d4680383815a270809eb33522c0d480fa5002c4e`。
工具放入 `.toolchains/android-sdk/cmdline-tools/latest`。
本项目 RN 0.83.4 需要 Android platform 36、build-tools 36.0.0、NDK 27.1.12297006；
本次已安装 platform-tools 37.0.1、platform 36 revision 2、build-tools 36.0.0、
NDK 27.1.12297006、CMake 3.22.1。安装前核验这些官方包均引用 `android-sdk-license`，
仅在用户明确同意后接受该许可，没有批量接受额外条款。不要绕过 SDK 许可提示。

## 用户主动选择手机安装、运行

手机开启开发者选项和 USB 调试，并在手机上确认电脑授权，然后运行：

```sh
bash scripts/android-dev.sh run
# 或明确选择已经授权的设备：
bash scripts/android-dev.sh run DEVICE_SERIAL
```

`run` 显式执行 `expo run:android --device`，会安装到选中的设备并启动 Metro。
已有开发包时可单独运行 `bash scripts/android-dev.sh metro`。
USB 调试可使用 `adb reverse tcp:8081 tcp:8081` 连接 Metro；
桌面配对的服务器地址仍须是手机可访问的局域网/Tailscale/HTTPS 地址，不能填手机自己的 localhost。

## 接管验收

1. 配对后看到真实桌面，正常聊天能调用实际 Agent。
2. 点击「我来接管」，在 `pausing` 时所有桌面输入仍不可用；收到 `manual` ACK 才启用。
3. 每个 `manual_control` 携带当前 `epoch`；mouse_down/up、键盘、文本、点击走可靠通道，只有移动走快速通道。
4. `manual` ACK 后立即发送 heartbeat，之后每 2 秒发送；退后台立即 release、禁用输入并停止心跳。
5. 回前台/断线重连不得恢复旧控制权，也不得自动继续任务。后台锁定与组件卸载不发送 session_end。
6. 验证码显示中文人工处理提示；「处理好了，继续任务」发送 resume；关闭控制发送 release。
7. 有任务时 release 保持暂停；无任务时按服务端 ACK 回到 agent。显式「结束会话并停止任务」才发送 session_end。
8. Mac 快捷键发 command；中文文本走 type_text（最多 4096 字符）。
9. 忘记连接走带 Bearer 的 POST /api/device/revoke；远端未确认时明确提示本机忘记和电脑端撤销。

真机 WebRTC 画面、拖动、中文输入及后台切换仍需实际 Android 手机验收。模拟通道单元测试不等价于真机验收。
