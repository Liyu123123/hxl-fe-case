/**
 * 插件后台：
 *  - 保存 API Key / 测试环境地址等配置
 *  - 维护坚果 token（来自 nut.xlbsoft.com 页面 localStorage），校验授权是否有效
 *  - 检查测试环境登录态（优先看已打开标签页的渲染结果，其次带 Cookie 请求探测）
 *  - 拉取坚果用例树并转换成平台用例
 */
import {
  NUT_API_BASE,
  NUT_DEFAULT_LINK,
  DEFAULT_SETTINGS,
  isLoginUrl,
  LOGIN_TEXT_RE,
  parseNutLink,
  convertNutTree,
  maskSecret,
} from './lib.js';

const SETTINGS_KEY = 'atp.settings';
const TOKEN_KEY = 'atp.nutToken';
const CASES_KEY = 'atp.nutCases';
const NUT_VALIDATE_TTL = 10_000;

async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

async function saveSettings(patch = {}) {
  const cur = await getSettings();
  const next = { ...cur };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!(key in patch)) continue;
    const val = String(patch[key] ?? '').trim();
    if (key === 'apiKey') next.apiKey = val; // API Key 允许清空
    else if (val) next[key] = val;
  }
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

function publicSettings(s) {
  return {
    apiBase: s.apiBase,
    model: s.model,
    testUrl: s.testUrl,
    nutRepoUrl: s.nutRepoUrl,
    hasApiKey: Boolean(s.apiKey),
    apiKeyMasked: maskSecret(s.apiKey),
  };
}

/* ---------------- 坚果 token 与授权状态 ---------------- */

async function getStoredToken() {
  const { [TOKEN_KEY]: t } = await chrome.storage.local.get(TOKEN_KEY);
  return typeof t === 'string' ? t : '';
}

let nutCache = { token: '', valid: null, user: '', error: '', networkError: false, checkedAt: 0 };

async function setStoredToken(token) {
  const prev = await getStoredToken();
  if (prev === token) return;
  await chrome.storage.local.set({ [TOKEN_KEY]: token });
  nutCache = { token: '', valid: null, user: '', error: '', networkError: false, checkedAt: 0 };
}

/** 已有坚果标签页时，直接读取它 localStorage 里的 token */
async function findNutTabToken() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: 'https://nut.xlbsoft.com/*' });
  } catch {
    return '';
  }
  for (const tab of tabs) {
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          try {
            return localStorage.getItem('token') || '';
          } catch {
            return '';
          }
        },
      });
      if (r?.result) return String(r.result);
    } catch {
      // 标签页可能在跳转
    }
  }
  return '';
}

function pickUserName(json) {
  const d = json?.data ?? json ?? {};
  const candidates = [
    d.name,
    d.nickname,
    d.nick_name,
    d.username,
    d.user_name,
    d.email,
    d.user?.name,
    d.user?.nickname,
    d.user?.username,
  ];
  return candidates.find((v) => typeof v === 'string' && v.trim()) || '';
}

async function validateNutToken(token, force = false) {
  const now = Date.now();
  if (
    !force &&
    nutCache.token === token &&
    nutCache.valid !== null &&
    now - nutCache.checkedAt < NUT_VALIDATE_TTL
  ) {
    return nutCache;
  }
  let result = { token, valid: false, user: '', error: '', networkError: false, checkedAt: now };
  try {
    const res = await fetch(`${NUT_API_BASE}/quality-case/auth/myself`, {
      method: 'GET',
      headers: {
        Authorization: token,
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json',
      },
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) {
      result.error = `HTTP ${res.status}（授权已过期）`;
    } else if (!res.ok) {
      result.error = `HTTP ${res.status}`;
    } else {
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      if (!json) {
        result.error = '坚果接口返回非 JSON（可能被重定向到登录页）';
      } else if (json.code !== undefined && json.code !== 0) {
        result.error = json.msg || json.message || `code=${json.code}`;
      } else {
        result.valid = true;
        result.user = pickUserName(json);
      }
    }
  } catch (err) {
    result.error = `请求失败：${err?.message || err}`;
    result.networkError = true;
  }
  result.checkedAt = Date.now();
  nutCache = result;
  return result;
}

async function getNutStatus(force = false) {
  let token = await getStoredToken();
  // 插件刚安装 / 用户在别处重新登录时，尝试从已打开的坚果页兜底读取
  if (!token || force) {
    const fromTab = await findNutTabToken();
    if (fromTab) {
      await setStoredToken(fromTab);
      token = fromTab;
    }
  }
  if (!token) {
    return {
      state: 'missing',
      label: '未登录',
      detail: '点击「打开坚果并登录」，登录后会自动读取授权',
      checkedAt: Date.now(),
    };
  }
  const v = await validateNutToken(token, force);
  if (v.valid) {
    return {
      state: 'ok',
      label: '已授权',
      detail: v.user ? `账号：${v.user}` : `token 有效（${maskSecret(token)}）`,
      checkedAt: v.checkedAt,
    };
  }
  if (v.networkError) {
    return { state: 'error', label: '检测失败', detail: v.error, checkedAt: v.checkedAt };
  }
  return {
    state: 'expired',
    label: '授权已失效',
    detail: `${v.error || 'token 无效'}，请重新登录坚果`,
    checkedAt: v.checkedAt,
  };
}

/* ---------------- 测试环境登录态 ---------------- */

function pageLooksLikeLogin(info) {
  if (!info) return false;
  if (isLoginUrl(info.url)) return true;
  return LOGIN_TEXT_RE.test(String(info.text || '').slice(0, 3000));
}

async function getTestEnvStatus() {
  const settings = await getSettings();
  const testUrl = settings.testUrl;
  let parsed;
  try {
    parsed = new URL(testUrl);
  } catch {
    return { state: 'error', label: '地址无效', detail: '请在下方填写正确的测试环境地址', checkedAt: Date.now() };
  }

  // 1) 优先看已打开的测试环境标签页（渲染后的 URL + 正文，最接近真实登录态）
  try {
    const tabs = await chrome.tabs.query({ url: `${parsed.origin}/*` });
    for (const tab of tabs) {
      try {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({
            url: location.href,
            text: (document.body?.innerText || '').slice(0, 3000),
          }),
        });
        const info = r?.result;
        if (!info) continue;
        if (pageLooksLikeLogin(info)) {
          return {
            state: 'login',
            label: '未登录',
            detail: `当前停在登录页：${info.url}`,
            checkedAt: Date.now(),
          };
        }
        return { state: 'ok', label: '已登录', detail: info.url, checkedAt: Date.now() };
      } catch {
        // 标签页可能在跳转中，尝试下一个
      }
    }
  } catch {
    // 没有 tabs 权限时会抛错，忽略走 fetch 兜底
  }

  // 2) 没有已打开标签页：带上 Cookie 发请求，看是否被重定向到登录页
  try {
    const res = await fetch(testUrl, {
      credentials: 'include',
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const finalUrl = res.url || testUrl;
    let text = '';
    try {
      text = (await res.text()).slice(0, 6000);
    } catch {
      // ignore
    }
    if (isLoginUrl(finalUrl) || LOGIN_TEXT_RE.test(text)) {
      return {
        state: 'login',
        label: '未登录',
        detail: `被重定向到登录页：${finalUrl}`,
        checkedAt: Date.now(),
      };
    }
    return {
      state: 'ok',
      label: '已登录',
      detail: `当前停留在：${finalUrl}（打开测试环境标签页后可实时判断）`,
      checkedAt: Date.now(),
    };
  } catch (err) {
    return {
      state: 'error',
      label: '无法访问',
      detail: `请求失败：${err?.message || err}`,
      checkedAt: Date.now(),
    };
  }
}

/* ---------------- 坚果用例导入 ---------------- */

async function importNut(link) {
  let token = await getStoredToken();
  if (!token) {
    token = await findNutTabToken();
    if (token) await setStoredToken(token);
  }
  if (!token) throw new Error('尚未登录坚果平台，请先点击「打开坚果并登录」');

  const parsed = parseNutLink(link);
  const res = await fetch(`${NUT_API_BASE}/quality-case/node/select/child/all`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Authorization: token,
    },
    credentials: 'include',
    body: JSON.stringify({ id: String(parsed.id) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 || res.status === 403) {
    nutCache = {
      token,
      valid: false,
      user: '',
      error: `HTTP ${res.status}（授权已过期）`,
      networkError: false,
      checkedAt: Date.now(),
    };
    throw new Error('坚果授权已失效，请重新登录坚果平台');
  }
  if (!res.ok) throw new Error(`坚果接口返回 HTTP ${res.status}`);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('坚果接口返回异常（非 JSON）');
  }
  if (json?.code !== 0) {
    throw new Error(json?.msg || json?.message || `坚果接口返回错误 code=${json?.code}`);
  }

  const settings = await getSettings();
  const converted = convertNutTree(json.data, { baseUrl: settings.testUrl, repoId: parsed.id });
  const record = {
    repoId: parsed.id,
    link: parsed.url,
    baseUrl: settings.testUrl,
    importedAt: Date.now(),
    total: converted.total,
    skipped: converted.skipped,
    cases: converted.cases,
  };
  await chrome.storage.local.set({ [CASES_KEY]: record });
  return {
    ok: true,
    repoId: parsed.id,
    link: parsed.url,
    total: converted.total,
    skipped: converted.skipped,
    count: converted.cases.length,
    preview: converted.cases.slice(0, 30).map((c) => ({
      caseId: c.caseId,
      name: c.name,
      steps: c.nl ? c.nl.split('\n').length : 0,
    })),
  };
}

async function getImportedSummary() {
  const { [CASES_KEY]: record } = await chrome.storage.local.get(CASES_KEY);
  if (!record) return null;
  return {
    repoId: record.repoId,
    link: record.link,
    importedAt: record.importedAt,
    total: record.total,
    skipped: record.skipped,
    count: (record.cases || []).length,
    preview: (record.cases || []).slice(0, 30).map((c) => ({
      caseId: c.caseId,
      name: c.name,
      steps: c.nl ? c.nl.split('\n').length : 0,
    })),
  };
}

/* ---------------- 消息分发 ---------------- */

async function handleMessage(msg) {
  switch (msg?.type) {
    case 'NUT_TOKEN':
      await setStoredToken(String(msg.token || ''));
      return { ok: true };
    case 'GET_STATUS': {
      const force = Boolean(msg.force);
      const settings = await getSettings();
      const [nut, testEnv] = await Promise.all([getNutStatus(force), getTestEnvStatus()]);
      return {
        settings: publicSettings(settings),
        nut,
        testEnv,
        cases: await getImportedSummary(),
      };
    }
    case 'SAVE_SETTINGS': {
      const next = await saveSettings(msg.patch || {});
      return { ok: true, settings: publicSettings(next) };
    }
    case 'OPEN_NUT': {
      const settings = await getSettings();
      await chrome.tabs.create({ url: settings.nutRepoUrl || NUT_DEFAULT_LINK, active: true });
      return { ok: true };
    }
    case 'OPEN_TEST_ENV': {
      const settings = await getSettings();
      await chrome.tabs.create({ url: settings.testUrl, active: true });
      return { ok: true };
    }
    case 'IMPORT_NUT':
      return importNut(msg.link);
    default:
      throw new Error(`未知消息类型：${msg?.type}`);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handleMessage(msg)
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ error: String(err?.message || err) }));
  return true;
});
