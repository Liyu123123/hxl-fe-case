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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const FIXTURE_DIR = path.join(ROOT, 'fixture');
const RUNS_DIR = path.join(ROOT, 'runs');
const PORT = Number(process.env.PORT || 3999);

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
    });
  }

  if (url === '/api/compile' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const result = await compileCase({ text: body.text, baseUrl: body.baseUrl });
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
  console.log(`AI provider：${process.env.AI_PROVIDER || 'mock（未配置视觉模型时使用）'}`);
});
