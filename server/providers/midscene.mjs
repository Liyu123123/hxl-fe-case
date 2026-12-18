/**
 * Midscene provider —— 真实 AI 层，接 Qwen-VL / 豆包 / UI-TARS 等视觉模型。
 *
 * 配置（放 .env，已 gitignore）：
 *   MIDSCENE_MODEL_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
 *   MIDSCENE_MODEL_API_KEY=sk-...
 *   MIDSCENE_MODEL_NAME=qwen3.7-plus
 *   MIDSCENE_MODEL_FAMILY=qwen3
 *   AI_PROVIDER=midscene
 *
 * 两种用法：
 *   locate()  —— 只定位，点击/输入仍走 Playwright（默认路径，证据链完整）
 *   act()     —— 步骤标了 "mode": "ai" 时直接用 aiTap/aiInput/aiAssert，
 *                适合地图、Canvas 这类 DOM 里拿不到语义的页面
 *
 * 注意：Midscene 版本迭代较快，aiLocate / aiInput 的入参与返回形态可能变化。
 * 装好后先跑 `npm run probe` 打印真实形态，再按需调整本文件。
 */

import { createMockProvider } from './mock.mjs';

/**
 * 入口顺序很重要：
 * `@midscene/web/playwright` 会连带加载 ai-fixture，需要 peer 依赖 @playwright/test；
 * 我们只用 Agent，所以优先走 /playwright/agent 这个窄入口，省掉那个 peer。
 */
const ENTRYPOINTS = [
  '@midscene/web/playwright/agent',
  '@midscene/web/playwright',
  '@midscene/web',
];

// 每个 page 一个 Agent：之前用了全局单例，第一次运行结束 context 关闭后，
// 后续运行还会复用指向已关闭页面的 Agent，AI 调用直接报 "Target page ... has been closed"
const agents = new WeakMap();

/** 按 ENTRYPOINTS 顺序试导入，返回第一个能加载的模块和它的入口名 */
async function importFirstAvailable() {
  let lastErr;
  for (const spec of ENTRYPOINTS) {
    try {
      return { mod: await import(spec), entry: spec, lastErr: null };
    } catch (err) {
      lastErr = err;
    }
  }
  return { mod: null, entry: null, lastErr };
}

/**
 * 给 /api/health 用：判断"包能不能加载"，必须和 loadAgent 走同一组入口。
 * 早先这里直接 import '@midscene/web/playwright'，那个入口需要 @playwright/test peer，
 * 我们刻意没装，于是明明跑得通也一直显示"未安装"。
 */
export async function detectMidscene() {
  const { mod, entry, lastErr } = await importFirstAvailable();
  if (!mod) {
    return {
      installed: false,
      entry: null,
      error: `${lastErr?.code || ''} ${lastErr?.message || ''}`.trim().slice(0, 300),
    };
  }
  const hasAgent = typeof (mod.PlaywrightAgent || mod.Agent || mod.default) === 'function';
  return {
    installed: hasAgent,
    entry,
    error: hasAgent ? null : '入口可加载但没导出 PlaywrightAgent，版本可能不匹配',
  };
}

async function loadAgent(page, options = {}) {
  const existing = agents.get(page);
  if (existing) return existing;

  const { mod, lastErr } = await importFirstAvailable();

  if (!mod) {
    const needsPlaywrightTest =
      lastErr?.code === 'ERR_MODULE_NOT_FOUND' && /@playwright\/test/.test(lastErr.message);
    throw new Error(
      needsPlaywrightTest
        ? '缺少 peer 依赖 @playwright/test，执行 `npm install @playwright/test` 后重试。'
        : `加载 @midscene/web 失败：${lastErr?.code || ''} ${lastErr?.message || ''}。` +
            '可先把 AI_PROVIDER 设为 mock 离线验证。',
    );
  }

  const Agent = mod.PlaywrightAgent || mod.Agent || mod.default;
  if (typeof Agent !== 'function') {
    throw new Error('@midscene/web 未导出 PlaywrightAgent，请核对版本');
  }

  const agent = new Agent(page, options.midsceneOptions || {});
  agents.set(page, agent);
  return agent;
}

const AGENT_METHODS = [
  'aiTap',
  'aiInput',
  'aiHover',
  'aiAssert',
  'aiWaitFor',
  'aiLocate',
  'aiAction',
];

const DEFAULT_AI_ASSERT_TIMEOUT = 30_000;
const AI_ASSERT_CHECK_INTERVAL = 3000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function assertStatement(target) {
  // target 本身已经是句子的（含"显示/可见/存在/为/包含"），直接交给模型判断；
  // 只是名词的，补一个"可见"再问
  const text = String(target || '').trim();
  const isStatement = /(显示|可见|存在|不可见|包含|是|为|有)/.test(text);
  return isStatement ? text : `${text} 可见`;
}

/**
 * AI 断言轮询等待：Midscene 的 aiAssert 只截一次图就下结论，页面还在加载时
 * 会立刻误判失败；aiWaitFor 会在 timeoutMs 内每隔 checkIntervalMs 重新检查一次。
 */
export async function waitForAiAssert(agent, statement, { timeout, interval } = {}) {
  const timeoutMs =
    Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_AI_ASSERT_TIMEOUT;
  const intervalMs =
    Number.isFinite(interval) && interval > 0 ? interval : AI_ASSERT_CHECK_INTERVAL;
  if (typeof agent.aiWaitFor === 'function') {
    try {
      await agent.aiWaitFor(statement, {
        timeoutMs,
        checkIntervalMs: Math.min(intervalMs, timeoutMs),
      });
      return;
    } catch (err) {
      const detail = String(err?.message || err || '').trim();
      // 超时类错误统一成 "Assertion failed"，报告归因才能识别成 AI 断言未通过
      if (/waitFor timeout/i.test(detail)) {
        const reason = detail.replace(/^waitFor timeout:\s*/i, '').trim() || detail;
        throw new Error(
          `Assertion failed（AI 断言等待 ${Math.round(timeoutMs / 1000)} 秒仍未通过）\nReason: ${reason}`,
        );
      }
      throw err;
    }
  }

  // 兼容没有 aiWaitFor 的旧版 Midscene：手动轮询 aiAssert
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  for (;;) {
    try {
      await agent.aiAssert(statement);
      return;
    } catch (err) {
      lastErr = err;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(intervalMs, remaining));
    }
  }
  throw lastErr || new Error(`Assertion failed：AI 断言等待 ${Math.round(timeoutMs / 1000)} 秒仍未通过`);
}

export function createMidsceneProvider(options = {}) {
  return {
    name: 'midscene',

    /**
     * 刻意不实现 locate()。
     *
     * Qwen 这条链路里 aiLocate 只返回 { rect, center, dpr } 坐标，拿不到 Locator，
     * 没法交给 Playwright 做原生 click/fill。所以定位链的 L2 直接放弃，
     * 由执行器在原生定位失败时调用 act()，一次 aiTap 完成"定位 + 点击"，还省一次模型调用。
     */

    /** 直接由 AI 执行动作：适合视觉型页面 */
    async act(page, step, { timeout } = {}) {
      const agent = await loadAgent(page, options);
      const timeoutOpt = Number.isFinite(timeout) ? { timeout } : {};

      switch (step.action) {
        case 'click':
          return agent.aiTap(step.target, timeoutOpt);
        case 'hover':
          return typeof agent.aiHover === 'function'
            ? agent.aiHover(step.target, timeoutOpt)
            : agent.aiTap(step.target, timeoutOpt);
        case 'input':
          // 旧版本签名是 aiInput(value, target)，新版本若反过来会在 probe 里暴露
          return agent.aiInput(String(step.value ?? ''), step.target, timeoutOpt);
        case 'assert':
          return waitForAiAssert(agent, assertStatement(step.target), { timeout });
        case 'wait':
          return agent.aiWaitFor(step.target, {
            timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 15_000,
          });
        default:
          throw new Error(`act 不支持 action=${step.action}`);
      }
    },
  };
}

function describeShape(v) {
  if (v === null || v === undefined) return String(v);
  if (typeof v !== 'object') return typeof v;
  const keys = Object.keys(v).slice(0, 8);
  const hasCount = typeof v.count === 'function' ? ',count()' : '';
  return `{${keys.join(',')}${hasCount}}`;
}

/**
 * 根据环境变量选择 provider。默认 mock，保证骨架开箱即用。
 */
export function createProvider({ mode } = {}) {
  const wanted = mode || process.env.AI_PROVIDER || 'mock';
  if (wanted === 'midscene') return createMidsceneProvider();
  return createMockProvider();
}
