import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { validateCase } from '../server/dsl.mjs';
import { runCase, isNoiseNetworkError } from '../server/executor.mjs';
import { buildReport, attributeFailure } from '../server/report.mjs';
import { isLoginUrl, authStateInfo, existingAuthStatePath, sanitizeStorageState } from '../server/auth.mjs';
import { resolveTarget, LocateError } from '../server/locate.mjs';
import { launchBrowser } from '../server/browser.mjs';
import { createMockProvider } from '../server/providers/mock.mjs';

const newRunDir = (tag) => path.join(os.tmpdir(), 'atp-runs', `${tag}_${Date.now()}`);

test('auth: 登录页 URL 识别', () => {
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/xlb-login/index?redirect_url=%2F'), true);
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/login'), true);
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/passport/sso'), true);
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/'), false);
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/sds/jd-apply'), false);
  assert.equal(isLoginUrl(''), false);
});

test('report: 网络噪声被过滤；AI 断言失败归因为「断言未通过」而不是环境问题', () => {
  assert.equal(
    isNoiseNetworkError({
      url: 'https://tracking-point-project.cn-hangzhou.log.aliyuncs.com/logstores/prod_tracking_point_log/track',
      error: 'net::ERR_ABORTED',
    }),
    true,
  );
  assert.equal(
    isNoiseNetworkError({ url: 'https://example.com/api/list', error: 'net::ERR_ABORTED' }),
    true,
  );
  assert.equal(
    isNoiseNetworkError({ url: 'https://hxl-web-dev.oss-cn-hangzhou.aliyuncs.com/im-workspace/assets/empty.svg', error: 'net::ERR_FAILED' }),
    false,
  );
  assert.equal(
    isNoiseNetworkError({ url: 'https://example.com/api/list', error: 'net::ERR_TIMED_OUT' }),
    false,
  );

  const record = {
    steps: [
      { index: 2, action: 'assert', target: '「建店申请」页签', status: 'failed', error: {
        name: 'Error',
        message: '原生定位失败后 AI 兜底也失败：Assertion failed: [object Object]\nReason: 截图中显示的是新零帮系统首页，未见任何“建店申请”页签。',
      } },
    ],
    consoleErrors: ['SSE Worker error: SSE_CLOSED', 'Failed to load resource: the server responded with a status of 403 ()'],
    pageErrors: [],
    networkErrors: [],
  };
  const attr = attributeFailure(record);
  assert.equal(attr.verdict, 'assertion');
  assert.match(attr.reason, /AI 断言未通过/);
  assert.match(attr.reason, /新零帮系统首页/);
});

test('auth: 登录态文件存在性判断', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atp-auth-'));
  const file = path.join(dir, 'state.json');
  const prev = process.env.AUTH_STATE;
  process.env.AUTH_STATE = file;
  try {
    assert.equal(authStateInfo().exists, false);
    assert.equal(existingAuthStatePath(), null);
    await fs.writeFile(
      file,
      JSON.stringify({ cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/' }], origins: [] }),
    );
    const info = authStateInfo();
    assert.equal(info.exists, true);
    assert.equal(info.cookies, 1);
    assert.equal(existingAuthStatePath(), file);
  } finally {
    if (prev === undefined) delete process.env.AUTH_STATE;
    else process.env.AUTH_STATE = prev;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/** 小型被测站点：没带 sid=ok 就 302 到 /xlb-login；带了就返回业务页 */
async function startAuthSite() {
  const server = http.createServer((req, res) => {
    const authed = /(?:^|;\s*)sid=ok(?:;|$)/.test(req.headers.cookie || '');
    if (req.url.startsWith('/xlb-login')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h1>请登录</h1><button>登录</button></body></html>');
      return;
    }
    if (!authed) {
      // /slow 模拟"停在原 URL 显示请先登录、稍后才跳登录页"的系统
      if (req.url === '/slow') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><p>请先登录</p></body></html>');
        return;
      }
      res.writeHead(302, { Location: '/xlb-login/index?redirect_url=/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body><h1>建店申请</h1><button>查询</button></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('executor: 被重定向到登录页 -> 归因为登录态缺失，且不触发 AI 兜底', async (t) => {
  const site = await startAuthSite();
  t.after(() => site.close());

  let aiCalls = 0;
  const spy = {
    ...createMockProvider(),
    name: 'spy',
    locate: undefined,
    act: async () => {
      aiCalls += 1;
    },
  };

  const checked = validateCase({
    name: '登录态缺失',
    baseUrl: site.baseUrl,
    steps: [
      { action: 'goto', url: '/' },
      { action: 'click', target: '建店' },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const record = await runCase(checked.value, {
    runId: 'auth-missing',
    runDir: newRunDir('auth-missing'),
    provider: spy,
    authState: null,
    baseUrl: site.baseUrl,
  });

  assert.equal(record.status, 'failed');
  assert.equal(record.steps[1].status, 'failed');
  assert.match(record.steps[1].pageUrl, /\/xlb-login/);
  assert.equal(aiCalls, 0, '登录页上不应该调用视觉模型');
  const report = buildReport(record);
  assert.equal(report.attribution.verdict, 'auth');
});

test('executor: URL 还在原地址但页面显示「请先登录」-> 同样归因为登录态，不调 AI', async (t) => {
  const site = await startAuthSite();
  t.after(() => site.close());

  let aiCalls = 0;
  const spy = {
    ...createMockProvider(),
    name: 'spy',
    locate: undefined,
    act: async () => {
      aiCalls += 1;
    },
  };

  const checked = validateCase({
    name: '登录页延迟跳转',
    baseUrl: site.baseUrl,
    steps: [
      { action: 'goto', url: '/slow' },
      { action: 'click', target: '建店' },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const record = await runCase(checked.value, {
    runId: 'auth-slow',
    runDir: newRunDir('auth-slow'),
    provider: spy,
    authState: null,
    baseUrl: site.baseUrl,
  });

  assert.equal(record.status, 'failed');
  assert.equal(record.steps[1].error.name, 'LoginRequiredError');
  assert.equal(aiCalls, 0);
  assert.equal(buildReport(record).attribution.verdict, 'auth');
});

test('executor: 带上 storageState 后，登录态生效通过', async (t) => {
  const site = await startAuthSite();
  t.after(() => site.close());

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atp-auth-'));
  const stateFile = path.join(dir, 'state.json');
  await fs.writeFile(
    stateFile,
    JSON.stringify({
      cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
      origins: [],
    }),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const checked = validateCase({
    name: '带登录态访问',
    baseUrl: site.baseUrl,
    steps: [
      { action: 'goto', url: '/' },
      { action: 'assert', target: '建店申请', assert: { type: 'visible' } },
      { action: 'assert', target: '查询', assert: { type: 'visible' } },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const record = await runCase(checked.value, {
    runId: 'auth-ok',
    runDir: newRunDir('auth-ok'),
    provider: createMockProvider(),
    authState: stateFile,
    baseUrl: site.baseUrl,
  });

  assert.equal(record.status, 'passed', JSON.stringify(record.steps, null, 2));
  assert.equal(record.authState, 'state.json');
});

test('auth: sanitizeStorageState 整理插件传来的 storageState，丢弃无效条目', () => {
  assert.equal(sanitizeStorageState(null), null);
  assert.equal(sanitizeStorageState({ cookies: [], origins: [] }), null);
  assert.equal(sanitizeStorageState({ cookies: [{ name: '', domain: 'x' }] }), null);

  const s = sanitizeStorageState({
    cookies: [
      { name: 'sid', value: 'ok', domain: '.xlbsoft.com', path: '', expires: 1700000000, httpOnly: true, secure: true, sameSite: 'weird' },
      { name: 'bad' },
      { name: 'bad2', value: 'x', domain: '' },
    ],
    origins: [
      { origin: 'https://gdp.ali-test.xlbsoft.com', localStorage: [{ name: 'k', value: 1 }, { value: 'no-name' }] },
      { origin: 123, localStorage: [] },
    ],
  });
  assert.deepEqual(s.cookies, [
    {
      name: 'sid',
      value: 'ok',
      domain: '.xlbsoft.com',
      path: '/',
      expires: 1700000000,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    },
  ]);
  assert.deepEqual(s.origins, [
    { origin: 'https://gdp.ali-test.xlbsoft.com', localStorage: [{ name: 'k', value: '1' }] },
  ]);
});

test('executor: 插件传入的 storageState 对象直接生效，authState 记为 extension', async (t) => {
  const site = await startAuthSite();
  t.after(() => site.close());

  const checked = validateCase({
    name: '插件登录态访问',
    baseUrl: site.baseUrl,
    steps: [
      { action: 'goto', url: '/' },
      { action: 'assert', target: '建店申请', assert: { type: 'visible' } },
    ],
  });
  assert.equal(checked.ok, true, checked.errors.join(';'));

  const record = await runCase(checked.value, {
    runId: 'auth-ext',
    runDir: newRunDir('auth-ext'),
    provider: createMockProvider(),
    authState: null,
    storageState: sanitizeStorageState({
      cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
      origins: [],
    }),
    baseUrl: site.baseUrl,
  });

  assert.equal(record.status, 'passed', JSON.stringify(record.steps, null, 2));
  assert.equal(record.authState, 'extension');
});

test('locate: input 动作只匹配可填写控件，不会把 label 文字当成输入框', async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<form><label for="shop">店铺名称</label><input id="shop" /><span>店铺地址</span></form>',
  );

  const hit = await resolveTarget(page, { action: 'input', target: '店铺名称' }, {});
  assert.equal(hit.source, 'exact');
  assert.match(hit.matchedBy, /label="店铺名称"/);
  await hit.locator.fill('测试');
  assert.equal(await hit.locator.inputValue(), '测试');

  // 只有文字没有输入框：应定位失败（交给 AI 兜底），而不是命中 span
  await assert.rejects(
    () => resolveTarget(page, { action: 'input', target: '店铺地址' }, {}),
    (err) => err instanceof LocateError,
  );
});

test('cases: 建店申请 10 条用例都能通过 DSL 校验', async () => {
  const raw = JSON.parse(
    await fs.readFile(new URL('../cases/jd-apply.json', import.meta.url), 'utf8'),
  );
  assert.equal(raw.cases.length, 10);
  const ids = new Set();
  for (const c of raw.cases) {
    const checked = validateCase(c);
    assert.equal(checked.ok, true, `${c.name}: ${checked.errors.join('；')}`);
    assert.equal(checked.value.baseUrl, 'https://gdp.ali-test.xlbsoft.com');
    assert.ok(!ids.has(c.caseId), `caseId 重复：${c.caseId}`);
    ids.add(c.caseId);
  }
});
