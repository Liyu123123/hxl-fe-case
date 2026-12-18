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
  normalizeRunnerUrl,
  runnerCandidates,
  normalizeRunnerHealth,
  describeRunnerCapabilities,
  toPlaywrightStorageState,
  rootDomainOf,
  rankTestEnvTabs,
} from './lib.js';

const SETTINGS_KEY = 'atp.settings';
const TOKEN_KEY = 'atp.nutToken';
const CASES_KEY = 'atp.nutCases';
const LAST_RUN_KEY = 'atp.lastRun';
const NUT_VALIDATE_TTL = 10_000;
const RUNNER_OK_TTL = 5_000;
const RUNNER_OFFLINE_TTL = 1_500;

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
    else if (key === 'runnerUrl') {
      if (val) next.runnerUrl = normalizeRunnerUrl(val);
    } else if (val) next[key] = val;
  }
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  runnerCache = { url: '', base: '', ok: null, detail: '', health: null, capabilities: '', checkedAt: 0 };
  return next;
}

function publicSettings(s) {
  return {
    apiBase: s.apiBase,
    model: s.model,
    testUrl: s.testUrl,
    nutRepoUrl: s.nutRepoUrl,
    runnerUrl: s.runnerUrl,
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

/**
 * 读取测试环境的所有已打开标签页（渲染后的 URL + 正文，最接近真实登录态）。
 * 用 URL.origin 过滤而不是 tabs.query 的 match pattern，避免带端口的地址匹配不到。
 */
async function scanTestEnvTabs(origin) {
  const results = [];
  try {
    const all = await chrome.tabs.query({});
    for (const tab of all) {
      const rawUrl = tab.url || tab.pendingUrl || '';
      let tabOrigin = '';
      try {
        tabOrigin = new URL(rawUrl).origin;
      } catch {
        continue;
      }
      if (tabOrigin !== origin) continue;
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
        results.push({
          tabId: tab.id,
          windowId: tab.windowId,
          active: Boolean(tab.active),
          lastAccessed: Number(tab.lastAccessed) || 0,
          url: info.url,
          isLogin: pageLooksLikeLogin(info),
        });
      } catch {
        // 标签页可能在跳转 / 被冻结，忽略
      }
    }
  } catch {
    // 没有 tabs / scripting 权限时返回空，走 fetch 兜底
  }
  return results;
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

  // 1) 优先看已打开的测试环境标签页；多个标签页时以当前激活的为准
  const tabs = rankTestEnvTabs(await scanTestEnvTabs(parsed.origin));
  if (tabs.length) {
    const primary = tabs[0];
    if (primary.isLogin) {
      return {
        state: 'login',
        label: '未登录',
        detail: `当前停在登录页：${primary.url}`,
        checkedAt: Date.now(),
      };
    }
    return { state: 'ok', label: '已登录', detail: primary.url, checkedAt: Date.now() };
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

/* ---------------- 本地执行器（执行用例 + 报告） ---------------- */

let runnerCache = { url: '', base: '', ok: null, detail: '', health: null, capabilities: '', checkedAt: 0 };

function runnerView(c) {
  return {
    state: c.ok ? 'ok' : 'offline',
    label: c.ok ? '已连接' : '未连接',
    detail: c.detail,
    url: c.url,
    base: c.base || c.url,
    health: c.health || null,
    capabilities: c.capabilities || '',
    checkedAt: c.checkedAt,
  };
}

async function probeRunner(base) {
  const res = await fetch(`${base}/api/health`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const health = await res.json();
  if (!health?.ok) throw new Error('健康检查返回异常');
  return health;
}

async function getRunnerStatus(runnerUrl, force = false) {
  const now = Date.now();
  if (!force && runnerCache.url === runnerUrl && runnerCache.ok !== null) {
    const ttl = runnerCache.ok ? RUNNER_OK_TTL : RUNNER_OFFLINE_TTL;
    if (now - runnerCache.checkedAt < ttl) return runnerView(runnerCache);
  }
  let lastError = null;
  for (const base of runnerCandidates(runnerUrl)) {
    try {
      const raw = await probeRunner(base);
      const health = normalizeRunnerHealth(raw);
      runnerCache = {
        url: runnerUrl,
        base,
        ok: true,
        detail: `本地执行器运行中（Node ${health.node || '?'} · 浏览器${
          health.browserInstalled ? '已就绪' : '未安装'
        }）`,
        health,
        capabilities: describeRunnerCapabilities(health),
        checkedAt: Date.now(),
      };
      return runnerView(runnerCache);
    } catch (err) {
      lastError = err;
    }
  }
  const first = runnerCandidates(runnerUrl)[0] || runnerUrl;
  runnerCache = {
    url: runnerUrl,
    base: first,
    ok: false,
    detail: `未连接本地执行器（${runnerUrl}）：${lastError?.message || lastError}。请在项目目录运行 npm start（保持终端开启），启动后会自动连接`,
    health: null,
    capabilities: '',
    checkedAt: Date.now(),
  };
  return runnerView(runnerCache);
}

async function fetchRunnerJson(base, path, options = {}) {
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      cache: 'no-store',
      ...options,
      signal: AbortSignal.timeout(options.timeoutMs || 15_000),
    });
  } catch (err) {
    const netErr = new Error(err?.message || String(err));
    netErr.network = true;
    throw netErr;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    let detail = data?.error || '';
    if (Array.isArray(data?.errors) && data.errors.length) {
      const extra = data.errors.join('；');
      detail = detail ? `${detail}：${extra}` : extra;
    }
    const err = new Error(detail || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function runnerFetchJson(runnerUrl, path, options = {}) {
  const candidates = [];
  if (runnerCache.url === runnerUrl && runnerCache.base) candidates.push(runnerCache.base);
  for (const c of runnerCandidates(runnerUrl)) {
    if (!candidates.includes(c)) candidates.push(c);
  }
  let lastError = null;
  for (const base of candidates) {
    try {
      const result = await fetchRunnerJson(base, path, options);
      if (runnerCache.url !== runnerUrl || runnerCache.base !== base) {
        runnerCache = { ...runnerCache, url: runnerUrl, base, ok: true, checkedAt: Date.now() };
      }
      return result;
    } catch (err) {
      if (err.status) throw err; // 服务端可达并返回了业务错误，不需要换地址重试
      lastError = err;
    }
  }
  throw new Error(`无法连接本地执行器（${runnerUrl}）：${lastError?.message || lastError}`);
}

async function getLastRun() {
  const { [LAST_RUN_KEY]: last } = await chrome.storage.local.get(LAST_RUN_KEY);
  return last && typeof last === 'object' ? last : null;
}

/** 采集测试环境当前浏览器里的 Cookie + 打开的标签页 localStorage，整理成 Playwright storageState */
async function collectStorageState(baseUrl) {
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    return { storageState: null, note: '用例 baseUrl 无效，未读取登录态' };
  }
  const cookieMap = new Map();
  const addCookies = async (filter) => {
    try {
      const list = await chrome.cookies.getAll(filter);
      for (const c of list || []) {
        cookieMap.set(`${c.name}|${c.domain}|${c.path}`, c);
      }
    } catch {
      // 权限不足或浏览器拒绝时忽略，其余来源仍可用
    }
  };
  await addCookies({ url: `${u.origin}/` });
  const root = rootDomainOf(u.hostname);
  if (root && root.includes('.')) await addCookies({ domain: root });

  const origins = [];
  try {
    const tabs = await chrome.tabs.query({ url: `${u.origin}/*` });
    for (const tab of tabs) {
      try {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const items = [];
            try {
              for (let i = 0; i < localStorage.length; i += 1) {
                const k = localStorage.key(i);
                items.push([k, localStorage.getItem(k) ?? '']);
              }
            } catch {
              // ignore
            }
            return { origin: location.origin, items };
          },
        });
        const info = r?.result;
        if (info && info.origin === u.origin && Array.isArray(info.items) && info.items.length) {
          origins.push({
            origin: info.origin,
            localStorage: info.items.map(([name, value]) => ({ name, value })),
          });
          break;
        }
      } catch {
        // 标签页可能在跳转
      }
    }
  } catch {
    // 没有 tabs / scripting 权限时忽略
  }

  const storageState = toPlaywrightStorageState([...cookieMap.values()], origins);
  const cookieCount = storageState?.cookies?.length || 0;
  const lsCount = origins.reduce((n, o) => n + o.localStorage.length, 0);
  let note = '浏览器里没读到测试环境登录态，将尝试使用本地已保存的登录态';
  if (storageState && !lsCount) {
    note = `已带入登录态：Cookie ${cookieCount} 个（未读到 localStorage，建议保持测试环境标签页打开）`;
  } else if (storageState) {
    note = `已带入登录态：Cookie ${cookieCount} 个，localStorage ${lsCount} 项`;
  }
  return { storageState, note };
}

async function compileNutCase(c, settings) {
  const payload = {
    text: c.nl,
    baseUrl: c.baseUrl || settings.testUrl,
  };
  if (settings.apiKey) {
    payload.llm = {
      baseUrl: settings.apiBase,
      apiKey: settings.apiKey,
      model: settings.model,
    };
  }
  return runnerFetchJson(settings.runnerUrl, '/api/compile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 90_000,
  });
}

async function runNutCase(caseId) {
  const settings = await getSettings();
  const runner = await getRunnerStatus(settings.runnerUrl, true);
  if (runner.state !== 'ok') throw new Error(runner.detail);

  // 同一时间只跑一条：确认上一条不是还在执行
  const prev = await getLastRun();
  if (prev && !prev.finishedAt && prev.runnerUrl === settings.runnerUrl) {
    try {
      const r = await runnerFetchJson(settings.runnerUrl, `/api/runs/${encodeURIComponent(prev.runId)}`, {
        timeoutMs: 6000,
      });
      if (r?.status === 'running') throw new Error('上一条用例正在执行中，请等待完成后再运行');
    } catch (err) {
      if (/正在执行中/.test(err.message)) throw err;
      // 旧记录已结束或丢失，允许继续
    }
  }

  const { [CASES_KEY]: record } = await chrome.storage.local.get(CASES_KEY);
  if (!record || !Array.isArray(record.cases) || !record.cases.length) {
    throw new Error('尚未导入坚果用例，请先读取用例');
  }
  const idx = record.cases.findIndex((c) => c.caseId === caseId);
  if (idx < 0) throw new Error('找不到该用例，请重新读取坚果用例');
  const c = record.cases[idx];
  const baseUrl = c.baseUrl || settings.testUrl;

  // 1) 编译（已编译过且不是「规则兜底」时直接复用；插件或本地平台配了编译模型后会自动重编）
  let steps = Array.isArray(c.steps) ? c.steps : [];
  let compiled = null;
  const hasLlm = Boolean(settings.apiKey) || Boolean(runner.health?.llm);
  const needCompile = !steps.length || (c.compiledProvider === 'rules' && hasLlm);
  if (needCompile) {
    const result = await compileNutCase({ ...c, baseUrl }, settings);
    if (!Array.isArray(result?.steps) || !result.steps.length) {
      const reasons = [...(result?.warnings || []), ...(result?.unparsed || []).slice(0, 3)].filter(Boolean);
      throw new Error(`用例编译后没有可执行步骤${reasons.length ? `：${reasons.join('；')}` : ''}`);
    }
    steps = result.steps;
    compiled = { provider: result.provider, warnings: result.warnings || [] };
    record.cases[idx] = {
      ...c,
      baseUrl,
      steps,
      compiledProvider: result.provider,
      compiledAt: Date.now(),
    };
    await chrome.storage.local.set({ [CASES_KEY]: record });
  }

  // 2) 登录态：用浏览器里真实的 Cookie + localStorage
  let stateInfo = { storageState: null, note: '' };
  try {
    stateInfo = await collectStorageState(baseUrl);
  } catch (err) {
    stateInfo = { storageState: null, note: `读取登录态失败：${err?.message || err}` };
  }

  // 3) 提交给本地执行器
  const caseObj = { ...record.cases[idx], baseUrl, steps };
  const started = await runnerFetchJson(settings.runnerUrl, '/api/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      case: caseObj,
      ...(stateInfo.storageState ? { storageState: stateInfo.storageState } : {}),
    }),
    timeoutMs: 20_000,
  });
  if (!started?.runId) throw new Error('本地执行器没有返回 runId');

  const run = {
    runId: started.runId,
    caseId: c.caseId,
    caseName: c.name,
    runnerUrl: settings.runnerUrl,
    runnerBase: runner.base || settings.runnerUrl,
    provider: started.provider || null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  await chrome.storage.local.set({ [LAST_RUN_KEY]: run });
  return {
    ok: true,
    run,
    compiled,
    authNote: stateInfo.note,
  };
}

async function getRunReport(runId) {
  if (!runId) throw new Error('缺少 runId');
  const last = await getLastRun();
  const runnerUrl =
    (last && last.runId === runId && last.runnerUrl) || (await getSettings()).runnerUrl;
  let report;
  try {
    report = await runnerFetchJson(runnerUrl, `/api/runs/${encodeURIComponent(runId)}`, {
      timeoutMs: 10_000,
    });
  } catch (err) {
    if (err.status === 404) {
      if (last && last.runId === runId) {
        await chrome.storage.local.remove(LAST_RUN_KEY);
      }
      throw new Error('执行记录不存在（可能已被清空）');
    }
    throw err;
  }
  if (last && last.runId === runId && report?.status && report.status !== 'running' && !last.finishedAt) {
    await chrome.storage.local.set({
      [LAST_RUN_KEY]: { ...last, finishedAt: Date.now(), status: report.status },
    });
  }
  return report;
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
      const [nut, testEnv, runner] = await Promise.all([
        getNutStatus(force),
        getTestEnvStatus(),
        getRunnerStatus(settings.runnerUrl, force),
      ]);
      return {
        settings: publicSettings(settings),
        nut,
        testEnv,
        runner,
        cases: await getImportedSummary(),
        lastRun: await getLastRun(),
      };
    }
    case 'RUN_CASE':
      return runNutCase(String(msg.caseId || ''));
    case 'GET_RUN':
      return getRunReport(String(msg.runId || ''));
    case 'OPEN_REPORT': {
      const settings = await getSettings();
      const last = await getLastRun();
      const runnerUrl = (last && last.runnerUrl) || settings.runnerUrl;
      const runId = String(msg.runId || last?.runId || '');
      if (!runId) throw new Error('还没有可查看的执行记录');
      const base = String((last && last.runnerBase) || runnerUrl).replace(/\/+$/, '');
      const url = `${base}/?run=${encodeURIComponent(runId)}`;
      await chrome.tabs.create({ url, active: true });
      return { ok: true, url };
    }
    case 'OPEN_PLATFORM': {
      const settings = await getSettings();
      const runner = await getRunnerStatus(settings.runnerUrl);
      if (runner.state !== 'ok') throw new Error(runner.detail);
      const url = `${String(runner.base || settings.runnerUrl).replace(/\/+$/, '')}/`;
      await chrome.tabs.create({ url, active: true });
      return { ok: true, url };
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
      let origin = '';
      try {
        origin = new URL(settings.testUrl).origin;
      } catch {
        origin = '';
      }
      // 已有测试环境标签页时直接切过去（优先已登录的标签），不再重复开新标签
      if (origin) {
        const tabs = rankTestEnvTabs(await scanTestEnvTabs(origin));
        const target = tabs[0];
        if (target) {
          try {
            await chrome.tabs.update(target.tabId, { active: true });
            if (target.windowId !== undefined) {
              await chrome.windows.update(target.windowId, { focused: true });
            }
            return { ok: true, focused: true, url: target.url };
          } catch {
            // 标签页刚好被关闭，落到新建
          }
        }
      }
      await chrome.tabs.create({ url: settings.testUrl, active: true });
      return { ok: true, focused: false };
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
