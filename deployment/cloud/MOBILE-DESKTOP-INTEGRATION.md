> 当前品牌名为 **Dodo 嘟嘟**（2026-10-20 更名）。下文历史验收记录、既有部署路径和兼容标识中的旧名称保留供追溯。

# Mobile cloud desktop integration — work in progress

Owner: current cloud desktop chat. Another chat (确认远程控制项目迁移) is integrating chat routing. Please preserve incremental SessionScreen/JerryWorkspace edits. No iOS build started here; the other chat plans to build/install the final combined mobile app.

Added `components/CloudDesktop.tsx` and `hooks/useCloudDesktop.ts`.
Hook: `useCloudDesktop(active, sendMessage)` returns `frame, manual, pending, error, control, input, onMessage`.
Component: `<CloudDesktop {...cloudDesktop} />`; cloud viewport lives in `JerryWorkspace.cloudDesktop` optional ReactNode. `SessionScreen` keeps a ref of `onMessage` and forwards `cloud_desktop_frame`/`cloud_desktop_result` from its sole data channel callback. Hook activates only when connected, DC ready, device tab/cloud scope selected and cloud device ready. Switching away/background releases cloud control, keeps Agent paused; never grants input from frame status alone.

Protocol (permanent paired RTC channel only):
- `cloud_desktop_frame_request` {request_id}; replies `cloud_desktop_frame` chunks {request_id,index,total,jpeg,width,height,control}; max 24000 chars per chunk, max 500000 total.
- `cloud_desktop_control` {request_id,action:takeover|resume|release|heartbeat}; `cloud_desktop_result` ack {request_id,ok,action,control,error}.
- `cloud_desktop_input` {request_id,epoch,action,x,y,text,key,direction}; normalized coordinates, explicit lease epoch. New independent owner ID generated on Mac per peer; not sent to phone. Mac cloud viewer read-only while phone owns lease.
- Inputs supported click,double_click,right_click,scroll(up/down),text,key(enter/backspace/tab/escape/arrows/select_all).

Backend new core/mobile_cloud.py bridges only to dedicated worker; worker cloud_desktop.py captures JPEG and bounded X11 input. Existing Mac VNC endpoints preserved with cross-client owner fencing. Desktop requires Mac online for relay; cloud task execution still independent.

Status: source implemented; typecheck/backend tests/deployment/real mobile acceptance pending. Do not claim complete yet. Will update this file with verified results.

## Verified 2026-10-19 16:11 CST
- Worker `cloud_worker.py` + `core/cloud_desktop.py` deployed to /opt/jerry-cloud and systemd restarted successfully while cloud task idle.
- Live authenticated frame endpoint returned a real 1280x720 JPEG (79,432 base64 chars); visually inspected cloud Chrome/Baidu frame.
- Backend ownership/epoch, chunking, temporary peer rejection, bounded input, gateway and existing lease/peer regression: 31 passed.
- `hooks/useCloudDesktop.test.ts`: 3 passed (frame alone never grants input, late ACK after leaving rejected, stale screen/background release).
- Mobile `typecheck:app` passed after removing unsupported Image pointerEvents prop.
- Ephemeral frame/ACK channel sends now bypass persistent reconnect queue.
- iOS build/install is owned by coordinating chat; no build started here. Actual phone live-frame and input acceptance still pending. Please preserve both new test files when integrating.
- Additional CloudDesktop component tests passed: letterbox coordinate mapping and read-only tap rejection; total mobile cloud viewer tests now 5.
- Live worker cross-owner check: while desktop owns manual control, phone takeover/resume correctly return 409, phone heartbeat returns ok=false and phone release does not disturb desktop owner. No physical input executed in this check.

## Actual iPhone acceptance — 2026-10-19 16:20 CST
- Installed combined build (chat integration owner built/installed).
- iPhone Mirroring: Devices → Cloud shows the actual Baidu cloud Chrome frame; expand renders the same cloud desktop with letterboxing.
- Explicit phone takeover changed UI to 已接管; tapping cloud search field and sending `JerryCloudTest` from phone input visibly placed the string in cloud Chrome. Screenshot `/tmp/jerry-phone-cloud-verified.png`.
- Returning from full screen kept the same session; switching to Chat released phone control. Readback from actual worker: `waiting_for_human`, reason `Manual controller disconnected`, epoch 9. VNC AcceptKeyEvents=0 and AcceptPointerEvents=0. No automatic Agent resume.
- Test input was ASCII; Chinese keyboard entry via macOS iPhone Mirroring did not insert text in the phone field, so Unicode input is not claimed as separately accepted.
- Coordinating chat is installing a final activity-card status-only fix; cloud viewer/backend sources are unchanged from the tested build.

### 17:40 主聊天协作状态（全屏/键盘）

本聊天最新用户要求：本地流畅性、全屏、画面直接点/滑、两端自动/手动键盘、本地接管默认 Chrome。已完成：CloudDesktop.tsx 复用本地 RTCView 与云端截图；PointerPad 传实际落点；会话本地控制页接入该组件；本地 normalized_click/AX editable 回复，useWebRTC 转发；cloud_worker frame 增加 editable 布尔值，mobile_cloud 转发，hook 保留。云端 worker 已于本轮构建前上传重启（只更新 cloud_worker.py），此后未部署。未改云端分辨率；沿用900x1600。

当前唯一 xcodebuild PID44034 / shell session3956 正在 Release 编译，日志 contop-mobile/.expo/remote-fullscreen-build.log。尚未安装。构建完成后本聊天负责安装和真机检查；避免并行 xcodebuild。收到另一聊天的Mac分辨率/kk命名调整通知后，本聊天暂停云端/手机视口文件修改及部署。全屏键盘源代码已写完，后续仅测试/安装/记录。若另一聊天在本次JS打包前更改手机源码，构建会包含这些更改，请先检查打包时间。不要覆盖上述新控件。原有45项移动端测试（45项含新增落点）和后端40项通过，1项跳过。新安装结果将在下文更新。

17:43 本聊天全屏/键盘构建 BUILD SUCCEEDED，17:43:36 devicectl App installed；xcodebuild已结束，不存在本聊天并行构建。17:44正在真机启动与点击验收，暂不改动云端/手机源文件。安装日志 `.expo/remote-fullscreen-install.log`。

17:46–17:48 验收与云端异常：本地已实测接管默认激活Chrome、自动全屏、点击地址栏自动打开手机输入栏、手机发出ok，Chrome AX地址栏Value确认为ok；已Escape恢复原地址并释放本地控制。云端先显示帧，但接管未确认，随后画面超时；本地allocate返回503，SSH TCP22能连，但两个SSH命令（journalctl/uptime）认证后长时间无输出。未再部署/重启。云端editable新代码在frame中用0.3s timeout包住context()初始化；怀疑首次Playwright初始化超时可能导致重复启动/清理，应改为共享初始化不被帧超时取消（待实证）。另一个聊天可以处理worker恢复/部署；本聊天已结束手机云端接管尝试，不存在需要保留的手动控制。手机验收云端新键盘尚未通过，勿宣称通过。

云端恢复终端检查：浏览器tab API连续30s超时，但可用 cua.getApp('Google Chrome') 原生方式点击OrcaTerm标签。已有OrcaTerm显示“远程会话已断开”；点“重新连接”后显示0个会话已连接、执行按钮disabled。尚未发送任何stop命令，未停止任何服务、未重启实例。浏览器原生窗口当前留在OrcaTerm供恢复；不必依赖tab锁，native getApp方式可读取。

OrcaTerm重连最终弹出腾讯云MFA微信扫码验证（17:55左右）；浏览器停留该二维码。会话仍0个连接，无任何stop命令已发送。需要用户微信扫码，不能假称已停止worker。不关闭MFA，不重启共享服务器。native Chrome tab为OrcaTerm，可通过 getApp('Google Chrome')读取，不依赖getTab。

Mac 控制权/kk/视口修改（本地完成，云端待部署）：
- Mac 主状态改为“当前控制权归你 / 当前控制权归 kk”，主按钮接管/归还控制权；归还调用真实 resume。云端聊天空闲时隐藏重复状态和原“继续任务”按钮。聊天身份与模型指令改为 kk，产品名 Jerry 保留。
- cloud_worker.py 新增 public_control、desktop-view 和 set_viewport：Mac 1920x1080、手机900x1600；查看时不抢手机控制权、不改变运行中Agent视口。接管先暂停、关闭输入，再调尺寸，最后开启对应输入。未重启 Chrome、不改其现有配置/标签页。
- core/cloud_gateway.py 透传控制权并允许 desktop-view。core/cloud_browser.py 将浏览器初始化改为共享且shield的task，避免frame的0.3秒超时反复取消/重启Playwright；连接失败冷却5秒。手机editable仍保留。
- 20项后端测试、13项Mac行为测试与tsc通过。Mac实际UI已看到kk输入框和新按钮，当前显示云端断线；横屏与实际归还尚未完成现场验证。
- 云服务器SSH两次banner exchange超时，本地allocate亦超时/503；未部署本轮worker/browser/local_chat，未重启任何远程服务。另一聊天在Chrome腾讯云终端重连时遇到微信扫码身份验证，等待用户完成。勿声称横屏已生效或云端验收通过。
- 恢复后需先检查运行中任务/租约；按现有云端部署方式备份并更新 /opt/jerry-cloud/cloud_worker.py、core/cloud_browser.py、core/local_chat.py，仅重启 jerry-cloud-worker，检查127.0.0.1:8875健康；Mac查看/接管/归还验证1920x1080与VNC输入gate，再验证手机接管900x1600且Mac不可抢占。gateway本地已热更新。产品默认Chrome scale1.75尚未调整，先验证实际桌面可读性。

2026-10-20 恢复验收已完成（本聊天）：
- 用户明确批准重启共享实例后，腾讯云普通重启成功；SSH恢复。应急控制台曾确认整机OOM、swap耗尽。具体内存增长来源不能仅凭OOM日志归因于某个模块。
- 备份 /var/backups/jerry-cloud/repair-20261020-104558/sources.tar；部署 cloud_worker.py、core/cloud_browser.py、core/local_chat.py，重启worker。浏览器配置目录、登录数据保留。
- 已安装 deployment/cloud/resource-limits/*.conf 到对应systemd drop-in：worker最大768MiB、browser最大1024MiB、desktop最大512MiB，并限制swap及任务数量。systemd状态确认生效。
- Mac实际连接成功；xrandr确认1920x1080。kk实际打开https://www.baidu.com/，返回标题“百度一下，你就知道”。手动接管后在真实云浏览器输入kk成功，已清除验收输入；归还后VNC AcceptPointerEvents从1变为0，界面归还给kk。
- 连续6次frame成功，缩略帧900x506（实际桌面仍1920x1080）。验收后worker/browser/desktop active、NRestarts均0、memory.events oom/oom_kill均0；可用内存约2050MiB，swap使用0。
- Jerry signaling/TURN/noVNC服务已恢复；未进一步改动其他应用。手机本轮未做真机复验，不把API帧检查当作手机验收。
- Mac截图：.local-state/verification/cloud-recovered-20261020.png。此轮未提交或推送Git。

2026-10-20 10:51–10:53 手机云端新版复验完成：
- 使用已安装的10月19日17:43版本，经iPhone镜像进入设备/云端；真实横向云画面到达。手机接管确认后自动进入全屏，云桌面切换为竖向900x1600。
- 已聚焦网页输入框时自动打开手机输入栏；手机输入并发送JerryTest，云浏览器搜索框真实显示JerryTest。随后从手机退格9次清空测试文字，没有提交搜索。
- 手指模拟滑动移动紫色指针；收起输入栏后，键盘图标可再次打开。点击结束接管后输入栏关闭、键盘图标禁用；网关确认waiting_for_human、epoch6，不再是manual。最后退出全屏。
- 本次只使用CUA手机界面及只读allocate状态核验；未修改或部署服务器修复。软件键盘外观仍受iPhone镜像硬件键盘影响，未单独声明实体机软键盘外观验收。未量化时延/FPS。

2026-10-20 11:27–11:29 手机无法接管排查（本聊天）：
- 检查时本机8765拒绝连接，Jerry开发版/uvicorn均未运行；当前手机云电脑仍通过Mac MobileCloudDesktop转发，因此本机停服会断开手机通路。
- 使用既有scripts/dev-mac.sh恢复签名开发版及原有relay配置。allocate在线、worker ready，未修改代码/云端服务。
- 用户锁定iPhone后，经真实iPhone镜像点手机接管：worker owner=phone、manual epoch43，切换900x1600；点击网页输入框展开手机输入栏，发送kk后真实云浏览器显示kk。
- 清除两字测试输入、结束接管：worker waiting_for_human epoch44，输入栏关闭；已退出全屏。截图.local-state/verification/phone-cloud-recovered-20261020.png。
- 本机开发服务保持运行。未宣称手机已脱离Mac直连云端；此依赖仍存在。未提交或推送。

### 2026-10-20 11:41 手机控制按钮构建协调

按钮聊天当前构建PID16965，日志`contop-mobile/.expo/control-toolbar-build.log`，11:41尚未到React Native JS打包阶段。本轮仅改CloudDesktop.tsx、该组件测试、SessionScreen本地click路由一处和IOS开发记录；保留独立云连接/useWebRTC/cloud worker的其他聊天修改。构建完成后覆盖安装并在本文件记录。iPhone镜像当前使用中；本聊天不再操作镜像，独立云连接聊天可负责后续首次授权同步、Mac离线与冷启动直连验收。

11:43 按钮/云端直连共用产物已完成覆盖安装：`control-toolbar-build.log` 为 BUILD SUCCEEDED；Jerry.app/main.jsbundle 修改时间11:42:35，晚于useCloudConnection.ts 11:36:37和useWebRTC.ts 11:39:05，包含这些直连修改。`control-toolbar-install.log` 返回 App installed，安装路径尾段43A6704A-EF53-4A23-B669-E931D4546241/Jerry.app。本聊天未启动或操作手机镜像；独立云连接聊天可以开始首次授权同步和真机验收。按钮界面检查重点：键盘/控制（退出控制）/AI继续可见标签与间距，接管后指尖直点默认选中，切换触控板后轻点应点击当前指针位置而非手指坐标。

### 2026-10-20 11:48 独立云连接真机验收完成（本聊天）

- 用户要求：云电脑用于Mac关机后的备用，手机不可依赖Mac转发。已新增手机独立云端WSS连接及独立可撤销授权，已部署worker和公网gateway。首次授权通过既有长期配对同步，已在这台iPhone保存成功，云端登记1个有效手机授权。
- 使用本轮共用control-toolbar-build产物，11:43已覆盖安装，Hermes bundle确认包含cloud_access_request、cloud_ready与SecureStore key。保留另一聊天的按钮/触控模式修改。
- 11:44退出Mac Jerry开发版，正常停止uvicorn/relay；另终止已确认属于Jerry的云SSH转发。之后到11:48持续确认8765/8766/18875/18766全部无监听。Mac未物理关机，验证条件为Jerry及全部转发不可用。
- 从iPhone App切换器移除Jerry卡片后重新打开，默认聊天页重置，保存的云授权仍能建立WSS。Mac离线状态下，从手机云端聊天发送当前网页标题只读任务，云端完成2步并回复“百度一下，你就知道”（无导航）。
- 手机进入云桌面、点击控制、自动全屏900x1600、点击输入框、发送kk，真实云浏览器显示kk。证据：.local-state/verification/phone-cloud-direct-mac-off-20261020.png。已用手机退格清除两字，没有提交搜索。
- 按钮可见文字和间距已实际看到：键盘/控制（退出控制）/AI继续；进入接管默认指尖直点。触控板切换后拖动使紫色指针移动，轻点在当前指针处点击；恢复指尖直点后结束控制、退出全屏。
- 最终cloud worker waiting_for_human epoch3、owner=user；worker active、NRestarts=0，MemoryCurrent约355MiB。Mac服务保持关闭，手机留在云设备页，没有保留手动接管。
- 验证：后端28项通过；手机独立连接/云聊天/云桌面/workspace聚焦19项、目标路由2项、cloud_access传递2项通过，tsc通过。旧会话整套33项布局测试失败仍存在（与按钮聊天一致），未声称全套通过。
- 公网实测：授权认证、真实取帧成功；注销令牌后1008拒绝；管理HTTP路径404。手机镜像运行在Mac，仅作为验收操作界面，不参与Jerry云连接。未做物理Mac关机或蜂窝切网验收，不将其描述为已实测。
- 本轮无Git提交/推送。云端备份及授权机制见README.md“手机独立连接”。

## 2026-10-23 手机控制失败与工具栏误触修复

真机复现：点击控制后无法保留接管。云端 xrandr 实际仅有横屏模式，缺少 900x1600；旧 `set_viewport` 因此抛出 503，`claim_manual` 撤销租约。修复为尺寸切换有界等待，失败沿用当前实际 framebuffer，输入权限检查、所有者、epoch 与 watchdog 保持原逻辑。实测 VNC 拒绝新增模式，因此最终未保留无效的 newmode/addmode 路径；当前沿用 1920x1080，未声称恢复竖屏。

手机端：控制保留在顶部，AI 继续移至画面下方的独立操作栏；按钮有可见边界，无额外 hitSlop/pressRetentionOffset。待确认指令使用 ref 同步互斥，旧 epoch 的延迟画面不撤销新接管，控制错误不再被正常画面刷新清掉。

验证：TypeScript 通过，手机控制/连接/触控组件与 hook 15 项测试通过；云端控制/手机桥接/授权 25 项通过。仅更新云端 `/opt/jerry-cloud/cloud_worker.py` 并在无执行任务、无人工接管时重启 worker；原文件备份 `/var/backups/jerry-cloud/phone-control-20261023/cloud_worker.py`，本地副本 `.local-state/verification/phone-control-20261023/cloud_worker.before.py`。云端服务健康。先用现有 iPhone 版本验证修复后的接管、持续保持 phone/manual、点击切换 Example Domain 标签及释放成功。新版按钮仍需安装后验收；以下后续记录为准。

15:12 新版已覆盖安装成功，日志 `contop-mobile/.expo/phone-control-20261023-install.log`。15:13–15:14 真实手机验证新布局上下分离，点击控制成功获得 phone/manual 租约，没有触发 AI 继续；实际点击云 Chrome 加号新开 New Tab 成功，远程键盘栏可打开。文字发送前因用户使用手机镜像中断，未验证文字输入。当前尺寸兼容回退为横屏，未宣称竖屏恢复。


## 2026-10-23 15:56–15:59 双向控制权切换验收

新增显式切换：电脑占用时手机显示“切换到手机控制”；手机占用时电脑显示“切换到电脑控制”。切换在服务端同一 gate 内关闭旧输入、更新 epoch，再授予新端；旧心跳、旧输入与旧 release 不会覆盖新端。普通接管和轮询不自动抢占，切换不恢复 AI。空请求体保留旧接管协议，无法绕过显式切换。

修复临时限流使用 1008 导致手机误删云授权的问题：过量消息改为 1013，保留授权并退避重连；手机输入按 50ms 节流，移动合并并保留点击顺序。此前手机授权已丢失，恢复 Mac 原有远程启动配置后，经已有配对自动同步成功，没有重新配对或增加权限。

验证：手机类型检查及 17 项相关测试通过，云端 29 项通过，桌面 7 项及构建通过。Release 已覆盖安装，日志 contop-mobile/.expo/control-switch-20261023-final-{build,install}.log，沿用已有签名及 profile。云端部署 cloud_worker.py、core/mobile_cloud.py、core/cloud_phone.py；备份 /var/backups/jerry-cloud/control-switch-20261023/。

真机通过“电脑控制 → 手机接回 → 电脑切回 → 手机再接回”。手机实际点击 Chrome 加号创建测试 New Tab 成功。随后退出 Mac Jerry，确认本机 8765/8766 无监听，手机仍能发送 jerry-control-test 到云端地址栏，并连续滑动触控板；未按回车提交搜索，测试标签已关闭。持续观察约 1 分钟，不能据此宣称长时间稳定性已完成。15:59 手机被解锁使用，镜像结束，云端随后为 waiting_for_human；停止自动操作。Mac 开发版已按 --remote 恢复运行，未主动抢回手机控制。

当前云桌面仍沿用 1920x1080 横屏回退；本轮未修改分辨率。最终增加旧空请求兼容后，云端 29 项回归通过并在空闲、无控制者时重启；该兼容调整未重复真机测试。


## 2026-10-23 触控板默认与云端焦点键盘

CloudDesktop 删除指尖直点模式及整行模式按钮，本地/云端均使用触控板：滑动移动鼠标，轻点在当前指针处点击。保留接管、全屏、手动键盘与 AI 继续的独立入口。用户确认仅输入框/地址栏聚焦时自动打开键盘。

原云端仅检查网页 DOM，无法识别 Chrome 地址栏。新增 core/cloud_focus_probe.py，以系统 Python 的 GI AT-SPI 读取当前活动窗口的 FOCUSED/EDITABLE 状态，不读取控件名称、文字或输入值；遍历有数量/时间上限，父窗口的 FOCUSED 不遮蔽子输入框。core/cloud_desktop.py 外部调用设置 0.6s 硬超时；未知状态回退原网页检测。每帧完成当前焦点采样，手机点击后等待两个后续帧，避免旧在途画面的 editable 导致收起键盘后误弹。手动键盘仍可作为不支持辅助功能控件的后备。

云端已安装发行版 gir1.2-atspi-2.0；浏览器增加 deployment/cloud/start-accessible-browser.py，继承现有 XFCE 会话总线并启用 --force-renderer-accessibility。drop-in /etc/systemd/system/jerry-cloud-browser.service.d/accessibility.conf，wrapper /opt/jerry-cloud/start-accessible-browser.py；原 unit、worker、cloud_desktop.py 备份 /var/backups/jerry-cloud/trackpad-keyboard-20261023/。云浏览器重启后可检测 Google Chrome 原生地址栏 editable=true。验收中打开新标签时 Chrome 曾 SIGSEGV 自动重启（服务 NRestarts=1），已通过手机点击 Restore 恢复原标签；未把该崩溃归因于已证实的原因。

验证：TypeScript 通过，手机组件/hook 15 项通过，云端相关 31 项通过。首版已真机看到模式行消失、默认触控板移动/点击有效、Chrome 地址栏聚焦自动打开远程输入栏。首版还复现旧帧导致误弹，最终版已增加两帧确认与对应回归测试。最终包日志 contop-mobile/.expo/trackpad-keyboard-20261023-final-{build,install}.log。16:24 手机被解锁使用、镜像结束；最终包的网页输入框/普通区域完整真机复验尚未完成，不报告全部通过。镜像使用 Mac 键盘，远程输入栏自动打开可见，iPhone 软键盘实体显示仍需手持验证。

16:40–16:44 最终包真机复验：通过手机默认触控板点击百度网页输入框、Chrome 原生地址栏，均自动打开远程输入栏并显示输入焦点；没有点击手动键盘按钮。分别收起输入栏后点击页面空白处，两次均跨后续画面保持关闭，frame editable=false；地址栏聚焦时 frame editable=true。验收后退出人工控制，手机显示“当前仅查看画面”，未恢复 AI。临时测试 HTML 已清理。该记录确认镜像可见的自动输入栏/焦点及普通区域不误弹；镜像使用 Mac 键盘，未直接确认手持手机的软键盘键阵。
