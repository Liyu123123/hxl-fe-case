/**
 * 真实链路验证：原生定位能命中就走原生，命中不了自动交给 Qwen。
 *
 *   npm run verify:midscene
 *
 * 需要 .env 里 AI_PROVIDER=midscene 且模型可用。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateCase } from '../server/dsl.mjs';
import { runCase } from '../server/executor.mjs';
import { buildReport } from '../server/report.mjs';
import { createProvider } from '../server/providers/midscene.mjs';
import { startStaticServer } from './serve-fixture.mjs';

const provider = createProvider();
if (provider.name !== 'midscene') {
  console.error('当前 provider 是', provider.name, '，请在 .env 里设置 AI_PROVIDER=midscene');
  process.exit(1);
}

const server = await startStaticServer();
const runId = `ms_${Date.now()}`;
const runDir = path.join(os.tmpdir(), 'atp-runs', runId);

// 前两步故意用"人类描述"而不是页面原文，逼原生定位失败，验证 AI 兜底
const checked = validateCase({
  name: 'Midscene 兜底验证',
  baseUrl: server.baseUrl,
  steps: [
    { action: 'goto', url: '/fixture/' },
    { action: 'click', target: '页面工具栏里用于发起复勘的蓝色按钮' },
    { action: 'assert', target: '弹窗标题显示网规复勘', assert: { type: 'ai' } },
    { action: 'download', target: '导出复核表' },
    { action: 'assert', target: '复核表已导出', assert: { type: 'visible' } },
  ],
});

if (!checked.ok) {
  console.error('用例校验失败：', checked.errors);
  process.exit(1);
}

console.log(
  `provider=${provider.name}  model=${process.env.MIDSCENE_MODEL_NAME || '(默认)'}  ` +
    `baseUrl=${process.env.MIDSCENE_MODEL_BASE_URL || '(默认)'}\n`,
);

const record = await runCase(checked.value, {
  runId,
  runDir,
  provider,
  baseUrl: server.baseUrl,
});

await server.close();

for (const s of record.steps) {
  const mark = s.status === 'passed' ? '✔' : '✖';
  console.log(
    `${mark} ${String(s.index + 1).padStart(2, '0')} ${s.action.padEnd(8)} ` +
      `来源=${(s.resolution?.source || '-').padEnd(28)} ${s.durationMs}ms  ${s.target || s.url || ''}`,
  );
  if (s.error) console.log(`    └ ${s.error.message}`);
}

const report = buildReport(record);
console.log(
  `\n结果：${record.status} · ${record.summary.passed}/${record.summary.total} 通过 · ${record.durationMs}ms`,
);
if (report.attribution) console.log('归因：', report.attribution.label, '-', report.attribution.reason);

for (const s of record.steps.filter((x) => x.screenshot)) {
  const st = await fs.stat(path.join(runDir, path.basename(s.screenshot)));
  if (!st.size) throw new Error('截图为空：' + s.screenshot);
}
console.log(`截图目录：${runDir}`);

const aiTried = record.steps.filter((s) => (s.resolution?.source || '').includes('ai-action'));
const aiPassed = aiTried.filter((s) => s.status === 'passed');
console.log(
  `AI 参与步骤：${aiTried.length} 个` +
    (aiTried.length ? `（成功 ${aiPassed.length}）` : ''),
);
if (!aiTried.length) {
  console.log('（本次原生定位全部命中，没有触发 AI —— 用例描述可以换个说法再试）');
} else if (!aiPassed.length) {
  console.log('（模型调用本身失败了，看上面的报错和报告里的归因）');
}

process.exitCode = record.status === 'passed' ? 0 : 1;
