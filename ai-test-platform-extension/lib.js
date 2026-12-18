/**
 * 插件公共常量与纯函数（不依赖 chrome API，方便单测）。
 * 与 server/nut.mjs 的转换规则保持一致。
 */

export const NUT_ORIGIN = 'https://nut.xlbsoft.com';
export const NUT_API_BASE = 'https://quality-case.quality.ali-prod.xlbsoft.com';
export const NUT_DEFAULT_LINK = 'https://nut.xlbsoft.com/case/repo?id=1482118';
export const DEFAULT_TEST_URL = 'https://gdp.ali-test.xlbsoft.com/';

export const DEFAULT_SETTINGS = {
  apiKey: '',
  apiBase: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  testUrl: DEFAULT_TEST_URL,
  nutRepoUrl: NUT_DEFAULT_LINK,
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
