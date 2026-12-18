import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { compileByRules, compileCase, placeholderToRegex } from '../server/compiler.mjs';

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

test('compiler: 以「按」开头的自然语言句子不会被误判成按键', () => {
  // 曾导致执行失败：按第4节找 MDM 直建那行... 被编译成 press key=整句
  const { steps, unparsed } = compileByRules(
    '按第4节找 MDM 直建那行。 记下它的门店编码。（此处截图：MDM 直建那行（建店侧列空着）。）',
  );
  assert.equal(steps.length, 0);
  assert.equal(unparsed.length, 1);

  assert.deepEqual(compileByRules('按回车').steps[0], { action: 'press', key: '回车' });
  assert.deepEqual(compileByRules('按 Enter 键').steps[0], { action: 'press', key: 'Enter' });
  assert.deepEqual(compileByRules('按 Esc').steps[0], { action: 'press', key: 'Esc' });
  assert.deepEqual(compileByRules('按 a').steps[0], { action: 'press', key: 'a' });
  assert.deepEqual(compileByRules('按键 Ctrl+Enter').steps[0], { action: 'press', key: 'Ctrl+Enter' });
});

test('compiler: 无法识别的行进入 unparsed，不猜', () => {
  const { steps, unparsed } = compileByRules('随便写点什么\n点击 确定');
  assert.equal(steps.length, 1);
  assert.deepEqual(unparsed, ['随便写点什么']);
});

test('compiler: 页面文本断言支持占位符与说明词', () => {
  assert.deepEqual(compileByRules('断言 页面显示 共N条 统计').steps[0], {
    action: 'assert',
    note: '统计',
    assert: { type: 'text', expected: '共\\d+条', match: 'regex' },
  });
  assert.deepEqual(compileByRules('断言 页面显示 已选择 文案').steps[0], {
    action: 'assert',
    note: '文案',
    assert: { type: 'text', expected: '已选择', match: 'contains' },
  });
  assert.deepEqual(compileByRules('断言 页面包含 200条/页').steps[0], {
    action: 'assert',
    assert: { type: 'text', expected: '200条/页', match: 'contains' },
  });
  assert.equal(placeholderToRegex('共N条'), '共\\d+条');
  assert.equal(placeholderToRegex('第 X 页 / 共*条'), '第 \\d+ 页 / 共.+条');
  assert.equal(placeholderToRegex('No data'), 'No data');
});

test('compiler: 勾选转点击、自然语言断言转 ai 断言', () => {
  assert.deepEqual(compileByRules('勾选 「待我审批」复选框').steps[0], {
    action: 'click',
    target: '「待我审批」复选框',
  });
  assert.deepEqual(compileByRules('断言 下拉菜单或弹窗已收起').steps[0], {
    action: 'assert',
    target: '下拉菜单或弹窗已收起',
    assert: { type: 'ai' },
  });
});

test('compiler: cases/jd-apply.json 的 10 条自然语言都能完整编译', async () => {
  const raw = JSON.parse(
    await fs.readFile(new URL('../cases/jd-apply.json', import.meta.url), 'utf8'),
  );
  for (const c of raw.cases) {
    const { steps, unparsed } = compileByRules(c.nl);
    assert.deepEqual(unparsed, [], `${c.name} 有未解析行`);
    assert.ok(steps.length >= 4, `${c.name} 步骤太少`);
  }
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

test('compiler: 单次请求可传 llm 覆盖配置（插件 API Key）', async (t) => {
  const saved = {
    base: process.env.LLM_BASE_URL,
    key: process.env.LLM_API_KEY,
    model: process.env.LLM_MODEL,
  };
  delete process.env.LLM_BASE_URL;
  delete process.env.LLM_API_KEY;
  delete process.env.LLM_MODEL;
  const realFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, headers: init.headers, body: JSON.parse(init.body) };
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ steps: [{ action: 'goto', url: '/' }] }) } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    if (saved.base === undefined) delete process.env.LLM_BASE_URL;
    else process.env.LLM_BASE_URL = saved.base;
    if (saved.key === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = saved.key;
    if (saved.model === undefined) delete process.env.LLM_MODEL;
    else process.env.LLM_MODEL = saved.model;
  });

  const r = await compileCase({
    text: '点击 查询',
    baseUrl: 'https://example.test',
    llm: { baseUrl: 'https://llm.example.test/v1', apiKey: 'sk-plugin-key', model: 'plugin-model' },
  });
  assert.equal(captured.url, 'https://llm.example.test/v1/chat/completions');
  assert.equal(captured.headers.Authorization, 'Bearer sk-plugin-key');
  assert.equal(captured.body.model, 'plugin-model');
  assert.equal(r.provider, 'llm:plugin-model');
  assert.deepEqual(r.steps, [{ action: 'goto', url: '/' }]);

  // 不传 llm 且环境变量为空时回退到规则编译
  const rules = await compileCase({ text: '点击 查询' });
  assert.equal(rules.provider, 'rules');
  assert.equal(rules.steps[0].target, '查询');
});
