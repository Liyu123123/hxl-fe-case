/**
 * UI 冒烟：真的点一遍前端，确认「载入示例 -> 执行 -> 出报告」在浏览器里成立。
 *
 *   PORT=4010 node scripts/ui-smoke.mjs
 *
 * 产出 runs/ui-verify.png，可直接看界面。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../server/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = `http://127.0.0.1:${process.env.PORT || 3999}`;

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(String(e)));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });

  await page.waitForSelector('#health .dot', { timeout: 10_000 });
  const healthText = (await page.locator('#health').innerText()).replace(/\n/g, ' | ');
  console.log('侧边栏状态：', healthText);

  // 载入示例
  await page.click('#btn-demo');
  await page.waitForFunction(
    () => document.querySelector('#compile-hint')?.textContent.includes('已载入示例'),
    { timeout: 10_000 },
  );
  const stepCount = await page.locator('#steps').inputValue();
  console.log('已载入示例，DSL 长度：', stepCount.length);

  // 执行
  await page.click('#btn-run');
  await page.waitForFunction(
    () => document.querySelector('.attribution') !== null,
    { timeout: 90_000 },
  );

  const status = await page.locator('#report .attribution h3').innerText();
  const metrics = await page.locator('#report .summary .metric .v').allInnerTexts();
  const shots = await page.locator('#report img.shot').count();
  console.log('报告状态：', status);
  console.log('指标：', metrics.join(' / '));
  console.log('报告截图数：', shots);

  await fs.mkdir(path.join(ROOT, 'runs'), { recursive: true });
  const out = path.join(ROOT, 'runs', 'ui-verify.png');
  await page.screenshot({ path: out, fullPage: false });
  console.log('界面截图：', out);

  if (consoleErrors.length) {
    console.log('控制台错误：', consoleErrors.slice(0, 5).join(' | '));
    process.exitCode = 1;
  } else {
    console.log('控制台无错误');
  }
} finally {
  await browser.close();
}
