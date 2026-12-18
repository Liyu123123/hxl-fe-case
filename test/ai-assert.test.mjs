import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStep } from '../server/dsl.mjs';
import { assertStatement, waitForAiAssert } from '../server/providers/midscene.mjs';

test('dsl: AI 断言默认等待 30 秒，可显式覆盖 timeout', () => {
  const ai = normalizeStep(
    { action: 'assert', target: '列表显示 测试系统38851', assert: { type: 'ai' } },
    0,
  );
  assert.equal(ai.errors.length, 0);
  assert.equal(ai.step.timeout, 30_000);

  const custom = normalizeStep(
    {
      action: 'assert',
      target: '列表显示 测试系统38851',
      assert: { type: 'ai' },
      timeout: 60_000,
    },
    1,
  );
  assert.equal(custom.step.timeout, 60_000);

  const visible = normalizeStep(
    { action: 'assert', target: '网规复勘按钮', assert: { type: 'visible' } },
    2,
  );
  assert.equal(visible.step.timeout, 10_000);
});

test('ai-assert: 通过 aiWaitFor 轮询，名词自动补「可见」', async () => {
  assert.equal(assertStatement('列表数据'), '列表数据 可见');
  assert.equal(assertStatement('列表显示 测试系统38851'), '列表显示 测试系统38851');

  const calls = [];
  const agent = {
    async aiWaitFor(statement, opts) {
      calls.push({ statement, opts });
    },
  };

  await waitForAiAssert(agent, assertStatement('列表数据'));
  await waitForAiAssert(agent, assertStatement('列表显示 测试系统38851'), { timeout: 45_000 });

  assert.deepEqual(calls, [
    { statement: '列表数据 可见', opts: { timeoutMs: 30_000, checkIntervalMs: 3000 } },
    {
      statement: '列表显示 测试系统38851',
      opts: { timeoutMs: 45_000, checkIntervalMs: 3000 },
    },
  ]);
});

test('ai-assert: aiWaitFor 超时转成 Assertion failed，API 错误原样抛出', async () => {
  const timeoutAgent = {
    aiWaitFor: async () => {
      throw new Error('waitFor timeout: 页面还在加载');
    },
  };
  await assert.rejects(
    () => waitForAiAssert(timeoutAgent, '列表显示 测试系统38851', { timeout: 5000 }),
    (err) =>
      /Assertion failed/.test(err.message) &&
      /5 秒/.test(err.message) &&
      /页面还在加载/.test(err.message),
  );

  const apiAgent = {
    aiWaitFor: async () => {
      throw new Error('AI call error: invalid api key');
    },
  };
  await assert.rejects(() => waitForAiAssert(apiAgent, '列表'), /invalid api key/);
});

test('ai-assert: 旧版没有 aiWaitFor 时手动轮询 aiAssert 直到通过', async () => {
  let attempts = 0;
  const agent = {
    async aiAssert() {
      attempts += 1;
      if (attempts < 3) throw new Error('Assertion failed: 页面还在加载');
    },
  };
  await waitForAiAssert(agent, '列表', { timeout: 1000, interval: 5 });
  assert.equal(attempts, 3);
});

test('ai-assert: 旧版 aiAssert 一直失败时在超时后抛出最后一次断言错误', async () => {
  let attempts = 0;
  const agent = {
    async aiAssert() {
      attempts += 1;
      throw new Error('Assertion failed: 列表还没出来');
    },
  };
  await assert.rejects(
    () => waitForAiAssert(agent, '列表', { timeout: 30, interval: 5 }),
    /Assertion failed: 列表还没出来/,
  );
  assert.ok(attempts >= 2, `应重试多次，实际 ${attempts} 次`);
});
