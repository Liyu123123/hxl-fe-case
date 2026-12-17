import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCase, normalizeStep } from '../server/dsl.mjs';

test('dsl: 合法用例通过校验并补齐默认值', () => {
  const r = validateCase({
    name: '登录后进入首页',
    baseUrl: 'http://localhost:3999',
    steps: [
      { action: 'goto', url: '/login' },
      { action: 'input', target: '用户名', value: 'demo' },
      { action: 'click', target: '登录' },
      { action: 'assert', target: '首页', assert: { type: 'visible' } },
    ],
  });

  assert.equal(r.ok, true, r.errors.join(';'));
  assert.equal(r.value.steps.length, 4);
  assert.equal(r.value.steps[0].timeout, 10_000);
  assert.equal(r.value.steps[0].screenshot, true);
  assert.equal(r.value.steps[0].index, 0);
});

test('dsl: 缺少名称 / 空步骤 / 未知 action 都会报错', () => {
  const noName = validateCase({ steps: [{ action: 'goto', url: '/' }] });
  assert.equal(noName.ok, false);
  assert.ok(noName.errors.some((e) => e.includes('name')));

  const empty = validateCase({ name: 'x', steps: [] });
  assert.equal(empty.ok, false);

  const unknown = validateCase({ name: 'x', steps: [{ action: 'teleport' }] });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.join(';').includes('未知 action'));
});

test('dsl: 各 action 的必填项', () => {
  const cases = [
    [{ action: 'goto' }, 'url'],
    [{ action: 'click' }, 'target'],
    [{ action: 'input', target: 'a' }, 'value'],
    [{ action: 'press' }, 'key'],
    [{ action: 'wait' }, 'ms'],
    [{ action: 'assert', target: 'a' }, 'assert 对象'],
    [{ action: 'assert', target: 'a', assert: { type: 'nope' } }, '未知断言类型'],
    [{ action: 'assert', target: 'a', assert: { type: 'text' } }, 'expected'],
  ];

  for (const [step, keyword] of cases) {
    const r = normalizeStep(step, 0);
    assert.ok(r.errors.length > 0, `应报错：${JSON.stringify(step)}`);
    assert.ok(
      r.errors.join(';').includes(keyword),
      `${JSON.stringify(step)} 的报错应包含 ${keyword}，实际：${r.errors.join(';')}`,
    );
  }
});

test('dsl: 断言类型 text 无 target 只给提醒，不算错误', () => {
  const r = normalizeStep({ action: 'assert', assert: { type: 'text', expected: 'ok' } }, 0);
  assert.equal(r.errors.length, 0);
  assert.ok(r.warnings.length > 0);
});

test('dsl: 非对象输入不会抛异常', () => {
  for (const bad of [null, undefined, 'x', 42, []]) {
    const r = normalizeStep(bad, 0);
    assert.ok(r.errors.length > 0);
  }
  const r = validateCase('not a case');
  assert.equal(r.ok, false);
});
