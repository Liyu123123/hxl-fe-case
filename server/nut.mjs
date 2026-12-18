/**
 * 坚果（Nut）测试用例平台对接。
 *
 * 坚果没有公开的 OpenAPI / MCP，这里对接的是它前端实际调用的接口：
 *   - 页面：https://nut.xlbsoft.com/case/repo?id=<目录 id>
 *   - 接口：https://quality-case.quality.ali-prod.xlbsoft.com/quality-case/...
 *   - 鉴权：POST JSON，Authorization 头直接带 nut 页面 localStorage 里的 token
 *
 * token 通过 `npm run nut-login` 登录后保存到 .auth/nut.json（已 gitignore）。
 * 也可用环境变量 NUT_TOKEN 临时覆盖（CI / 调试）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const NUT_ORIGIN = 'https://nut.xlbsoft.com';
export const NUT_DEFAULT_LINK = 'https://nut.xlbsoft.com/case/repo?id=1482118';

export class NutAuthError extends Error {
  constructor(message = '坚果登录态缺失或已过期，请先在项目目录执行 npm run nut-login 登录一次') {
    super(message);
    this.name = 'NutAuthError';
  }
}

function nutApiBase() {
  return (process.env.NUT_API_BASE || 'https://quality-case.quality.ali-prod.xlbsoft.com').replace(
    /\/$/,
    '',
  );
}

/* ---------------- 登录态 ---------------- */

export function nutTokenPath() {
  const fromEnv = process.env.NUT_TOKEN_FILE;
  return fromEnv ? path.resolve(fromEnv) : path.join(ROOT, '.auth', 'nut.json');
}

export function saveNutToken(token) {
  const value = String(token || '').trim();
  if (!value) throw new Error('坚果 token 为空');
  const file = nutTokenPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ token: value, savedAt: new Date().toISOString() }, null, 2),
    { mode: 0o600 },
  );
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // 忽略
  }
  return file;
}

export function readNutToken() {
  if (process.env.NUT_TOKEN) return process.env.NUT_TOKEN;
  try {
    const data = JSON.parse(fs.readFileSync(nutTokenPath(), 'utf8'));
    return typeof data?.token === 'string' && data.token ? data.token : null;
  } catch {
    return null;
  }
}

/**
 * 清空之前的坚果授权数据（重新授权前调用）。
 * 同时清掉运行时环境变量 NUT_TOKEN，避免旧值继续生效。
 */
export function resetNutToken() {
  let cleared = false;
  try {
    fs.unlinkSync(nutTokenPath());
    cleared = true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (process.env.NUT_TOKEN) {
    delete process.env.NUT_TOKEN;
    cleared = true;
  }
  return cleared;
}

/** health 用：只返回摘要，不吐 token */
export function nutStateInfo() {
  const exists = Boolean(readNutToken());
  let savedAt = null;
  try {
    savedAt = fs.statSync(nutTokenPath()).mtime.toISOString();
  } catch {
    // 可能来自 NUT_TOKEN 环境变量
  }
  return { exists, savedAt, file: nutTokenPath() };
}

/* ---------------- 链接解析 ---------------- */

/**
 * 解析坚果用例仓库链接：
 *   https://nut.xlbsoft.com/case/repo?id=1482118  -> { id: '1482118', ... }
 */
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

/** 校验坚果授权登录时打开的地址（留空用默认用例仓库链接） */
export function normalizeNutLoginUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return NUT_DEFAULT_LINK;
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new Error('坚果平台地址格式不正确，例如 https://nut.xlbsoft.com/case/repo?id=1482118');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('坚果平台地址只支持 http / https');
  }
  if (!/(^|\.)xlbsoft\.com$/i.test(u.hostname) || !/^nut\./i.test(u.hostname)) {
    throw new Error('只支持坚果平台地址（nut.xlbsoft.com）');
  }
  return u.toString();
}

/* ---------------- 接口请求 ---------------- */

async function nutRequest(apiPath, body = {}, { token, timeout = 20000 } = {}) {
  const tok = token || readNutToken();
  if (!tok) throw new NutAuthError();
  let res;
  try {
    res = await fetch(`${nutApiBase()}/quality-case${apiPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: tok,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new Error('请求坚果接口超时，请检查内网连接');
    throw new Error(`请求坚果接口失败：${err?.message || err}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new NutAuthError(
      `坚果接口返回 ${res.status}，登录态可能已过期，请重新执行 npm run nut-login`,
    );
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`坚果接口返回非 JSON（HTTP ${res.status}）：${text.slice(0, 120)}`);
  }
  if (data?.code !== 0) {
    throw new Error(`坚果接口返回错误：${data?.msg || data?.message || `code=${data?.code}`}`);
  }
  return data?.data;
}

/** 拉取某个目录/节点下的整棵树（坚果用例仓库页默认调用的就是它） */
export async function fetchNutTree(repoId, opts = {}) {
  return nutRequest('/node/select/child/all', { id: String(repoId) }, opts);
}

/* ---------------- 数据转换 ---------------- */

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

/**
 * 把坚果的节点树（DIR -> CASE -> STEP）拍平成：
 * [{ id, name, path: [目录...], steps: [{ subType: 'PREPARE'|'OPERATE'|'RESULT', text }] }]
 */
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

    // 未标 type 的节点：在用例上下文里按步骤兜底处理；否则当目录继续下钻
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

/**
 * 坚果用例 -> 平台用例（自然语言形态，steps 由 /api/compile 或界面「AI 编译成步骤」生成）。
 *
 * 预置数据/操作步骤按原顺序输出；预期结果统一转成「断言 ...」行，
 * 规则编译会落到 ai 断言，LLM 编译会按语义拆成 text/visible/url 等断言。
 */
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

/**
 * 粘贴链接 -> 拉取并转换出用例列表（未编译）。
 * 返回 { repoId, total, skipped, cases, dirs }
 */
export async function importNutRepo(link, { baseUrl = '', token } = {}) {
  const parsed = parseNutLink(link);
  const tree = await fetchNutTree(parsed.id, { token });
  const nutCases = flattenNutCases(tree);
  const cases = [];
  let skipped = 0;
  for (const c of nutCases) {
    if (!c.steps.length) {
      skipped += 1;
      continue;
    }
    cases.push(nutCaseToPlatformCase(c, { baseUrl, repoId: parsed.id }));
  }
  const dirs = Array.from(new Set(cases.map((c) => c.source.path).filter(Boolean)));
  return { repoId: parsed.id, link: parsed.url, total: nutCases.length, skipped, cases, dirs };
}
