# Windows 原生私有 TURN

百度云 Windows 主机直接运行 Pion TURN，避免把 UDP 中继误当作 WSL 的 TCP portproxy。此目录不含真实账号、密码或认证 key。

## 运行边界

- Pion TURN 固定 `v5.1.3`，依赖由 `go.sum` 校验。
- 仅一个已有身份，使用 TURN 长期认证 key；配置文件不通过命令行传递内容。
- UDP/TCP 控制端口 3478，UDP relay 范围 49160–49199；拒绝越界指定端口和 TCP relay allocation。
- 最多 4 个并发 allocation。每 allocation 128000 B/s、合计 256000 B/s 的双向限速，超额 UDP 丢包，不建无限队列。
- 拒绝 IPv4 私网、回环、链路本地、CGNAT、组播及保留地址 peer；当前仅提供 IPv4 relay。
- 未鉴权 TCP 连接最多 32 条；每次读取刷新 120 秒空闲期限，写超时 10 秒。
- 原生任务以 `LOCAL SERVICE` 运行，EXE/配置只读，只有独立日志目录可写；程序不输出用户名、认证 key 或原始数据包。
- provider 防火墙必须另行批准/配置。本安装脚本只修改 Windows 程序级防火墙。

## 构建与安装

```sh
go test -race ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o jerry-turn.exe .
```

将 EXE 和私有 `turn-native.json` 预置到 `C:\ProgramData\JerryCloud`，在管理员 PowerShell 执行 `install.ps1`。最终任务直接执行 `turn-native\jerry-turn.exe`，不依赖 PowerShell 包装进程。

配置格式（占位值不可用于部署）：

```json
{
  "public_ip": "SERVER_PUBLIC_IPV4",
  "realm": "jerry",
  "users": {"EXISTING_USERNAME": "BASE64_OF_TURN_LONG_TERM_KEY"}
}
```

Key 按 TURN 协议为 `base64(MD5(username + ":" + realm + ":" + password))`。它仍是敏感凭据，必须按密钥保护；不要提交真实配置。

WSL 内默认 coturn 必须停止并禁用，防止 WSL localhostForwarding 抢占 Windows 回环上的同名 TCP 端口。

## 验证

`cmd/probe` 从私有测试配置读取 username/password/realm，验证真实 UDP 认证 allocation、错误密码拒绝、元数据 peer 拒绝及第五个 allocation 拒绝。只有公网防火墙放行后，才能加 `-data` 从外部网络验证真实 UDP 双向数据。

```sh
go build -o turn-probe ./cmd/probe
./turn-probe -config /private/probe.json -server SERVER_PUBLIC_IPV4:3478 -data
```

2026-11-03 已验证：单元/race 测试、Windows LOCAL SERVICE 运行、真实 Windows UDP 本机鉴权/拒绝/配额、真实 TCP 32 连接上限、连接关闭后的配额释放及生产实例 120.0 秒读空闲超时。公网 UDP 端到端验证单独记录；监听成功不代表公网连通。
