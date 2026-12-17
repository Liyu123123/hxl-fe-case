import test from 'node:test';
import assert from 'node:assert/strict';
import { compileByRules, compileCase } from '../server/compiler.mjs';

test('compiler: 编号列表被正确拆成步骤', () => {
  const { steps, unparsed } = compileByRules(`1. 打开 /fixture/
2. 点击 左侧菜单中的「调优地图」
3. 断言 网规复勘按钮 可见
4. 在 搜索框 中输入 杭州
5. 下载 导出复核表`);

  assert.deepEqual(unparsed, []);
  assert.equal(steps.length, 5);

  assert.deepEqual(steps[0], { action: 'goto', url: '/fixture/' });
  assert.deepEqual(steps[1], { action: 'click', target: '左侧菜单中的「调优地图」' });
  assert.deepEqual(steps[2], { action: 'assert', target: '网规复勘按钮', assert: { type: 'visible' } });
  assert.deepEqual(steps[3], { action: 'input', target: '搜索框', value: '杭州' });
  assert.deepEqual(steps[4], { action: 'download', target: '导出复核表' });
});

test('compiler: 输入语序两种写法都能识别', () => {
  const a = compileByRules('在 用户名 输入 admin').steps[0];
  assert.deepEqual(a, { action: 'input', target: '用户名', value: 'admin' });

  const b = compileByRules('输入 admin 到 用户名').steps[0];
  assert.deepEqual(b, { action: 'input', target: '用户名', value: 'admin' });
});

test('compiler: 断言语义区分可见 / 不可见 / 文本', () => {
  assert.deepEqual(compileByRules('断言 保存按钮 可见').steps[0], {
    action: 'assert',
    target: '保存按钮',
    assert: { type: 'visible' },
  });

  assert.deepEqual(compileByRules('检查 错误提示 不存在').steps[0], {
    action: 'assert',
    target: '错误提示',
    assert: { type: 'hidden' },
  });

  const text = compileByRules('断言 结果 包含 成功').steps[0];
  assert.equal(text.action, 'assert');
  assert.equal(text.assert.type, 'text');
  assert.equal(text.assert.expected, '成功');
  assert.equal(text.assert.match, 'contains');

  const eq = compileByRules('断言 标题 为 首页').steps[0];
  assert.equal(eq.assert.type, 'text');
  assert.equal(eq.assert.expected, '首页');
  assert.equal(eq.assert.match, 'equals');
});

test('compiler: 等待与按键', () => {
  assert.deepEqual(compileByRules('等待 2 秒').steps[0], { action: 'wait', ms: 2000 });
  assert.deepEqual(compileByRules('等待 500 毫秒').steps[0], { action: 'wait', ms: 500 });
  assert.deepEqual(compileByRules('按 Enter').steps[0], { action: 'press', key: 'Enter' });
});

test('compiler: 无法识别的行进入 unparsed，不猜', () => {
  const { steps, unparsed } = compileByRules('随便写点什么\n点击 确定');
  assert.equal(steps.length, 1);
  assert.deepEqual(unparsed, ['随便写点什么']);
});

test('compiler: 空输入不报错，返回空步骤', async () => {
  const r = await compileCase({ text: '   ' });
  assert.equal(r.steps.length, 0);
  assert.equal(r.provider, 'none');
  assert.ok(r.warnings.length > 0);
});

test('compiler: 行内注释与空行被忽略', () => {
  const { steps, unparsed } = compileByRules('# 这是一条注释\n\n点击 登录\n');
  assert.equal(steps.length, 1);
  assert.equal(unparsed.length, 0);
});
