/**
 * 浏览器解析：优先用 Playwright 自带的 Chromium，找不到就退回系统 Chrome。
 *
 * 内网/离线环境经常装不上 Playwright 的浏览器包，这一步能省掉一大类环境问题。
 * 也可以用 CHROMIUM_EXECUTABLE 显式指定。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';

const HOME = os.homedir();

function cachedChromium() {
  const bases = [
    path.join(HOME, 'Library/Caches/ms-playwright'), // macOS
    path.join(HOME, '.cache', 'ms-playwright'), // Linux
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright'), // Windows
  ];

  for (const base of bases) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d));
    } catch {
      continue;
    }
    dirs.sort().reverse();
    for (const d of dirs) {
      const candidates = [
        path.join(base, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(base, d, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(base, d, 'chrome-linux', 'chrome'),
        path.join(base, d, 'chrome-win', 'chrome.exe'),
      ];
      const hit = candidates.find((p) => fs.existsSync(p));
      if (hit) return hit;
    }
  }
  return null;
}

const SYSTEM_CANDIDATES =
  {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ],
    linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    win32: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ],
  }[process.platform] || [];

export function findBrowserExecutable() {
  const fromEnv = process.env.CHROMIUM_EXECUTABLE;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const cached = cachedChromium();
  if (cached) return cached;

  return SYSTEM_CANDIDATES.find((p) => fs.existsSync(p)) || null;
}

export async function launchBrowser({ headless = true, executablePath } = {}) {
  const exe = executablePath || findBrowserExecutable();
  return chromium.launch({
    headless,
    ...(exe ? { executablePath: exe } : {}),
  });
}
