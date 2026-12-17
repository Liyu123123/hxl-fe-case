import test from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser } from '../server/browser.mjs';
import { resolveTarget, candidatesFor, LocateError } from '../server/locate.mjs';
import { createMockProvider } from '../server/providers/mock.mjs';
import { startFixtureServer } from './helpers.mjs';

test('locate: 候选文本按可信度提取', () => {
  assert.deepEqual(candidatesFor('左侧菜单中的「调优地图」'), [
    '调优地图',
    '左侧菜单中的调优地图',
  ]);
  assert.deepEqual(candidatesFor('网规复勘按钮'), ['网规复勘']);
  assert.deepEqual(candidatesFor(''), []);
});

test('locate: 定位链 L0 -> L1 -> L2，失败抛 LocateError', async (t) => {
  const server = await startFixtureServer();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    await server.close();
  });

  const page = await browser.newPage();
  await page.goto(`${server.baseUrl}/fixture/`);
  const provider = createMockProvider();

  // L0 显式 testId
  const l0 = await resolveTarget(
    page,
    { action: 'click', target: '随便写的描述', locator: { testId: 'btn-recheck' } },
    { provider },
  );
  assert.equal(l0.source, 'explicit');
  assert.equal(l0.learned.testId, 'btn-recheck');

  // L1 精确文本（引号剥离）
  const l1 = await resolveTarget(
    page,
    { action: 'click', target: '左侧菜单中的「调优地图」' },
    { provider },
  );
  assert.equal(l1.source, 'exact');
  assert.match(l1.matchedBy, /调优地图/);

  // L2 AI 兜底（mock 走模糊匹配）
  const l2 = await resolveTarget(page, { action: 'click', target: '复勘' }, { provider });
  assert.equal(l2.source, 'ai:mock');

  // 失败
  await assert.rejects(
    () => resolveTarget(page, { action: 'click', target: '不存在的按钮' }, { provider }),
    (err) => {
      assert.ok(err instanceof LocateError);
      assert.match(err.message, /定位不到目标/);
      assert.ok(Array.isArray(err.tried));
      return true;
    },
  );
});
