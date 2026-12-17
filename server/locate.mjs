/**
 * 定位层：四级定位链。
 *
 *   L0 显式 locator（testId / css / role+name）  —— 最稳、最快、免费
 *   L1 精确文本 / role / placeholder / label
 *   L2 AI 定位（mock 走模糊启发式，midscene 走视觉模型）
 *   L3 失败，交给报告和归因
 *
 * 定位成功后尝试"降级回写"：如果目标元素带 data-testid / aria-label，
 * 把答案记进 learned，下次就能走 L0，不再调 AI。
 */

export class LocateError extends Error {
  constructor(message, { target, tried } = {}) {
    super(message);
    this.name = 'LocateError';
    this.target = target;
    this.tried = tried || [];
  }
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 从自然语言描述里提取候选文本，按可信度排序。
 * "左侧菜单中的「调优地图」" -> ["调优地图", "左侧菜单中的调优地图"]
 */
export function candidatesFor(target) {
  const raw = String(target || '').trim();
  if (!raw) return [];
  const out = [];

  const quoted = raw.match(/[「『《"“']([^」』》"”']+)[」』》"”']/);
  if (quoted) out.push(quoted[1].trim());

  // 去掉常见控件后缀
  const noSuffix = raw
    .replace(/[「」『』《》"“”'‘’]/g, '')
    .replace(/(按钮|按键|菜单项|菜单|链接|输入框|文本框|下拉框|复选框|页签|标签页)\s*$/, '')
    .trim();
  if (noSuffix) out.push(noSuffix);

  // 取 "的" / "中的" / "里的" 之后的部分
  const parts = raw.split(/中的|里的|的/);
  if (parts.length > 1) {
    const last = parts[parts.length - 1].replace(/[「」『』《》"“”'‘’]/g, '').trim();
    if (last) out.push(last);
  }

  return [...new Set(out.filter(Boolean))];
}

async function usable(locator) {
  try {
    const count = await locator.count();
    if (count === 0) return null;
    return { locator: count > 1 ? locator.first() : locator, count };
  } catch {
    return null;
  }
}

/** 尝试从命中的元素上读取稳定的定位信息 */
async function learnFrom(locator) {
  try {
    return await locator.evaluate((el) => {
      const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id') || '';
      const label =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        (el.textContent || '').trim().slice(0, 40);
      const role = el.getAttribute('role') || el.tagName.toLowerCase();
      return { testId: testId || undefined, role, name: label || undefined };
    });
  } catch {
    return undefined;
  }
}

/** L0：步骤里显式声明的 locator */
async function byExplicitLocator(page, locator) {
  if (!locator) return null;

  if (locator.testId) {
    const hit = await usable(page.getByTestId(locator.testId));
    if (hit) return { ...hit, matchedBy: `testId=${locator.testId}` };
  }
  if (locator.css) {
    const hit = await usable(page.locator(locator.css));
    if (hit) return { ...hit, matchedBy: `css=${locator.css}` };
  }
  if (locator.role && locator.name) {
    const hit = await usable(
      page.getByRole(locator.role, { name: locator.name, exact: locator.exact !== false }),
    );
    if (hit) return { ...hit, matchedBy: `role=${locator.role}[name="${locator.name}"]` };
  }
  if (locator.text) {
    const hit = await usable(page.getByText(locator.text, { exact: locator.exact !== false }));
    if (hit) return { ...hit, matchedBy: `text=${locator.text}` };
  }
  return null;
}

/** L1：用描述文本做精确匹配 */
async function byExactText(page, candidates) {
  for (const c of candidates) {
    for (const role of ['button', 'link', 'menuitem', 'tab', 'option']) {
      const hit = await usable(page.getByRole(role, { name: c, exact: true }));
      if (hit) return { ...hit, matchedBy: `role=${role}[name="${c}" exact]` };
    }
    for (const [label, factory] of [
      [`text="${c}"`, () => page.getByText(c, { exact: true })],
      [`placeholder="${c}"`, () => page.getByPlaceholder(c, { exact: true })],
      [`label="${c}"`, () => page.getByLabel(c, { exact: true })],
    ]) {
      const hit = await usable(factory());
      if (hit) return { ...hit, matchedBy: label };
    }
  }
  return null;
}

/**
 * 主入口。
 * @returns {Promise<{locator, source, matchedBy, count, learned}>}
 */
export async function resolveTarget(page, step, { provider, timeout = 10_000 } = {}) {
  const target = step.target || '';
  const candidates = candidatesFor(target || (step.locator?.text ?? ''));
  const tried = [];

  // L0
  const explicit = await byExplicitLocator(page, step.locator);
  if (explicit) {
    return { ...explicit, source: 'explicit', learned: await learnFrom(explicit.locator) };
  }
  tried.push('explicit');

  // L1
  if (candidates.length) {
    const exact = await byExactText(page, candidates);
    if (exact) {
      return { ...exact, source: 'exact', learned: await learnFrom(exact.locator) };
    }
    tried.push('exact-text');
  }

  // L2
  if (provider?.locate) {
    try {
      const ai = await provider.locate(page, target, { timeout, candidates });
      if (ai?.locator) {
        const hit = await usable(ai.locator);
        if (hit) {
          return {
            ...hit,
            source: `ai:${provider.name}`,
            matchedBy: ai.matchedBy || provider.name,
            learned: await learnFrom(hit.locator),
          };
        }
      }
    } catch (err) {
      tried.push(`ai:${provider?.name}:error(${err.message})`);
    }
    tried.push(`ai:${provider?.name}`);
  }

  throw new LocateError(`定位不到目标：「${target}」`, { target, tried });
}

/** 断言用：拿一个元素，但不要求必须存在（hidden 断言需要） */
export async function resolveTargetSoft(page, step, options) {
  try {
    return await resolveTarget(page, step, options);
  } catch (err) {
    if (err instanceof LocateError) return null;
    throw err;
  }
}
