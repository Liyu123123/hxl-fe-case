/**
 * 插件公共常量与纯函数（不依赖 chrome API，方便单测）。
 * 与 server/nut.mjs 的转换规则保持一致。
 */

export const NUT_ORIGIN = 'https://nut.xlbsoft.com';
export const NUT_API_BASE = 'https://quality-case.quality.ali-prod.xlbsoft.com';
export const NUT_DEFAULT_LINK = 'https://nut.xlbsoft.com/case/repo?id=1482118';
export const DEFAULT_TEST_URL = 'https://gdp.ali-test.xlbsoft.com/';
export const DEFAULT_RUNNER_URL = 'http://localhost:3999';

export const DEFAULT_SETTINGS = {
  apiKey: '',
  apiBase: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  testUrl: DEFAULT_TEST_URL,
  nutRepoUrl: NUT_DEFAULT_LINK,
  runnerUrl: DEFAULT_RUNNER_URL,
};

export const LOGIN_URL_RE = /\/xlb-login|\/login\b|passport|signin|\/sso\b/i;
export const LOGIN_TEXT_RE = /请先登录|请登录|扫码登录|验证码登录|账号登录/;

export function isLoginUrl(url) {
  return LOGIN_URL_RE.test(String(url || ''));
}

export function parseNutLink(link) {
  const raw = String(link || '').trim();
  if (!raw) throw new Error('请粘贴坚果用例链接');
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('链接格式不正确，例如 https://nut.xlbsoft.com/case/repo?id=1482118');
  }
  if (!/(^|\.)xlbsoft\.com$/i.test(u.hostname) || !/^nut\./i.test(u.hostname)) {
    throw new Error('只支持坚果平台链接（nut.xlbsoft.com）');
  }
  const fromQuery = u.searchParams.get('id');
  const fromPath = (u.pathname.match(/\/(\d+)(?:\/)?$/) || [])[1];
  const id = fromQuery || fromPath || '';
  if (!/^\d+$/.test(id)) {
    throw new Error('链接里缺少用例仓库 id（形如 https://nut.xlbsoft.com/case/repo?id=1482118）');
  }
  return { origin: u.origin, path: u.pathname, id, url: `${u.origin}${u.pathname}?id=${id}` };
}

const SUB_TYPE_LABEL = {
  PREPARE: '预置数据',
  OPERATE: '操作步骤',
  RESULT: '预期结果',
};

function normalizeType(node) {
  return String(node?.type ?? '').toUpperCase();
}

function normalizeSubType(node) {
  const raw = String(node?.sub_type ?? node?.subType ?? '').toUpperCase();
  if (SUB_TYPE_LABEL[raw]) return raw;
  const text = String(node?.sub_type ?? node?.subType ?? node?.sub_type_name ?? node?.subTypeName ?? '');
  if (/预置|前置/.test(text)) return 'PREPARE';
  if (/预期|结果/.test(text)) return 'RESULT';
  if (/操作|步骤/.test(text)) return 'OPERATE';
  return 'OPERATE';
}

function nodeChildren(node) {
  if (Array.isArray(node?.children)) return node.children;
  if (Array.isArray(node?.child_list)) return node.child_list;
  return [];
}

export function flattenNutCases(tree) {
  const cases = [];

  const walk = (node, dirPath, currentCase) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, dirPath, currentCase);
      return;
    }
    const type = normalizeType(node);
    const name = String(node.name ?? node.title ?? node.value ?? '').trim();

    if (type === 'DIR' || type === 'REPO' || type === 'FOLDER' || type === 'DIRECTORY') {
      const nextPath = name && dirPath.length < 8 ? [...dirPath, name] : dirPath;
      for (const child of nodeChildren(node)) walk(child, nextPath, currentCase);
      return;
    }

    if (type === 'CASE') {
      const nutCase = {
        id: node.id,
        name: name || `用例 ${node.id}`,
        path: [...dirPath],
        steps: [],
      };
      cases.push(nutCase);
      for (const child of nodeChildren(node)) walk(child, dirPath, nutCase);
      return;
    }

    if (type === 'STEP') {
      if (currentCase && name) {
        currentCase.steps.push({ subType: normalizeSubType(node), text: name });
      }
      for (const child of nodeChildren(node)) walk(child, dirPath, currentCase);
      return;
    }

    if (currentCase && name) {
      currentCase.steps.push({ subType: normalizeSubType(node), text: name });
    }
    for (const child of nodeChildren(node)) {
      walk(child, currentCase ? dirPath : name ? [...dirPath, name] : dirPath, currentCase);
    }
  };

  walk(tree, [], null);
  return cases;
}

export function nutCaseToPlatformCase(nutCase, { baseUrl = '', repoId = '' } = {}) {
  const prepare = nutCase.steps.filter((s) => s.subType === 'PREPARE').map((s) => s.text);
  const operate = nutCase.steps.filter((s) => s.subType === 'OPERATE').map((s) => s.text);
  const results = nutCase.steps.filter((s) => s.subType === 'RESULT').map((s) => s.text);

  const lines = ['打开 /'];
  for (const text of prepare) lines.push(text);
  for (const text of operate) lines.push(text);
  for (const text of results) lines.push(/^断言/.test(text) ? text : `断言 ${text}`);

  return {
    caseId: `nut_${repoId ? `${repoId}_` : ''}${nutCase.id}`,
    name: nutCase.name,
    baseUrl,
    nl: lines.join('\n'),
    steps: [],
    source: {
      platform: 'nut',
      repoId: String(repoId || ''),
      caseId: String(nutCase.id),
      path: nutCase.path.join(' / '),
    },
  };
}

export function convertNutTree(tree, { baseUrl = '', repoId = '' } = {}) {
  const nutCases = flattenNutCases(tree);
  const cases = [];
  let skipped = 0;
  for (const c of nutCases) {
    if (!c.steps.length) {
      skipped += 1;
      continue;
    }
    cases.push(nutCaseToPlatformCase(c, { baseUrl, repoId }));
  }
  return { total: nutCases.length, skipped, cases };
}

export function maskSecret(value) {
  const s = String(value || '');
  if (!s) return '';
  if (s.length <= 6) return '****';
  return `${s.slice(0, 3)}****${s.slice(-2)}`;
}

/** 本地执行器地址：去掉路径/末尾斜杠，只保留 origin */
export function normalizeRunnerUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('请填写本地执行器地址，例如 http://localhost:3999');
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('本地执行器地址格式不正确，例如 http://localhost:3999');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('本地执行器地址需以 http:// 或 https:// 开头');
  }
  return u.origin;
}

/**
 * 本地执行器地址候选：某些环境 localhost 解析到 IPv6，而服务只监听 IPv4，
 * 所以 localhost 连不上时自动再试 127.0.0.1（反之亦然）。
 */
export function runnerCandidates(url) {
  const raw = String(url || '').trim();
  if (!raw) return [];
  let u;
  try {
    u = new URL(raw);
  } catch {
    return [raw.replace(/\/+$/, '')];
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return [raw.replace(/\/+$/, '')];
  const out = [u.origin];
  const host = u.hostname.toLowerCase();
  const alt = host === 'localhost' ? '127.0.0.1' : host === '127.0.0.1' ? 'localhost' : '';
  if (alt) {
    const swapped = new URL(u.origin);
    swapped.hostname = alt;
    out.push(swapped.origin);
  }
  return [...new Set(out)];
}

/** 从 /api/health 里挑出插件需要的字段（同时兼容已归一化的结果，方便重复调用） */
export function normalizeRunnerHealth(health) {
  const h = health && typeof health === 'object' ? health : {};
  const p = h.providers && typeof h.providers === 'object' ? h.providers : {};
  const browser = h.browser && typeof h.browser === 'object' ? h.browser : {};
  const pickString = (...values) => values.find((v) => typeof v === 'string') || '';
  return {
    node: pickString(h.node),
    version: pickString(h.version),
    playwrightVersion: pickString(h.playwrightVersion),
    browserInstalled:
      p.browserInstalled !== undefined
        ? Boolean(p.browserInstalled)
        : h.browserInstalled !== undefined
          ? Boolean(h.browserInstalled)
          : Boolean(browser.installed),
    locate: pickString(p.locate, h.locate),
    locateBroken: p.locateBroken !== undefined ? Boolean(p.locateBroken) : Boolean(h.locateBroken),
    locateModel: pickString(p.model, h.locateModel),
    llm: pickString(p.llm, h.llm) || null,
  };
}

/** 把健康信息拼成一行能力说明，显示在弹窗「本地执行器」卡片里 */
export function describeRunnerCapabilities(health) {
  const h = normalizeRunnerHealth(health);
  const parts = [];
  if (h.version) parts.push(`v${h.version}`);
  parts.push(`浏览器${h.browserInstalled ? '已就绪' : '未安装'}`);
  if (h.locateBroken) parts.push('视觉定位配置异常');
  else if (h.locate === 'midscene') parts.push(`视觉定位 midscene${h.locateModel ? `（${h.locateModel}）` : ''}`);
  else if (h.locate) parts.push(`视觉定位 ${h.locate === 'mock' ? 'mock（未配置视觉模型）' : h.locate}`);
  parts.push(h.llm ? `编译模型 ${h.llm}` : '编译：规则解析');
  return parts.join(' · ');
}

const SAME_SITE_MAP = {
  no_restriction: 'None',
  none: 'None',
  lax: 'Lax',
  strict: 'Strict',
  unspecified: 'Lax',
};

/** Chrome cookies API 返回的 Cookie -> Playwright storageState 里的 cookie */
export function chromeCookieToPlaywright(c, now = Date.now()) {
  if (!c || typeof c.name !== 'string' || typeof c.domain !== 'string' || !c.domain) return null;
  if (c.session === false && Number.isFinite(c.expirationDate) && c.expirationDate * 1000 < now) {
    return null;
  }
  return {
    name: c.name,
    value: String(c.value ?? ''),
    domain: c.domain,
    path: c.path || '/',
    expires: c.session || !Number.isFinite(c.expirationDate) ? -1 : Math.floor(c.expirationDate),
    httpOnly: Boolean(c.httpOnly),
    secure: Boolean(c.secure),
    sameSite: SAME_SITE_MAP[String(c.sameSite || '').toLowerCase()] || 'Lax',
  };
}

/** 把浏览器里的 Cookie + localStorage 整理成 Playwright storageState；没有有效内容返回 null */
export function toPlaywrightStorageState(chromeCookies, origins = []) {
  const cookies = [];
  const seen = new Set();
  for (const raw of chromeCookies || []) {
    const c = chromeCookieToPlaywright(raw);
    if (!c) continue;
    const key = `${c.name}|${c.domain}|${c.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cookies.push(c);
  }
  const list = [];
  for (const o of Array.isArray(origins) ? origins : []) {
    if (!o || typeof o.origin !== 'string' || !Array.isArray(o.localStorage)) continue;
    const entries = o.localStorage
      .filter((e) => e && e.name !== undefined)
      .map((e) => ({ name: String(e.name), value: String(e.value ?? '') }));
    if (entries.length) list.push({ origin: o.origin, localStorage: entries });
  }
  if (!cookies.length && !list.length) return null;
  return { cookies, origins: list };
}

/** 取根域：gdp.ali-test.xlbsoft.com -> xlbsoft.com */
export function rootDomainOf(hostname) {
  const parts = String(hostname || '')
    .toLowerCase()
    .split('.')
    .filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  return parts.slice(-2).join('.');
}

/**
 * 同一测试环境可能开着多个标签页（比如旧的 /xlb-login 标签还留着，新标签已经登录成功）。
 * 选出一个最能代表当前登录态的标签页：当前激活 > 已登录 > 最近访问。
 */
export function rankTestEnvTabs(tabs = []) {
  return [...(Array.isArray(tabs) ? tabs : [])].sort((a, b) => {
    if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
    if (Boolean(a.isLogin) !== Boolean(b.isLogin)) return a.isLogin ? 1 : -1;
    return (Number(b.lastAccessed) || 0) - (Number(a.lastAccessed) || 0);
  });
}
