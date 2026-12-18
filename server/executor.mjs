/**
 * 执行层：把 DSL 步骤跑成结果，每一步都留截图和证据。
 *
 * 设计要点：
 *  - 定位和操作解耦：定位交给 locate.mjs（L0-L2），操作走 Playwright 原生 API
 *  - 每步都截图，失败的步骤也截（证明"当时页面长什么样"）
 *  - 只采集证据，不做判断：归因在 report.mjs 里单独做，方便以后换成 LLM
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { launchBrowser } from './browser.mjs';
import { existingAuthStatePath, isLoginPage } from './auth.mjs';
import { resolveTarget, resolveTargetSoft, LocateError } from './locate.mjs';

const pad = (n) => String(n).padStart(2, '0');

// 第三方埋点 / 监控类域名：它们挂了跟被测功能无关
const NOISE_URL_RE =
  /(tracking|analytics|sentry|beacon|log\.aliyuncs\.com|google-analytics|googletagmanager|umeng|doubleclick)/i;

/** 埋点/统计请求和导航取消（ERR_ABORTED）不算环境故障，不进入网络异常证据 */
export function isNoiseNetworkError({ url = '', error = '' } = {}) {
  return error === 'net::ERR_ABORTED' || NOISE_URL_RE.test(url);
}

function absoluteUrl(url, baseUrl) {
  if (/^https?:\/\//i.test(url)) return url;
  if (!baseUrl) throw new Error(`相对地址 "${url}" 需要先配置 baseUrl`);
  return new URL(url, baseUrl).toString();
}

function matchText(actual, expected, match = 'contains') {
  const a = String(actual ?? '');
  const e = String(expected ?? '');
  if (match === 'equals') return a.trim() === e.trim();
  if (match === 'regex') {
    try {
      return new RegExp(e).test(a);
    } catch {
      return false;
    }
  }
  return a.includes(e);
}

async function doAssert(page, step, { provider, timeout }) {
  const a = step.assert || {};
  const result = { type: a.type, expected: a.expected, actual: undefined, ok: false };

  switch (a.type) {
    case 'visible': {
      const hit = await resolveTarget(page, step, { provider, timeout });
      await hit.locator.waitFor({ state: 'visible', timeout });
      result.actual = 'visible';
      result.ok = true;
      return { result, resolution: hit };
    }
    case 'hidden': {
      const hit = await resolveTargetSoft(page, step, { provider, timeout });
      if (!hit) {
        result.actual = 'absent';
        result.ok = true;
        return { result };
      }
      try {
        await hit.locator.waitFor({ state: 'hidden', timeout });
        result.actual = 'hidden';
        result.ok = true;
      } catch {
        result.actual = 'still visible';
        result.ok = false;
      }
      return { result, resolution: hit };
    }
    case 'text': {
      let actual;
      let hit = null;
      if (step.target || step.locator) {
        hit = await resolveTarget(page, step, { provider, timeout });
        actual = (await hit.locator.innerText()).trim();
      } else {
        // 微前端（如 wujie）会在 shadow DOM 里再渲染一套 <body>，
        // 直接 locator('body').innerText() 会因 strict mode 命中多个元素而报错
        actual = (await page.locator('body').allInnerTexts()).join('\n').trim();
      }
      result.actual = actual.slice(0, 500);
      result.ok = matchText(actual, a.expected, a.match);
      return { result, resolution: hit };
    }
    case 'url': {
      const actual = page.url();
      result.actual = actual;
      result.ok = matchText(actual, a.expected, a.match || 'contains');
      return { result };
    }
    case 'value': {
      const hit = await resolveTarget(page, step, { provider, timeout });
      const actual = await hit.locator.inputValue();
      result.actual = actual;
      result.ok = matchText(actual, a.expected, a.match || 'equals');
      return { result, resolution: hit };
    }
    case 'ai': {
      if (typeof provider?.act !== 'function') {
        throw new Error('assert type "ai" 需要支持 act 的 provider（如 midscene），当前是 mock');
      }
      await provider.act(page, step, { timeout });
      result.actual = '通过';
      result.ok = true;
      return { result };
    }
    case 'count': {
      const hit = await resolveTarget(page, step, { provider, timeout });
      const actual = hit.count;
      result.actual = actual;
      result.ok = Number(actual) === Number(a.expected);
      return { result, resolution: hit };
    }
    default:
      result.actual = `未实现的断言类型 ${a.type}`;
      return { result };
  }
}

async function saveDownload(download, runDir) {
  const name = download.suggestedFilename() || `download-${Date.now()}`;
  const dir = path.join(runDir, 'downloads');
  await fs.mkdir(dir, { recursive: true });
  const dest = path.join(dir, name);
  await download.saveAs(dest);
  return { name, file: dest, relative: `downloads/${name}` };
}

/**
 * 跑一条用例。
 *
 * @param {object} caseObj 已通过 validateCase 的用例
 * @param {object} opts { runId, runDir, onStep, provider, browser, baseUrl }
 */
export async function runCase(caseObj, opts = {}) {
  const {
    runId,
    runDir,
    onStep,
    provider,
    baseUrl = caseObj.baseUrl,
    headless = true,
  } = opts;

  await fs.mkdir(runDir, { recursive: true });

  const startedAt = Date.now();
  const record = {
    runId,
    caseId: caseObj.caseId,
    caseName: caseObj.name,
    baseUrl,
    provider: provider?.name || 'none',
    status: 'running',
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    durationMs: 0,
    summary: { total: caseObj.steps.length, passed: 0, failed: 0, skipped: 0 },
    steps: [],
    consoleErrors: [],
    pageErrors: [],
    networkErrors: [],
    artifacts: {},
  };

  const ownBrowser = !opts.browser;
  const browser = opts.browser || (await launchBrowser({ headless }));
  // 被测系统需要登录时用保存的登录态（cookie + localStorage）：
  // 可以是 .auth/state.json 路径（npm run login），也可以是插件传来的 storageState 对象（已整理）
  const providedState = opts.storageState !== undefined ? opts.storageState : opts.authState;
  const authState = providedState !== undefined ? providedState : existingAuthStatePath();
  record.authState = !authState
    ? null
    : typeof authState === 'string'
      ? path.basename(authState)
      : 'extension';
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    ignoreHTTPSErrors: true,
    ...(authState ? { storageState: authState } : {}),
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') record.consoleErrors.push(msg.text().slice(0, 500));
  });
  page.on('pageerror', (err) => record.pageErrors.push(String(err.message).slice(0, 500)));
  page.on('requestfailed', (req) => {
    const url = req.url();
    const error = req.failure()?.errorText || 'failed';
    // 埋点/统计类请求、以及页面跳转时被浏览器取消的请求（ERR_ABORTED）不是环境故障，
    // 记进来会污染失败归因和页面证据。
    if (isNoiseNetworkError({ url, error })) return;
    record.networkErrors.push({
      url,
      method: req.method(),
      error,
    });
  });
  page.on('response', (res) => {
    if (res.status() >= 500) {
      record.networkErrors.push({ url: res.url(), method: res.request().method(), status: res.status() });
    }
  });

  const shot = async (name) => {
    const file = path.join(runDir, `${name}.png`);
    try {
      await page.screenshot({ path: file, fullPage: false });
      return `runs/${runId}/${name}.png`;
    } catch {
      return null;
    }
  };

  const emit = (stepRecord) => {
    record.steps.push(stepRecord);
    if (typeof onStep === 'function') {
      try {
        onStep(stepRecord, { ...record, steps: [...record.steps] });
      } catch {
        // 回调失败不影响执行
      }
    }
  };

  // 起始截图：证明"进来时页面是什么样"
  record.artifacts.initial = await shot('step-00');

  const stopOnFailure = caseObj.stopOnFailure !== false;

  try {
    for (const step of caseObj.steps) {
      const t0 = Date.now();
      const item = {
        index: step.index,
        action: step.action,
        target: step.target,
        note: step.note,
        status: 'passed',
        durationMs: 0,
        screenshot: null,
        resolution: null,
        assertion: null,
        error: null,
      };

      let handledByAi = false;
      try {
        if (step.mode === 'ai' && typeof provider?.act === 'function' && AI_ACTIONS.has(step.action)) {
          await runAiAction(page, step, provider, item, step.timeout);
          handledByAi = true;
        }

        if (!handledByAi) {
          switch (step.action) {
          case 'goto': {
            const url = absoluteUrl(step.url, baseUrl);
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: step.timeout });
            // SPA 首屏和登录鉴权重定向都是异步的，稍等一下再走下一步，避免点到骨架屏
            await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
            item.resolvedUrl = url;
            break;
          }
          case 'click': {
            const hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
            item.resolution = describeResolution(hit);
            await hit.locator.click({ timeout: step.timeout });
            break;
          }
          case 'hover': {
            const hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
            item.resolution = describeResolution(hit);
            await hit.locator.hover({ timeout: step.timeout });
            break;
          }
          case 'input': {
            const hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
            item.resolution = describeResolution(hit);
            await hit.locator.fill(String(step.value ?? ''), { timeout: step.timeout });
            break;
          }
          case 'select': {
            const hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
            item.resolution = describeResolution(hit);
            await hit.locator.selectOption(String(step.value ?? ''));
            break;
          }
          case 'press': {
            if (step.target || step.locator) {
              const hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
              item.resolution = describeResolution(hit);
              await hit.locator.press(step.key, { timeout: step.timeout });
            } else {
              await page.keyboard.press(step.key);
            }
            break;
          }
          case 'wait': {
            if (Number.isFinite(step.ms)) {
              await page.waitForTimeout(step.ms);
            } else {
              // 等元素出现：先用原生定位轮询（SPA 页面加载慢，不急着判失败也不白调模型），
              // 超时后再走一次带 AI 兜底的定位
              const deadline = Date.now() + step.timeout;
              let hit = await resolveTargetSoft(page, step);
              while (!hit && Date.now() < deadline) {
                await page.waitForTimeout(250);
                hit = await resolveTargetSoft(page, step);
              }
              if (!hit) hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
              item.resolution = describeResolution(hit);
              await hit.locator.waitFor({ state: 'visible', timeout: step.timeout });
            }
            break;
          }
          case 'download': {
            const expectDownload = page.waitForEvent('download', { timeout: step.timeout });
            if (step.target || step.locator) {
              const hit = await resolveTarget(page, step, { provider, timeout: step.timeout });
              item.resolution = describeResolution(hit);
              await hit.locator.click({ timeout: step.timeout });
            }
            const download = await expectDownload;
            item.download = await saveDownload(download, runDir);
            break;
          }
          case 'assert': {
            const { result, resolution } = await doAssert(page, step, {
              provider,
              timeout: step.timeout,
            });
            item.assertion = result;
            // AI 断言也要留下痕迹，否则报告里看起来像"这一步没走 AI"
            if (result.type === 'ai') {
              item.resolution = {
                source: `ai-action:${provider?.name || 'ai'}`,
                matchedBy: step.target || '',
                count: 1,
              };
            } else if (resolution) {
              item.resolution = describeResolution(resolution);
            }
            if (!result.ok) {
              item.status = 'failed';
              item.error = {
                name: 'AssertionError',
                message: `断言失败（${result.type}）：期望 ${JSON.stringify(result.expected)}，实际 ${JSON.stringify(result.actual)}`,
              };
            }
            break;
          }
          default:
            throw new Error(`未实现的 action: ${step.action}`);
          }
        }
      } catch (err) {
        // 页面停在登录页时不兜底：模型在登录页上也找不到业务元素，白花一次调用
        const onLogin = await isLoginPage(page);
        // 原生定位失败时，如果 provider 支持 act，就交给视觉模型兜底
        const canFallback =
          err instanceof LocateError &&
          !handledByAi &&
          !onLogin &&
          step.mode !== 'native' &&
          typeof provider?.act === 'function' &&
          AI_ACTIONS.has(step.action);

        if (canFallback) {
          try {
            await runAiAction(page, step, provider, item, step.timeout);
            item.resolution.source += '（原生定位未命中，AI 兜底）';
            item.status = 'passed';
          } catch (aiErr) {
            item.status = 'failed';
            item.error = {
              name: aiErr.name || 'Error',
              message: `原生定位失败后 AI 兜底也失败：${String(aiErr.message || aiErr).slice(0, 700)}`,
            };
          }
        } else if (onLogin) {
          item.status = 'failed';
          item.error = {
            name: 'LoginRequiredError',
            message: `页面停在登录页（${page.url()}），登录态缺失或已过期。先在项目目录执行 npm run login 登录一次，再重跑用例。`,
          };
        } else {
          item.status = 'failed';
          item.error = {
            name: err.name || 'Error',
            message: String(err.message || err).slice(0, 800),
          };
          if (err instanceof LocateError) {
            item.error.tried = err.tried;
            item.error.target = err.target;
          }
        }
      }

      if (item.status === 'failed') item.pageUrl = page.url();
      item.durationMs = Date.now() - t0;
      item.screenshot = step.screenshot === false ? null : await shot(`step-${pad(step.index + 1)}`);
      emit(item);

      if (item.status === 'failed' && stopOnFailure) {
        const rest = caseObj.steps.length - step.index - 1;
        if (rest > 0) record.summary.skipped = rest;
        break;
      }
    }

    record.artifacts.final = await shot('final');
  } finally {
    record.finishedAt = new Date().toISOString();
    record.durationMs = Date.now() - startedAt;
    record.summary.passed = record.steps.filter((s) => s.status === 'passed').length;
    record.summary.failed = record.steps.filter((s) => s.status === 'failed').length;
    record.status = record.summary.failed > 0 ? 'failed' : 'passed';

    await context.close().catch(() => {});
    if (ownBrowser) await browser.close().catch(() => {});
  }

  return record;
}

/** 标了 "mode": "ai" 的步骤，交给视觉模型直接操作 */
const AI_ACTIONS = new Set(['click', 'input', 'hover', 'assert', 'wait']);

async function runAiAction(page, step, provider, item, timeout) {
  // 先记下"这一步走过 AI"：模型调用失败时也要能看出来是 AI 那一段断的，而不是压根没调
  item.resolution = {
    source: `ai-action:${provider.name}`,
    matchedBy: step.target || step.action,
    count: 0,
  };
  await provider.act(page, step, { timeout });
  item.resolution.count = 1;
  if (step.action === 'assert') {
    item.assertion = { type: 'ai', expected: step.target, actual: '通过', ok: true };
  }
}

function describeResolution(hit) {
  if (!hit) return null;
  return {
    source: hit.source,
    matchedBy: hit.matchedBy,
    count: hit.count,
    learned: hit.learned,
  };
}
