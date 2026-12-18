import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  convertNutTree,
  flattenNutCases,
  isLoginUrl,
  maskSecret,
  nutCaseToPlatformCase,
  parseNutLink,
  normalizeRunnerUrl,
  chromeCookieToPlaywright,
  toPlaywrightStorageState,
  rootDomainOf,
  rankTestEnvTabs,
  runnerCandidates,
  normalizeRunnerHealth,
  describeRunnerCapabilities,
} from '../extension/lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(__dirname, '..', 'extension');

test('extension: manifest 是合法的 MV3，引用的文件都存在', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('storage'));
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(manifest.permissions.includes('tabs'));
  assert.ok(manifest.permissions.includes('cookies'));
  assert.ok(manifest.host_permissions.some((p) => p.includes('xlbsoft.com')));
  assert.ok(manifest.host_permissions.some((p) => p.includes('localhost')));
  assert.ok(manifest.host_permissions.some((p) => p.includes('127.0.0.1')));
  assert.equal(manifest.background.type, 'module');
  assert.ok(fs.existsSync(path.join(EXT, manifest.background.service_worker)));
  assert.ok(fs.existsSync(path.join(EXT, manifest.action.default_popup)));
  for (const icon of Object.values(manifest.icons || {})) {
    assert.ok(fs.existsSync(path.join(EXT, icon)), `缺少图标 ${icon}`);
  }
  for (const cs of manifest.content_scripts || []) {
    for (const js of cs.js) assert.ok(fs.existsSync(path.join(EXT, js)));
    assert.ok(cs.matches.some((m) => m.includes('nut.xlbsoft.com')));
  }
});

test('extension: popup.js 用到的元素 id 在 popup.html 里都存在', () => {
  const html = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
  const js = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const usedIds = new Set([...js.matchAll(/\$\('#([^']+)'\)/g)].map((m) => m[1]));
  assert.ok(usedIds.size > 10, '应能解析出 popup.js 里的元素 id');
  for (const id of usedIds) {
    assert.ok(htmlIds.has(id), `popup.html 缺少 #${id}`);
  }
});

test('extension: 链接解析、登录页判断、脱敏与平台端一致', () => {
  assert.equal(parseNutLink('https://nut.xlbsoft.com/case/repo?id=1482118').id, '1482118');
  assert.throws(() => parseNutLink('https://example.com/case/repo?id=1'), /只支持坚果平台/);
  assert.throws(() => parseNutLink('https://nut.xlbsoft.com/case/repo'), /缺少用例仓库 id/);
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/xlb-login/index?redirect_url=%2F'), true);
  assert.equal(isLoginUrl('https://gdp.ali-test.xlbsoft.com/#/home'), false);
  assert.equal(maskSecret('sk-788b4aeb0eeb'), 'sk-****eb');
  assert.equal(maskSecret(''), '');
});

test('extension: 坚果用例树转成平台用例', () => {
  const tree = {
    id: 1482118,
    type: 'DIR',
    name: '建店申请',
    children: [
      {
        id: 101,
        type: 'CASE',
        name: '建店申请-01',
        children: [
          { id: 1, type: 'STEP', sub_type: 'OPERATE', name: '点击 查询 按钮' },
          { id: 2, type: 'STEP', sub_type: 'RESULT', name: '页面显示 共N条' },
        ],
      },
      { id: 102, type: 'CASE', name: '空用例', children: [] },
    ],
  };
  assert.equal(flattenNutCases(tree).length, 2);
  const converted = convertNutTree(tree, {
    baseUrl: 'https://gdp.ali-test.xlbsoft.com/',
    repoId: '1482118',
  });
  assert.equal(converted.total, 2);
  assert.equal(converted.skipped, 1);
  assert.equal(converted.cases.length, 1);
  const c = converted.cases[0];
  assert.equal(c.caseId, 'nut_1482118_101');
  assert.equal(c.baseUrl, 'https://gdp.ali-test.xlbsoft.com/');
  assert.deepEqual(c.nl.split('\n'), ['打开 /', '点击 查询 按钮', '断言 页面显示 共N条']);
  assert.equal(nutCaseToPlatformCase(flattenNutCases(tree)[0], { repoId: '1' }).caseId, 'nut_1_101');
});

test('extension: 本地执行器地址归一化与校验', () => {
  assert.equal(normalizeRunnerUrl('http://localhost:3999/'), 'http://localhost:3999');
  assert.equal(normalizeRunnerUrl(' http://127.0.0.1:3999/api/ '), 'http://127.0.0.1:3999');
  assert.throws(() => normalizeRunnerUrl(''), /请填写本地执行器地址/);
  assert.throws(() => normalizeRunnerUrl('localhost:3999'), /http/);
  assert.throws(() => normalizeRunnerUrl('ftp://localhost:3999'), /http/);
});

test('extension: Chrome Cookie 转成 Playwright storageState', () => {
  const now = 1_700_000_000_000;
  assert.equal(rootDomainOf('gdp.ali-test.xlbsoft.com'), 'xlbsoft.com');
  assert.equal(rootDomainOf('localhost'), 'localhost');

  const c = chromeCookieToPlaywright(
    {
      name: 'sid',
      value: 'abc',
      domain: '.xlbsoft.com',
      path: '/',
      session: false,
      expirationDate: now / 1000 + 100,
      httpOnly: true,
      secure: true,
      sameSite: 'no_restriction',
    },
    now,
  );
  assert.deepEqual(c, {
    name: 'sid',
    value: 'abc',
    domain: '.xlbsoft.com',
    path: '/',
    expires: now / 1000 + 100,
    httpOnly: true,
    secure: true,
    sameSite: 'None',
  });

  // 过期 cookie 丢弃；会话 cookie expires 为 -1
  assert.equal(
    chromeCookieToPlaywright({ name: 'old', value: 'x', domain: 'a.com', session: false, expirationDate: now / 1000 - 1 }, now),
    null,
  );
  assert.equal(
    chromeCookieToPlaywright({ name: 's', value: 'x', domain: 'a.com', session: true, sameSite: 'lax' }, now).expires,
    -1,
  );
  assert.equal(chromeCookieToPlaywright({ name: 's', value: 'x', domain: 'a.com' }, now).sameSite, 'Lax');

  const state = toPlaywrightStorageState(
    [
      { name: 'sid', value: '1', domain: '.xlbsoft.com', path: '/', session: true },
      { name: 'sid', value: '2', domain: '.xlbsoft.com', path: '/', session: true },
      { name: 'b', value: 'x', domain: '.xlbsoft.com' },
    ],
    [{ origin: 'https://gdp.ali-test.xlbsoft.com', localStorage: [{ name: 'user', value: 'li' }, { name: 'n', value: 0 }] }],
  );
  assert.equal(state.cookies.length, 2);
  assert.equal(state.cookies[0].value, '1');
  assert.deepEqual(state.origins, [
    {
      origin: 'https://gdp.ali-test.xlbsoft.com',
      localStorage: [
        { name: 'user', value: 'li' },
        { name: 'n', value: '0' },
      ],
    },
  ]);
  assert.equal(toPlaywrightStorageState([], []), null);
  assert.equal(toPlaywrightStorageState([], [{ origin: 'https://a.test', localStorage: [] }]), null);
});

test('extension: 多个测试环境标签页时优先当前激活页，其次已登录页', () => {
  const loginTab = { tabId: 1, active: false, isLogin: true, lastAccessed: 100, url: 'https://gdp.ali-test.xlbsoft.com/xlb-login/index' };
  const oldOkTab = { tabId: 2, active: false, isLogin: false, lastAccessed: 200, url: 'https://gdp.ali-test.xlbsoft.com/' };
  const activeLoginTab = { tabId: 3, active: true, isLogin: true, lastAccessed: 300, url: 'https://gdp.ali-test.xlbsoft.com/xlb-login/index' };

  // 旧的登录页标签排在前面、新标签已登录：激活的已登录标签优先
  const ranked = rankTestEnvTabs([loginTab, oldOkTab]);
  assert.equal(ranked[0].tabId, 2);

  // 当前激活的是登录页：以它为准（即使后台还留着旧的已登录页面）
  assert.equal(rankTestEnvTabs([oldOkTab, activeLoginTab])[0].tabId, 3);

  // 没有激活标签时，已登录的排在登录页前面
  const background = rankTestEnvTabs([
    { ...loginTab, lastAccessed: 999 },
    oldOkTab,
  ]);
  assert.equal(background[0].tabId, 2);

  // 空输入安全
  assert.deepEqual(rankTestEnvTabs([]), []);
  assert.deepEqual(rankTestEnvTabs(null), []);
});

test('extension: 本地执行器地址候选支持 localhost 与 127.0.0.1 互为兜底', () => {
  assert.deepEqual(runnerCandidates('http://localhost:3999'), [
    'http://localhost:3999',
    'http://127.0.0.1:3999',
  ]);
  assert.deepEqual(runnerCandidates('http://127.0.0.1:3999/'), [
    'http://127.0.0.1:3999',
    'http://localhost:3999',
  ]);
  // 非本机地址不扩展；保留端口
  assert.deepEqual(runnerCandidates('https://exec.example.test:8443/api/'), [
    'https://exec.example.test:8443',
  ]);
  assert.deepEqual(runnerCandidates(''), []);
});

test('extension: 健康检查摘要与能力说明', () => {
  const raw = {
    ok: true,
    version: '0.1.0',
    node: 'v22.0.0',
    playwrightVersion: '1.65.2',
    browser: { installed: true, executable: '/chrome' },
    providers: {
      locate: 'midscene',
      locateBroken: false,
      model: 'qwen3-vl-plus',
      modelFamily: 'qwen3',
      llm: 'deepseek-chat',
    },
  };
  const health = normalizeRunnerHealth(raw);
  assert.equal(health.browserInstalled, true);
  assert.equal(health.locate, 'midscene');
  assert.equal(health.locateModel, 'qwen3-vl-plus');
  assert.equal(health.llm, 'deepseek-chat');
  assert.equal(
    describeRunnerCapabilities(raw),
    'v0.1.0 · 浏览器已就绪 · 视觉定位 midscene（qwen3-vl-plus） · 编译模型 deepseek-chat',
  );
  // 已归一化的结果再喂一次不丢字段
  assert.deepEqual(normalizeRunnerHealth(health), health);
  assert.equal(describeRunnerCapabilities(health).includes('编译模型 deepseek-chat'), true);
});

test('extension: 未配置视觉模型 / 编译器时的能力说明', () => {
  const raw = {
    ok: true,
    node: 'v22.0.0',
    browser: { installed: false },
    providers: { locate: 'mock', locateBroken: false, llm: null },
  };
  const health = normalizeRunnerHealth(raw);
  assert.equal(health.browserInstalled, false);
  assert.equal(health.llm, null);
  assert.equal(
    describeRunnerCapabilities(raw),
    '浏览器未安装 · 视觉定位 mock（未配置视觉模型） · 编译：规则解析',
  );

  const broken = {
    browser: { installed: true },
    providers: { locate: 'midscene', locateBroken: true, llm: null },
  };
  assert.equal(describeRunnerCapabilities(broken).includes('视觉定位配置异常'), true);
  assert.equal(describeRunnerCapabilities(null).includes('规则解析'), true);
});
