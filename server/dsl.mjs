/**
 * DSL：平台的地基。
 *
 * 原则：AI 不直接生成代码，只生成这个结构。结构可校验、可审核、可缓存、可回放。
 * 后续换成任何执行引擎，上层用例都不用改。
 */

export const STEP_ACTIONS = [
  'goto',
  'click',
  'input',
  'press',
  'wait',
  'assert',
  'download',
  'hover',
  'select',
];

export const ASSERT_TYPES = [
  'visible',
  'hidden',
  'text',
  'url',
  'value',
  'count',
  'download',
  // 自然语言断言，交给视觉模型判断（如"弹窗标题显示网规复勘"）
  'ai',
];

const DEFAULT_TIMEOUT = 10_000;
// 自然语言（AI）断言需要轮询等待页面渲染完成，默认给更长的等待时间
const DEFAULT_AI_ASSERT_TIMEOUT = 30_000;

const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const hasTarget = (s) => isNonEmptyString(s.target) || (s.locator && typeof s.locator === 'object');

/**
 * 校验并规范化单条步骤。
 * 返回 { step, errors, warnings }，不抛异常，方便一次性收集所有问题。
 */
export function normalizeStep(raw, index) {
  const errors = [];
  const warnings = [];
  const label = `第 ${index + 1} 步`;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { step: null, errors: [`${label}：步骤必须是对象`], warnings };
  }

  const action = raw.action;
  if (!isNonEmptyString(action)) {
    return { step: null, errors: [`${label}：缺少 action`], warnings };
  }
  if (raw.mode !== undefined && !['native', 'ai'].includes(raw.mode)) {
    return {
      step: null,
      errors: [`${label}：mode 只能是 native 或 ai，实际 "${raw.mode}"`],
      warnings,
    };
  }
  if (!STEP_ACTIONS.includes(action)) {
    return {
      step: null,
      errors: [`${label}：未知 action "${action}"，可选 ${STEP_ACTIONS.join(' / ')}`],
      warnings,
    };
  }

  const isAiAssert =
    action === 'assert' &&
    raw.assert &&
    typeof raw.assert === 'object' &&
    raw.assert.type === 'ai';
  const step = {
    index,
    action,
    target: isNonEmptyString(raw.target) ? raw.target.trim() : undefined,
    locator: raw.locator && typeof raw.locator === 'object' ? raw.locator : undefined,
    value: raw.value === undefined ? undefined : raw.value,
    url: raw.url,
    key: raw.key,
    ms: raw.ms,
    assert: raw.assert,
    timeout: Number.isFinite(raw.timeout)
      ? raw.timeout
      : isAiAssert
        ? DEFAULT_AI_ASSERT_TIMEOUT
        : DEFAULT_TIMEOUT,
    screenshot: raw.screenshot !== false,
    // 三态：undefined = 先走原生、失败再 AI 兜底；ai = 直接交给视觉模型；native = 只用原生
    mode: raw.mode,
    note: isNonEmptyString(raw.note) ? raw.note.trim() : undefined,
    raw: raw.raw,
  };

  switch (action) {
    case 'goto':
      if (!isNonEmptyString(step.url)) errors.push(`${label}：goto 需要 url`);
      break;
    case 'click':
    case 'hover':
      if (!hasTarget(step)) errors.push(`${label}：${action} 需要 target 或 locator`);
      break;
    case 'input':
      if (!hasTarget(step)) errors.push(`${label}：input 需要 target 或 locator`);
      if (step.value === undefined) errors.push(`${label}：input 需要 value`);
      break;
    case 'select':
      if (!hasTarget(step)) errors.push(`${label}：select 需要 target 或 locator`);
      if (step.value === undefined) errors.push(`${label}：select 需要 value`);
      break;
    case 'press':
      if (!isNonEmptyString(step.key)) errors.push(`${label}：press 需要 key`);
      break;
    case 'wait':
      if (!Number.isFinite(step.ms) && !hasTarget(step)) {
        errors.push(`${label}：wait 需要 ms 或 target`);
      }
      break;
    case 'download':
      // target 可选：不填则等待页面自行触发的下载
      break;
    case 'assert': {
      const a = step.assert;
      if (!a || typeof a !== 'object') {
        errors.push(`${label}：assert 需要 assert 对象`);
        break;
      }
      if (!ASSERT_TYPES.includes(a.type)) {
        errors.push(`${label}：未知断言类型 "${a.type}"，可选 ${ASSERT_TYPES.join(' / ')}`);
        break;
      }
      if (['visible', 'hidden', 'value', 'count', 'ai'].includes(a.type) && !hasTarget(step)) {
        errors.push(`${label}：${a.type} 断言需要 target 或 locator`);
      }
      if (['text', 'url', 'value', 'count'].includes(a.type) && a.expected === undefined) {
        errors.push(`${label}：${a.type} 断言需要 assert.expected`);
      }
      if (a.match && !['contains', 'equals', 'regex'].includes(a.match)) {
        warnings.push(`${label}：assert.match "${a.match}" 未识别，按 contains 处理`);
      }
      if (a.type === 'text' && !hasTarget(step)) {
        warnings.push(`${label}：text 断言建议显式指定 target，否则默认取 body`);
      }
      break;
    }
    default:
      break;
  }

  return { step, errors, warnings };
}

/**
 * 校验整条用例。
 */
export function validateCase(input) {
  const errors = [];
  const warnings = [];

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['用例必须是对象'], warnings, value: null };
  }

  const name = isNonEmptyString(input.name) ? input.name.trim() : '';
  if (!name) errors.push('缺少用例名称 name');

  if (input.baseUrl !== undefined && typeof input.baseUrl !== 'string') {
    errors.push('baseUrl 必须是字符串');
  }

  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    errors.push('steps 必须是非空数组');
  }

  const steps = [];
  if (Array.isArray(input.steps)) {
    input.steps.forEach((raw, i) => {
      const { step, errors: e, warnings: w } = normalizeStep(raw, i);
      errors.push(...e);
      warnings.push(...w);
      if (step) steps.push(step);
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, value: null };
  }

  return {
    ok: true,
    errors,
    warnings,
    value: {
      caseId: isNonEmptyString(input.caseId) ? input.caseId.trim() : `case_${Date.now()}`,
      name,
      description: typeof input.description === 'string' ? input.description : '',
      baseUrl: (input.baseUrl || '').trim(),
      steps,
      stopOnFailure: input.stopOnFailure !== false,
      source: input.source || 'manual',
      createdAt: input.createdAt || new Date().toISOString(),
    },
  };
}
