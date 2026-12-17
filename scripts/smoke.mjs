/**
 * 端到端冒烟：健康检查 → 自然语言编译 → 执行 → 轮询 → 校验产物。
 *
 *   node scripts/smoke.mjs
 *   PORT=4010 node scripts/smoke.mjs
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = `http://127.0.0.1:${process.env.PORT || 3999}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // 还没起来
    }
    await sleep(300);
  }
  throw new Error(`服务在 ${timeoutMs}ms 内没有就绪：${BASE}`);
}

async function main() {
  const health = await waitForServer();
  console.log('健康检查：');
  console.log(`  浏览器：${health.browser.installed ? '就绪' : '缺失'} ${health.browser.executable}`);
  console.log(`  定位层：${health.providers.locate} · Midscene：${health.providers.midsceneInstalled}`);
  console.log(`  LLM 编译：${health.providers.llm || '规则模式'}`);

  const demo = JSON.parse(await fs.readFile(path.join(ROOT, 'demo-cases.json'), 'utf8'));
  const demoCase = demo.cases[0];

  // 1) 自然语言 -> DSL
  const compileRes = await fetch(`${BASE}/api/compile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: demoCase.nl, baseUrl: BASE }),
  });
  const compiled = await compileRes.json();
  console.log(`\n编译：${compiled.provider}，${compiled.steps.length} 步`);
  compiled.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.action} ${s.url || s.target || ''}`));

  // 2) 执行（用编译结果，验证的是"编译 -> 执行"这条真链路）
  const caseObj = { ...demoCase, baseUrl: BASE, steps: compiled.steps };
  const runRes = await fetch(`${BASE}/api/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case: caseObj }),
  });
  const { runId, provider, errors } = await runRes.json();
  if (!runId) throw new Error(`提交失败：${JSON.stringify(errors || {})}`);
  console.log(`\n执行中：${runId}（provider=${provider}）`);

  // 3) 轮询
  let record;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${BASE}/api/runs/${runId}`);
    record = await res.json();
    if (record.status !== 'running') break;
    await sleep(600);
  }

  if (!record || record.status === 'running') throw new Error('执行超时');
  if (record.status === 'error') throw new Error(`执行异常：${record.error}`);

  console.log(`\n结果：${record.status} · ${record.summary.passed}/${record.summary.total} 步通过 · ${record.durationMs}ms`);
  for (const s of record.steps) {
    const mark = s.status === 'passed' ? '✔' : '✖';
    console.log(
      `  ${mark} ${String(s.index + 1).padStart(2, '0')} ${s.action.padEnd(8)} ` +
        `${(s.target || s.url || '').slice(0, 32).padEnd(34)} ` +
        `${s.resolution?.source || ''} ${s.screenshot ? '📷' : ''}`,
    );
    if (s.error) console.log(`     └ ${s.error.message}`);
  }

  if (record.attribution) {
    console.log(`\n归因：${record.attribution.label}（${record.attribution.confidence}）`);
    console.log(`  ${record.attribution.reason}`);
  }

  // 4) 产物校验
  const shots = record.steps.filter((s) => s.screenshot);
  for (const s of shots) {
    const file = path.join(ROOT, s.screenshot.replace(/^\//, ''));
    const stat = await fs.stat(file);
    if (!stat.size) throw new Error(`截图为空：${file}`);
  }
  const downloads = record.steps.filter((s) => s.download);
  console.log(`\n产物：${shots.length} 张步骤截图，${downloads.length} 个下载文件`);

  if (record.status !== 'passed') process.exitCode = 1;
  console.log(record.status === 'passed' ? '\n冒烟通过' : '\n冒烟失败');
}

main().catch((err) => {
  console.error('冒烟失败：', err.message);
  process.exitCode = 1;
});
