const $ = (sel) => document.querySelector(sel);

const STATE_CLASS = { ok: 'ok', missing: 'warn', login: 'warn', expired: 'bad', error: 'bad' };

let initialized = false;
let urlDirty = false;
let linkDirty = false;
let inflight = false;

const escapeHtml = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function send(msg) {
  const res = await chrome.runtime.sendMessage(msg);
  if (!res) throw new Error('后台无响应，请重新打开插件');
  if (res.error) throw new Error(res.error);
  return res;
}

function setPill(el, state, text) {
  el.className = ['pill', STATE_CLASS[state] || ''].filter(Boolean).join(' ');
  el.textContent = text;
}

function renderCases(cases) {
  const pill = $('#cases-state');
  const ul = $('#cases-preview');
  const hint = $('#import-hint');
  if (!cases) {
    pill.className = 'pill';
    pill.textContent = '未导入';
    ul.innerHTML = '';
    return;
  }
  pill.className = 'pill ok';
  pill.textContent = `${cases.count} 条`;
  const preview = cases.preview || [];
  const items = preview.map(
    (c) =>
      `<li><span class="name" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span><span class="steps">${c.steps} 行</span></li>`,
  );
  if (cases.count > preview.length) {
    items.push(`<li><span class="name">… 其余 ${cases.count - preview.length} 条</span></li>`);
  }
  ul.innerHTML = items.join('');
  hint.className = 'hint ok';
  hint.textContent = `仓库 #${cases.repoId} · 共 ${cases.total} 条，跳过 ${cases.skipped} 条空用例 · 导入于 ${new Date(
    cases.importedAt,
  ).toLocaleString('zh-CN', { hour12: false })}`;
}

function renderStatus(st) {
  const s = st.settings || {};

  const keyPill = $('#apikey-state');
  if (s.hasApiKey) setPill(keyPill, 'ok', `已配置（${s.apiKeyMasked}）`);
  else setPill(keyPill, 'missing', '未配置（必填）');
  $('#api-key').placeholder = s.hasApiKey ? '已配置，输入新值可覆盖' : '必填，例如 sk-...';
  if (!initialized || document.activeElement !== $('#api-base')) $('#api-base').value = s.apiBase || '';
  if (!initialized || document.activeElement !== $('#api-model')) $('#api-model').value = s.model || '';
  if (!urlDirty && document.activeElement !== $('#test-url')) $('#test-url').value = s.testUrl || '';
  if (!linkDirty && document.activeElement !== $('#nut-link')) $('#nut-link').value = s.nutRepoUrl || '';

  const nut = st.nut || {};
  setPill($('#nut-state'), nut.state, nut.label || '未知');
  $('#nut-dot').className = ['dot', STATE_CLASS[nut.state] || ''].filter(Boolean).join(' ');
  $('#nut-detail').textContent = nut.detail || '';

  const env = st.testEnv || {};
  setPill($('#env-state'), env.state, env.label || '未知');
  $('#env-dot').className = ['dot', STATE_CLASS[env.state] || ''].filter(Boolean).join(' ');
  $('#env-detail').textContent = env.detail || '';

  renderCases(st.cases);
  initialized = true;
}

async function refresh(force = false) {
  if (inflight) return;
  inflight = true;
  try {
    const st = await send({ type: 'GET_STATUS', force });
    renderStatus(st);
    $('#refresh-time').textContent = `授权状态已更新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  } catch (err) {
    $('#refresh-time').textContent = `检测失败：${err.message}`;
  } finally {
    inflight = false;
  }
}

function validHttpUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

async function saveTestUrl() {
  const v = $('#test-url').value.trim();
  if (!validHttpUrl(v)) throw new Error('地址格式不正确，需以 http:// 或 https:// 开头');
  await send({ type: 'SAVE_SETTINGS', patch: { testUrl: v } });
  urlDirty = false;
}

function bindEvents() {
  $('#test-url').addEventListener('input', () => (urlDirty = true));
  $('#nut-link').addEventListener('input', () => (linkDirty = true));

  $('#btn-refresh').onclick = () => refresh(true);

  $('#btn-save-key').onclick = async () => {
    const val = $('#api-key').value.trim();
    const hint = $('#apikey-hint');
    if (!val) {
      hint.className = 'hint bad';
      hint.textContent = '请输入 API Key';
      return;
    }
    try {
      await send({ type: 'SAVE_SETTINGS', patch: { apiKey: val } });
      $('#api-key').value = '';
      hint.className = 'hint ok';
      hint.textContent = 'API Key 已保存';
      refresh(false);
    } catch (err) {
      hint.className = 'hint bad';
      hint.textContent = `保存失败：${err.message}`;
    }
  };

  $('#btn-save-model').onclick = async () => {
    const hint = $('#apikey-hint');
    try {
      await send({
        type: 'SAVE_SETTINGS',
        patch: { apiBase: $('#api-base').value.trim(), model: $('#api-model').value.trim() },
      });
      hint.className = 'hint ok';
      hint.textContent = '模型配置已保存';
      refresh(false);
    } catch (err) {
      hint.className = 'hint bad';
      hint.textContent = `保存失败：${err.message}`;
    }
  };

  $('#btn-open-nut').onclick = async () => {
    try {
      const link = $('#nut-link').value.trim();
      if (validHttpUrl(link)) await send({ type: 'SAVE_SETTINGS', patch: { nutRepoUrl: link } });
      await send({ type: 'OPEN_NUT' });
    } catch (err) {
      $('#nut-detail').textContent = err.message;
    }
  };

  $('#btn-check-nut').onclick = () => refresh(true);

  $('#btn-save-url').onclick = async () => {
    try {
      await saveTestUrl();
      await refresh(true);
    } catch (err) {
      $('#env-detail').textContent = err.message;
    }
  };

  $('#btn-open-env').onclick = async () => {
    try {
      if (urlDirty) await saveTestUrl();
      await send({ type: 'OPEN_TEST_ENV' });
    } catch (err) {
      $('#env-detail').textContent = err.message;
    }
  };

  $('#btn-check-env').onclick = () => refresh(true);

  $('#btn-import').onclick = async () => {
    const link = $('#nut-link').value.trim();
    const hint = $('#import-hint');
    const btn = $('#btn-import');
    if (!link) {
      hint.className = 'hint bad';
      hint.textContent = '请粘贴坚果用例链接';
      return;
    }
    btn.disabled = true;
    hint.className = 'hint';
    hint.textContent = '正在读取坚果用例树…';
    try {
      await send({ type: 'SAVE_SETTINGS', patch: { nutRepoUrl: link } }).catch(() => {});
      linkDirty = false;
      const res = await send({ type: 'IMPORT_NUT', link });
      hint.className = 'hint ok';
      hint.textContent = `已读取 ${res.count} 条用例（共 ${res.total} 条，跳过 ${res.skipped} 条空用例）`;
      await refresh(false);
    } catch (err) {
      hint.className = 'hint bad';
      hint.textContent = `读取失败：${err.message}`;
    } finally {
      btn.disabled = false;
    }
  };
}

bindEvents();
refresh(true);
setInterval(() => refresh(false), 2000);
