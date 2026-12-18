/**
 * 登录态：被测系统（如内网系统）需要登录时，手动登录一次把 storageState 存到本地，
 * 之后每次执行自动带上（cookie + localStorage + indexedDB）。
 *
 * 文件默认在 .auth/state.json（已 gitignore），可用 AUTH_STATE 覆盖路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 登录页 URL 特征：/xlb-login、/login、passport（飞书 SSO）、signin、/sso
const LOGIN_URL_RE = /\/xlb-login|\/login\b|passport|signin|\/sso\b/i;

export const DEFAULT_LOGIN_URL = 'https://gdp.ali-test.xlbsoft.com/';

/** 校验并规范化被测系统登录地址（只接受 http/https） */
export function normalizeLoginUrl(raw) {
  const text = String(raw ?? '').trim();
  const value = text || DEFAULT_LOGIN_URL;
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new Error('被测系统地址格式不正确，例如 https://gdp.ali-test.xlbsoft.com/');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('被测系统地址只支持 http / https');
  }
  return u.toString();
}

export function isLoginUrl(url) {
  return LOGIN_URL_RE.test(String(url || ''));
}

// 有些系统先停在原 URL 显示"请先登录"，几秒后才跳登录页；只看 URL 会漏判
const LOGIN_TEXT_RE = /请先登录|请登录|扫码登录|验证码登录|账号登录/;

export async function isLoginPage(page) {
  try {
    if (isLoginUrl(page.url())) return true;
  } catch {
    // page 已关闭
  }
  try {
    const text = await page.locator('body').innerText({ timeout: 800 });
    return LOGIN_TEXT_RE.test(text.slice(0, 2000));
  } catch {
    return false;
  }
}

export function authStatePath() {
  const fromEnv = process.env.AUTH_STATE;
  return fromEnv ? path.resolve(fromEnv) : path.join(ROOT, '.auth', 'state.json');
}

export function ensureAuthDir() {
  fs.mkdirSync(path.dirname(authStatePath()), { recursive: true });
}

/** health 用：只返回摘要，不把 cookie 内容吐给前端 */
export function authStateInfo() {
  const file = authStatePath();
  try {
    const stat = fs.statSync(file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      file,
      exists: true,
      savedAt: stat.mtime.toISOString(),
      cookies: Array.isArray(data.cookies) ? data.cookies.length : 0,
      origins: Array.isArray(data.origins) ? data.origins.length : 0,
    };
  } catch {
    return { file, exists: false, savedAt: null, cookies: 0, origins: 0 };
  }
}

/**
 * 清空之前的被测系统授权数据（重新授权前调用）。
 * 返回是否真的删掉了文件；文件本来就不存在时返回 false。
 */
export function resetAuthState() {
  try {
    fs.unlinkSync(authStatePath());
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

/** 登录态文件存在才返回路径，Playwright newContext 可直接吃 storageState 路径 */
export function existingAuthStatePath() {
  const file = authStatePath();
  return fs.existsSync(file) ? file : null;
}

/**
 * 整理 Chrome 插件传来的登录态（cookies + localStorage）成 Playwright storageState。
 * 字段不合法/为空的条目会丢弃；没有任何有效内容时返回 null。
 */
export function sanitizeStorageState(input) {
  if (!input || typeof input !== 'object') return null;
  const cookies = Array.isArray(input.cookies)
    ? input.cookies
        .filter(
          (c) =>
            c &&
            typeof c.name === 'string' &&
            typeof c.value === 'string' &&
            typeof c.domain === 'string' &&
            c.domain,
        )
        .map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: typeof c.path === 'string' && c.path ? c.path : '/',
          expires: Number.isFinite(c.expires) ? c.expires : -1,
          httpOnly: Boolean(c.httpOnly),
          secure: Boolean(c.secure),
          sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax',
        }))
    : [];

  const origins = Array.isArray(input.origins)
    ? input.origins
        .filter((o) => o && typeof o.origin === 'string' && Array.isArray(o.localStorage))
        .map((o) => ({
          origin: o.origin,
          localStorage: o.localStorage
            .filter((e) => e && typeof e.name === 'string')
            .map((e) => ({ name: e.name, value: String(e.value ?? '') })),
        }))
    : [];

  if (!cookies.length && !origins.length) return null;
  return { cookies, origins };
}
