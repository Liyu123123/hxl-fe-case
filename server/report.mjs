/**
 * 报告层：汇总 + 失败归因。
 *
 * 归因先用规则，把"是谁的问题"说清楚；以后可以换成 LLM，
 * 输入就是这份 record（截图 + 错误 + 网络 + 控制台），输出同一结构。
 */
import { isLoginUrl } from './auth.mjs';

const VERDICTS = {
  locator: {
    label: '定位问题',
    hint: '页面结构变了或用例描述有歧义。优先补 data-testid，其次改描述。',
  },
  environment: {
    label: '环境/接口问题',
    hint: '接口 5xx 或资源加载失败，先确认测试环境可用，再重跑。',
  },
  model: {
    label: 'AI 模型不可用',
    hint: '模型调用被拒：查 API Key、账户余额/配额和模型名。与被测页面无关，修好后重跑即可。',
  },
  assertion: {
    label: '断言未通过',
    hint: '看该步骤截图确认当时页面：如果前一步是 AI 兜底的点击/输入，很可能没点中目标（AI 兜底不做二次校验），建议给关键元素补稳定定位，或修正用例步骤顺序。',
  },
  auth: {
    label: '登录态缺失或已过期',
    hint: '被测系统把页面重定向到了登录页。先在 hxl-fe-case 目录执行 npm run login 登录一次（登录态存到 .auth/state.json），再重跑用例。',
  },
  product_bug: {
    label: '疑似产品缺陷',
    hint: '页面能打开、元素能找到，但结果不符合预期，需要研发确认。',
  },
  case_ambiguity: {
    label: '用例描述问题',
    hint: '步骤语义不清或缺少前置条件，需要人工修订用例。',
  },
  unknown: {
    label: '未归因',
    hint: '证据不足，需要人工看截图和 trace。',
  },
};

/**
 * @param {object} record runCase 的返回值
 * @returns {{verdict:string,label:string,reason:string,hint:string,evidence:string[],confidence:string}|null}
 */
export function attributeFailure(record) {
  const failed = record.steps.find((s) => s.status === 'failed');
  if (!failed) return null;

  const evidence = [];
  if (failed.error?.message) evidence.push(failed.error.message);
  if (failed.screenshot) evidence.push(`截图：${failed.screenshot}`);
  if (record.consoleErrors.length) evidence.push(`控制台报错 ${record.consoleErrors.length} 条`);
  if (record.networkErrors.length) evidence.push(`网络异常 ${record.networkErrors.length} 条`);

  const verdictOf = (verdict, reason, confidence = 'medium') => {
    const meta = VERDICTS[verdict];
    return { verdict, label: meta.label, reason, hint: meta.hint, evidence, confidence };
  };

  // 0. 模型侧拒绝：最该先说清楚，否则会被误读成"定位失败"
  const msg = failed.error?.message || '';
  if (/(AI call error|failed to call AI model|Arrearage|insufficient_quota|invalid[_ ]api[_ ]key|Access denied|Unauthorized)/i.test(msg)) {
    const model = /qwen[^\s)"']*/i.exec(msg)?.[0] || process.env.MIDSCENE_MODEL_NAME || '未知型号';
    const why = /Arrearage|欠费|overdue/i.test(msg)
      ? '账户欠费'
      : /Access denied|Unauthorized|invalid[_ ]api[_ ]key/i.test(msg)
        ? '鉴权被拒'
        : /quota/i.test(msg)
          ? '配额用尽'
          : '模型服务拒绝请求';
    return verdictOf(
      'model',
      `${model} 调用失败（${why}）。这不是用例或页面的问题，AI 兜底无法完成`,
      'high',
    );
  }

  // 1. 登录态：失败时页面停在登录页，后面所有"定位不到"其实都是没登录
  const failedUrl = failed.pageUrl || '';
  if (failed.error?.name === 'LoginRequiredError' || isLoginUrl(failedUrl)) {
    return verdictOf(
      'auth',
      `第 ${failed.index + 1} 步失败时页面停在登录页（${failedUrl}），登录态缺失或已过期`,
      'high',
    );
  }

  // 2. 定位失败：最明确
  if (failed.error?.name === 'LocateError' || /定位不到目标/.test(msg)) {
    return verdictOf(
      'locator',
      `第 ${failed.index + 1} 步找不到「${failed.target || ''}」，页面结构可能已变化`,
      'high',
    );
  }

  // 2. 接口 5xx / 请求失败
  const serverError = record.networkErrors.find((e) => e.status >= 500);
  if (serverError) {
    return verdictOf(
      'environment',
      `执行期间接口返回 ${serverError.status}：${serverError.url}`,
      'high',
    );
  }
  const failedRequest = record.networkErrors.find((e) => e.error);
  if (failedRequest) {
    return verdictOf(
      'environment',
      `请求失败：${failedRequest.method} ${failedRequest.url}（${failedRequest.error}）`,
    );
  }

  // 3. AI 自然语言断言不通过（midscene aiAssert 抛 Assertion failed）
  if (/Assertion\s*failed|aiAssert/i.test(msg)) {
    const reason = (/Reason:\s*([\s\S]+)/.exec(msg)?.[1] || '').trim().slice(0, 200);
    return verdictOf(
      'assertion',
      `第 ${failed.index + 1} 步 AI 断言未通过${reason ? `：${reason}` : ''}`,
      'medium',
    );
  }

  // 4. 原生断言不通过且页面无异常 -> 大概率功能有问题
  if (failed.error?.name === 'AssertionError') {
    if (record.consoleErrors.length || record.pageErrors.length) {
      return verdictOf(
        'product_bug',
        `断言不通过，同时页面有 ${record.consoleErrors.length + record.pageErrors.length} 条 JS 报错`,
        'medium',
      );
    }
    return verdictOf(
      'product_bug',
      `第 ${failed.index + 1} 步断言不通过：${failed.error.message}`,
      'medium',
    );
  }

  // 5. 页面直接打不开
  if (/net::ERR|Timeout|超过|timed out/i.test(failed.error?.message || '')) {
    return verdictOf('environment', `执行超时或页面无法访问：${failed.error.message}`);
  }

  return verdictOf('unknown', `第 ${failed.index + 1} 步执行异常：${failed.error?.message || '未知'}`);
}

/** 给前端用的报告摘要，附上所有截图坐标，方便一次拉完 */
export function buildReport(record) {
  const failedStep = record.steps.find((s) => s.status === 'failed') || null;
  return {
    ...record,
    attribution: record.status === 'passed' ? null : attributeFailure(record),
    failedStepIndex: failedStep ? failedStep.index : null,
    screenshots: [
      record.artifacts.initial,
      ...record.steps.map((s) => s.screenshot),
      record.artifacts.final,
    ].filter(Boolean),
  };
}
