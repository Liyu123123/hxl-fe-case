/**
 * 插件内报告层：汇总 + 失败归因。
 * 与 server/report.mjs 的归因规则保持一致，只是提示语针对「插件内执行」调整。
 */
import { isLoginUrl } from './lib.js';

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
    hint: '模型调用被拒或无法访问：查 API Key、账户余额/配额、模型名，以及是否已授权插件访问该模型站点。与被测页面无关，修好后重跑即可。',
  },
  assertion: {
    label: '断言未通过',
    hint: '看该步骤截图确认当时页面：如果是自然语言断言，确认模型判断依据是否充分；必要时把断言改成更明确的文本/可见断言。',
  },
  auth: {
    label: '登录态缺失或已过期',
    hint: '被测系统把页面重定向到了登录页。先在测试环境标签页登录一次，再重跑用例。',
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
    hint: '证据不足，需要人工看截图。',
  },
};

/**
 * @param {object} record runCase 的返回值
 */
export function attributeFailure(record) {
  const failed = record.steps.find((s) => s.status === 'failed');
  if (!failed) return null;

  const evidence = [];
  if (failed.error?.message) evidence.push(failed.error.message);
  if (failed.screenshot) evidence.push('已保存失败步骤截图');
  if (record.consoleErrors?.length) evidence.push(`控制台报错 ${record.consoleErrors.length} 条`);
  if (record.networkErrors?.length) evidence.push(`网络异常 ${record.networkErrors.length} 条`);

  const verdictOf = (verdict, reason, confidence = 'medium') => {
    const meta = VERDICTS[verdict];
    return { verdict, label: meta.label, reason, hint: meta.hint, evidence, confidence };
  };

  const msg = failed.error?.message || '';

  // 0. 模型侧问题
  if (
    failed.error?.name === 'AIError' ||
    /(AI call error|failed to call AI model|Arrearage|insufficient_quota|invalid[_ ]api[_ ]key|Access denied|Unauthorized|无法访问模型接口|模型接口返回)/i.test(
      msg,
    )
  ) {
    const why = /Arrearage|欠费|overdue/i.test(msg)
      ? '账户欠费'
      : /Access denied|Unauthorized|invalid[_ ]api[_ ]key/i.test(msg)
        ? '鉴权被拒'
        : /quota/i.test(msg)
          ? '配额用尽'
          : /无法访问模型接口/.test(msg)
            ? '无法访问模型接口（检查网络或站点访问权限）'
            : '模型服务拒绝请求';
    return verdictOf('model', `模型调用失败（${why}）`, 'high');
  }

  // 1. 登录态
  const failedUrl = failed.pageUrl || '';
  if (failed.error?.name === 'LoginRequiredError' || isLoginUrl(failedUrl)) {
    return verdictOf(
      'auth',
      `第 ${failed.index + 1} 步失败时页面停在登录页（${failedUrl}），登录态缺失或已过期`,
      'high',
    );
  }

  // 2. 定位失败
  if (failed.error?.name === 'LocateError' || /定位不到目标/.test(msg)) {
    return verdictOf(
      'locator',
      `第 ${failed.index + 1} 步找不到「${failed.target || ''}」，页面结构可能已变化`,
      'high',
    );
  }

  // 3. 接口 5xx / 请求失败
  const serverError = (record.networkErrors || []).find((e) => e.status >= 500);
  if (serverError) {
    return verdictOf('environment', `执行期间接口返回 ${serverError.status}：${serverError.url}`, 'high');
  }
  const failedRequest = (record.networkErrors || []).find((e) => e.error);
  if (failedRequest) {
    return verdictOf('environment', `请求失败：${failedRequest.method} ${failedRequest.url}（${failedRequest.error}）`);
  }

  // 4. 自然语言断言不通过
  if (failed.error?.name === 'AIAssertionError' || /Assertion\s*failed|aiAssert/.test(msg)) {
    return verdictOf('assertion', `第 ${failed.index + 1} 步 AI 断言未通过${msg ? `：${msg.slice(0, 200)}` : ''}`, 'medium');
  }

  // 5. 原生断言不通过且页面无异常 -> 大概率功能有问题
  if (failed.error?.name === 'AssertionError') {
    if (record.consoleErrors?.length || record.pageErrors?.length) {
      return verdictOf(
        'product_bug',
        `断言不通过，同时页面有 ${record.consoleErrors.length + record.pageErrors.length} 条 JS 报错`,
        'medium',
      );
    }
    return verdictOf('product_bug', `第 ${failed.index + 1} 步断言不通过：${failed.error.message}`, 'medium');
  }

  // 6. 页面打不开 / 超时
  if (/net::ERR|Timeout|超过|timed out/i.test(msg)) {
    return verdictOf('environment', `执行超时或页面无法访问：${msg}`);
  }

  return verdictOf('unknown', `第 ${failed.index + 1} 步执行异常：${msg || '未知'}`);
}

/** 给弹窗用的报告摘要，附上所有截图 */
export function buildReport(record) {
  const failedStep = record.steps.find((s) => s.status === 'failed') || null;
  return {
    ...record,
    attribution: record.status === 'passed' ? null : attributeFailure(record),
    failedStepIndex: failedStep ? failedStep.index : null,
    screenshots: [
      record.artifacts?.initial,
      ...record.steps.map((s) => s.screenshot),
      record.artifacts?.final,
    ].filter(Boolean),
  };
}
