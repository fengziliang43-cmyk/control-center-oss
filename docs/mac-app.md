# Mac 原生 app 和数据助手（可选）

不装 app 也能用：`npm start` 后用浏览器打开 <http://127.0.0.1:4800>。装了以后：

- **中控台.app**（标识 `local.control-center`）：Swift 写的窗口壳，双击打开、不弹终端。关窗释放网页、停止定时调用数据助手，服务继续运行；⌘Q 退出时只停它自己启动的服务。菜单「中控台 → 开机时自动打开」可设登录启动，登录时不弹窗口，后台启动服务。
- **中控台数据助手.app**（标识 `local.control-center.appledata`）：读日历、提醒事项、屏幕使用时间，复制 iCloud 健康导出。这些系统权限只给它；中控台本体读看板所在的文件夹时，macOS 可能会问一次文件夹权限。

## 编译和安装

当前脚本面向 Apple Silicon（`arm64`）、macOS 14 以上。需要 Xcode 的命令行工具，能运行 `xcrun swiftc`；不装第三方依赖。Node 按工程要求用 24 以上。

```bash
npm run app           # 编译到 dist/，运行数据助手自检并检查签名
npm run app:install   # 安装；先 ⌘Q 退出正在跑的中控台，等数据助手退出
```

安装脚本把 `dist/中控台.app` 移到 `/Applications/中控台.app`，把 `dist/中控台数据助手.app` 移到 `~/Library/Application Support/local.control-center/中控台数据助手.app`，会替换这两个位置的旧版本。

网页和服务仍在工程里，工程位置编译时写进 app 的 `Info.plist`。改网页和服务不用重新编译；移动工程后要重新编译安装。

app 固定访问 `http://127.0.0.1:4800`，不随 `CC_PORT` 改端口；改端口的服务请用浏览器访问。自带 Node 查找器依次检查 `/usr/local/bin/node`、`/opt/homebrew/bin/node`、`~/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`，不搜索任意 shell 的 PATH。它认 22.18 以上的 Node，工程要求 24 以上，所以装 24 以上最省事。

## 权限和数据

第一次运行数据助手时，会请求日历和提醒事项权限。屏幕使用时间需要到「系统设置 → 隐私与安全性 → 完全磁盘访问」给「中控台数据助手」打开。菜单「中控台 → 给数据助手开权限…」会打开设置并在访达里选中它。

窗口打开时立即叫一次数据助手，之后每 10 分钟一次，读完退出。菜单「显示 → 刷新 Apple 数据」（⇧⌘R）可手动读一次；「重新载入」（⌘R）刷新网页。「存储体检」和「后台任务」只打开对应详情。

数据写在 `~/Library/Application Support/local.control-center/apple/`，包括 `calendar.json`、`screentime.json`、健康原文和助手运行记录。助手的输出路径固定；服务用 `CC_APPLE` 指向别处时，要另行提供对应数据。健康导出怎么准备见 [健康说明](health.md)。

app 启动服务的日志在 `~/Library/Logs/中控台/server.log`，每次启动会清空；默认本机状态目录下运行的服务另留轮换的 `server-history` 历史日志。

app 用本机临时签名（ad-hoc）。重新编译后，macOS 可能再问文件夹权限；数据助手源码改动导致签名变化时，可能需要在「完全磁盘访问」里移除旧授权项，再添加新版助手。
