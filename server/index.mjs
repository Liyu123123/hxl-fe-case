import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { validateCase } from './dsl.mjs';
import { compileCase, llmEnabled } from './compiler.mjs';
import { runCase } from './executor.mjs';
import { buildReport } from './report.mjs';
import { createStaticHandler } from './static.mjs';
import { createProvider, detectMidscene } from './providers/midscene.mjs';
import { findBrowserExecutable } from './browser.mjs';
import {
  authStateInfo,
  sanitizeStorageState,
  normalizeLoginUrl,
  resetAuthState,
  DEFAULT_LOGIN_URL,
} from './auth.mjs';
import { applySettings, settingsInfo, updateSettings } from './settings.mjs';
import {
  importNutRepo,
  NutAuthError,
  nutStateInfo,
  normalizeNutLoginUrl,
  resetNutToken,
  NUT_DEFAULT_LINK,
} from './nut.mjs';
import { MODEL_PROVIDERS } from './model-presets.mjs';
import { getLoginJob, isLoginJobRunning, startLoginJob } from './login-jobs.mjs';

// 本地保存的 API Key 等配置覆盖 .env（必须在读取配置前执行）
applySettings();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const FIXTURE_DIR = path.join(ROOT, 'fixture');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const RUNS_DIR = path.join(ROOT, 'runs');
const PORT = Number(process.env.PORT || 3999);
let PLATFORM_VERSION = '';
try {
  PLATFORM_VERSION = JSON.parse(
    await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'),
  ).version || '';
} catch {
  PLATFORM_VERSION = '';
}

/** 内存中保存运行中的任务；结束后落到 runs/<id>/run.json */
const liveRuns = new Map();

const json = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 5 * 1024 * 1024) throw new Error('请求体超过 5MB');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function listRuns() {
  try {
    const ids = await fs.readdir(RUNS_DIR);
    const items = [];
    for (const id of ids) {
      try {
        const raw = await fs.readFile(path.join(RUNS_DIR, id, 'run.json'), 'utf8');
        const r = JSON.parse(raw);
        items.push({
          runId: r.runId,
          caseId: r.caseId,
          caseName: r.caseName,
          status: r.status,
          startedAt: r.startedAt,
          durationMs: r.durationMs,
          summary: r.summary,
          attribution: r.attribution?.label || null,
        });
      } catch {
        // 忽略不完整的目录
      }
    }
    return items.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  } catch {
    return [];
  }
}

async function handler(req, res) {
  const url = req.url.split('?')[0];

  if (url === '/api/health') {
    let browserOK = false;
    let executable = '';
    try {
      executable = findBrowserExecutable() || chromium.executablePath();
      await fs.access(executable);
      browserOK = true;
    } catch {
      // 浏览器未安装
    }
    // 用 provider 自己的入口探测，保证"健康检查说的"和"实际会加载的"是同一个东西
    const midscene = await detectMidscene();
    const activeProvider = createProvider().name;
    return json(res, 200, {
      ok: true,
      version: PLATFORM_VERSION,
      node: process.version,
      playwrightVersion: JSON.parse(
        await fs.readFile(path.join(ROOT, 'node_modules/playwright/package.json'), 'utf8'),
      ).version,
      browser: { installed: browserOK, executable },
      providers: {
        locate: activeProvider,
        // .env 里写了 midscene 但包加载不了，是"配了却跑不通"，要单独提示
        locateBroken: activeProvider === 'midscene' && !midscene.installed,
        midsceneInstalled: midscene.installed,
        midsceneEntry: midscene.entry,
        midsceneError: midscene.error,
        model: process.env.MIDSCENE_MODEL_NAME || null,
        modelFamily: process.env.MIDSCENE_MODEL_FAMILY || null,
        modelHost: (() => {
          try {
            return new URL(process.env.MIDSCENE_MODEL_BASE_URL || '').host;
          } catch {
            return null;
          }
        })(),
        envFile: process.env.AI_PROVIDER ? 'loaded' : 'missing',
        llm: llmEnabled() ? process.env.LLM_MODEL : null,
      },
      runsDir: RUNS_DIR,
      auth: authStateInfo(),
      nut: nutStateInfo(),
      settings: { saved: settingsInfo().saved },
    });
  }

  if (url === '/api/settings' && req.method === 'GET') {
    return json(res, 200, settingsInfo());
  }

  if (url === '/api/settings' && req.method === 'PUT') {
    try {
      const body = await readBody(req);
      // 前端留空 Key 表示沿用已配置的视觉模型 Key；勾选「同时用于编译」时
      // 服务端直接复用内存里的明文 Key，前端不需要也不应该拿到明文。
      if (body && typeof body === 'object' && body.reuseMidsceneKeyForLlm) {
        delete body.reuseMidsceneKeyForLlm;
        if (!body.LLM_API_KEY && process.env.MIDSCENE_MODEL_API_KEY) {
          body.LLM_API_KEY = process.env.MIDSCENE_MODEL_API_KEY;
        }
      }
      const { changed, info } = updateSettings(body);
      return json(res, 200, { ok: true, changed, ...info });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  // 第一步：可选的模型供应商预设（Midscene 官方配置）
  if (url === '/api/providers' && req.method === 'GET') {
    return json(res, 200, { providers: MODEL_PROVIDERS });
  }

  // 第二步：测试环境登录授权（弹出浏览器窗口，自动保存 .auth/state.json）
  if (url === '/api/auth/status' && req.method === 'GET') {
    return json(res, 200, {
      ...authStateInfo(),
      defaultUrl: process.env.LOGIN_URL || DEFAULT_LOGIN_URL,
      job: getLoginJob('auth'),
    });
  }

  if (url === '/api/auth/login' && req.method === 'POST') {
    if (isLoginJobRunning('auth')) {
      return json(res, 409, { error: '授权窗口已经打开，请先完成或关闭当前窗口' });
    }
    try {
      const body = await readBody(req);
      const loginUrl = normalizeLoginUrl(body.url || process.env.LOGIN_URL || DEFAULT_LOGIN_URL);
      // 每次授权（包括重新授权）都先清空之前的授权数据
      const cleared = resetAuthState();
      const job = startLoginJob('auth', {
        script: path.join(SCRIPTS_DIR, 'login.mjs'),
        args: [loginUrl],
      });
      return json(res, 202, { ok: true, cleared, url: loginUrl, job });
    } catch (err) {
      return json(res, err?.code === 'LOGIN_RUNNING' ? 409 : 400, { error: err.message });
    }
  }

  // 第三步：坚果平台授权（弹出浏览器窗口，自动保存 .auth/nut.json）
  if (url === '/api/nut/status' && req.method === 'GET') {
    return json(res, 200, {
      ...nutStateInfo(),
      defaultUrl: process.env.NUT_LOGIN_URL || NUT_DEFAULT_LINK,
      job: getLoginJob('nut'),
    });
  }

  if (url === '/api/nut/login' && req.method === 'POST') {
    if (isLoginJobRunning('nut')) {
      return json(res, 409, { error: '坚果授权窗口已经打开，请先完成或关闭当前窗口' });
    }
    try {
      const body = await readBody(req);
      const loginUrl = normalizeNutLoginUrl(body.url);
      // 每次授权（包括重新授权）都先清空之前的坚果授权数据
      const cleared = resetNutToken();
      const job = startLoginJob('nut', {
        script: path.join(SCRIPTS_DIR, 'nut-login.mjs'),
        args: [loginUrl],
      });
      return json(res, 202, { ok: true, cleared, url: loginUrl, job });
    } catch (err) {
      return json(res, err?.code === 'LOGIN_RUNNING' ? 409 : 400, { error: err.message });
    }
  }

  if (url === '/api/nut/import' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const result = await importNutRepo(body.link, { baseUrl: body.baseUrl || '' });
      return json(res, 200, result);
    } catch (err) {
      if (err instanceof NutAuthError) {
        return json(res, 401, { error: err.message, needLogin: true });
      }
      return json(res, 400, { error: err.message });
    }
  }

  if (url === '/api/compile' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const llm =
        body.llm && typeof body.llm === 'object'
          ? { baseUrl: body.llm.baseUrl, apiKey: body.llm.apiKey, model: body.llm.model }
          : undefined;
      const result = await compileCase({ text: body.text, baseUrl: body.baseUrl, llm });
      return json(res, 200, result);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  if (url === '/api/validate' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const checked = validateCase(body.case);
      if (!checked.ok) return json(res, 400, { error: '用例校验失败', errors: checked.errors });
      return json(res, 200, {
        ok: true,
        steps: checked.value.steps.length,
        warnings: checked.warnings,
        normalized: checked.value,
      });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  if (url === '/api/run' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }

    const checked = validateCase(body.case);
    if (!checked.ok) {
      return json(res, 400, { error: '用例校验失败', errors: checked.errors });
    }

    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const runDir = path.join(RUNS_DIR, runId);
    const provider = createProvider({ mode: body.provider });
    // Chrome 插件传来的登录态（浏览器里的 Cookie + localStorage），不落盘
    const extensionState = sanitizeStorageState(body.storageState);

    const initial = {
      runId,
      caseId: checked.value.caseId,
      caseName: checked.value.name,
      baseUrl: checked.value.baseUrl,
      provider: provider.name,
      status: 'running',
      startedAt: new Date().toISOString(),
      summary: { total: checked.value.steps.length, passed: 0, failed: 0, skipped: 0 },
      steps: [],
      artifacts: {},
      warnings: checked.warnings,
    };
    liveRuns.set(runId, initial);

    json(res, 202, { runId, provider: provider.name });

    // 异步执行，前端轮询 /api/runs/:id
    runCase(checked.value, {
      runId,
      runDir,
      provider,
      baseUrl: checked.value.baseUrl,
      ...(extensionState ? { storageState: extensionState } : {}),
      onStep: (_step, snapshot) => liveRuns.set(runId, { ...snapshot, warnings: checked.warnings }),
    })
      .then(async (record) => {
        const report = buildReport(record);
        report.warnings = checked.warnings;
        liveRuns.set(runId, report);
        await fs.mkdir(runDir, { recursive: true });
        await fs.writeFile(path.join(runDir, 'run.json'), JSON.stringify(report, null, 2), 'utf8');
      })
      .catch((err) => {
        const failed = {
          ...initial,
          status: 'error',
          finishedAt: new Date().toISOString(),
          error: String(err?.stack || err),
          steps: initial.steps,
        };
        liveRuns.set(runId, failed);
      });
    return;
  }

  if (url.startsWith('/api/runs/') && req.method === 'GET') {
    const id = url.replace('/api/runs/', '');
    if (liveRuns.has(id)) return json(res, 200, liveRuns.get(id));
    try {
      const raw = await fs.readFile(path.join(RUNS_DIR, id, 'run.json'), 'utf8');
      return json(res, 200, JSON.parse(raw));
    } catch {
      return json(res, 404, { error: 'run 不存在' });
    }
  }

  if (url === '/api/runs' && req.method === 'GET') {
    return json(res, 200, { items: await listRuns() });
  }

  // 静态资源
  const staticHandler = createStaticHandler({
    webDir: WEB_DIR,
    fixtureDir: FIXTURE_DIR,
    runsRoot: RUNS_DIR,
    demoFile: path.join(ROOT, 'demo-cases.json'),
  });
  if (await staticHandler(req, res)) return;

  json(res, 404, { error: 'not found', url });
}

await fs.mkdir(RUNS_DIR, { recursive: true });

const server = http.createServer((req, res) => {
  handler(req, res).catch((err) => {
    console.error('[server]', err);
    if (!res.headersSent) json(res, 500, { error: String(err?.message || err) });
  });
});

server.listen(PORT, () => {
  console.log(`AI 测试平台骨架已启动：http://localhost:${PORT}`);
  console.log(`演示站点：http://localhost:${PORT}/fixture/`);
  console.log(`Chrome 插件本地执行器地址：http://localhost:${PORT}（保持终端开启）`);
  console.log(`AI provider：${process.env.AI_PROVIDER || 'mock（未配置视觉模型时使用）'}`);
});
