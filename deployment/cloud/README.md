> 当前品牌名为 **Dodo 嘟嘟**（2026-10-20 更名）。下文历史验收记录、既有部署路径和兼容标识中的旧名称保留供追溯。

# Jerry 私人云任务（2026-10-19）

桌面默认进入「云电脑聊天」，无需先完成手机配对。连接页默认选择云电脑，也能切换本地电脑；iPhone 镜像操作固定提交本地。

## 当前部署

当前为此安装绑定的一台独立 Linux 云电脑，不是公共多用户资源池。新账号必须另行配置独立 worker、凭据与浏览器目录；不可把本机 cloud.json 分发给其他用户。

## 定时任务

已接入 APScheduler＋SQLite，桌面左侧「定时任务」可管理云端计划、立即运行和查看汇报。
规则、重启恢复、占用排队及验收边界见 [定时任务说明](scheduled-tasks.md)。

## Browser Use＋DeepSeek 浏览器任务

云 worker 配置了 `JERRY_CLOUD_CDP` 并安装独立运行环境后，执行 Agent 自动注册
`run_browser_task`，网页任务优先走 Browser Use＋`deepseek-flash`。继续连接现有可见
Chrome，不创建另一浏览器，也不回退到 Mac。启用后原 `execute_browser` 仅允许 snapshot/extract_text 独立复核，阻止模型绕过新执行器继续旧版点击流程；关闭新工具后恢复兼容流程。

安装：在项目根目录运行 `sh scripts/setup-browser-use.sh "$CONTOP_DATA_DIR/browser-use"`。
云端默认路径是 `/home/jerry-cloud/.contop/browser-use/bin/python`；不同路径用
`DODO_BROWSER_USE_PYTHON` 指定。Browser Use 0.13.11 固定使用 MCP 2，必须与主服务的
MCP 1 环境隔离，不能直接加入主服务依赖。复用现有 DeepSeek Key，不需要 Browser Use 托管账号。

每次任务启动短期子进程，密钥通过私有 stdin 传递。页面观察和每个浏览器动作都通过
Dodo 策略与控制租约；用户接管须等待当前动作结束，继续后废弃旧动作并重新观察。
停止任务先终止并回收子进程，再释放控制权；截图和临时状态放在任务私有临时目录，结束后清理。
仅开放网页操作，不开放任意 JS、Cookie、上传、下载、文件或系统命令工具。
登录、验证码以及需要人确认的操作通过原有人工接管机制处理。

浏览器模型当前显式关闭思考。模型自报成功不是验收证明，调用方仍须核对最终页面和任务条件。
`DODO_BROWSER_USE=0` 可关闭新工具，恢复原网页路径；启用/关闭或安装后需重启空闲的云任务服务。
本地日常 Chrome 仍沿用原辅助功能路径；只有显式配置本机 `DODO_BROWSER_USE_CDP` 和
独立运行环境，才在本地注册新工具，不会借用云电脑执行本地任务。

现有 VNC Chrome 显式以 `headless=False, no_viewport=True` 连接，保留真实窗口大小。
无显示环境的 worker 不能依赖 SDK 自动判断无头模式，否则它可能在错误页面上等待视口模拟命令而启动超时。
连接阶段也经过控制租约；启动最多等待 30 秒，每个观察/动作最多等待 45 秒，整个子任务
最多使用 110 秒自动控制时间（人工暂停不计入）。同一失败最多重试一次，部分失败必须报告缺失步骤；
不能把直接打开目标页算成完成了用户指定的搜索/点击过程。

云 Chrome 保持硬内存上限 1 GB，软限制由 768 MB 调到 896 MB。实机旧限制曾触发持续回收，
CDP 无响应；调整后原 Chrome 进程恢复，不需要重建登录目录。持续运行仍需监测内存和 CDP 健康。
实机测试观察到 GitHub 连接超时、Python 站内搜索结果空白，工具接入不能解决目标站网络或脚本加载问题。
当前为试用集成，不代表任意网站、多步任务、长时间无人值守已通过验收。

- 云端运行目录：`/opt/jerry-cloud`；服务用户：`jerry-cloud`。
- `jerry-cloud-worker.service`：127.0.0.1:8875；Bearer 鉴权。
- `jerry-cloud-desktop.service`：XFCE + Chrome，display :2，VNC 5902 仅回环。
- `jerry-cloud-novnc.service`：6082 仅回环。
- Chrome CDP 9223 仅回环；浏览器目录 `/home/jerry-cloud/.config/jerry-chrome`。
- 本机私有配置：`CONTOP_DATA_DIR/cloud.json`（开发版为 `.local-state/cloud.json`），经 SSH 转发 worker 与桌面。
- 云端私有环境：`/home/jerry-cloud/.contop/cloud.env`，不提交密钥。
- 查看/接管云桌面由 Jerry 自动完成 VNC 认证，用户无需输入密码。凭据文件路径由私有配置 `desktop_password_file` 指定；一次性打开票据 60 秒过期，使用后销毁，页面禁止缓存，密码不进入 URL 或浏览器存储。

## 接管

VNC 默认只读。点击「接管云电脑」后，等待当前 Agent 操作结束，暂停 Agent，再开放手动键盘/鼠标。点击「我已处理，继续任务」先禁用手动输入，再恢复 Agent。心跳超过 12 秒丢失后关闭输入并保持暂停；恢复连接不会擅自恢复任务。

TigerVNC 启动必须配置：

```
-AcceptKeyEvents=0 -AcceptPointerEvents=0 -AcceptCutText=0 -AllowOverride=AcceptKeyEvents,AcceptPointerEvents,AcceptCutText
```

`vncconfig -set` 可能错误时仍返回 0，因此 worker 每次修改后还用 `-get` 核验。

## 验证与限制

已在 Jerry 开发版实际提交任务，云端可见 Chrome 打开 example.com，读取真实标题 Example Domain 和正文。暂停本机 SSH 云连接 35 秒期间，云任务独立完成；恢复连接后结果正常显示。已验证接管时 VNC 键盘输入为 1，继续后键盘及鼠标输入均为 0，控制权恢复 agent。

云任务由云服务进程持有，本地关闭或断网不会取消。云服务本身重启仍会中断运行中的任务，目前对话/请求去重记录在内存中，尚未实现服务器故障续跑或持久任务队列。当前浏览器任务已验收；Linux 通用桌面辅助功能和所有第三方网站登录尚未逐项验收。

不包含公网注册、计费、多租户分配或 iPhone 云端镜像。主机其他现存服务保持不变。

## Mac 软件内嵌桌面

云电脑分配就绪后，聊天页自动显示实时桌面。查看、接管、重连、放大及继续任务均在 Jerry 窗口完成，桌面入口不调用外部浏览器。窄窗口上下排列，宽窗口左右排列；放大时保留继续任务按钮。已在实际 Mac 开发版验证画面与鼠标点击（关闭云端 Chrome 提示框）。

## 手机云桌面

设备页的「云端设备」接入真实云桌面截图流，可放大查看、接管后点按/长按右键、滚动及输入文字。2026-10-20 起，手机通过 `wss://pippet.cn:9443/ws/cloud` 直接连接云 worker，画面、聊天与接管均不经过 Mac。首次启用时，通过现有长期配对的加密通道同步独立手机授权并存入 iOS SecureStore；后续冷启动无需 Mac 在线。新版本需完成安装与首次授权同步。

手机只能在收到接管确认和有效 epoch 后输入；另一端正在接管时拒绝抢占。手机接管期间所有 noVNC 查看端保持只读。切换页面、进入后台、画面中断会释放手机接管并保持任务暂停，用户明确选择「继续云任务」才恢复。帧和操作回执不进入断线重发队列，防止恢复后显示旧画面或旧接管确认。

部署已核验真实 1280×720 JPEG 与跨端接管互斥；手机 UI 的最终验收状态见 `MOBILE-DESKTOP-INTEGRATION.md`。

## 2026-10-19 手机触控板版本

手机本地与云端接管只保留相对滑动移动鼠标、轻点单击。移除摇杆、右键、滚轮及文字/快捷键输入控件。云端画面叠加即时指针，移动请求按确认合并，点击保留前一移动的最终坐标；抬手不点击、不归位。接管成功自动放大云端画面。

云桌面启动尺寸改为 900×1600 竖屏；Chrome 以 1.75 倍界面缩放、最大化、移动版首页启动。由 `jerry-cloud-browser.service` 管理，沿用既有浏览器资料目录，原 XFCE 自启动入口已移到 `.config/jerry-browser.desktop.before-phone` 避免双启动覆盖参数。桌面旧 unit 留有 `.before-phone` 备份。截图保留 900×1600，帧请求间隔改为约 200ms（实际取决于链路）。这是手机比例的云桌面；本地 Mac 仍展示真实桌面。

17:07 真机已验证：滑动把紫色鼠标移至云端搜索框，不触发点击；在画面其他位置轻点，实际点击鼠标所在搜索框，页面进入输入状态。竖屏浏览器完整显示且没有横向裁切。退出接管后仍要求用户明确继续任务。


## 手机独立连接（2026-10-20）

- 公网 TLS gateway 只转发 `/ws/cloud` 到云端回环 worker 的同一路由，不代理任何管理 HTTP API。原有 `/ws/signaling` 仍用于本地 Mac 连接。
- 手机首次经已认证的长期配对会话领取独立 256-bit 随机令牌；不接收 worker 管理密钥、SSH 或 VNC 凭据。令牌以哈希保存在云端 `cloud-phones.json`（0600），有效期180天；更新同一设备授权使旧令牌失效，`cloud_access_revoke` 可吊销当前令牌。公网上不开放发放授权的管理端点。
- 手机令牌通过 WSS 的首条消息传送，不进入URL或日志。只允许云设备状态、云聊天、桌面帧与受租约约束的输入；无任意路径转发。连接、消息尺寸、频率和发送队列有上限。
- 云聊天和画面连接状态独立于本地 WebRTC；Mac离线不会隐藏云桌面。进入后台/断线仍释放接管并保持任务暂停，不自动恢复Agent任务。
- 备份：`/var/backups/jerry-cloud/phone-direct-20261020/`。回滚应恢复其中的 cloud_worker.py 与 gateway.py，并仅重启 jerry-cloud-worker、jerry-signaling。新手机直连功能回滚后不可用，旧Mac功能仍沿用既有配置。
- 公网鉴权、读取帧、授权撤销拒绝、管理HTTP路由404已实际核验。完整手机冷启动/停Mac验收状态见 MOBILE-DESKTOP-INTEGRATION.md。

## 2026-10-23 邮件任务自主导航修复

云端网页业务优先直接交给 `run_browser_task`，由 Agent 打开目标官网并进入业务页面，不要求用户预先打开 QQ 邮箱。当前写信/回复编辑页应保留，使用其他收件箱标签或新标签导航。控制权恢复后的错误提示指向 Browser Use 的新观察流程，不再仅要求截图或原生辅助功能；租约及旧动作拒绝机制保留。Linux 辅助功能接口补齐 `window_title` 参数。

已部署 execution_agent.py、local_chat.py、platform_adapters/linux.py，备份位于 `/var/backups/jerry-cloud/qq-recovery-20261023/`。30 项针对性测试通过。真实云端 Jerry 已从回复编辑页新开 QQ 官网并读取收件箱，独立观察确认未读 2541、最新列表条目为 Today 00:58 Hilton Honors；这是本次时点的验收证据，不代表长期无人值守可用性。

定时汇报复验发现模型曾把区间起点之前的邮件同时列入清单和排除项；已在 scheduled_tasks.py 的执行提示中增加逐条时间比较、清单与数量一致性核对要求（这是提示约束，不是程序化时间过滤）。相关 22 项调度测试通过，重新部署后复验。历史错误汇报保留，不覆盖原始记录。

复验完成：运行 `c21c93ff1b6740388e43c48b44bb1e68`（北京时间 2026-10-23 10:48:59 起）返回过去 24 小时内 5 封、未读 2541；Oct 22 00:40 未列入。与实际收件箱可见列表比对一致，Jerry 聊天窗口显示同一结果。验收记录保存在本地私有 `.local-state/verification/qq-recovery-final-run.json`。
