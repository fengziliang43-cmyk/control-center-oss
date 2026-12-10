# 中控台 · Control Center

一个跑在自己 Mac 上的个人中控台：待办、灵感、日程、身体数据和本机的自动化放在一个窗口里，看不懂的数字翻译成看得懂的图和人话。

- **零依赖**：服务端只用 Node 自带模块，网页不用打包，拿到源码就能跑，不用 `npm install`。
- **只在本机**：服务只听 `127.0.0.1`。要联网的只有天气、AI 和飞书三样，各发出去什么，写在下面「隐私和安全」里。
- **写之前先给你看**：在页面上改看板，先给你看改动，点确认才写；写之前再核对一遍文件没被别处改过。

![今天页（假数据演示）](docs/screenshots/today.jpg)

| 本机页 · 夜间 | 身体页 |
|---|---|
| ![本机页](docs/screenshots/local-dark.jpg) | ![身体页](docs/screenshots/body.jpg) |

截图都来自 `npm run demo`：一份全是假数据的演示，打开 <http://127.0.0.1:4871> 就能看到全部页面，本机页的存储和后台任务也是假的，不读你的电脑。

## 能做什么

| 页面 | 内容 |
|---|---|
| 今天 | 今天要做、日程（日历 + 提醒事项 + 看板里写到的日子，空档画出来）、天气和穿搭、睡眠、活动、屏幕时间、灵感、项目 |
| 事项面板 | 待办、灵感、项目三段，从右边拉出来；搜索、筛选、勾掉、挪小节、加进收件箱 |
| 身体 | iPhone「快捷指令」导出的 Apple 健康数据：睡眠、步数、心率等 30 天趋势，能让 AI 用白话讲讲 |
| 回顾 | 一周 / 一个月做完了什么、身体、灵感、屏幕时间，可选一句话总结 |
| 本机（右上角「后台」） | 引擎和定时检查（近 24 小时，没跑、晚跑一眼看出）、每周整理、存储、后台任务、Skill 合集 |

另外几块可选，不配就不启用：

- **灵感 AI 自动分拣**：随手记一句，DeepSeek 判断它是清楚的小事（直接进看板收件箱）、没价值的随口一说（删掉，最近 50 条能放回），还是拿不准（留给你定，能接着追问）。每月预算默认 30 元，按代码里的价格表算。不想自动处理就设 `CC_AUTO_SORT=0`。
- **飞书机器人**：手机上记灵感、看待办，卡片上批灵感、勾掉或挪待办。Mac 主动连飞书（长连接），不用公网地址。见 [docs/feishu.md](docs/feishu.md)。
- **Mac 原生 app**：双击打开，不弹终端；关窗只关网页，服务照跑；能开机自启。日历、提醒事项和屏幕使用时间交给一个独立的「数据助手」读，系统权限只给它。见 [docs/mac-app.md](docs/mac-app.md)。
- **引擎**：接 [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop) 做定时任务和飞书卡片审批，自带「引擎自检」和「每周整理」两条规则。见 [docs/engine.md](docs/engine.md)。

## 快速开始

在仓库根目录先确认 Node.js 版本为 24 或更高，再启动假数据演示。

```bash
node --version
npm run demo     # 假数据演示：http://127.0.0.1:4871
```

用自己的看板时，先按 Ctrl+C 结束演示，再运行下面的命令。页面提示找不到看板时，可预览并确认创建空白看板。

```bash
CC_TODO=~/Documents/notes/TODO.md CC_NAME=你的称呼 npm start
# 打开 http://127.0.0.1:4800
```

如果终端提示端口被占用，可用 `CC_PORT=4801 npm start` 换端口，浏览器也改打开 4801。换端口时请保留原来设置的 `CC_TODO`。

## 配置

都用环境变量，不配就用默认值。

| 变量 | 作用 | 默认 |
|---|---|---|
| `CC_TODO` | 看板文件（Markdown） | `~/Documents/TODO.md` |
| `CC_VAULT` | 笔记库目录（项目卡在它的 `projects/` 下，可选） | 看板所在目录 |
| `CC_NAME` | 问候语里的称呼 | 空，只写「早上好」 |
| `CC_TZ` | 「今天」和日程按哪个时区算 | `Asia/Shanghai` |
| `CC_HOST` | 监听地址，保持本机 | `127.0.0.1` |
| `CC_PORT` | 端口 | `4800`；演示是 `4871` |
| `CC_LOCAL` | 本机状态目录（灵感收件箱、标记等，不进 Git）；使用自定义路径会进入隔离模式（不读宿主机钥匙串、不连正式引擎，也不扫描宿主机对话与磁盘） | 工程里的 `.local/` |
| `CC_APPLE` | Apple 数据目录 | `~/Library/Application Support/local.control-center/apple/` |
| `CC_LOG_DIR` | 服务历史日志目录 | 用默认 `.local/` 时是 `~/Library/Logs/中控台/`；换了 `CC_LOCAL` 就不写，除非设了它 |
| `CC_DEEPSEEK_BASE` | AI 接口地址 | `https://api.deepseek.com` |
| `CC_DEEPSEEK_KEY` | AI 接口钥匙 | 不设就读 macOS 钥匙串里的 `control-center-deepseek` |
| `CC_DEEPSEEK_CAP` | AI 每月预算（元） | `30` |
| `CC_AUTO_SORT` | 灵感自动分拣 | 开；`0` 关掉。没有 AI 钥匙时分拣不了 |
| `CC_FEISHU` | 飞书机器人 | 开；`0` 关掉。有凭证才连 |
| `CC_FEISHU_APP_ID` / `CC_FEISHU_APP_SECRET` | 飞书凭证 | 不设就读 macOS 钥匙串里的 `control-center-feishu` |
| `CC_AUTOLOOP` | 引擎跟着服务起停 | 开；`0` 关掉。装了才起 |
| `CC_AUTOLOOP_HOME` | 引擎目录 | `~/Library/Application Support/local.control-center/autoloop/` |

几点说明：

- `~` 是你的主目录。`CC_TODO`、`CC_VAULT`、`CC_LOCAL` 会自己展开 `~/`，别的路径变量请写完整路径，比如 `"$HOME/..."`。
- AI 用的是 DeepSeek 的 `deepseek-v4-pro`（开思考、要 JSON 回答），可用 `CC_DEEPSEEK_MODEL` 改模型，`CC_DEEPSEEK_BASE` 用来换成同一套接口的地址。`CC_DEEPSEEK_KEY` 设成空串，就不再读钥匙串。
- 飞书的两个凭证变量设了任何一个，就不读钥匙串，两个都要填。
- 引擎规则和数据助手按北京时间算，不跟 `CC_TZ` 走。

## 看板格式

一个 Markdown 文件，按小节分：

```markdown
## 主线
- [ ] **项目 A**：现在的情况。下一步：11-25 前交初稿。[[projects/项目A]]

## 顺手小事
- [ ] **换手机套餐**：下一步：今天 18:00 前打电话。

## 收件箱
- [ ] **随手记下的事**
```

- 小节按标题开头认：`主线`、`顺手`、`不用盯`、`冻结`、`备选`、`收件箱`。
- 「下一步：」里写了「今天」「今晚」或今天的日期（`MM-DD`），就算今天要做；写了时刻，就排进今天的日程。
- 写了以后 30 天内的日子，就出现在日程的「接下来」里。
- 项目卡放在 `CC_VAULT` 的 `projects/` 下，看板里用 `[[projects/项目A]]` 链过去。

### 两份可选配置

都放在 `CC_LOCAL`（默认 `.local/`）下，不进 Git，不配也能用，改完重启服务。

`domains.json` 给项目卡定标签和颜色。键和看板里的链接写法一样，`rgb` 是三个 0–255 的整数，中间一个空格：

```json
{
  "projects/项目A": { "name": "项目 A", "rgb": "48 176 199" }
}
```

没配的项目卡按名字自动分一个固定颜色，`research/` 下的卡片标「研究」，没挂卡片的标「其他」。有一项写错，整份就当没配。

`skill-tiers.json` 给本机页的 Skill 合集分级、挑常用（示例：[docs/examples/skill-tiers.json](docs/examples/skill-tiers.json)）：

```json
{
  "tiers": [
    { "name": "writing-helper", "tier": "core", "note": "帮你写作和修改文字" }
  ],
  "favorites": ["writing-helper"]
}
```

`tiers` 和 `favorites` 两个数组都要有；`tier` 填 `core`（常用）或 `some`（偶尔用），没写进去的算「装着没怎么用」。名字不分大小写，只管已经装了的 Skill。写错了就当没配。

## 隐私和安全

- 服务只听本机，也只认本机的 Host。存储和后台任务只读；手动深度扫描只接受本机发来的请求。
- 钥匙（AI 接口、飞书）放 macOS 钥匙串或环境变量，不进代码、日志、接口回应和 Git。
- 发给 AI 的：分拣只发这条灵感原文、看板的小节名和项目卡名字，追问时再带上之前的对话；健康、日程、屏幕时间的白话解读只发汇总数字，不发原始记录、事件标题和人名。回顾只有点「让 DeepSeek 写一句」时，才发送该时段的汇总数字。自动分拣遇到账号密码和健康用药等敏感主题会留给你处理。每周整理会把看板和选中的项目卡复制到独立临时目录供 `agy` 读取，权限说明见 [docs/engine.md](docs/engine.md)。
- 天气和地名搜索用 Open-Meteo：查天气带经纬度，搜地名带搜索词。
- 飞书会收到灵感原话、AI 的建议、待办卡片的内容，以及你发过去的健康导出。
- 健康数据存在 Apple 数据目录里，只在你的 Mac 上；测试和演示只用 `tests/fixtures/` 的假数据。

## 开发

- 服务端 `server/`，网页 `web/`，Mac app `mac/`，测试 `tests/`（`node --test`）。
- 改界面前先 `npm run demo` 看效果，宽屏 1440、窄窗口 390、白天和夜间都看一眼。
- 提交前跑 `npm test` 和 `npm run privacy`。更多约定见 [AGENTS.md](AGENTS.md)。

## 许可证

[MIT](LICENSE)

---

## English

A personal dashboard that runs on your own Mac: todos, ideas, calendar, Apple Health data and local automations in one window, with numbers explained in plain language. Node 24+, built-in modules only, no build step, localhost only. Edits you make to your Markdown board in the page are previewed and confirmed before anything is written. Optional modules: DeepSeek idea triage (with a monthly budget), a Feishu (Lark) bot, a native macOS app with a calendar / reminders / Screen Time helper, and [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop) integration. The UI is in Chinese. Run `npm run demo` for a fake-data demo. MIT licensed.
