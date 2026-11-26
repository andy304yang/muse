# iPhone 真机开发

从 `contop-mobile` 目录执行以下命令。

## 前置条件

本机已使用 Xcode 26.6、CocoaPods 1.16.2 和项目 `node_modules`。
脚本不下载 SDK/runtime、不执行 prebuild、不修改全局设置、不安装依赖。
必要时在 `contop-mobile` 内单独安装 Pods，缓存限定在本项目：

```sh
COCOAPODS_DISABLE_STATS=true \
CP_HOME_DIR="$PWD/.expo/cocoapods" \
CP_CACHE_DIR="$PWD/.expo/cocoapods/cache" \
pod install --project-directory=ios --no-repo-update
```

## 明确分开的三个操作

```sh
# 仅构建，不签名、不安装
bash scripts/ios-device.sh build

# 用用户明确选择的团队和已经可用的本地开发证书/profile 签名
bash scripts/ios-device.sh sign TEAM_ID

# 仅安装已验证签名的产物，必须明确指定已授权手机；不自动启动
bash scripts/ios-device.sh install DEVICE_ID
```

`TEAM_ID` 和 `DEVICE_ID` 是占位符，脚本不内置公司团队或手机标识。
设备参数可用 `devicectl` 识别的 CoreDevice ID 或 UDID。不要用证书名称括号内的个人标识代替团队 ID。


所有构建均复用 `.expo/ios-device-build`，不创建第二套 DerivedData。
`build` 会清除同一输出 App 可能残留的根签名和 embedded profile；需要可安装包时随后执行 `sign`。
`sign` 不带 `-allowProvisioningUpdates`：只使用本地已有签名资源，不自动创建证书或 profile。
若缺少 profile，先由用户在 Xcode 为该 Bundle ID、团队和设备完成开发签名配置，再重试；不要使用其他项目的 profile。

签名后和安装前均检查：Bundle ID、arm64、内嵌 JS、完整签名、embedded profile、团队一致性、
开发用途、有效期，以及签名证书确实包含在 profile 中。iOS 在安装时进一步校验目标设备资格。
脚本不会自动解锁设备、处理账号认证、撤销证书或启动应用；安装成功也不等于启动和功能验收完成。

启动构建前至少保留 2 GiB 空间；这是最低停止线，不是完整构建所需空间估算。
