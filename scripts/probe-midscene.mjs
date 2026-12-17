/**
 * 探针：确认 Qwen/Midscene 真的连通，并打印 aiLocate 的实际返回形态。
 *
 *   npm run probe
 *
 * 需要 .env 里有 MIDSCENE_MODEL_*，且已 npm install @midscene/web。
 */
import { launchBrowser } from '../server/browser.mjs';
import { startStaticServer } from './serve-fixture.mjs';

const REQUIRED = [
  'MIDSCENE_MODEL_BASE_URL',
  'MIDSCENE_MODEL_API_KEY',
  'MIDSCENE_MODEL_NAME',
  'MIDSCENE_MODEL_FAMILY',
];

const missing = REQUIRED.filter((k) => !process.env[k]);
if (missing.length) {
  console.error('缺少环境变量：', missing.join(', '));
  console.error('请在 ai-test-platform/.env 里配置，或用 `node --env-file=.env scripts/probe-midscene.mjs` 运行。');
  process.exit(1);
}

console.log('模型配置：');
for (const k of REQUIRED) {
  const v = process.env[k];
  console.log(`  ${k} = ${k.includes('KEY') ? v.slice(0, 6) + '***' + v.slice(-4) : v}`);
}

const ENTRYPOINTS = [
  '@midscene/web/playwright/agent',
  '@midscene/web/playwright',
  '@midscene/web',
];

let mod;
let lastErr;
for (const spec of ENTRYPOINTS) {
  try {
    mod = await import(spec);
    console.log(`入口：${spec}`);
    break;
  } catch (err) {
    lastErr = err;
  }
}

if (!mod) {
  if (lastErr?.code === 'ERR_MODULE_NOT_FOUND' && /@playwright\/test/.test(lastErr.message)) {
    console.error('\n缺少 peer 依赖 @playwright/test，执行：npm install @playwright/test');
  } else if (lastErr?.code === 'ERR_MODULE_NOT_FOUND') {
    console.error('\n未安装 @midscene/web，执行：npm install --no-audit');
    console.error(`（实际报错：${lastErr.message.split('\n')[0]}）`);
  } else if (lastErr?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
    console.error('\n包装上了，但导出路径不对：', lastErr.message);
  } else {
    console.error('\n加载 @midscene/web 失败：', lastErr?.message || lastErr);
  }
  process.exit(1);
}

const Agent = mod.PlaywrightAgent || mod.Agent || mod.default;
const agentProto = Agent?.prototype || {};
const methods = [
  'aiTap',
  'aiInput',
  'aiHover',
  'aiAssert',
  'aiWaitFor',
  'aiLocate',
  'aiAction',
  'aiQuery',
  'ai',
];
console.log('\n可用方法：', methods.filter((m) => typeof agentProto[m] === 'function').join(', ') || '(未识别)');

const server = await startStaticServer();
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

try {
  await page.goto(`${server.baseUrl}/fixture/`);
  const agent = new Agent(page, {});

  console.log('\n[1] aiLocate("网规复勘按钮") …');
  try {
    const r = await agent.aiLocate('网规复勘按钮');
    const shape = r === null ? 'null' : typeof r === 'string' ? r : `{${Object.keys(r).join(',')}}`;
    console.log('    返回形态：', shape);
    if (r?.locator) console.log('    r.locator 是 Locator：', typeof r.locator.count === 'function');
  } catch (err) {
    console.log('    aiLocate 失败：', err.message);
  }

  console.log('\n[2] aiTap("网规复勘按钮") …');
  await agent.aiTap('网规复勘按钮');
  const modalOpen = await page.locator('#modal.open').count();
  console.log('    弹窗已打开：', modalOpen > 0);

  console.log('\n[3] aiAssert("弹窗中有「导出复核表」按钮") …');
  await agent.aiAssert('弹窗中有「导出复核表」按钮');
  console.log('    断言通过');

  console.log('\n探针通过：Midscene 与 Qwen 已连通。');
} catch (err) {
  console.error('\n探针失败：', err.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
