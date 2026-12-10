// 每周整理：引擎每周日北京 20:00 叫一次；用户在飞书上点了卡片，引擎把回答交回来时也叫它。
// 定时那一轮：查看板和长项目卡 → 叫 agy 出建议（用户 11-15 定不套沙箱：跑前备份、拍快照，跑完 vault 有变动就停下报告，不自动还原）→ 发周报和「同意 / 不改」卡片。
// 回答那一轮：同意的照四种改法写 vault（写之前核对原文没变），不改的记下，8 周内不再提。纯函数在 server/lib/weekly.mjs。
// 用法：node scripts/weekly-tidy.mjs；引擎把这一轮的资料放在 AGENT_AUTOLOOP_CONTEXT 指的文件里，回执按它的 docs/protocol.md 打印。
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.mjs';
import { hubState } from '../server/autoloop.mjs';
import { changes, MODELS, runAgy, snapshot } from '../server/lib/agy.mjs';
import { readJson, writeJson } from '../server/lib/store.mjs';
import { agyChanges, prependRecord, writeVault } from '../server/lib/vault-journal.mjs';
import { EditError } from '../server/lib/todo-edit.mjs';
import {
  actionsThisWeek, agyPrompt, applySuggestion, askCard, bjDate, bjMD, boardFindings,
  cardFindings, fingerprint, parseAgyOutput, reportText, upcoming, validate, violationText, weekRuns,
} from '../server/lib/weekly.mjs';

const VAULT = config.vaultDir;
const TODO = config.todoPath;
const RECORD = path.join(VAULT, 'archive', '行动记录.md');
const PROJECTS = path.join(VAULT, 'projects');
const HISTORY = name => path.join(VAULT, 'archive', 'project-history', name + '.md');
const CARD = name => path.join(PROJECTS, name + '.md');
const WEEKLY = path.join(config.localDir, 'weekly');
const STATE = path.join(WEEKLY, 'state.json');
const now = process.env.CC_NOW ? Date.parse(process.env.CC_NOW) : Date.now(); // CC_NOW 只给测试用（引擎会去掉 CC_ 开头的环境变量）
const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
const context = JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT, 'utf8'));
const receipt = (first, body) => console.log(Object.keys(body).length ? `${first}\n\`\`\`agent-autoloop\n${JSON.stringify(body)}\n\`\`\`` : first);

async function readState() {
  const state = await readJson(STATE, {});
  return { lastFingerprint: null, pending: {}, declined: {}, ...state };
}

function readOr(file, fallback) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

function readHistory(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function lineTimes() {
  const result = spawnSync('git', ['blame', '--line-porcelain', '--', path.basename(TODO)], { cwd: path.dirname(TODO), encoding: 'utf8' });
  const times = new Map();
  if (result.status !== 0) return times;
  let line = null, time = null;
  for (const text of result.stdout.split('\n')) {
    const header = text.match(/^[0-9a-f]{40} \d+ (\d+)(?: \d+)?$/);
    if (header) {
      line = Number(header[1]);
      time = null;
    } else if (/^author-time \d+$/.test(text)) {
      time = Number(text.slice('author-time '.length)) * 1000;
    } else if (text.startsWith('\t')) {
      if (line !== null && time !== null) times.set(line, time);
      line = null;
      time = null;
    }
  }
  return times;
}

// 撤回刚写的历史页：它还是这一次写进去的样子才动（原来没有就删掉，原来有就写回原样），返回撤没撤成
async function undoHistory(cardName, before, written) {
  const file = HISTORY(cardName);
  if (readOr(file, null) !== written) return false;
  if (before === null) {
    rmSync(file, { force: true });
    return true;
  }
  try {
    await writeVault(file, before, { expect: written });
    return true;
  } catch {
    return false;
  }
}

async function answerRound() {
  const state = await readState();
  const results = [];
  for (const a of context.answers) {
    let id;
    try {
      id = JSON.parse(a.about ?? '{}').id;
    } catch {
      continue;
    }
    const s = state.pending[id];
    if (!s) {
      results.push('这条整理建议已经过期（之后又跑过一轮），没改');
    } else if (a.choice === 1) {
      state.declined[id] = new Date(now).toISOString();
      delete state.pending[id];
      results.push(`记下不改：${s.title ?? s.cardName}`);
    } else if (a.choice === 0) {
      try {
        let r;
        if (s.type === 'history') {
          // 项目卡被改名或删掉了：不算出错，告诉用户这条没改
          const card = readOr(CARD(s.cardName), null);
          if (card === null) throw new EditError('GONE', '项目卡找不到了，这条没动');
          const history = readHistory(HISTORY(s.cardName));
          r = applySuggestion(s, { card, history }, now);
          await writeVault(HISTORY(s.cardName), r.history, { expect: history ?? '' });
          try {
            await writeVault(CARD(s.cardName), r.card, { expect: card });
          } catch (err) {
            // 历史页写了、项目卡没写上：把历史页恢复原样（核对它还是刚写的样子才动）；核不上就两边都留着，如实告诉用户
            if (!(await undoHistory(s.cardName, history, r.history))) {
              throw new EditError('PARTIAL', `历史页已经写进去了，但项目卡没改成（${err.code === 'CHANGED' ? '项目卡刚被改过' : err.message}），历史页也没能撤回；回 Mac 看一眼《${s.cardName}》和它的历史页`);
            }
            throw err;
          }
        } else {
          const todo = readFileSync(TODO, 'utf8');
          const record = s.type === 'complete' ? readOr(RECORD, '') : '';
          r = applySuggestion(s, { todo, record }, now);
          await writeVault(TODO, r.todo, { expect: todo });
          if (s.type === 'complete') {
            try {
              await prependRecord(RECORD, r.record, record, r.entry);
            } catch (err) {
              // 看板上已经勾掉了，只差行动记录这一行：照实说，不说成「没动」
              r.summary = `已从看板勾掉「${s.title}」，但行动记录没写上（${err.message}），回 Mac 在 archive/行动记录.md 最上面补一行`;
            }
          }
        }
        delete state.pending[id];
        results.push(`已改：${r.summary}`);
      } catch (err) {
        if (!(err instanceof EditError) && err.code !== 'CHANGED') throw err;
        delete state.pending[id];
        results.push(err.code === 'PARTIAL' ? `改了一半：${err.message}` : `没改：${['STALE', 'CHANGED'].includes(err.code) ? '刚被改过，这条没动' : err.message}（${s.title ?? s.cardName}）`);
      }
    }
  }
  receipt(`做完了：${results.join('；')}`, { notice: [{
    key: 'weekly-done-' + (context.answers[0].card ?? stamp),
    title: '每周整理：处理结果', text: results.join('\n'), fyi: true,
  }] });
  await writeJson(STATE, state);
}

async function scheduledRound() {
  let md;
  try {
    md = readFileSync(TODO, 'utf8');
  } catch (err) {
    console.log(`没跑成：读不到看板（${err.code ?? err.message}）`);
    return;
  }
  const recordMd = readOr(RECORD, '');
  let names;
  try {
    names = readdirSync(PROJECTS).filter(name => name.endsWith('.md'));
  } catch {
    names = [];
  }
  const cards = names.map(name => ({ name: name.slice(0, -3), text: readFileSync(path.join(PROJECTS, name), 'utf8') }));
  const findings = boardFindings({ md, now, lineTimes: lineTimes() });
  const cardLong = cardFindings(cards);
  const wanted = new Set([
    ...cardLong.map(c => c.name),
    ...findings.inbox.filter(i => i.card !== null).map(i => i.card.replace(/^projects\//, '')),
  ]);
  const agyCards = cards.filter(c => wanted.has(c.name));
  const h = await hubState();
  let automation = null;
  if (h.status === 'ok') {
    const runs = [...h.state.runs];
    let page = h.state;
    for (let n = 0; n < 7 && page.hasMore && page.nextBefore != null && runs.length && Math.min(...runs.map(r => Date.parse(r.createdAt))) > now - 7 * 86400_000; n++) {
      const next = await hubState({ before: page.nextBefore });
      if (next.status !== 'ok') break;
      page = next.state;
      runs.push(...page.runs);
    }
    automation = weekRuns(runs, now);
  }
  const done = actionsThisWeek(recordMd, now);
  const up = upcoming(md, now);
  const state = await readState();
  const fp = fingerprint([md, ...agyCards.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => c.text)]);
  const judge = findings.inbox.length > 0 || cardLong.length > 0;
  let asks = [], more = 0, unsure = [], missing = [], agyNote = null, violation = null, files = [], selfChanged = [], backupDir;
  if (judge && fp === state.lastFingerprint) {
    agyNote = '看板和要看的项目卡跟上次一样，没再叫 agy';
  } else if (judge) {
    const runDir = path.join(WEEKLY, 'runs', stamp);
    mkdirSync(runDir, { recursive: true });
    const outFile = path.join(runDir, 'out.json');
    backupDir = path.join(WEEKLY, 'backup', stamp);
    for (const file of [TODO, ...agyCards.map(c => CARD(c.name))]) {
      const target = path.join(backupDir, path.relative(VAULT, file));
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(file, target);
    }
    const workDir = path.join(runDir, 'work');
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    const workTodo = path.join(workDir, 'TODO.md');
    copyFileSync(TODO, workTodo);
    const workCards = agyCards.map(c => {
      const dest = path.join(workDir, 'projects', `${c.name}.md`);
      mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      copyFileSync(CARD(c.name), dest);
      return dest;
    });
    let run;
    const before = snapshot(VAULT), agyStarted = Date.now();
    try {
      run = runAgy({
        prompt: agyPrompt({ todoFile: workTodo, cardFiles: workCards, outFile, inbox: findings.inbox.map(({ line, raw }) => ({ line, raw })) }),
        cwd: workDir, logName: 'weekly-' + stamp, model: MODELS.fast, timeoutMs: 60 * 60_000,
      });
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
    const after = snapshot(VAULT);
    // 中控台自己在这段时间写的（用户在飞书上点卡片加了待办之类）核对得上就不算
    ({ files, self: selfChanged } = await agyChanges({ before, after, changes: changes(before, after), since: agyStarted - 60_000 }));
    if (files.length) {
      violation = { count: files.length };
    } else {
      rmSync(backupDir, { recursive: true, force: true });
      const fileText = readOr(outFile, null);
      let out;
      try {
        out = parseAgyOutput({ fileText, answer: run.answer });
      } catch {
        agyNote = `agy 没交回清单（${run.why ?? '没有输出'}）`;
      }
      if (out) {
        const v = validate({ out, md, cards, declined: state.declined, now });
        ({ asks, more, unsure, missing } = v);
        state.pending = Object.fromEntries(asks.map(a => [a.id, a]));
        state.lastFingerprint = fp;
      }
    }
  }
  const notice = [{
    key: 'weekly-report-' + bjDate(now), title: '每周整理：' + bjMD(now) + ' 周报',
    text: reportText({ now, done, automation, upcoming: up, findings, cardLong, missing, unsure, asks, more, violation, agyNote, selfChanged }), fyi: true,
  }];
  if (violation) notice.push({
    key: 'weekly-violation-' + stamp, title: '每周整理：vault 里有文件变了',
    text: violationText({ files, backupDir: path.join('.local', path.relative(config.localDir, backupDir)) }),
  });
  receipt(violation ? `做完了：周报；vault 里有 ${files.length} 个文件变了，没发整理建议` : `做完了：周报 + ${asks.length} 条整理建议`, { notice, ask: asks.map(askCard) });
  await writeJson(STATE, state);
}

if (context.answers?.length) await answerRound();
else await scheduledRound();
