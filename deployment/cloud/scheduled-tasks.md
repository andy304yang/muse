# Dodo 云端定时任务

桌面开发版左侧「定时任务」管理当前账号绑定的独立云电脑：每日、每周、固定分钟间隔、指定时间一次。界面统一使用北京时间。新建任务默认暂停；确认内容和登录状态后再勾选启用，也可只立即运行一次。暂停只取消后续和排队项，正在执行的任务使用运行记录中的「停止本次」。删除定义保留历史汇报。

## 调度与存储

- `core/scheduled_tasks.py` 使用 APScheduler 3.x AsyncIOScheduler，每 2 秒唤醒一次队列；APScheduler 不调用模型来判断时间。
- SQLite `CONTOP_DATA_DIR/scheduled-tasks.sqlite3` 保存定义、下次执行时间、排队项和汇报记录，权限 0600；不使用 pickle 持久化可执行 job。
- CronTrigger 计算每日/每周日历；IntervalTrigger 保持固定间隔。下次到期时间入库，重启后能识别错过的时间，只合并补跑一次。
- 文件锁限制一个进程持有调度权。systemd 保持 worker 运行，必须使用单 uvicorn worker；多进程不能共享同一调度库。
- 一个定义最多有一个 queued/running/waiting_for_user 实例。所有定义共享同一云电脑队列，按既有 DesktopChat 所有权规则争取执行，人工接管、其他会话或正在运行的任务占用时保持排队。
- 队列只通过现有 DesktopChat.start 触发 Agent，复用 DeepSeek、Browser Use、策略和人工接管；不新建另一套桌面执行器。
- 服务重启时仍执行中的任务记为 interrupted，不自动重跑：已发出的外部操作可能已经生效。排队项可恢复。停止时只取消该运行持有的实际 chat job，并等待清理。

## 汇报与提醒

每次运行有独立记录，可读取汇报、取消排队或停止本次。Dodo 左侧显示持久化未读数量，用户打开记录后才标记已读；这是 Dodo 内提示，不是手机推送或外部消息通知。

模型正常返回标记 `returned`，界面显示「已返回汇报 · 待核验」；存在工具失败或没有摘要显示「需要检查」，不把模型自报成功当成业务验收。记录沿用聊天输出的脱敏和长度限制（约 2000 字符，超长带省略号），不作为完整邮件归档。

当前 QQ 模板是「过去 24 小时邮件＋当前未读数量」，不自动推进“上次成功检查”的邮件游标。邮箱业务去重、已读状态保持和真实读信仍需专门验收。模板不会自动回复、转发、删除或下载附件；登录失效、验证码通过原人工接管处理。邮件内容若交给 DeepSeek 总结，会发送给已配置的模型服务。

## 生命周期与接口

只在 `JERRY_CLOUD_WORKER=1` 的 main lifespan 启动，关闭顺序先停止调度并回收当前定时任务，再关闭 DesktopChat。普通 Mac 后端不在本地偷偷执行云任务。独立 worker 原 Bearer 鉴权和本地管理限制继续生效；客户端沿原云桥代理固定白名单路径。

- `GET/POST /api/schedules`：列表、创建。
- `POST /api/schedules/{id}/update|toggle|delete|run`：编辑、启停、删除定义、立即排队。
- `GET /api/schedules/runs/{run_id}`：读取记录。
- `POST /api/schedules/runs/{run_id}/read|stop`：标记已读、取消或停止。
- 桌面调用加前缀 `/api/cloud/remote`。不要把云 worker 端口或凭据公开。

安装后端依赖使用项目 `uv sync`；APScheduler 范围 `>=3.11,<4`，本次锁定与云端实装 3.11.3。云环境已有 systemd worker 时，先确认没有任务或人工接管再重启服务。

官方调度行为参考：[APScheduler 3.x User Guide](https://apscheduler.readthedocs.io/en/3.x/userguide.html)。

## 本次实测（2026-10-22）


## Jerry 手机待办日报（2026-10-27）

飞书＋Codex 对账由当前 Mac 的 Codex 每日 18:00 任务生成，经
`scripts/deliver-daily-report.py` 使用既有 SSH 授权投递到独立云 worker 的
`POST /api/reports`，不是让云浏览器读取 Mac 的 Codex 记录。接口沿用 worker
Bearer 与回环管理限制，公网手机只能通过已授权聊天状态读取最近 7 份报告。
SQLite `daily-reports.sqlite3` 持久保存内容；相同 ID/正文重复投递幂等，不同正文
复用 ID 返回 409。投递脚本读回正文核验后才返回 verified。

手机「聊天 → 云端」顶部显示独立「每日待办」，与操作电脑的聊天结果分开。
不需要 Mac 在线即可读取已投递的报告；生成新报告仍依赖 Mac 执行环境在线。
本次不包含 APNs 系统推送。已完成或取消的事项由汇总流程排除；历史报告不会改写。
