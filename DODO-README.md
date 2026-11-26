> 当前应用显示名称为 **jerry助手**（2026-10-22）。Mac 产物为 `jerry助手.app`；iOS 保留内部产物名 `Dodo.app`，桌面显示名为 `jerry助手`。历史记录中的旧名不代表当前显示名称。

# Dodo 嘟嘟 · 开发版

这是 Dodo 个人测试项目。应用界面和安装显示名称已改为 Dodo；正式壳保留 `com.sprix.privatecomputer`，Mac 热更新开发壳使用独立的 `com.sprix.privatecomputer.dev`。手机标识、已有 URL scheme、原数据目录与仓库路径不变。历史验证记录和 Apple profile 名称不改写，上游 Contop 许可证与署名保留。

在自己的 Mac 上执行任务，用 RN / Expo 手机 App 发指令、看桌面，必要时接管同一个桌面，处理登录或验证码后继续任务。

这是基于 [Contop](https://github.com/slopedrop/contop) 的开发分支，基线提交 `36c22760a91dec8b02ed7e33b4898cda0676cb61`。保留上游 MIT 许可证及版权声明。Mac 日常开发已改用固定 Apple Development 证书签名的热更新壳，不再使用 ad-hoc 临时签名；没有公证或独立 DMG，未发布应用商店。

## 本次实现

- 复用上游 Tauri Mac 壳、Python/FastAPI + ADK 执行器、aiortc 桌面视频和 RN/Expo 客户端。
- 手机发起接管后，电脑先阻止新的 Agent 动作，等当前动作完成，才确认手动操作。交接过程中不能点电脑。
- 每次输入携带接管版本号；过期输入、未授权输入被拒绝。手动输入串行执行，不让松开鼠标被移动事件取消。
- 手动模式每 2 秒续约，10 秒未续约释放鼠标并保持任务暂停。手机断线不自动恢复 Agent。
- 正常 Agent 任务与传输连接分离；手机网络断开时任务可继续，在需要人工确认处等待。同一配对重新连接后恢复任务和消息。明确结束会话仍停止任务。
- Agent 有 `request_human_help(reason)` 工具；遇到验证码/登录可请求人工处理。它不是万能验证码检测器，更不会自动破解验证码。
- 继续任务时，旧坐标和旧动作失效，必须重新观察屏幕；浏览器操作保持可见窗口及原有 tab。
- 本机管理接口不向手机/公网开放；手机用配对令牌访问远程会话。开发数据隔离到 `.local-state/`。

## 目录

```text
contop-mobile/       RN + Expo 手机 App（需要原生 development build）
contop-desktop/      Tauri Mac 桌面 App / 配对 / 设置 / 权限检查
contop-server/       本机 Agent、屏幕流、输入交接、会话执行
contop-cli-proxy/    上游可选模型 CLI 代理，不是本版本必须条件
scripts/dev-mac.sh   Mac 开发启动器
scripts/mac-doctor.sh 只读开发环境检查
```

## 启动开发版

日常只需运行 `bash scripts/dev-mac.sh`，再点「首页 → 启动服务」。
前端保存后热更新或自动刷新；Python 保存后自动重启服务，不重新编译/签名原生壳。
后端重启会中断执行中的 Agent 任务和手机会话。Rust 原生代码改动仍需退出后重跑
同一条命令做增量编译，但不做前端生产打包或安装包。新壳名为 **Dodo 嘟嘟 开发版**，
首次切换可能要授权一次；证书公钥指纹固定在 `.local-state/development-signing.json`，
证书失效时明确报错，不自动换身份或降级到临时签名。
详细说明见 [Mac 热更新开发说明](contop-desktop/MAC-DEVELOPMENT.md)。

### Mac 本地对话

左侧「对话」可直接给这台 Mac 下指令，无需手机连接。先在「首页」启动服务，
在「设置」保存 DeepSeek 密钥；对话复用服务器配置的 `deepseek/deepseek-flash`，
不把密钥写入对话记录。输入后点「发送指令」或按 ⌘ Enter，操作与结果显示在记录区。
可「停止任务」、允许/拒绝单次确认，人工处理后点「我已处理，继续任务」。

本地对话使用现有 ExecutionAgent 和辅助功能后端，与手机共用桌面所有权；
另一端正在执行或接管时不会抢占。`/api/local-chat/*` 只接入受本机管理保护的
主服务，公网信令中继没有这些路由。界面保留最近 60 条事件；服务重启清空本地
聊天视图，不自动重放任务。DeepSeek 是文本模型，不能保证纯图形界面操作成功；
读屏/输入仍依赖 macOS 授权。iPhone 镜像的认证由用户完成，不自动解锁或处理验证码。

### 手机流量 / 跨网络个人测试

已新增自有 WSS 信令中继和带凭据的 TURN 配置入口，不再限于同一 Wi-Fi。
本机保留配对鉴权；独立信令端口不提供管理、设置或密钥接口。
现有个人测试部署的启动、重新扫码、端口、验证脚本、回退和证书到期说明见
[Dodo 中继部署说明](deployment/relay/README.md)。退出 Mac App 后运行
`bash scripts/launch-mac.sh --remote`，再在 App 中 Start Server。

2026-10-16：中继版 Release 已签名安装到 iPhone999；云端 TLS/鉴权信令、
UDP/TCP TURN 双向合成传输及管理接口隔离已验证，Mac 重启后录屏与辅助功能
预检均通过。**手机关闭 Wi-Fi 后的真实画面和鼠标接管，仍待用户验收**。
以上是旧版验证记录。旧 ad-hoc 壳的授权不能视作新 **Dodo 嘟嘟 开发版** 的授权；
新开发壳使用固定证书与 LaunchServices 启动，不直接修改 TCC 数据库。

### 环境准备

前提：macOS、Node 20+、Python 3.12+、uv、Rust/Cargo、Xcode；iOS 还需要 CocoaPods。Android 使用 Android SDK。不要使用 Expo Go：它不包含 `react-native-webrtc` 原生模块。

在仓库根目录安装依赖：

```bash
cd contop-server
UV_HTTP_TIMEOUT=180 uv sync --group dev --extra macos
cd ../contop-mobile
npm ci
cd ..
bash scripts/dev-mac.sh --prepare-desktop
bash scripts/mac-doctor.sh
```

启动 Mac App（默认只监听 `127.0.0.1:8765`）：

```bash
bash scripts/dev-mac.sh
```

手机同 Wi-Fi 测试时，显式允许 LAN：

```bash
bash scripts/dev-mac.sh --lan
```

**日常开发优先使用上面的 `dev-mac.sh`**，它已通过 macOS LaunchServices 启动固定签名开发壳，无需每次打包。不要直接执行 `.app/Contents/MacOS/contop-desktop`，以免改变 TCC 权限归属。只有需要非热更新的独立窗口测试时，退出开发版后再显式构建：

```bash
bash scripts/dev-mac.sh --build
bash scripts/launch-mac.sh --lan
```

该启动器只给本 App 传递隔离数据目录、端口和 LAN 设置，不修改全局环境或权限。切换为标准启动后，需分别给 Dodo App 授予屏幕录制与辅助功能；以前开发终端的权限不等于 App 权限。

在桌面 App 中启动服务器并生成配对二维码。无模型密钥也可以先验证手动远控；执行 AI 任务前再配置模型服务。在系统设置 → 隐私与安全性中，手动授予**实际运行的 App / 终端 / Python 宿主**屏幕录制和辅助功能权限。桌面壳有权限不代表 Python 已有权限。健康检查成功也不代表模型、屏幕或鼠标可用。

用户现已改为优先安装到真实 iPhone。2026-10-16，ARM64、内嵌 JS、无需 Metro 的 Release 已使用用户授权的团队 `2956MCGYG7` 开发证书签名，成功安装并启动到 iPhone999，用户已看到 Mac 实时桌面。产物：`contop-mobile/.expo/ios-device-build/Build/Products/Release-iphoneos/Dodo.app`。后续每次新版构建、安装和功能验收需分别记录，旧包的成功不代表新包验收。

旧团队证书失效的阻塞已解决：按用户授权创建了新的开发证书与本应用 profile，未撤销其他证书。手机鼠标、键盘控制尚待验收；屏幕视频可见不等于输入权限已生效。

### DeepSeek

Mac Settings 已新增独立的 DeepSeek API Key 输入框。手机对话与 Mac 执行使用 `deepseek/deepseek-flash`，只直连 `https://api.deepseek.com`，不会把该密钥发给 OpenAI 或 OpenRouter。当前适配器固定关闭思考模式，避免工具调用历史缺少 reasoning_content；不提供 DeepSeek 语音转文字。

保存后重新生成 Mac 配对二维码。已配对手机从菜单选择“结束会话并停止任务”，返回连接页后点“重新扫码更新配置”，扫描新码；无需 Forget Connection，也不要选择 Temp Connection。然后在手机设置中将 Conversation / Execution 两个模型都选为 DeepSeek Flash。App 升级不会自动同步密钥，旧二维码也不包含新增密钥。密钥存于手机 SecureStore；Mac 沿用本地配置文件（不是加密 Keychain），应保持文件权限 0600。二维码也含凭据，不要截图分享或提交 Git。

只进行无电脑动作的模型适配器检查：使用 server venv 运行 `scripts/check-deepseek.py`，通过 `CONTOP_DATA_DIR` 指定配置目录。它会产生少量模型调用费用，但只发送合成测试文字和虚拟工具结果，不发送桌面或文件内容。

后续编译、签名和安装命令见 [iPhone 真机开发说明](contop-mobile/IOS_DEVELOPMENT.md)，脚本将三种操作分开，签名团队和安装设备必须显式指定。

Android SDK 已在本项目安装；安卓编译按用户要求停止，未产出 APK。后续需要恢复时，可构建内嵌 JS、无需 Metro 的测试 APK，详见 [Android 开发说明](contop-mobile/ANDROID_DEVELOPMENT.md)：

```bash
cd contop-mobile
bash scripts/android-dev.sh build
# 产物：android/app/build/outputs/apk/release/app-release.apk
```

安卓脚本使用本地 debug key 签名的 ARM64 测试包，不是上架包。在产物验证完成前，不得把打包脚本当作已经构建成功。iPhone 真机需要用户确认开发团队并具备匹配的设备描述文件。不要把配对二维码、模型密钥或 `.local-state` 上传 GitHub。

Mac 开发版位于 `contop-desktop/src-tauri/target/release/bundle/macos/Dodo 嘟嘟.app`，仍依赖本源码目录、Python 虚拟环境及 uv；启动方法与权限边界见 [Mac 开发说明](contop-desktop/MAC-DEVELOPMENT.md)。

只调试后端时（不启动桌面 App）：

```bash
cd contop-server
CONTOP_DATA_DIR="$PWD/../.local-state" \
CONTOP_SKIP_BOOTSTRAP=1 CONTOP_PORT=8765 CONTOP_HOST=127.0.0.1 \
uv run --no-sync python main.py
```

`CONTOP_SKIP_BOOTSTRAP=1` 避免启动时下载视觉模型、PinchTab 和操作电源状态。它不会准备浏览器自动化二进制。可以先选择 Accessibility 后端操作已打开的浏览器；若需要 PinchTab，则在检查依赖后启用完整初始化。不要仅为验证接口启动未知任务。

## 手机接管协议

```text
手机对话 → WebRTC 数据通道 → Mac Agent → 可见浏览器 / 原生应用
                            ↓ 遇到人工步骤
手机收到 waiting_for_human → 点击“我来接管”
                            ↓ 等电脑确认 manual + epoch
手机鼠标/拖动/键盘 → 同一个 Mac 登录会话
                            ↓ 点击“处理好了，继续任务”
Mac 清空旧输入 → 重新观察 → 继续原任务
```

客户端：`control_request {action: takeover | resume | release | heartbeat}`。

服务端：`control_state {mode, epoch, reason, resumable, host_platform}`。

输入：`manual_control {action, epoch, ...}`，没有当前 `manual` 授权不得发送。`release` 只释放人工操作，不自动继续正在暂停的任务；没有运行中的任务时返回空闲 Agent 模式。`resume` 才恢复任务。`session_end` 是明确停止会话。

交接会等待当前原子工具完成。CLI 启动的外部后台进程、正在进行的外部网络请求不能靠鼠标接管撤回；本版本不是系统级沙箱，不能承诺任意任务随时瞬停或外部副作用 exactly-once。

## 真机验收

无需模型密钥也可以配对后验证手动远控；配置可用模型后才验收对话执行任务。

1. 同一 Wi-Fi 配对，手机能看到 Mac 当前窗口（不是静态截图）。
2. 发“打开浏览器搜索今天的天气”。确认是 Mac 上的真实可见浏览器。
3. 执行中点接管：先显示交接中，确认后才能移动、点击和拖动，Agent 不再抢鼠标。
4. 在自己测试页面拖动滑块、输入中文；在同一浏览器窗口中完成，不另开会话。
5. 点继续：Agent 重新观察当前页面，不重复之前已经发送/提交的动作。
6. 按住拖动时把手机切到后台/断网：鼠标在租约到期后释放，任务不会自动恢复。
7. 正常运行中断网再重连：任务结果仍可见，不因为一次断线自动重发任务。
8. 从另一台设备请求 `/api/settings` 或 `/api/decrypted-keys`，应得到 403。

自动化测试中的电脑输入使用 fake/mock；测试通过不等于上述真机验收已通过。截图权限、实际模型调用、验证码人机交接和跨网络连通需要分别验收。

定向回归：在仓库根目录运行 `bash scripts/verify-private-computer.sh`。包含真实本地 WebRTC 传输测试，但物理截图和鼠标输入仍被替换，不会操纵你的电脑。上游完整测试还包含需要 Windows 的 `WINFUNCTYPE` 用例，不能把在 Mac 上的失败当成已验证 Windows 支持。

## 网络与安全边界

- 首轮使用可信 Wi-Fi。LAN 信令使用 `ws://`，不要在不可信公共 Wi-Fi 暴露端口；跨互联网需要可信 VPN 或正确的 TLS 信令与 TURN 配置。
- WebRTC 视频/数据通道有传输加密，但不替代设备身份验证和管理接口隔离。
- “私有电脑”指任务在你的 Mac 执行，不代表模型离线运行。使用云模型时，对话、工具结果和相关截图可能发送给所配置的模型提供商；请先确认其数据处理方式。
- 国内网络不保证可访问上游默认 Google STUN / Cloudflare；腾讯云可以承载你自己的信令/TURN，电脑仍是你的 Mac。本版本不会自动替你购买或配置云服务。
- 可用 `CONTOP_ICE_SERVERS` JSON 数组配置自己的 STUN/TURN（支持 `urls`、`username`、`credential`），`[]` 可用于不依赖公网 STUN 的 LAN 测试。配置后重新生成配对码。TURN 密码不得进入仓库、日志或截图。
- Mac 必须保持开机、登录、可访问桌面；系统锁屏不是可继续操控的正常桌面。
- 本地 Agent 可读写你授权的文件与应用；不要把开发版当成已审计的恶意提示防护系统。发送消息、支付、删除等实际操作应保留确认。
- 停止当前 Agent 不代表撤销已经发生的网络发送、文件写入或外部应用操作。

## 尚未接入的业务服务

### 用户自定义连接（Mac 开发版）

在「连接 → 新建自定义连接」填写软件名称、别名、公开 HTTPS 入口和登录方式，点击「保存并创建 Skill」。每条连接产生独立的 `connect-ugc-<随机ID>` Skill；下轮执行重新发现，无需重启。对话提到名称/别名时注入对应 Skill 路由提示；多义请求由模型澄清，仅讨论软件不应触发操作。手机发来的任务也使用同一个执行层，但本轮没有新增手机端创建表单。

- 手动/扫码模式不保存凭据。账号密码模式把两者一起存入 macOS Keychain；连接 JSON、Skill、列表响应都不包含账号或密码，不提供凭据读取 API。密码表单在提交、取消、折叠时清空。
- 每条自定义连接有自己的 `.local-state/custom-browser-profiles/<ID>` 浏览器配置，同站点不同账号不共享这个配置。Cookie 保持在本机浏览器；禁用 Skill 不等于退出网站。
- 保存不代表登录成功。Mac 自定义连接使用与内置连接相同的 Agent 闭环：打开日常 Chrome → 读取脱敏导航 → Agent 判断 → report 回传客户端。检查不重新打开或刷新。只有明确证据并成功回传才显示已登录；证据不足为 unknown，不能把“没找到登录按钮”当作已登录。自定义网站不是自动获得该网站所有业务 API。
- 点击「打开连接」后，在连接页点击「填入账号密码」，核对显示的域名并确认。只支持唯一、明确、同 HTTPS origin 的账号/密码 form；跨域表单、改密码表单、iframe/不明确输入框拒绝填入，改用手动登录。不自动提交、不处理验证码或二次认证。
- Skills 页面可停用/启用。停用后不再自动匹配，生成的执行工具也会检查启用状态。「移除保存的凭据」只移除该连接的 Keychain 项，不删除 Skill、网站账号或浏览器会话。
- 首版入口不支持内网/IP、HTTP 或带查询参数的地址。OAuth 复杂跳转可以手动完成，但跨域页不会填入原网站密码。输入公开主页或无参数登录入口，再在浏览器内导航。
- 当前桌面 Agent 有用户授权的 CLI/文件能力，未做操作系统级沙箱：Keychain 隔离和不传模型是此连接流程的实现边界，不是恶意 Agent 在同一用户权限下永远无法获取凭据的保证。

验证：186 项相关后端测试通过（含同域填入、拒绝跨域、名称匹配、禁用、凭据不回传、远程管理禁止、接管互斥）；真实 Mac Keychain 使用临时虚构凭据完成保存/读取/移除。TS/Vite 与 Mac `.app` 构建通过。2026-10-16 后续真机验收：服务健康检查通过，在 Mac「连接」表单创建无凭据的 GitHub 连接（别名「代码仓库」），Skills 页面已显示并启用生成的 Skill；对话输入“打开我的代码仓库”后，真实 DeepSeek 执行记录显示加载该 Skill 并调用其 open 工具，后端返回 needs_user（页面已打开、登录未确认）。浏览器窗口的独立视觉核验、真实账号登录及密码填入尚未验收；不把通用连接创建或工具完成视为已登录。

### 预置与候选服务

Mac 的「连接」页提供 QQ 邮箱、小红书的网页登录 Skill，可从 Skills 或连接页进入 DeepSeek 对话执行。QQ 邮箱和自定义网页连接默认通过 macOS LaunchServices 打开日常 Chrome，沿用现有登录；已安装本机 MCP 时，小红书使用下文的独立 MCP 登录会话。自定义连接与通用浏览器工具同样走这条路径。多个 Chrome 配置时先手动选择目标配置；本功能不保证不同配置间共享登录。原有独立配置和钥匙串凭据保留，日常 Chrome 模式使用浏览器自动填充或手动登录，不自动注入保存的密码。

页面读取和点击使用 macOS 辅助功能，需给实际 Dodo/Python 宿主授权；使用 `uv sync --extra macos --inexact` 安装原生 AX 依赖。QQ 邮箱及未安装 MCP 时的小红书采用完整 Agent 闭环：`open/check` 返回当前官网的脱敏导航证据和短期 observation_id，Agent 判断后再调用 `report` 回传 connected / needs_user / unknown，客户端展示该结果。工具不再用“收件箱且写信”之类的固定组合自动判登录；隐私词表只限制送给模型的导航标签，不输出邮件主题、账号、Cookie 或含会话参数的 URL。

只有成功回传 connected 才报告登录成功。回传校验本次证据编号、120 秒有效期及当前页面/窗口/导航信息；任务结束而未回传时恢复 unknown，不停留在检查中。证据不足不代表用户没登录。「检查登录」不会打开或刷新页面，请先切到对应网站标签页。权限不足时等待用户，不另开浏览器。自定义连接也复用此闭环：只观察所配置的 HTTPS 域名，跨域跳转不自动扩大信任；通用脱敏导航词表不能覆盖所有网站，无法判断时如实返回 unknown。仅为旧行为回归，可显式设置 `JERRY_BROWSER_MODE=isolated`；默认不使用。旧版未修改的内置/自定义 Skill 文本与工具脚本一起迁移；任一文件被用户编辑时不覆盖，连接 ID、别名、凭据和启用状态保留。

本地网页登录不等于官方 OAuth/API/MCP 业务连接器，也没有授予收发邮件、发帖等权限。实际权限和登录结果以运行检查为准。集成研究的历史候选见 [INTEGRATIONS.md](INTEGRATIONS.md)，当前浏览器路线以本节为准。

这份代码独立于现有 `sprix_ai_front` 和 `sprix_ai_server`，未改变其业务逻辑，未提交或推送到任何远端。

### 小红书 MCP 登录会话（2026-10-17）

本机接入社区 [xpzouying/xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) v2.5.5，非小红书官方服务。
安装命令：`python3 scripts/setup-xiaohongshu-mcp.py`（当前支持 Apple Silicon Mac），下载固定版本并验证 SHA256。
在连接页点击「MCP 扫码登录」，二维码直接显示在页面；扫码并在手机确认后，MCP 自动保存会话，点击「检查登录」确认结果。
首次从日常 Chrome 切换时需要登录 MCP 自己的会话，不能把 Chrome 检查结果当成 MCP 登录。

MCP 程序按需随 Dodo 启动并在服务退出时停止，只监听随机的本机回环端口，使用进程内随机鉴权令牌。
会话位于 `.local-state/xiaohongshu-mcp/session/cookies.json`，目录仅当前用户可读，文件权限为 600；不提交到 Git，不交给 Agent。
MCP 自带浏览器首次运行会下载并校验到系统用户缓存，不操作日常 Chrome 的 Cookie。
重启后显示上次结果和「待验证」，检查登录时 MCP 读取已保存会话；网站使会话失效时仍需再次扫码。
Dodo 只调用 `get_login_qrcode` 和 `check_login_status`，不对 Agent 开放发布、评论或删除会话等工具。
二维码只通过本机管理接口显示；扫码完成前退出 Dodo 会停止本次等待，需要重新获取二维码。

## Dodo 嘟嘟品牌命名（2026-10-20）

英文名Dodo，中文名嘟嘟；应用显示名Dodo 嘟嘟。Mac开发版显示Dodo 嘟嘟 开发版。界面、启动页、权限说明、菜单、品牌组件与构建产物均使用新名称。手机与Mac原有Bundle ID、配对记录、钥匙串命名和独立云授权保持兼容。

现有部署账号/服务名/路径、`JERRY_*`环境变量、`jerry_*`存储键及内部事件字符串属于兼容标识，不作为品牌展示，不随显示名强制迁移。历史验收记录保留当时名称。当前入口文档为DODO-README.md，移动工作区组件为DodoWorkspace.tsx。

Mac正式包和开发包已构建、验证签名并登记到LaunchServices；旧包已移至.local-state/brand-backup下可恢复备份。开发包可用`CONTOP_DATA_DIR=<本项目数据目录> node scripts/mac-dev.mjs --prepare-only`仅构建签名而不启动服务（先配置既有Rust工具链）。
