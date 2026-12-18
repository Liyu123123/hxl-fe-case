/**
 * 登录一次坚果平台，把页面 localStorage 里的 token 存到 .auth/nut.json，
 * 之后平台就可以用这个 token 调坚果接口拉取测试用例。
 *
 *   npm run nut-login                                  # 默认打开建店申请用例仓库链接
 *   npm run nut-login -- https://nut.xlbsoft.com/case/repo?id=1482118
 *
 * 会弹出一个可见的 Chromium 窗口，完成飞书/账号登录后自动读取 token 并保存。
 */
import { launchBrowser } from '../server/browser.mjs';
import { NUT_DEFAULT_LINK, resetNutToken, saveNutToken } from '../server/nut.mjs';

const url = process.argv[2] || process.env.NUT_LOGIN_URL || NUT_DEFAULT_LINK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 每次重新授权都先清空之前的坚果授权数据，避免旧 token 残留
if (resetNutToken()) console.log('已清空之前的坚果授权数据，准备重新授权…');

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
console.log('请在弹出的浏览器窗口里完成坚果平台登录；检测到登录态后会自动保存并关闭窗口。');
console.log('（最多等待 5 分钟，直接关掉窗口也可以取消）');

const deadline = Date.now() + 5 * 60 * 1000;
let token = '';

async function readTokenFromPages() {
  for (const p of context.pages()) {
    let host = '';
    try {
      host = new URL(p.url()).hostname;
    } catch {
      continue;
    }
    if (!/(^|\.)xlbsoft\.com$/i.test(host) || !/^nut\./i.test(host)) continue;
    try {
      const t = await p.evaluate(() => {
        try {
          return localStorage.getItem('token') || '';
        } catch {
          return '';
        }
      });
      if (t) return t;
    } catch {
      // 页面跳转中，下一次再试
    }
  }
  return '';
}

while (Date.now() < deadline) {
  await sleep(500);
  if (!context.pages().length) break;
  token = await readTokenFromPages();
  if (token) break;
}

let saved = false;
if (token) {
  const file = saveNutToken(token);
  saved = true;
  console.log(`登录成功，坚果 token 已保存：${file}`);
  console.log('现在可以关掉登录窗口，去平台用「坚果导入」粘贴用例链接了。');
} else {
  console.log('等待超时或窗口已关闭，未获取到坚果登录态。');
}

await context.close().catch(() => {});
await browser.close().catch(() => {});
process.exit(saved ? 0 : 1);
