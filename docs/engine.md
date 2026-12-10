# 接引擎：定时任务和飞书审批（可选）

调度、排队、重试、等你回答交给 agent-autoloop。中控台当它的飞书通道和界面，本机页的「定时检查 · 近 24 小时」「引擎」「自动化」读它的状态。

需要 Node 24 以上和 Git。先按 [飞书说明](feishu.md) 接好机器人，在单聊里发一条消息认主人，再在工程根目录运行：

```bash
npm run autoloop:install   # 下载并初始化引擎，已有 config.json 时拒绝安装
npm run autoloop:rules     # 把 scripts/autoloop-rules.mjs 的整份规则写进去并检查
```

引擎从 `https://github.com/KKKKhazix/agent-autoloop.git` 下载，钉在 `v1.4.1` 并核对提交号。安装要联网，不往 PATH 里放命令，也不装 launchd。装的时候规则就写好了；第二条留给以后改规则时用，它会覆盖引擎目录里的 `rules.json`。

默认目录是 `~/Library/Application Support/local.control-center/autoloop/`，可用 `CC_AUTOLOOP_HOME` 改；源码在它的 `app/` 下。安装端口默认 `3350`，安装前可设 `CC_AUTOLOOP_PORT`。重启中控台服务或 app 后引擎随服务启动；`CC_AUTOLOOP=0` 可关闭。开机启动由 Mac app 的「开机时自动打开」控制。

## 自带规则

- **引擎自检**：手机给机器人发「引擎测试」时跑一次（事件 `cc.selftest`），不调模型，确认引擎、接单程序和飞书通道都在。
- **每周整理**：每周日北京时间 20:00（`0 20 * * 0`），先用脚本查本周情况。遇到收件箱事项或过长项目卡，且内容与上次不同，才调用 Antigravity 命令行 `agy` 出建议。飞书发周报和每条建议的「同意 / 不改」卡片，用户同意后脚本核对原文再写。只支持挪小节、完成事项并记入行动记录、挂项目卡、原样归档项目历史段落。

完成记录写到笔记库的 `archive/行动记录.md`，项目历史写到 `archive/project-history/`。每周整理的执行超时是 90 分钟，规则时区固定 `Asia/Shanghai`，不会随 `CC_TZ` 改。

装好后两条规则都在，包括每周整理。还没装 `agy`、或者不想让它读看板和项目卡，就先设 `CC_AUTOLOOP=0`，准备好再打开；也可以改规则源文件后重新生成。

每周整理把看板和选中的项目卡复制到独立临时工作目录，再运行 `agy`（模型 `gemini-4-hydrogen-xhigh`）。`agy` 使用自己的权限确认机制。临时目录用于控制交给它的文件范围，进程仍受当前系统账户权限约束。脚本调用前备份选中的文件，调用后检查笔记库有没有被改。如果发现非中控台发起的改动，会报告并保留备份，本轮暂停发建议。

写新规则照 `scripts/autoloop-rules.mjs`；能用脚本先查的先查，没新东西不叫模型；有副作用的走卡片，让人点了再做。卡片需要 Mac 醒着、中控台服务开着。
