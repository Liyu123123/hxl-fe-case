import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateCase } from '../server/dsl.mjs';
import { runCase } from '../server/executor.mjs';
import { createMockProvider } from '../server/providers/mock.mjs';
import { buildReport } from '../server/report.mjs';
import { startFixtureServer } from './helpers.mjs';

const newRunDir = (tag) => path.join(os.tmpdir(), 'atp-runs', `${tag}_${Date.now()}`);

test('executor: 点击-断言-下载 全链路通过，每步都有截图', async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.close());

  const checked = validateCase({
    name: '网规复勘并导出复核表',
    baseUrl: server.baseUrl,
    steps: [
      { action: 'goto', url: '/fixture/' },
      {
        action: 'click',
        target: '左侧菜单中的「调优地图」',
        locator: { role: 'link', name: '调优地图' },
      },
      { action: 'assert', target: '网规复勘按钮', assert: { type: 'visible' } },
      { action: 'click', target: '网规复勘', locator: { testId: 'btn-recheck' } },
      { action: 'assert', target: '导出复核表', assert: { type: 'visible' } },
      { action: 'download', target: '导出复核表' },
      { action: 'assert', target: '复核表已导出', assert: { type: 'visible' } },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const runId = 'happy';
  const runDir = newRunDir(runId);
  const record = await runCase(checked.value, {
    runId,
    runDir,
    provider: createMockProvider(),
    baseUrl: server.baseUrl,
  });

  assert.equal(
    record.status,
    'passed',
    JSON.stringify(record.steps.filter((s) => s.status === 'failed'), null, 2),
  );
  assert.equal(record.summary.total, 7);
  assert.equal(record.summary.failed, 0);
  assert.equal(record.steps.length, 7);

  // 起点 + 每步 + 终点，截图都要落盘且非空
  assert.ok(record.artifacts.initial, '缺少起始截图');
  assert.ok(record.artifacts.final, '缺少结束截图');
  for (const step of record.steps) {
    assert.ok(step.screenshot, `第 ${step.index + 1} 步缺截图`);
    const file = path.join(runDir, path.basename(step.screenshot));
    const stat = await fs.stat(file);
    assert.ok(stat.size > 0, `第 ${step.index + 1} 步截图为空文件`);
  }

  // 下载产物
  const dl = record.steps.find((s) => s.action === 'download');
  assert.equal(dl.download.name, '网规复勘_复核表.csv');
  const dlStat = await fs.stat(path.join(runDir, 'downloads', '网规复勘_复核表.csv'));
  assert.ok(dlStat.size > 0);

  // 定位来源：显式 locator 优先，文本定位退到 exact
  assert.equal(record.steps[1].resolution.source, 'explicit');
  const visibleRecheck = record.steps[2];
  assert.ok(['exact', 'ai:mock'].includes(visibleRecheck.resolution.source));

  // 可回写的定位信息被识别出来
  assert.equal(record.steps[3].resolution.learned.testId, 'btn-recheck');
});

test('executor: 定位失败 -> failed，并给出定位类归因', async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.close());

  const checked = validateCase({
    name: '断言不存在的按钮',
    baseUrl: server.baseUrl,
    steps: [
      { action: 'goto', url: '/fixture/' },
      { action: 'assert', target: '导出报告按钮', assert: { type: 'visible' } },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const runId = 'fail';
  const runDir = newRunDir(runId);
  const record = await runCase(checked.value, {
    runId,
    runDir,
    provider: createMockProvider(),
    baseUrl: server.baseUrl,
  });

  assert.equal(record.status, 'failed');
  assert.equal(record.summary.failed, 1);
  assert.equal(record.steps[1].error.name, 'LocateError');
  assert.ok(record.steps[1].screenshot, '失败步骤也要留截图');

  const report = buildReport(record);
  assert.equal(report.attribution.verdict, 'locator');
  assert.equal(report.failedStepIndex, 1);
  assert.ok(report.screenshots.length >= 3);
});

test('executor: 断言不通过 -> 判定为疑似产品缺陷', async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.close());

  const checked = validateCase({
    name: '标题文案校验',
    baseUrl: server.baseUrl,
    steps: [
      { action: 'goto', url: '/fixture/' },
      { action: 'assert', assert: { type: 'text', expected: '不存在的标题' } },
    ],
  });

  const record = await runCase(checked.value, {
    runId: 'assert-fail',
    runDir: newRunDir('assert-fail'),
    provider: createMockProvider(),
    baseUrl: server.baseUrl,
  });

  assert.equal(record.status, 'failed');
  assert.equal(record.steps[1].error.name, 'AssertionError');
  assert.equal(buildReport(record).attribution.verdict, 'product_bug');
});

test('executor: mode="ai" 但 provider 不支持 act 时，回退到原生定位', async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.close());

  const checked = validateCase({
    name: 'AI 模式回退',
    baseUrl: server.baseUrl,
    steps: [
      { action: 'goto', url: '/fixture/' },
      { action: 'click', target: '网规复勘', mode: 'ai' },
      { action: 'assert', target: '导出复核表', assert: { type: 'visible' }, mode: 'ai' },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));
  assert.equal(checked.value.steps[1].mode, 'ai');

  const record = await runCase(checked.value, {
    runId: 'ai-fallback',
    runDir: newRunDir('ai-fallback'),
    provider: createMockProvider(),
    baseUrl: server.baseUrl,
  });

  assert.equal(record.status, 'passed');
  // mock 没有 act，应该走原生定位链而不是报错
  assert.ok(record.steps[1].resolution.source !== 'ai-action:mock');
  assert.equal(record.steps[2].assertion.ok, true);
});

test('dsl: mode 只接受 native / ai', () => {
  const bad = validateCase({
    name: 'x',
    steps: [{ action: 'click', target: 'a', mode: 'magic' }],
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.join(';').includes('mode'));
});

test('executor: 页面级文本断言能穿透微前端 shadow DOM 里的嵌套 body', async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.close());

  const checked = validateCase({
    name: '页面级统计文本断言',
    baseUrl: server.baseUrl,
    steps: [
      { action: 'goto', url: '/fixture/nested-body.html' },
      {
        action: 'assert',
        note: '统计',
        assert: { type: 'text', expected: '共\\d+条', match: 'regex' },
      },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const record = await runCase(checked.value, {
    runId: 'nested-body',
    runDir: newRunDir('nested-body'),
    provider: createMockProvider(),
    baseUrl: server.baseUrl,
  });

  const failed = record.steps.filter((s) => s.status === 'failed');
  assert.equal(failed.length, 0, JSON.stringify(failed, null, 2));
  assert.equal(record.steps[1].assertion.ok, true);
  assert.match(record.steps[1].assertion.actual, /共17081条/);
});

test('executor: stopOnFailure=false 时后续步骤继续执行', async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.close());

  const checked = validateCase({
    name: '失败后继续',
    baseUrl: server.baseUrl,
    stopOnFailure: false,
    steps: [
      { action: 'goto', url: '/fixture/' },
      { action: 'assert', target: '不存在的元素', assert: { type: 'visible' } },
      { action: 'assert', target: '网规复勘按钮', assert: { type: 'visible' } },
    ],
  });

  const record = await runCase(checked.value, {
    runId: 'continue',
    runDir: newRunDir('continue'),
    provider: createMockProvider(),
    baseUrl: server.baseUrl,
  });

  assert.equal(record.steps.length, 3);
  assert.equal(record.steps[1].status, 'failed');
  assert.equal(record.steps[2].status, 'passed');
});
