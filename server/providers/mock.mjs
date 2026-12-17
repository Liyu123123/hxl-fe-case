/**
 * mock provider —— 没有 API Key 时的 AI 替身。
 *
 * 它做的是"模糊匹配"：真正的视觉模型看截图找元素，这里用 DOM 文本/属性相似度模拟。
 * 目的是让整条链路（编译 -> 执行 -> 截图 -> 报告）在离线环境可验证，
 * 同时保持和自己接入视觉模型时完全相同的接口。
 */

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function count(locator) {
  try {
    return await locator.count();
  } catch {
    return 0;
  }
}

export function createMockProvider() {
  return {
    name: 'mock',
    async locate(page, target, { candidates = [] } = {}) {
      const list = candidates.length ? candidates : [target];

      for (const c of list) {
        if (!c) continue;
        const re = new RegExp(escapeRegExp(c));

        // 角色优先：按钮 / 链接 / 菜单项 / 页签
        for (const role of ['button', 'link', 'menuitem', 'tab', 'option']) {
          const loc = page.getByRole(role, { name: re });
          if (await count(loc)) {
            return { locator: loc, matchedBy: `fuzzy role=${role} ~ ${c}` };
          }
        }

        // 文本包含
        const text = page.getByText(c, { exact: false });
        if (await count(text)) {
          return { locator: text, matchedBy: `fuzzy text ~ ${c}` };
        }

        // 占位符 / 标签 / title / aria-label
        for (const [label, loc] of [
          ['placeholder', page.getByPlaceholder(c)],
          ['label', page.getByLabel(c)],
          ['title', page.locator(`[title*="${c}"]`)],
          ['aria-label', page.locator(`[aria-label*="${c}"]`)],
        ]) {
          if (await count(loc)) {
            return { locator: loc, matchedBy: `fuzzy ${label} ~ ${c}` };
          }
        }

        // 最后兜底：扫描可见文本节点
        const scanned = page.locator(
          `text=/${escapeRegExp(c).replace(/\\ /g, '\\s*')}/i`,
        );
        if (await count(scanned)) {
          return { locator: scanned, matchedBy: `fuzzy scan ~ ${c}` };
        }
      }

      return null;
    },
  };
}
