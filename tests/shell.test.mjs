import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skyOf } from '../web/shared.js';

const readWeb = file => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');

test('skyOf: 按小时划分上午、白天和傍晚', () => {
  for (const [hour, expected] of [
    [4, 'dusk'], [5, 'morning'], [10, 'morning'], [11, 'day'],
    [15, 'day'], [16, 'dusk'], [23, 'dusk'], [0, 'dusk'],
  ]) assert.equal(skyOf(hour), expected, `hour=${hour}`);
});

test('外壳导航: 顶栏和底栏各三项，后台胶囊与拆分样式齐全', () => {
  const html = readWeb('index.html');
  const tabs = html.match(/<nav class="tabs glass"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(tabs);
  const links = [...tabs[1].matchAll(/<a[^>]*data-view="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
  assert.deepEqual(links.map(link => link[1]), ['overview', 'body', 'recap']);
  assert.deepEqual(links.map(link => link[2]), ['今天', '身体', '回顾']);
  const dock = html.match(/<div class="dock">\s*<nav[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(dock);
  assert.deepEqual([...dock[1].matchAll(/<button[^>]*data-view="([^"]+)"/g)].map(button => button[1]), ['overview', 'body', 'recap']);
  const pill = html.match(/<button[^>]*id="sysPill"[^>]*>/);
  assert.ok(pill);
  assert.match(pill[0], /data-view="local"/);
  const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(link => link[1]);
  assert.deepEqual(styles, ['style.css', 'css/side.css', 'css/local.css', 'css/recap.css', 'css/today.css', 'css/agenda.css']);
});

test('今天页: 移除旧图例', () => {
  assert.ok(!readWeb('index.html').includes('class="legend"'));
});

test('事项面板: 骨架、三段切换和关闭入口在详情弹层之前', () => {
  const html = readWeb('index.html');
  for (const id of ['side', 'sideScrim', 'sideBody']) assert.ok(html.includes(`id="${id}"`));
  const side = html.match(/<aside[^>]*id="side"[^>]*>([\s\S]*?)<\/aside>/);
  assert.ok(side);
  assert.deepEqual([...side[1].matchAll(/data-panel="([^"]+)"/g)].map(button => button[1]), ['todo', 'ideas', 'projects']);
  assert.ok(side[1].includes('data-act="panel-close"'));
  assert.ok(html.indexOf('id="side"') < html.indexOf('id="scrim"'));
});

test('天空与拆分样式: 不再引用海边照片，白天两档及三个非空文件存在', () => {
  const css = readWeb('style.css');
  assert.ok(!css.includes('coast-sunset'));
  assert.ok(css.includes('[data-sky="day"]'));
  assert.ok(css.includes('[data-sky="dusk"]'));
  for (const file of ['css/local.css', 'css/recap.css', 'css/side.css']) {
    assert.ok(readWeb(file).trim().length > 0, file);
  }
});
