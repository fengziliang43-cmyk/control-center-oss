// 引擎自检用的「Agent」：其实只是一段脚本，不调模型、不花 Token、什么都不改。
// 第一轮问一个问题；收到回答后说一声就结束。发「引擎测试」给飞书机器人时走到这里，用来验证 事件 → 一轮 → 卡片 → 回答 → 接着干完 这条路。
import { readFileSync } from 'node:fs';

const context = JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT, 'utf8'));
const answer = context.answers?.[0];
if (answer) {
  console.log(`自检通过：你选了「${answer.options[answer.choice]}」`);
} else {
  const ask = { title: '引擎自检：点一个', text: '这张卡片是中控台和引擎的自检，不调模型、不花钱、什么都不改。', options: ['正常', '不对劲'], recommend: 0, about: '收到回答后说一声就结束', key: 'selftest' };
  console.log('问了一个问题');
  console.log(`\`\`\`agent-autoloop\n${JSON.stringify({ ask: [ask] })}\n\`\`\``);
}
