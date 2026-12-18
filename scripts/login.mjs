/**
 * 登录一次被测系统，把登录态存到 .auth/state.json，执行用例时自动带上。
 *
 *   npm run login                              # 默认打开 https://gdp.ali-test.xlbsoft.com/
 *   npm run login -- https://other.example/    # 指定地址
 *
 * 会弹出一个可见的 Chromium 窗口，扫码 / 验证码 / 账号登录都行；
 * 检测到离开登录页后自动保存并关闭窗口。
 */
import fs from 'node:fs/promises';
import { launchBrowser } from '../server/browser.mjs';
import { authStatePath, ensureAuthDir, isLoginPage, resetAuthState } from '../server/auth.mjs';

const url = process.argv[2] || process.env.LOGIN_URL || 'https://gdp.ali-test.xlbsoft.com/';
const out = authStatePath();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 每次重新授权都先清空之前的授权数据，避免旧登录态残留
if (resetAuthState()) console.log('已清空之前的授权数据，准备重新授权…');

const browser = await launchBrowser({ headless: false });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  ignoreHTTPSErrors: true,
});
const page = await context.newPage();

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((err) => {
  console.warn('打开页面失败（可能是网络慢）：', err.message);
});

console.log(`已打开：${page.url()}`);
console.log('请在弹出的浏览器窗口里完成登录；检测到登录成功后会自动保存登录态并关闭窗口。');
console.log('（最多等待 5 分钟，直接关掉窗口也可以取消）');

const deadline = Date.now() + 5 * 60 * 1000;
let leftLoginAt = 0;
let closed = false;
page.on('close', () => {
  closed = true;
});

while (Date.now() < deadline && !closed) {
  await sleep(500);
  let cur = '';
  try {
    cur = page.url();
  } catch {
    closed = true;
    break;
  }
  if (cur && cur !== 'about:blank' && !(await isLoginPage(page))) {
    if (!leftLoginAt) leftLoginAt = Date.now();
    // 停留 2.5s 等登录后的 token 写入 localStorage，避免保存早了
    if (Date.now() - leftLoginAt >= 2500) break;
  } else {
    leftLoginAt = 0;
  }
}

let saved = false;
if (!closed) {
  const cur = page.url();
  if (!(await isLoginPage(page))) {
    ensureAuthDir();
    await context.storageState({ path: out, indexedDB: true });
    await fs.chmod(out, 0o600);
    saved = true;
    console.log(`登录成功：${cur}`);
    console.log(`登录态已保存：${out}`);
    console.log('现在可以关掉登录窗口，去平台执行用例了。');
  } else {
    console.log(`等待超时或未检测到登录成功，页面仍停在登录页：${cur}`);
  }
} else {
  console.log('窗口已关闭，未保存登录态。');
}

await context.close().catch(() => {});
await browser.close().catch(() => {});
process.exit(saved ? 0 : 1);
