const $ = (sel) => document.querySelector(sel);

const STATE_CLASS = {
  ok: 'ok',
  missing: 'warn',
  login: 'warn',
  expired: 'bad',
  error: 'bad',
  offline: 'bad',
};

const ACTION_LABEL = {
  goto: '打开',
  click: '点击',
  input: '输入',
  press: '按键',
  wait: '等待',
  assert: '断言',
  download: '下载',
  hover: '悬停',
  select: '选择',
};

let initialized = false;
let urlDirty = false;
let linkDirty = false;
let runnerDirty = false;
let inflight = false;

// 当前跟踪的执行（来自最后一次点击「执行」或插件打开时读取的 atp.lastRun）
let activeRun = null; // { runId, caseId, caseName, runnerUrl, finished }
let loadedRunId = '';
let lastReportSig = '';
let starting = false;
let runPollBusy = false;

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

function fmtMs(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/* ---------------- 用例列表 ---------------- */

function isRunActive() {
  return starting || Boolean(activeRun && !activeRun.finished);
}

function setRunButtonsDisabled() {
  const running = isRunActive();
  document.querySelectorAll('#cases-preview .run-btn').forEach((btn) => {
    btn.disabled = running;
    const isThis = activeRun && !activeRun.finished && btn.dataset.caseId === activeRun.caseId;
    btn.textContent = isThis ? '执行中' : '执行';
    btn.classList.toggle('primary', Boolean(isThis));
  });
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
      `<li><span class="name" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span><span class="steps">${c.steps} 行</span><button class="run-btn mini" data-case-id="${escapeHtml(c.caseId)}" title="编译并执行该用例">执行</button></li>`,
  );
  if (cases.count > preview.length) {
    items.push(`<li><span class="name">… 其余 ${cases.count - preview.length} 条</span></li>`);
  }
  ul.innerHTML = items.join('');
  setRunButtonsDisabled();
  hint.className = 'hint ok';
  hint.textContent = `仓库 #${cases.repoId} · 共 ${cases.total} 条，跳过 ${cases.skipped} 条空用例 · 导入于 ${new Date(
    cases.importedAt,
  ).toLocaleString('zh-CN', { hour12: false })}`;
}

/* ---------------- 授权 / 执行器状态 ---------------- */

function renderStatus(st) {
  const s = st.settings || {};
  const runnerInfo = st.runner || {};
  const localLlm = runnerInfo.health?.llm || '';

  const keyPill = $('#apikey-state');
  if (s.hasApiKey) setPill(keyPill, 'ok', `已配置（${s.apiKeyMasked}）`);
  else if (localLlm) setPill(keyPill, 'ok', `使用本地模型（${localLlm}）`);
  else setPill(keyPill, '', runnerInfo.state === 'ok' ? '规则解析（可选配置）' : '未配置（可选）');
  $('#api-key').placeholder = s.hasApiKey
    ? '已配置，输入新值可覆盖'
    : localLlm
      ? `可选，不填则使用本地模型 ${localLlm}`
      : '可选，不填则走规则解析';
  $('#btn-clear-key').hidden = !s.hasApiKey;
  if (!initialized || document.activeElement !== $('#api-base')) $('#api-base').value = s.apiBase || '';
  if (!initialized || document.activeElement !== $('#api-model')) $('#api-model').value = s.model || '';
  if (!urlDirty && document.activeElement !== $('#test-url')) $('#test-url').value = s.testUrl || '';
  if (!linkDirty && document.activeElement !== $('#nut-link')) $('#nut-link').value = s.nutRepoUrl || '';
  if (!runnerDirty && document.activeElement !== $('#runner-url')) {
    $('#runner-url').value = s.runnerUrl || '';
  }

  const nut = st.nut || {};
  setPill($('#nut-state'), nut.state, nut.label || '未知');
  $('#nut-dot').className = ['dot', STATE_CLASS[nut.state] || ''].filter(Boolean).join(' ');
  $('#nut-detail').textContent = nut.detail || '';

  const env = st.testEnv || {};
  setPill($('#env-state'), env.state, env.label || '未知');
  $('#env-dot').className = ['dot', STATE_CLASS[env.state] || ''].filter(Boolean).join(' ');
  $('#env-detail').textContent = env.detail || '';

  const runner = runnerInfo;
  setPill($('#runner-state'), runner.state, runner.label || '未知');
  $('#runner-dot').className = ['dot', STATE_CLASS[runner.state] || ''].filter(Boolean).join(' ');
  $('#runner-detail').textContent = runner.detail || '';
  const caps = $('#runner-caps');
  caps.textContent = runner.capabilities || '';
  caps.hidden = !runner.capabilities;
  $('#btn-open-platform').disabled = runner.state !== 'ok';

  renderCases(st.cases);
  initialized = true;
}

/* ---------------- 执行与报告 ---------------- */

function renderRunStep(step, base) {
  const status = step.status || 'running';
  const label = ACTION_LABEL[step.action] || step.action || '';
  const target = step.target || step.resolvedUrl || step.note || '';
  const err = step.error?.message || '';
  const statusText = status === 'passed' ? '通过' : status === 'failed' ? '失败' : status;
  const meta = [];
  if (step.durationMs) meta.push(fmtMs(step.durationMs));
  if (step.resolution?.source) meta.push(step.resolution.source);
  const shot = step.screenshot ? `${base}/${String(step.screenshot).replace(/^\/+/, '')}` : '';
  return `<li class="step ${escapeHtml(status)}">
    <div class="step-head">
      <span class="step-idx">${Number(step.index) + 1}</span>
      <span class="step-title"><b>${escapeHtml(label)}</b>${escapeHtml(target)}</span>
      <span class="step-status ${escapeHtml(status)}">${escapeHtml(statusText)}</span>
    </div>
    ${meta.length ? `<div class="step-meta">${escapeHtml(meta.join(' · '))}</div>` : ''}
    ${err ? `<div class="step-err">${escapeHtml(err)}</div>` : ''}
    ${shot ? `<a class="step-shot" href="${escapeHtml(shot)}" data-open-tab="${escapeHtml(shot)}" title="点击查看大图"><img src="${escapeHtml(shot)}" alt="步骤 ${Number(step.index) + 1} 截图" /></a>` : ''}
  </li>`;
}

function renderReport(report, meta) {
  const base = String(meta.runnerBase || meta.runnerUrl || '').replace(/\/$/, '');
  const status = report.status || 'running';
  const s = report.summary || { total: 0, passed: 0, failed: 0, skipped: 0 };
  const stateMap = {
    running: ['warn', '执行中'],
    passed: ['ok', '通过'],
    failed: ['bad', '未通过'],
    error: ['bad', '执行异常'],
  };
  const [cls, text] = stateMap[status] || ['', status];
  setPill($('#run-state'), cls, text);

  const steps = Array.isArray(report.steps) ? report.steps : [];
  const name = report.caseName || meta.caseName || '';
  const parts = [name];
  if (status === 'running') {
    parts.push(`已完成 ${steps.length}/${s.total ?? '?'} 步`);
  } else {
    parts.push(`通过 ${s.passed ?? 0}/${s.total ?? 0}`, `失败 ${s.failed ?? 0}`, `耗时 ${fmtMs(report.durationMs)}`);
  }
  const runId = report.runId || meta.runId || '';
  $('#run-meta').innerHTML = `<div class="run-line">${escapeHtml(parts.filter(Boolean).join(' · '))}</div>
    <div class="run-id">runId：${escapeHtml(runId)}${report.provider ? ` · provider：${escapeHtml(report.provider)}` : ''}</div>`;

  const attrEl = $('#run-attribution');
  if (status === 'error' && report.error) {
    attrEl.hidden = false;
    attrEl.innerHTML = `<div class="attr-label">执行器异常</div><div class="attr-reason">${escapeHtml(
      String(report.error).slice(0, 600),
    )}</div>`;
  } else if (report.attribution) {
    const a = report.attribution;
    attrEl.hidden = false;
    attrEl.innerHTML = `<div class="attr-label">失败归因：${escapeHtml(a.label || '')}</div>
      <div class="attr-reason">${escapeHtml(a.reason || '')}</div>
      ${a.hint ? `<div class="attr-hint">${escapeHtml(a.hint)}</div>` : ''}`;
  } else {
    attrEl.hidden = true;
    attrEl.innerHTML = '';
  }

  const warnings = Array.isArray(report.warnings) ? report.warnings.filter(Boolean) : [];
  $('#run-warnings').textContent = warnings.length ? `提示：${warnings.join('；')}` : '';

  $('#run-steps').innerHTML = steps.length
    ? steps.map((st) => renderRunStep(st, base)).join('')
    : status === 'running'
      ? '<li class="step-empty">正在启动浏览器…</li>'
      : '';
  $('#run-actions').hidden = !(runId && base);
}

async function pollRunNow() {
  if (!activeRun || runPollBusy) return;
  runPollBusy = true;
  try {
    const report = await send({ type: 'GET_RUN', runId: activeRun.runId });
    const sig = JSON.stringify(report);
    if (sig !== lastReportSig) {
      lastReportSig = sig;
      renderReport(report, activeRun);
    }
    if (report?.status && report.status !== 'running') {
      activeRun.finished = true;
      setRunButtonsDisabled();
    }
  } catch (err) {
    activeRun.finished = true;
    setRunButtonsDisabled();
    setPill($('#run-state'), 'bad', '读取失败');
    $('#run-meta').textContent = err.message;
    $('#run-attribution').hidden = true;
    $('#run-warnings').textContent = '';
  } finally {
    runPollBusy = false;
  }
}

async function syncLastRun(lastRun, force = false) {
  if (starting) return;
  if (!lastRun?.runId) return;
  const same = Boolean(activeRun && activeRun.runId === lastRun.runId);
  if (same && !force) {
    if (lastRun.finishedAt) activeRun.finished = true;
    return;
  }
  if (!same && activeRun && !activeRun.finished) return;
  if (!force && loadedRunId === lastRun.runId) return;
  loadedRunId = lastRun.runId;
  if (!same) {
    activeRun = { ...lastRun, finished: Boolean(lastRun.finishedAt) };
    lastReportSig = '';
  }
  await pollRunNow();
}

async function startRun(caseId) {
  if (isRunActive()) return;
  const hint = $('#run-hint');
  starting = true;
  setRunButtonsDisabled();
  setPill($('#run-state'), 'warn', '编译中');
  $('#run-meta').textContent = '正在编译用例并提交到本地执行器…';
  $('#run-attribution').hidden = true;
  $('#run-warnings').textContent = '';
  $('#run-steps').innerHTML = '';
  $('#run-actions').hidden = true;
  hint.className = 'hint';
  hint.textContent = '正在编译并提交执行…';

  try {
    const res = await send({ type: 'RUN_CASE', caseId });
    activeRun = { ...res.run, finished: false };
    loadedRunId = res.run.runId;
    lastReportSig = '';
    const notes = [res.authNote];
    if (res.compiled) notes.push(`编译器：${res.compiled.provider}`);
    if (res.compiled?.warnings?.length) notes.push(res.compiled.warnings.join('；'));
    hint.className = 'hint ok';
    hint.textContent = notes.filter(Boolean).join(' · ');
    setPill($('#run-state'), 'warn', '执行中');
    $('#run-meta').textContent = `${res.run.caseName} · 已启动，正在执行…`;
    $('#run-actions').hidden = false;
    starting = false;
    setRunButtonsDisabled();
    pollRunNow();
  } catch (err) {
    hint.className = 'hint bad';
    hint.textContent = `执行失败：${err.message}`;
    setPill($('#run-state'), 'bad', '启动失败');
    $('#run-meta').textContent = err.message;
    starting = false;
    setRunButtonsDisabled();
  }
}

/* ---------------- 刷新 ---------------- */

async function refresh(force = false) {
  if (inflight) return;
  inflight = true;
  try {
    const st = await send({ type: 'GET_STATUS', force });
    renderStatus(st);
    $('#refresh-time').textContent = `授权状态已更新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    syncLastRun(st.lastRun, force).catch(() => {});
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

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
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
  $('#runner-url').addEventListener('input', () => (runnerDirty = true));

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

  $('#btn-clear-key').onclick = async () => {
    const hint = $('#apikey-hint');
    try {
      await send({ type: 'SAVE_SETTINGS', patch: { apiKey: '' } });
      $('#api-key').value = '';
      hint.className = 'hint ok';
      hint.textContent = 'API Key 已清除，将使用本地平台配置或规则解析';
      refresh(false);
    } catch (err) {
      hint.className = 'hint bad';
      hint.textContent = `清除失败：${err.message}`;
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
      const res = await send({ type: 'OPEN_TEST_ENV' });
      $('#env-detail').textContent = res.focused
        ? '已切换到已打开的测试环境标签页'
        : '已打开测试环境标签页，登录后状态会自动刷新';
      setTimeout(() => refresh(true), 600);
    } catch (err) {
      $('#env-detail').textContent = err.message;
    }
  };

  $('#btn-check-env').onclick = () => refresh(true);

  $('#btn-save-runner').onclick = async () => {
    try {
      const v = $('#runner-url').value.trim();
      await send({ type: 'SAVE_SETTINGS', patch: { runnerUrl: v } });
      runnerDirty = false;
      await refresh(true);
    } catch (err) {
      setPill($('#runner-state'), 'bad', '地址无效');
      $('#runner-detail').textContent = err.message;
    }
  };

  $('#btn-check-runner').onclick = () => refresh(true);

  $('#btn-open-platform').onclick = async () => {
    try {
      await send({ type: 'OPEN_PLATFORM' });
    } catch (err) {
      $('#runner-detail').textContent = err.message;
    }
  };

  $('#btn-copy-start').onclick = async () => {
    const ok = await copyText('npm start');
    const hint = $('#runner-hint');
    hint.className = `hint ${ok ? 'ok' : 'bad'}`;
    hint.innerHTML = ok
      ? '已复制 <code>npm start</code>，到项目目录（hxl-fe-case）的终端里粘贴执行并保持开启'
      : '复制失败，请手动在项目目录运行 <code>npm start</code>';
  };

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

  $('#cases-preview').addEventListener('click', (e) => {
    const btn = e.target.closest('.run-btn');
    if (!btn || btn.disabled) return;
    startRun(btn.dataset.caseId);
  });

  $('#run-steps').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-open-tab]');
    if (!a) return;
    e.preventDefault();
    chrome.tabs.create({ url: a.dataset.openTab, active: true });
  });

  $('#btn-open-report').onclick = async () => {
    try {
      await send({ type: 'OPEN_REPORT', runId: activeRun?.runId });
    } catch (err) {
      $('#run-hint').className = 'hint bad';
      $('#run-hint').textContent = err.message;
    }
  };
}

bindEvents();
refresh(true);
setInterval(() => refresh(false), 2000);
setInterval(() => {
  if (activeRun && !activeRun.finished) pollRunNow();
}, 1000);
