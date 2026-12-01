// 项目页前端渲染纯函数测试（web/projects-page.js）：不依赖浏览器 DOM。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectsPage } from '../web/projects-page.js';

const VAULT = '/tmp/vault';

const SAMPLE = {
  total: 4,
  stale: 1,
  missing: ['缺的卡'],
  groups: {
    active: [
      {
        name: '示例项目甲', title: '示例项目甲', rel: 'projects/示例项目甲', domain: 'cc',
        group: 'active', section: '主线', doing: '整合面板中', next: '做项目页',
        nextFrom: 'todo', daysIdle: 0,
      },
    ],
    waiting: [
      {
        name: '量化', title: '量化', rel: 'projects/量化', domain: 'quant',
        group: 'waiting', section: '冻结', doing: '已冻结', next: '等新方向',
        nextFrom: 'card', daysIdle: 18,
      },
    ],
    none: [
      {
        name: '股报', title: '股报', rel: 'projects/股报', domain: 'ip',
        group: 'none', section: '没入口', doing: null, next: null,
        nextFrom: null, daysIdle: 5,
      },
    ],
  },
};

test('projectsPage: 三组渲染、Obsidian 链接、闲置标橙、下一步来源与 missing 提示', () => {
  const page = projectsPage(SAMPLE, { vaultDir: VAULT });
  assert.equal(page.title, '项目 <span>· 4 个</span>');
  assert.ok(page.brief.includes('在推进 1 个，在等或冻结 1 个，看板上没入口 1 个；1 个超过 14 天没动'));
  for (const label of ['在推进', '在等或冻结', '看板上没有入口']) {
    assert.ok(page.board.includes(label), label);
  }
  assert.ok(page.board.includes('class="grp first"><b>在推进'));
  const expectedHref = `href="obsidian://open?path=${encodeURIComponent('/tmp/vault/projects/示例项目甲.md')}"`;
  assert.ok(page.board.includes(expectedHref));
  const hrefs = [...page.board.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(hrefs.length, 3);
  for (const h of hrefs) {
    assert.ok(h.startsWith('obsidian://open?path='), `卡片链接应走 obsidian:// 协议: ${h}`);
  }
  assert.ok(page.board.includes('class="age old">18 天没动 · 下一步取自项目卡</p>'));
  assert.ok(page.board.includes('class="age">今天动过</p>'));
  assert.ok(page.board.includes('<p class="nx none">卡片里没写下一步</p>'));
  assert.ok(page.board.includes('<p class="doing">卡片里没写现状</p>'));
  assert.ok(page.notes.includes('看板里链到了不存在的项目卡：缺的卡。'));
});

test('projectsPage: 空组不画，第一非空组带 first', () => {
  const onlyWaiting = {
    total: 1,
    stale: 0,
    missing: [],
    groups: { active: [], waiting: SAMPLE.groups.waiting, none: [] },
  };
  const page = projectsPage(onlyWaiting, { vaultDir: VAULT });
  assert.ok(!page.board.includes('在推进'));
  assert.ok(!page.board.includes('看板上没有入口'));
  assert.ok(page.board.includes('class="grp first"><b>在等或冻结'));
});

test('projectsPage: 动态项目名经过 HTML 转义', () => {
  const xss = {
    total: 1,
    stale: 0,
    missing: ['<b id=m>'],
    groups: {
      active: [{
        name: '<img src=x>', title: '<img src=x>', rel: 'projects/xss', domain: 'other',
        group: 'active', section: '主线', doing: '<s>doing</s>', next: '<i>next</i>',
        nextFrom: 'todo', daysIdle: 1,
      }],
      waiting: [],
      none: [],
    },
  };
  const page = projectsPage(xss, { vaultDir: VAULT });
  assert.ok(page.board.includes('&lt;img src=x&gt;'));
  assert.ok(!page.board.includes('<img src=x>'));
  assert.ok(page.board.includes('&lt;s&gt;doing&lt;/s&gt;'));
  assert.ok(!page.board.includes('<s>doing</s>'));
  assert.ok(page.board.includes('&lt;i&gt;next&lt;/i&gt;'));
  assert.ok(!page.board.includes('<i>next</i>'));
  assert.ok(page.notes.includes('&lt;b id=m&gt;'));
  assert.ok(!page.notes.includes('<b id=m>'));
});

test('projectsPage: 加载中与错误占位', () => {
  const loading = projectsPage(null, {});
  assert.equal(loading.brief, '正在读取…');
  assert.equal(loading.board, '');

  const failed = projectsPage(null, { error: 'boom' });
  assert.equal(failed.brief, '读不到项目卡');
  assert.ok(failed.board.includes('w err glass'));
  assert.ok(failed.board.includes('boom'));
});
