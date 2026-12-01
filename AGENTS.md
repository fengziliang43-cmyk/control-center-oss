# 参与开发的约定

给参与开发的人和 AI 助手：

- 服务端只用 Node 自带模块，不装依赖；网页直接用 HTML、CSS、JavaScript，不打包。
- 服务只监听本机，保留 Host、Origin 和本机请求检查，不开放公网入口。
- 写用户文件前先预览，用户确认才写；写前核对文件没被改过，冲突时停止，不覆盖。现有可选灵感自动分拣的直接写入是明确列出的例外，不扩大到其他操作。
- 发给 AI 的只发完成任务所需的最少内容；涉及新数据类型时说明发送范围。
- 钥匙不进代码、日志、接口回应和 Git；使用环境变量或 macOS 钥匙串。
- 测试和演示只用 `tests/fixtures/` 的假数据，不读真实看板、健康数据或钥匙串。
- 改界面先跑 `npm run demo`，实际查看 1440 / 390 宽、白天和夜间的显示。
- 代码放 `server/`、`web/`、`mac/`，测试放 `tests/`，使用说明放 `docs/`。
- 提交前跑 `npm test` 和 `npm run privacy`；不要靠跳过检查制造通过。
- `npm run privacy` 的仓库里只放通用规则（本机路径、钥匙写法）；只和自己有关的词（名字、地名、私人项目名）放在仓库外的私人词表：`CC_PRIVATE_PATTERNS` 指的文件，或 `~/.config/control-center-oss/private-patterns.txt`（一行一条，`/正则/标志` 或直接写词），别写进 `scripts/privacy-scan.mjs`。
