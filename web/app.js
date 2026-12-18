const $ = (sel) => document.querySelector(sel);
const LS_CASES = 'atp.cases.v2';
const LS_RUNS = 'atp.runs.v2';
// 旧版历史数据键（2026-12-18 清理历史，加载时一次性移除）
const LEGACY_LS_KEYS = ['atp.cases.v1', 'atp.runs.v1'];

const state = {
  cases: [],
  currentId: null,
  run: null,
  timer: null,
  runsIndex: [],
  step: 1,
  providers: [],
  selectedProvider: '',
  settings: null,
  health: null,
  authStatus: null,
  nutStatus: null,
  authTimer: null,
  nutTimer: null,
  serverStale: false,
  aiFormFilled: false,
};

/* ---------------- 基础工具 ---------------- */

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.errors ? `：${data.errors.join('；')}` : '';
    throw new Error((data.error || `HTTP ${res.status}`) + detail);
  }
  return data;
}

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const shotUrl = (p) => (!p ? '' : p.startsWith('/') ? p : '/' + p);

const fmtMs = (ms) => (ms == null ? '-' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

const fmtTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
};

function loadCases() {
  try {
    state.cases = JSON.parse(localStorage.getItem(LS_CASES) || '[]');
  } catch {
    state.cases = [];
  }
}

function saveCases() {
  localStorage.setItem(LS_CASES, JSON.stringify(state.cases));
}

function loadRunsIndex() {
  try {
    state.runsIndex = JSON.parse(localStorage.getItem(LS_RUNS) || '[]');
  } catch {
    state.runsIndex = [];
  }
}

function saveRunsIndex() {
  localStorage.setItem(LS_RUNS, JSON.stringify(state.runsIndex.slice(0, 50)));
}

function addRunToIndex(record) {
  const item = {
    runId: record.runId,
    caseName: record.caseName,
    status: record.status,
    startedAt: record.startedAt,
  };
  state.runsIndex = [item, ...state.runsIndex.filter((r) => r.runId !== item.runId)];
  saveRunsIndex();
  renderRunList();
  renderStepper();
}

/* ---------------- 步骤条 ---------------- */

function stepDoneMap() {
  const s = state.settings || {};
  const v = s.values || {};
  const secret = s.secretSet || {};
  return {
    1: Boolean(
      secret.MIDSCENE_MODEL_API_KEY &&
        v.MIDSCENE_MODEL_NAME &&
        v.MIDSCENE_MODEL_FAMILY &&
        v.MIDSCENE_MODEL_BASE_URL,
    ),
    2: Boolean(state.health?.auth?.exists),
    3: Boolean(state.health?.nut?.exists),
    4: state.cases.length > 0,
    5: state.runsIndex.length > 0,
  };
}

function firstIncompleteStep() {
  const done = stepDoneMap();
  for (const n of [1, 2, 3, 4]) {
    if (!done[n]) return n;
  }
  return 5;
}

function renderStepper() {
  const done = stepDoneMap();
  document.querySelectorAll('#stepper li').forEach((li) => {
    const n = Number(li.dataset.step);
    li.classList.toggle('active', n === state.step);
    li.classList.toggle('done', Boolean(done[n]));
    const num = li.querySelector('.step-num');
    if (num) num.textContent = done[n] ? '✓' : String(n);
    const btn = li.querySelector('button');
    if (btn) btn.setAttribute('aria-current', n === state.step ? 'step' : 'false');
  });
  const badge = (sel, n) => {
    const el = $(sel);
    if (!el) return;
    el.className = 'chip ' + (done[n] ? 'ok' : 'warn');
    el.textContent = done[n] ? '已完成' : '未完成';
  };
  badge('#step1-badge', 1);
  badge('#step2-badge', 2);
  badge('#step3-badge', 3);
  badge('#step4-badge', 4);
  renderNutImportAuthBox();
}

async function switchStep(n) {
  const next = Math.min(5, Math.max(1, Number(n) || 1));
  state.step = next;
  for (let i = 1; i <= 5; i++) {
    const el = $('#step-' + i);
    if (el) el.hidden = i !== next;
  }
  renderStepper();

  if (next === 1) {
    fillAiForm(false);
    renderProviders();
    renderAiCurrent();
  } else if (next === 2) {
    await loadAuthStatus();
  } else if (next === 3) {
    await loadNutStatus();
  } else if (next === 4) {
    prefillNutImportForm();
  } else if (next === 5) {
    renderCaseList();
    renderRunList();
  }

  try {
    const hash = next === 1 ? '' : `#step-${next}`;
    history.replaceState(null, '', location.pathname + location.search + hash);
  } catch {
    // 忽略 history 不可用
  }
}

async function refreshStatus() {
  try {
    const [health, settings] = await Promise.all([api('/api/health'), api('/api/settings')]);
    state.health = health;
    state.settings = settings;
  } catch {
    // 后端可能没起，保留旧状态
  }
  renderHealth();
  renderStepper();
  renderAiCurrent();
  renderNutImportAuthBox();
}

/* ---------------- 侧边栏 ---------------- */

function renderHealth() {
  const el = $('#health');
  const h = state.health;
  if (!h) {
    el.innerHTML = '<div><span class="dot bad"></span>后端未连接</div>';
    return;
  }
  const p = h.providers || {};
  // 三种状态要分开说：没装 / 装了但没启用 / 已启用
  const midsceneLabel = p.locateBroken
    ? '加载失败'
    : p.midsceneInstalled
      ? p.locate === 'midscene' ? '已启用' : '已安装（未启用）'
      : '未安装';
  const midsceneDot = p.locateBroken ? 'bad' : p.midsceneInstalled ? (p.locate === 'midscene' ? 'ok' : 'warn') : 'bad';
  const hint = p.midsceneInstalled && p.locate !== 'midscene'
    ? '<div class="tip">在第 1 步保存 AI 配置后启用</div>'
    : p.locateBroken
      ? `<div class="tip">${esc(p.midsceneError || '')}</div>`
      : '';
  const a = h.auth || {};
  const authLabel = a.exists ? `已保存（${a.cookies} 个 Cookie）` : '未保存';
  const authTip = a.exists ? '' : '<div class="tip">在第 2 步完成测试环境登录授权</div>';
  const n = h.nut || {};
  const nutLabel = n.exists ? '已登录' : '未登录';
  const nutTip = n.exists ? '' : '<div class="tip">在第 3 步完成坚果平台授权</div>';
  el.innerHTML = `
    <div><span class="dot ${h.browser.installed ? 'ok' : 'bad'}"></span>Playwright ${esc(h.playwrightVersion)}</div>
    <div><span class="dot ${h.browser.installed ? 'ok' : 'bad'}"></span>Chromium ${h.browser.installed ? '已就绪' : '未安装'}</div>
    <div><span class="dot ${p.locate === 'midscene' ? 'ok' : 'warn'}"></span>定位层：${esc(p.locate || 'mock')}</div>
    <div><span class="dot ${midsceneDot}"></span>Midscene ${midsceneLabel}</div>
    <div class="muted">模型：${esc(p.model || '—')}${p.modelHost ? ` @ ${esc(p.modelHost)}` : ''}</div>
    <div><span class="dot ${p.llm ? 'ok' : 'warn'}"></span>LLM 编译：${esc(p.llm || '规则模式')}</div>
    <div><span class="dot ${a.exists ? 'ok' : 'warn'}"></span>登录态：${esc(authLabel)}</div>
    <div><span class="dot ${n.exists ? 'ok' : 'warn'}"></span>坚果登录态：${esc(nutLabel)}</div>
    ${hint}${authTip}${nutTip}`;
}

function renderCaseList() {
  const ul = $('#case-list');
  if (!state.cases.length) {
    ul.innerHTML = '<li class="empty">还没有用例，点「新建」</li>';
    return;
  }
  ul.innerHTML = state.cases
    .map(
      (c) => `<li data-id="${esc(c.caseId)}" class="${c.caseId === state.currentId ? 'active' : ''}">
        <span class="name">${esc(c.name)}</span>
        <span class="state">${c.steps?.length || 0} 步</span>
      </li>`,
    )
    .join('');

  ul.querySelectorAll('li[data-id]').forEach((li) => {
    li.onclick = () => {
      selectCase(li.dataset.id);
      switchStep(5);
    };
  });
}

function renderRunList() {
  const ul = $('#run-list');
  if (!state.runsIndex.length) {
    ul.innerHTML = '<li class="empty">暂无记录</li>';
    return;
  }
  const icon = { passed: '✓', failed: '✕', error: '!', running: '…' };
  ul.innerHTML = state.runsIndex
    .map(
      (r) => `<li data-run="${esc(r.runId)}">
        <span class="name">${esc(r.caseName || r.runId)}</span>
        <span class="state">${icon[r.status] || ''} ${
          r.startedAt ? new Date(r.startedAt).toLocaleTimeString('zh-CN', { hour12: false }) : ''
        }</span>
      </li>`,
    )
    .join('');

  ul.querySelectorAll('li[data-run]').forEach((li) => {
    li.onclick = () => {
      switchStep(5);
      openRun(li.dataset.run);
    };
  });
}

/* ---------------- 第一步：配置 AI Key ---------------- */

function matchProviderId(v) {
  if (!v) return '';
  return (
    state.providers.find(
      (p) => p.model === v.MIDSCENE_MODEL_NAME && p.family === v.MIDSCENE_MODEL_FAMILY,
    )?.id || ''
  );
}

function renderProviders() {
  const grid = $('#provider-grid');
  if (!grid) return;
  if (!state.providers.length) {
    grid.innerHTML =
      '<div class="hint">无法读取模型列表，请确认本地服务已重启（<code>npm start</code>）后刷新页面。</div>';
    return;
  }
  const cards = state.providers
    .map(
      (p) => `<button type="button" class="provider-card ${state.selectedProvider === p.id ? 'selected' : ''}" data-provider="${esc(p.id)}">
        <span class="p-name">${esc(p.name)}</span>
        <span class="p-model">${esc(p.label || p.model)}</span>
        ${p.experimental ? '<span class="p-tag">实验性</span>' : ''}
      </button>`,
    )
    .join('');
  const custom = `<button type="button" class="provider-card ${state.selectedProvider === 'custom' ? 'selected' : ''}" data-provider="custom">
      <span class="p-name">自定义（OpenAI 兼容）</span>
      <span class="p-model">手动填写 Base URL / 模型 / family</span>
    </button>`;
  grid.innerHTML = cards + custom;
  grid.querySelectorAll('.provider-card').forEach((card) => {
    card.onclick = () => selectProvider(card.dataset.provider);
  });
}

function selectProvider(id) {
  state.selectedProvider = id;
  if (id !== 'custom') {
    const p = state.providers.find((x) => x.id === id);
    if (p) {
      $('#ai-model-name').value = p.model || '';
      $('#ai-model-family').value = p.family || '';
      $('#ai-base-url').value = p.baseUrl || '';
    }
  }
  renderProviders();
  updateProviderHint();
  $('#ai-key').focus();
}

function updateProviderHint() {
  const hint = $('#ai-provider-hint');
  if (!hint) return;
  const p = state.providers.find((x) => x.id === state.selectedProvider);
  if (!p) {
    hint.textContent = '请选择一个模型供应商；也可以点「自定义」手动填写任意 OpenAI 兼容配置。';
    return;
  }
  hint.innerHTML =
    `API Key 获取：${esc(p.keyHint || '对应平台控制台')}` +
    (p.note ? `<br/><strong>注意：</strong>${esc(p.note)}` : '');
}

function fillAiForm(force = false) {
  if (state.aiFormFilled && !force) return;
  const s = state.settings || {};
  const v = s.values || {};
  const secret = s.secretSet || {};
  $('#ai-model-name').value = v.MIDSCENE_MODEL_NAME || '';
  $('#ai-model-family').value = v.MIDSCENE_MODEL_FAMILY || '';
  $('#ai-base-url').value = v.MIDSCENE_MODEL_BASE_URL || '';
  const keyEl = $('#ai-key');
  keyEl.value = '';
  keyEl.placeholder = secret.MIDSCENE_MODEL_API_KEY
    ? `已配置（${v.MIDSCENE_MODEL_API_KEY || '****'}，留空不修改）`
    : '未配置，请填写 API Key';
  $('#ai-use-for-llm').checked = !s.llmEnabled || Boolean(secret.LLM_API_KEY);
  state.selectedProvider = matchProviderId(v);
  renderProviders();
  updateProviderHint();
  renderAiCurrent();
  state.aiFormFilled = true;
}

function renderAiCurrent() {
  const el = $('#ai-current');
  if (!el) return;
  const s = state.settings;
  if (!s) {
    el.textContent = '';
    return;
  }
  const v = s.values || {};
  const secret = s.secretSet || {};
  const hasKey = Boolean(secret.MIDSCENE_MODEL_API_KEY);
  const lines = [];
  if (hasKey && v.MIDSCENE_MODEL_NAME) {
    lines.push(
      `当前视觉模型：<code>${esc(v.MIDSCENE_MODEL_NAME)}</code> · family <code>${esc(v.MIDSCENE_MODEL_FAMILY || '—')}</code> · Base URL <code>${esc(v.MIDSCENE_MODEL_BASE_URL || '—')}</code>`,
    );
  } else {
    lines.push('当前视觉模型：未配置（保存后生效）');
  }
  lines.push(`API Key：${hasKey ? `已配置（${esc(v.MIDSCENE_MODEL_API_KEY || '****')}）` : '未配置'}`);
  if (s.llmEnabled) {
    lines.push(
      `AI 编译模型：<code>${esc(v.LLM_MODEL || '—')}</code> · Base URL <code>${esc(v.LLM_BASE_URL || '—')}</code>`,
    );
  } else {
    lines.push('AI 编译模型：未配置（使用规则解析）');
  }
  lines.push('配置保存在本地 <code>.auth/settings.json</code>，不会进仓库');
  el.innerHTML = lines.join('<br/>');
}

async function saveAiSettings() {
  const hint = $('#ai-hint');
  hint.className = 'hint';
  const model = $('#ai-model-name').value.trim();
  const family = $('#ai-model-family').value.trim();
  const baseUrl = $('#ai-base-url').value.trim();
  const apiKey = $('#ai-key').value.trim();
  const useForLlm = $('#ai-use-for-llm').checked;

  if (!model || !family || !baseUrl) {
    hint.className = 'hint warn';
    hint.textContent = '请先选择模型供应商，或完整填写模型名称、family 与 Base URL';
    return;
  }
  if (!apiKey && !state.settings?.secretSet?.MIDSCENE_MODEL_API_KEY) {
    hint.className = 'hint warn';
    hint.textContent = '请填写 API Key';
    $('#ai-key').focus();
    return;
  }

  const patch = {
    AI_PROVIDER: 'midscene',
    MIDSCENE_MODEL_NAME: model,
    MIDSCENE_MODEL_FAMILY: family,
    MIDSCENE_MODEL_BASE_URL: baseUrl,
  };
  if (apiKey) patch.MIDSCENE_MODEL_API_KEY = apiKey;
  if (useForLlm) {
    patch.LLM_MODEL = model;
    patch.LLM_BASE_URL = baseUrl;
    if (apiKey) patch.LLM_API_KEY = apiKey;
    else if (state.settings?.secretSet?.MIDSCENE_MODEL_API_KEY) patch.reuseMidsceneKeyForLlm = true;
  }

  const btn = $('#btn-save-ai');
  btn.disabled = true;
  hint.textContent = '保存中…';
  try {
    const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify(patch) });
    state.settings = res;
    state.aiFormFilled = false;
    fillAiForm(true);
    await refreshStatus();
    hint.className = 'hint';
    hint.textContent = res.changed?.length ? `已保存 ${res.changed.length} 项配置` : '没有修改';
  } catch (err) {
    hint.className = 'hint warn';
    hint.textContent = '保存失败：' + err.message;
  } finally {
    btn.disabled = state.serverStale;
  }
}

/* ---------------- 第二步：测试环境授权 ---------------- */

async function loadAuthStatus() {
  const box = $('#auth-status');
  try {
    const s = await api('/api/auth/status');
    if (typeof s?.exists !== 'boolean') {
      throw new Error('本地服务版本过旧，请重启 npm start 后刷新页面');
    }
    state.authStatus = s;
    renderAuthStatus();
    if (s.job?.running) startAuthPolling();
  } catch (err) {
    box.className = 'status-box bad';
    box.textContent = '读取授权状态失败：' + err.message;
  }
}

function renderAuthStatus() {
  const s = state.authStatus;
  if (!s) return;
  const box = $('#auth-status');
  const btn = $('#btn-auth-login');
  const log = $('#auth-log');
  const hint = $('#auth-hint');
  const note = $('#auth-reauth-note');
  const urlInput = $('#auth-url');
  if (!urlInput.value) urlInput.value = s.defaultUrl || '';

  const job = s.job || {};
  if (job.running) {
    box.className = 'status-box warn';
    box.textContent = '授权窗口已打开，请在弹出的浏览器窗口中完成登录…（最多等待 5 分钟）';
    btn.disabled = true;
    btn.textContent = '授权中…';
  } else if (s.exists) {
    box.className = 'status-box ok';
    box.innerHTML = `已授权 · 保存时间 ${esc(fmtTime(s.savedAt))} · ${Number(s.cookies) || 0} 个 Cookie · ${Number(s.origins) || 0} 个站点`;
    btn.disabled = state.serverStale;
    btn.textContent = '重新授权';
  } else {
    box.className = 'status-box warn';
    box.textContent = '未授权：执行用例前需要先完成测试环境登录授权';
    btn.disabled = state.serverStale;
    btn.textContent = '开始授权';
  }
  note.hidden = !s.exists;

  if (job.log?.length) {
    log.hidden = false;
    log.textContent = job.log.join('\n');
    log.scrollTop = log.scrollHeight;
  } else {
    log.hidden = true;
  }
  if (!job.running && job.finishedAt) {
    if (job.ok) {
      hint.className = 'hint';
      hint.textContent = '最近一次授权成功';
    } else {
      hint.className = 'hint warn';
      hint.textContent = '最近一次授权未完成（窗口被关闭或超时）；之前的授权数据已清空，请重试';
    }
  }
}

async function startAuthLogin() {
  const hint = $('#auth-hint');
  const url = $('#auth-url').value.trim();
  const existing = Boolean(state.health?.auth?.exists || state.authStatus?.exists);
  if (existing && !window.confirm('重新授权会先清空当前的测试环境授权数据，确定继续？')) return;

  const btn = $('#btn-auth-login');
  btn.disabled = true;
  hint.className = 'hint';
  hint.textContent = '正在打开授权窗口…';
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    if (!res?.ok) throw new Error('本地服务版本过旧，请重启 npm start 后刷新页面');
    hint.textContent = res.cleared ? '已清空之前的授权数据，授权窗口已打开' : '授权窗口已打开';
    state.authStatus = {
      ...(state.authStatus || {}),
      exists: false,
      job: res.job,
      defaultUrl: res.url || (state.authStatus || {}).defaultUrl,
    };
    renderAuthStatus();
    hint.className = 'hint';
    hint.textContent = res.cleared ? '已清空之前的授权数据，授权窗口已打开' : '授权窗口已打开';
    startAuthPolling();
  } catch (err) {
    hint.className = 'hint warn';
    hint.textContent = err.message;
    btn.disabled = state.serverStale;
  }
}

function startAuthPolling() {
  clearInterval(state.authTimer);
  state.authTimer = setInterval(async () => {
    try {
      const s = await api('/api/auth/status');
      if (typeof s?.exists !== 'boolean') return;
      state.authStatus = s;
      renderAuthStatus();
      if (!s.job?.running && s.job?.finishedAt) {
        clearInterval(state.authTimer);
        state.authTimer = null;
        await refreshStatus();
        await loadAuthStatus();
      }
    } catch {
      // 轮询期间网络抖动，下一轮再试
    }
  }, 1000);
}

/* ---------------- 第三步：坚果平台授权 ---------------- */

async function loadNutStatus() {
  const box = $('#nut-auth-status');
  try {
    const s = await api('/api/nut/status');
    if (typeof s?.exists !== 'boolean') {
      throw new Error('本地服务版本过旧，请重启 npm start 后刷新页面');
    }
    state.nutStatus = s;
    renderNutStatus();
    if (s.job?.running) startNutPolling();
  } catch (err) {
    box.className = 'status-box bad';
    box.textContent = '读取坚果授权状态失败：' + err.message;
  }
}

function renderNutStatus() {
  const s = state.nutStatus;
  if (!s) return;
  const box = $('#nut-auth-status');
  const btn = $('#btn-nut-login');
  const log = $('#nut-auth-log');
  const hint = $('#nut-auth-hint');
  const note = $('#nut-reauth-note');
  const urlInput = $('#nut-url');
  if (!urlInput.value) urlInput.value = s.defaultUrl || '';

  const job = s.job || {};
  if (job.running) {
    box.className = 'status-box warn';
    box.textContent = '坚果授权窗口已打开，请在浏览器窗口中完成登录…（登录后会自动读取 token 并保存）';
    btn.disabled = true;
    btn.textContent = '授权中…';
  } else if (s.exists) {
    box.className = 'status-box ok';
    box.innerHTML = `已授权 · 保存时间 ${esc(fmtTime(s.savedAt))}`;
    btn.disabled = state.serverStale;
    btn.textContent = '重新授权';
  } else {
    box.className = 'status-box warn';
    box.textContent = '未授权：导入坚果平台用例前需要先完成坚果平台授权';
    btn.disabled = state.serverStale;
    btn.textContent = '开始授权';
  }
  note.hidden = !s.exists;

  if (job.log?.length) {
    log.hidden = false;
    log.textContent = job.log.join('\n');
    log.scrollTop = log.scrollHeight;
  } else {
    log.hidden = true;
  }
  if (!job.running && job.finishedAt) {
    if (job.ok) {
      hint.className = 'hint';
      hint.textContent = '最近一次坚果授权成功';
    } else {
      hint.className = 'hint warn';
      hint.textContent = '最近一次坚果授权未完成（窗口被关闭或超时）；之前的授权数据已清空，请重试';
    }
  }
}

async function startNutLogin() {
  const hint = $('#nut-auth-hint');
  const url = $('#nut-url').value.trim();
  const existing = Boolean(state.health?.nut?.exists || state.nutStatus?.exists);
  if (existing && !window.confirm('重新授权会先清空之前的坚果平台授权数据，确定继续？')) return;

  const btn = $('#btn-nut-login');
  btn.disabled = true;
  hint.className = 'hint';
  hint.textContent = '正在打开坚果授权窗口…';
  try {
    const res = await api('/api/nut/login', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    if (!res?.ok) throw new Error('本地服务版本过旧，请重启 npm start 后刷新页面');
    hint.textContent = res.cleared ? '已清空之前的坚果授权数据，授权窗口已打开' : '坚果授权窗口已打开';
    state.nutStatus = {
      ...(state.nutStatus || {}),
      exists: false,
      job: res.job,
      defaultUrl: res.url || (state.nutStatus || {}).defaultUrl,
    };
    renderNutStatus();
    hint.className = 'hint';
    hint.textContent = res.cleared ? '已清空之前的坚果授权数据，授权窗口已打开' : '坚果授权窗口已打开';
    startNutPolling();
  } catch (err) {
    hint.className = 'hint warn';
    hint.textContent = err.message;
    btn.disabled = state.serverStale;
  }
}

function startNutPolling() {
  clearInterval(state.nutTimer);
  state.nutTimer = setInterval(async () => {
    try {
      const s = await api('/api/nut/status');
      if (typeof s?.exists !== 'boolean') return;
      state.nutStatus = s;
      renderNutStatus();
      if (!s.job?.running && s.job?.finishedAt) {
        clearInterval(state.nutTimer);
        state.nutTimer = null;
        await refreshStatus();
        await loadNutStatus();
      }
    } catch {
      // 轮询期间网络抖动，下一轮再试
    }
  }, 1000);
}

/* ---------------- 第四步：坚果链接导入 ---------------- */

function prefillNutImportForm() {
  const linkEl = $('#nut-link');
  if (linkEl && !linkEl.value) linkEl.value = 'https://nut.xlbsoft.com/case/repo?id=1482118';
  const baseEl = $('#nut-baseurl');
  if (baseEl && !baseEl.value) {
    const fromCase = $('#case-url').value.trim();
    baseEl.value =
      localStorage.getItem('atp.nutBaseUrl') ||
      (fromCase && fromCase !== location.origin ? fromCase : 'https://gdp.ali-test.xlbsoft.com');
  }
  renderNutImportAuthBox();
}

function renderNutImportAuthBox() {
  const box = $('#nut-import-auth');
  if (!box) return;
  const authorized = Boolean(state.health?.nut?.exists);
  box.className = 'status-box ' + (authorized ? 'ok' : 'warn');
  box.textContent = authorized
    ? '坚果平台授权：已授权，可以导入用例'
    : '坚果平台授权：未授权或已过期，请先到第 3 步完成授权';
  const btn = $('#btn-goto-nut-auth');
  if (btn) btn.hidden = authorized;
  const importBtn = $('#btn-nut-import');
  if (importBtn) importBtn.disabled = state.serverStale;
}

async function importFromNut() {
  const link = $('#nut-link').value.trim();
  const baseUrl = $('#nut-baseurl').value.trim();
  const hint = $('#nut-hint');
  const result = $('#nut-import-result');
  const btn = $('#btn-nut-import');
  hint.className = 'hint';
  if (state.serverStale) {
    hint.className = 'hint warn';
    hint.textContent = '请先重启本地服务后刷新页面';
    return;
  }
  if (!link) {
    hint.className = 'hint warn';
    hint.textContent = '请粘贴坚果用例链接';
    return;
  }
  btn.disabled = true;
  result.hidden = true;
  try {
    hint.textContent = '正在读取坚果用例树…';
    const data = await api('/api/nut/import', {
      method: 'POST',
      body: JSON.stringify({ link, baseUrl }),
    });
    const cases = data.cases || [];
    if (!cases.length) {
      hint.textContent = `没有读取到可导入的用例（共 ${data.total || 0} 个节点）`;
      return;
    }
    hint.textContent = `读取到 ${cases.length} 条用例，开始编译…`;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      try {
        const r = await api('/api/compile', {
          method: 'POST',
          body: JSON.stringify({ text: c.nl, baseUrl }),
        });
        c.steps = r.steps || [];
        c.compile = { provider: r.provider, unparsed: r.unparsed || [], warnings: r.warnings || [] };
      } catch (err) {
        c.compile = { provider: 'none', unparsed: [], warnings: [err.message] };
      }
      hint.textContent = `读取到 ${cases.length} 条用例，编译中 ${i + 1}/${cases.length}…`;
    }

    let added = 0;
    for (const c of cases) {
      const idx = state.cases.findIndex((x) => x.caseId === c.caseId);
      if (idx >= 0) state.cases[idx] = { ...state.cases[idx], ...c };
      else {
        state.cases.push(c);
        added += 1;
      }
    }
    saveCases();
    renderCaseList();
    renderStepper();
    localStorage.setItem('atp.nutBaseUrl', baseUrl);
    selectCase(cases[0].caseId);
    const failed = cases.filter((c) => !c.steps?.length).length;
    const msg =
      `已从坚果导入 ${cases.length} 条用例（新增 ${added} 条）` +
      (failed
        ? `，其中 ${failed} 条规则编译后没有步骤，可在第 5 步点「AI 编译成步骤」或在第 1 步配置 AI 编译 Key`
        : '');
    hint.textContent = msg;
    result.hidden = false;
    result.className = 'status-box ' + (failed ? 'warn' : 'ok');
    result.textContent = msg;
  } catch (err) {
    hint.className = 'hint warn';
    hint.textContent = /登录态|授权|401/.test(err.message)
      ? `${err.message}；请先到第 3 步重新授权坚果平台`
      : err.message;
  } finally {
    btn.disabled = state.serverStale;
  }
}

/* ---------------- 用例编辑 ---------------- */

function selectCase(id) {
  const c = state.cases.find((x) => x.caseId === id);
  if (!c) return;
  state.currentId = id;
  $('#case-name').value = c.name || '';
  $('#case-url').value = c.baseUrl || '';
  $('#nl').value = c.nl || '';
  $('#steps').value = JSON.stringify(c.steps || [], null, 2);
  $('#compile-hint').textContent = '';
  $('#run-hint').textContent = '';
  renderCaseList();
  switchTab('design');
}

function newCase() {
  state.currentId = null;
  $('#case-name').value = '';
  $('#case-url').value = location.origin;
  $('#nl').value = '';
  $('#steps').value = '';
  $('#compile-hint').textContent = '';
  renderCaseList();
  switchTab('design');
  $('#case-name').focus();
}

async function compile() {
  const btn = $('#btn-compile');
  const hint = $('#compile-hint');
  btn.disabled = true;
  hint.className = 'hint';
  hint.textContent = '编译中…';
  try {
    const result = await api('/api/compile', {
      method: 'POST',
      body: JSON.stringify({ text: $('#nl').value, baseUrl: $('#case-url').value.trim() }),
    });
    $('#steps').value = JSON.stringify(result.steps, null, 2);
    const isRules = !String(result.provider || '').startsWith('llm');
    const parts = [`编译器：${result.provider}`, `生成 ${result.steps.length} 步`];
    if (result.unparsed?.length) parts.push(`未解析 ${result.unparsed.length} 行`);
    hint.textContent = parts.join(' · ');

    const lines = [...(result.warnings || [])];
    if (isRules && !state.settings?.llmEnabled) {
      lines.push(
        '当前未配置 AI 编译模型，走的是规则解析（只适合简单固定句式）；请到第 1 步勾选「同时用于用例编译」并保存 API Key 后再编译',
      );
    }
    if (result.unparsed?.length) lines.push('未解析：' + result.unparsed.join(' | '));
    if (lines.length) {
      hint.className = 'hint warn';
      hint.textContent += ' — ' + lines.join('；');
    }
  } catch (err) {
    hint.className = 'hint warn';
    hint.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function collectCase() {
  const name = $('#case-name').value.trim();
  if (!name) throw new Error('请填写用例名称');

  let parsed;
  try {
    parsed = JSON.parse($('#steps').value || '[]');
  } catch (err) {
    throw new Error('步骤不是合法 JSON：' + err.message);
  }
  const steps = Array.isArray(parsed) ? parsed : parsed.steps;
  if (!Array.isArray(steps) || !steps.length) throw new Error('步骤不能为空');

  return {
    caseId: state.currentId || `case_${Date.now()}`,
    name,
    baseUrl: $('#case-url').value.trim(),
    nl: $('#nl').value,
    steps,
  };
}

function saveCase() {
  try {
    const c = collectCase();
    state.currentId = c.caseId;
    const idx = state.cases.findIndex((x) => x.caseId === c.caseId);
    if (idx >= 0) state.cases[idx] = c;
    else state.cases.unshift(c);
    saveCases();
    renderCaseList();
    renderStepper();
    $('#run-hint').textContent = '已保存到 localStorage';
  } catch (err) {
    $('#run-hint').textContent = err.message;
  }
}

function clearCases() {
  if (!state.cases.length) {
    $('#compile-hint').textContent = '当前没有用例';
    return;
  }
  if (!window.confirm(`确定清空全部 ${state.cases.length} 条用例？`)) return;
  state.cases = [];
  state.currentId = null;
  localStorage.removeItem(LS_CASES);
  newCase();
  renderCaseList();
  renderStepper();
  $('#compile-hint').textContent = '已清空全部用例';
}

async function validateSteps() {
  try {
    const c = collectCase();
    const r = await api('/api/validate', { method: 'POST', body: JSON.stringify({ case: c }) });
    $('#run-hint').textContent = r.warnings?.length
      ? `校验通过（${r.steps} 步），提醒：${r.warnings.join('；')}`
      : `校验通过，共 ${r.steps} 步`;
  } catch (err) {
    $('#run-hint').textContent = err.message;
  }
}

/* ---------------- 执行 ---------------- */

async function execute() {
  const btn = $('#btn-run');
  let caseObj;
  try {
    caseObj = collectCase();
  } catch (err) {
    $('#run-hint').textContent = err.message;
    return;
  }

  btn.disabled = true;
  $('#run-hint').textContent = '已提交…';
  switchTab('run');
  $('#run-steps').innerHTML = '<div class="empty-state">正在启动浏览器…</div>';

  try {
    const { runId } = await api('/api/run', {
      method: 'POST',
      body: JSON.stringify({ case: caseObj }),
    });
    $('#run-hint').textContent = `runId: ${runId}`;
    pollRun(runId);
  } catch (err) {
    $('#run-steps').innerHTML = `<div class="empty-state">提交失败：${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

async function pollRun(runId) {
  clearInterval(state.timer);
  const tick = async () => {
    try {
      const record = await api(`/api/runs/${runId}`);
      state.run = record;
      renderRun(record);
      if (record.status !== 'running') {
        clearInterval(state.timer);
        state.timer = null;
        addRunToIndex(record);
        renderReport(record);
        switchTab('report');
      }
    } catch (err) {
      clearInterval(state.timer);
      state.timer = null;
      $('#run-steps').innerHTML = `<div class="empty-state">读取执行结果失败：${esc(err.message)}</div>`;
    }
  };
  await tick();
  if (state.run?.status === 'running') state.timer = setInterval(tick, 700);
}

async function openRun(runId) {
  clearInterval(state.timer);
  try {
    const record = await api(`/api/runs/${runId}`);
    state.run = record;
    renderRun(record);
    renderReport(record);
    switchTab('report');
  } catch (err) {
    alert('读取失败：' + err.message);
  }
}

function renderRun(record) {
  const s = record.summary || { total: 0, passed: 0, failed: 0 };
  $('#run-summary').innerHTML = `
    <div class="metric"><div class="k">状态</div><div class="v ${
      record.status === 'passed' ? 'ok' : record.status === 'running' ? '' : 'bad'
    }">${esc(record.status)}</div></div>
    <div class="metric"><div class="k">通过 / 总数</div><div class="v">${s.passed} / ${s.total}</div></div>
    <div class="metric"><div class="k">失败</div><div class="v ${s.failed ? 'bad' : ''}">${s.failed}</div></div>
    <div class="metric"><div class="k">耗时</div><div class="v">${fmtMs(record.durationMs)}</div></div>`;

  const steps = record.steps || [];
  if (!steps.length) {
    $('#run-steps').innerHTML = '<div class="empty-state">步骤还没开始，稍等…</div>';
    return;
  }
  $('#run-steps').innerHTML = steps.map((st) => stepCard(st)).join('');
  bindLightbox($('#run-steps'));
}

function stepCard(st) {
  const cls = st.status === 'failed' ? 'failed' : 'passed';
  const chip =
    st.status === 'failed'
      ? '<span class="chip bad">失败</span>'
      : '<span class="chip ok">通过</span>';

  const meta = [];
  if (st.resolution) {
    meta.push(
      `定位：<code>${esc(st.resolution.source)}</code> ${esc(st.resolution.matchedBy || '')}${
        st.resolution.count > 1 ? `（命中 ${st.resolution.count} 个，取第一个）` : ''
      }`,
    );
    if (st.resolution.learned?.testId) {
      meta.push(`可回写：<code>data-testid="${esc(st.resolution.learned.testId)}"</code>`);
    }
  }
  if (st.assertion) {
    meta.push(
      `断言 <code>${esc(st.assertion.type)}</code> 期望 ${esc(JSON.stringify(st.assertion.expected))} 实际 ${esc(
        JSON.stringify(st.assertion.actual),
      )}`,
    );
  }
  if (st.download) meta.push(`下载：<code>${esc(st.download.name)}</code>`);
  if (st.error) meta.push(`<span style="color:var(--bad)">${esc(st.error.message)}</span>`);

  return `<div class="step ${cls}">
    <div class="step-idx">${String(st.index + 1).padStart(2, '0')}</div>
    <div>
      <div class="step-head">
        <span class="action">${esc(st.action)}</span>
        <span class="target">${esc(st.target || st.url || '')}</span>
        ${chip}
        <span class="hint" style="margin:0">${fmtMs(st.durationMs)}</span>
      </div>
      ${meta.length ? `<div class="step-meta">${meta.join('<br/>')}</div>` : ''}
      ${st.screenshot ? `<img class="shot" src="${shotUrl(st.screenshot)}" alt="step" loading="lazy" />` : ''}
    </div>
  </div>`;
}

/* ---------------- 报告 ---------------- */

function renderReport(record) {
  const box = $('#report');
  if (!record) {
    box.innerHTML = '<div class="empty-state">还没有报告</div>';
    return;
  }

  const attr = record.attribution;
  const attrHTML = attr
    ? `<div class="attribution">
        <h3>AI 归因：${esc(attr.label)} <span class="chip warn">置信度 ${esc(attr.confidence)}</span></h3>
        <p>${esc(attr.reason)}</p>
        <p>建议：${esc(attr.hint)}</p>
      </div>`
    : `<div class="attribution passed"><h3>执行通过</h3><p>所有步骤与断言均符合预期。</p></div>`;

  const s = record.summary || {};
  const evidence = [
    ...(record.consoleErrors || []).map((e) => `[console] ${e}`),
    ...(record.pageErrors || []).map((e) => `[pageerror] ${e}`),
    ...(record.networkErrors || []).map((e) =>
      e.status ? `[http ${e.status}] ${e.method} ${e.url}` : `[network] ${e.method} ${e.url} ${e.error}`,
    ),
  ];

  box.innerHTML = `
    <div class="summary">
      <div class="metric"><div class="k">用例</div><div class="v" style="font-size:15px">${esc(record.caseName)}</div></div>
      <div class="metric"><div class="k">状态</div><div class="v ${record.status === 'passed' ? 'ok' : 'bad'}">${esc(record.status)}</div></div>
      <div class="metric"><div class="k">步骤通过</div><div class="v">${s.passed || 0} / ${s.total || 0}</div></div>
      <div class="metric"><div class="k">耗时</div><div class="v">${fmtMs(record.durationMs)}</div></div>
    </div>
    ${attrHTML}
    <div class="card" style="margin-bottom:14px">
      <label>执行信息</label>
      <div class="step-meta">
        runId：<code>${esc(record.runId)}</code><br/>
        时间：${esc(record.startedAt)} → ${esc(record.finishedAt || '')}<br/>
        定位层：<code>${esc(record.provider || '')}</code> ·
        baseUrl：<code>${esc(record.baseUrl || '')}</code>
      </div>
    </div>
    ${evidence.length ? `<div class="card errors" style="margin-bottom:14px"><label>页面证据（${evidence.length} 条）</label><pre>${esc(evidence.join('\n'))}</pre></div>` : ''}
    <div class="steps">${(record.steps || []).map((st) => stepCard(st)).join('')}</div>
    <div class="actions" style="margin-top:16px">
      <button id="btn-copy-json">复制报告 JSON</button>
      <button id="btn-rerun">再跑一次</button>
    </div>`;

  bindLightbox(box);

  $('#btn-copy-json').onclick = () => {
    navigator.clipboard.writeText(JSON.stringify(record, null, 2));
    $('#btn-copy-json').textContent = '已复制';
    setTimeout(() => ($('#btn-copy-json').textContent = '复制报告 JSON'), 1200);
  };
  $('#btn-rerun').onclick = () => switchTab('design');
}

function bindLightbox(root) {
  root.querySelectorAll('img.shot').forEach((img) => {
    img.onclick = () => {
      const lb = $('#lightbox');
      lb.querySelector('img').src = img.src;
      lb.classList.add('open');
    };
  });
}

/* ---------------- 内部 tab（第五步） ---------------- */

function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
  });
  for (const t of ['design', 'run', 'report']) {
    $('#tab-' + t).hidden = t !== name;
  }
}

/* ---------------- 初始化 ---------------- */

async function loadDemo() {
  try {
    const data = await api('/demo-cases.json');
    const c = data.cases?.[0];
    if (!c) return;
    state.currentId = null;
    $('#case-name').value = c.name;
    $('#case-url').value = location.origin;
    $('#nl').value = c.nl;
    $('#steps').value = JSON.stringify(c.steps, null, 2);
    $('#compile-hint').textContent = '已载入示例用例，可直接点「执行用例」';
  } catch (err) {
    $('#compile-hint').textContent = '载入示例失败：' + err.message;
  }
}

async function syncRuns() {
  try {
    const { items } = await api('/api/runs');
    const serverIds = new Set(items.map((r) => r.runId));
    // 以服务端为准：本地索引里服务端已不存在的历史记录直接丢弃（运行中的保留）
    const kept = state.runsIndex.filter((r) => serverIds.has(r.runId) || r.status === 'running');
    const map = new Map(kept.map((r) => [r.runId, r]));
    for (const item of items) map.set(item.runId, item);
    state.runsIndex = [...map.values()].sort((a, b) =>
      String(b.startedAt).localeCompare(String(a.startedAt)),
    );
    saveRunsIndex();
    renderRunList();
    renderStepper();
  } catch {
    // 后端可能没起，忽略
  }
}

async function clearRuns() {
  if (!state.runsIndex.length) {
    $('#compile-hint').textContent = '当前没有执行记录';
    return;
  }
  if (!window.confirm(`确定清空全部 ${state.runsIndex.length} 条执行记录和截图？`)) return;
  state.runsIndex = [];
  localStorage.removeItem(LS_RUNS);
  clearInterval(state.timer);
  state.timer = null;
  state.run = null;
  renderRunList();
  renderStepper();
  $('#run-summary').innerHTML = '';
  $('#run-steps').innerHTML = '<div class="empty-state">还没有执行。切到「用例设计」点「执行用例」。</div>';
  renderReport(null);
  try {
    await api('/api/runs', { method: 'DELETE' });
  } catch (err) {
    // 旧版服务端没有删除接口：若服务端本来就没有执行记录，则无需提示
    let serverRemaining = 0;
    try {
      const { items } = await api('/api/runs');
      serverRemaining = items.length;
    } catch {
      serverRemaining = -1;
    }
    if (serverRemaining !== 0) {
      alert(`本地列表已清空，但服务端执行记录清理失败：${err.message}。请重启本地服务后重试。`);
    }
  }
}

async function importCases(file) {
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : Array.isArray(data.cases) ? data.cases : [data];
    const cases = list.filter((c) => c && typeof c === 'object' && c.name && Array.isArray(c.steps));
    if (!cases.length) throw new Error('文件里没有可用例（需要 name 和 steps）');
    let added = 0;
    for (const c of cases) {
      const item = { ...c, caseId: c.caseId || `case_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` };
      const idx = state.cases.findIndex((x) => x.caseId === item.caseId);
      if (idx >= 0) state.cases[idx] = { ...state.cases[idx], ...item };
      else {
        state.cases.unshift(item);
        added += 1;
      }
    }
    saveCases();
    renderCaseList();
    renderStepper();
    selectCase(cases[0].caseId);
    $('#compile-hint').textContent = `已导入 ${cases.length} 条用例（新增 ${added} 条）`;
  } catch (err) {
    $('#compile-hint').textContent = '导入失败：' + err.message;
  }
}

async function bootstrap() {
  state.serverStale = false;
  try {
    const prov = await api('/api/providers');
    if (Array.isArray(prov?.providers) && prov.providers.length) state.providers = prov.providers;
    else state.serverStale = true;
  } catch {
    state.serverStale = true;
  }

  if (!state.serverStale) {
    await refreshStatus();
  } else {
    try {
      state.health = await api('/api/health');
    } catch {
      // ignore
    }
    try {
      state.settings = await api('/api/settings');
    } catch {
      // ignore
    }
    renderProviders();
    renderHealth();
    renderAiCurrent();
    renderStepper();
  }

  $('#server-stale').hidden = !state.serverStale;
  if (state.serverStale) {
    document
      .querySelectorAll('#step-1 button, #step-2 button, #step-3 button, #step-4 button')
      .forEach((b) => {
        b.disabled = true;
      });
  }
}

function bindEvents() {
  document.querySelectorAll('#stepper li button').forEach((b) => {
    b.onclick = () => switchStep(Number(b.closest('li').dataset.step));
  });
  $('#btn-settings').onclick = () => switchStep(1);
  $('#btn-save-ai').onclick = saveAiSettings;
  $('#btn-ai-next').onclick = () => switchStep(2);
  $('#btn-auth-login').onclick = startAuthLogin;
  $('#btn-auth-next').onclick = () => switchStep(3);
  $('#btn-nut-login').onclick = startNutLogin;
  $('#btn-nut-auth-next').onclick = () => switchStep(4);
  $('#btn-nut-import').onclick = importFromNut;
  $('#btn-nut-next').onclick = () => switchStep(5);
  $('#btn-goto-nut-auth').onclick = () => switchStep(3);
  $('#btn-nut').onclick = () => switchStep(4);

  $('#btn-new').onclick = () => {
    newCase();
    switchStep(5);
  };
  $('#btn-import').onclick = () => $('#import-file').click();
  $('#import-file').onchange = (e) => {
    const file = e.target.files?.[0];
    if (file) importCases(file);
    e.target.value = '';
  };
  $('#btn-compile').onclick = compile;
  $('#btn-demo').onclick = loadDemo;
  $('#btn-save').onclick = saveCase;
  $('#btn-validate').onclick = validateSteps;
  $('#btn-run').onclick = execute;
  $('#btn-sync-runs').onclick = syncRuns;
  $('#btn-clear-cases').onclick = clearCases;
  $('#btn-clear-runs').onclick = clearRuns;

  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab);
  });

  $('#lightbox').onclick = () => $('#lightbox').classList.remove('open');
}

async function init() {
  // 一次性清理旧版历史缓存，避免刷新后仍看到旧用例和执行记录
  for (const key of LEGACY_LS_KEYS) localStorage.removeItem(key);
  loadCases();
  loadRunsIndex();
  bindEvents();
  renderCaseList();
  renderRunList();
  renderProviders();
  renderStepper();
  $('#case-url').value = location.origin;

  await bootstrap();

  const deepLinkRun = new URLSearchParams(location.search).get('run');
  let initial = 1;
  if (deepLinkRun) {
    initial = 5;
  } else if (state.serverStale) {
    initial = 1;
  } else {
    const hashStep = Number((location.hash.match(/^#step-(\d+)$/) || [])[1]);
    initial = hashStep >= 1 && hashStep <= 5 ? hashStep : firstIncompleteStep();
  }
  await switchStep(initial);
  if (deepLinkRun) openRun(deepLinkRun);
  syncRuns();
}

init();
