const $ = (sel) => document.querySelector(sel);
const LS_CASES = 'atp.cases.v1';
const LS_RUNS = 'atp.runs.v1';

const state = {
  cases: [],
  currentId: null,
  run: null,
  timer: null,
  runsIndex: [],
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
}

/* ---------------- 侧边栏 ---------------- */

async function renderHealth() {
  const el = $('#health');
  try {
    const h = await api('/api/health');
    const p = h.providers || {};
    // 三种状态要分开说：没装 / 装了但没启用 / 已启用
    const midsceneLabel = p.locateBroken
      ? '加载失败'
      : p.midsceneInstalled
        ? p.locate === 'midscene' ? '已启用' : '已安装（未启用）'
        : '未安装';
    const midsceneDot = p.locateBroken ? 'bad' : p.midsceneInstalled ? (p.locate === 'midscene' ? 'ok' : 'warn') : 'bad';
    const hint = p.midsceneInstalled && p.locate !== 'midscene'
      ? '<div class="tip">在 .env 里设置 AI_PROVIDER=midscene 后重启服务</div>'
      : p.locateBroken
        ? `<div class="tip">${esc(p.midsceneError || '')}</div>`
        : '';
    el.innerHTML = `
      <div><span class="dot ${h.browser.installed ? 'ok' : 'bad'}"></span>Playwright ${esc(h.playwrightVersion)}</div>
      <div><span class="dot ${h.browser.installed ? 'ok' : 'bad'}"></span>Chromium ${h.browser.installed ? '已就绪' : '未安装'}</div>
      <div><span class="dot ${p.locate === 'midscene' ? 'ok' : 'warn'}"></span>定位层：${esc(p.locate || 'mock')}</div>
      <div><span class="dot ${midsceneDot}"></span>Midscene ${midsceneLabel}</div>
      <div class="muted">模型：${esc(p.model || '—')}${p.modelHost ? ` @ ${esc(p.modelHost)}` : ''}</div>
      <div><span class="dot ${p.llm ? 'ok' : 'warn'}"></span>LLM 编译：${esc(p.llm || '规则模式')}</div>
      ${hint}`;
  } catch (err) {
    el.innerHTML = `<div><span class="dot bad"></span>后端未连接：${esc(err.message)}</div>`;
  }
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
    li.onclick = () => selectCase(li.dataset.id);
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
    li.onclick = () => openRun(li.dataset.run);
  });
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
    const parts = [`编译器：${result.provider}`, `生成 ${result.steps.length} 步`];
    if (result.unparsed?.length) parts.push(`未解析 ${result.unparsed.length} 行`);
    hint.textContent = parts.join(' · ');

    const lines = [...(result.warnings || [])];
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
    $('#run-hint').textContent = '已保存到 localStorage';
  } catch (err) {
    $('#run-hint').textContent = err.message;
  }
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

/* ---------------- tab ---------------- */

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
    const map = new Map(state.runsIndex.map((r) => [r.runId, r]));
    for (const item of items) map.set(item.runId, item);
    state.runsIndex = [...map.values()].sort((a, b) =>
      String(b.startedAt).localeCompare(String(a.startedAt)),
    );
    saveRunsIndex();
    renderRunList();
  } catch {
    // 后端可能没起，忽略
  }
}

function bindEvents() {
  $('#btn-new').onclick = newCase;
  $('#btn-compile').onclick = compile;
  $('#btn-demo').onclick = loadDemo;
  $('#btn-save').onclick = saveCase;
  $('#btn-validate').onclick = validateSteps;
  $('#btn-run').onclick = execute;
  $('#btn-sync-runs').onclick = syncRuns;

  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab);
  });

  $('#lightbox').onclick = () => $('#lightbox').classList.remove('open');
}

loadCases();
loadRunsIndex();
bindEvents();
renderCaseList();
renderRunList();
renderHealth();
syncRuns();
$('#case-url').value = location.origin;
