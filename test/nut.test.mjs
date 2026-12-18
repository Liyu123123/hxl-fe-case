import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  flattenNutCases,
  nutCaseToPlatformCase,
  nutStateInfo,
  parseNutLink,
  readNutToken,
  saveNutToken,
} from '../server/nut.mjs';

test('nut: 解析坚果用例仓库链接', () => {
  const parsed = parseNutLink('https://nut.xlbsoft.com/case/repo?id=1482118');
  assert.equal(parsed.id, '1482118');
  assert.equal(parsed.origin, 'https://nut.xlbsoft.com');
  assert.equal(parsed.path, '/case/repo');
  // 附带其他查询参数 / 路径尾部 id 也兼容
  assert.equal(parseNutLink('https://nut.xlbsoft.com/case/repo?tab=1&id=42').id, '42');
  assert.equal(parseNutLink('https://nut.xlbsoft.com/case/repo/42').id, '42');
});

test('nut: 非坚果链接、缺少 id 要给出明确报错', () => {
  assert.throws(() => parseNutLink(''), /请粘贴/);
  assert.throws(() => parseNutLink('不是链接'), /格式不正确/);
  assert.throws(() => parseNutLink('https://example.com/case/repo?id=1'), /只支持坚果平台/);
  assert.throws(() => parseNutLink('https://nut.xlbsoft.com/case/repo'), /缺少用例仓库 id/);
  assert.throws(() => parseNutLink('https://nut.xlbsoft.com/case/repo?id=abc'), /缺少用例仓库 id/);
});

const tree = {
  id: 1482118,
  type: 'DIR',
  name: '建店申请',
  children: [
    {
      id: 2001,
      type: 'DIR',
      name: 'SDS基盘开发',
      children: [
        {
          id: 101,
          type: 'CASE',
          name: '建店申请-页面加载',
          children: [
            { id: 1, type: 'STEP', sub_type: 'PREPARE', name: '已登录系统' },
            { id: 2, type: 'STEP', sub_type: 'OPERATE', name: '点击 建店申请 菜单' },
            { id: 3, type: 'STEP', sub_type: 'OPERATE', name: '点击 查询 按钮' },
            { id: 4, type: 'STEP', sub_type: 'RESULT', name: '页面显示 共N条' },
          ],
        },
        { id: 102, type: 'CASE', name: '空用例', children: [] },
      ],
    },
    {
      id: 103,
      type: 'CASE',
      name: '项目根目录下的用例',
      children: [{ id: 5, type: 'STEP', name: '点击 新增申报' }],
    },
  ],
};

test('nut: 用例树拍平为 目录 -> 用例 -> 步骤', () => {
  const cases = flattenNutCases(tree);
  assert.equal(cases.length, 3);

  const first = cases.find((c) => c.id === 101);
  assert.equal(first.name, '建店申请-页面加载');
  assert.deepEqual(first.path, ['建店申请', 'SDS基盘开发']);
  assert.deepEqual(first.steps, [
    { subType: 'PREPARE', text: '已登录系统' },
    { subType: 'OPERATE', text: '点击 建店申请 菜单' },
    { subType: 'OPERATE', text: '点击 查询 按钮' },
    { subType: 'RESULT', text: '页面显示 共N条' },
  ]);

  const empty = cases.find((c) => c.id === 102);
  assert.equal(empty.steps.length, 0);

  const rootCase = cases.find((c) => c.id === 103);
  assert.deepEqual(rootCase.path, ['建店申请']);
  // 没有 sub_type 的步骤默认按操作步骤处理
  assert.deepEqual(rootCase.steps, [{ subType: 'OPERATE', text: '点击 新增申报' }]);
});

test('nut: 数组根节点、中文 sub_type 也能识别', () => {
  const cases = flattenNutCases([
    {
      id: 301,
      type: 'CASE',
      name: '数组根',
      children: [
        { id: 1, type: 'STEP', sub_type: '预置数据', name: '准备数据' },
        { id: 2, type: 'STEP', sub_type: '预期结果', name: '提示成功' },
      ],
    },
  ]);
  assert.equal(cases.length, 1);
  assert.deepEqual(cases[0].steps, [
    { subType: 'PREPARE', text: '准备数据' },
    { subType: 'RESULT', text: '提示成功' },
  ]);
  assert.equal(flattenNutCases(null).length, 0);
  assert.equal(flattenNutCases({}).length, 0);
});

test('nut: 转成平台用例（自然语言），预期结果变成断言行', () => {
  const [nutCase] = flattenNutCases(tree);
  const platform = nutCaseToPlatformCase(nutCase, {
    baseUrl: 'https://gdp.ali-test.xlbsoft.com',
    repoId: '1482118',
  });
  assert.equal(platform.caseId, 'nut_1482118_101');
  assert.equal(platform.name, '建店申请-页面加载');
  assert.equal(platform.baseUrl, 'https://gdp.ali-test.xlbsoft.com');
  assert.deepEqual(platform.steps, []);
  assert.deepEqual(platform.nl.split('\n'), [
    '打开 /',
    '已登录系统',
    '点击 建店申请 菜单',
    '点击 查询 按钮',
    '断言 页面显示 共N条',
  ]);
  assert.deepEqual(platform.source, {
    platform: 'nut',
    repoId: '1482118',
    caseId: '101',
    path: '建店申请 / SDS基盘开发',
  });
});

test('nut: token 保存/读取/状态摘要', (t) => {
  const savedToken = process.env.NUT_TOKEN;
  const savedFile = process.env.NUT_TOKEN_FILE;
  delete process.env.NUT_TOKEN;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-nut-'));
  process.env.NUT_TOKEN_FILE = path.join(dir, 'nut.json');
  t.after(() => {
    if (savedToken === undefined) delete process.env.NUT_TOKEN;
    else process.env.NUT_TOKEN = savedToken;
    if (savedFile === undefined) delete process.env.NUT_TOKEN_FILE;
    else process.env.NUT_TOKEN_FILE = savedFile;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(readNutToken(), null);
  assert.equal(nutStateInfo().exists, false);

  saveNutToken('token-abc-123');
  assert.equal(readNutToken(), 'token-abc-123');
  assert.equal(nutStateInfo().exists, true);
  assert.equal(fs.statSync(process.env.NUT_TOKEN_FILE).mode & 0o777, 0o600);
  assert.throws(() => saveNutToken('   '), /token 为空/);

  // 环境变量 NUT_TOKEN 优先（CI 场景）
  process.env.NUT_TOKEN = 'token-from-env';
  assert.equal(readNutToken(), 'token-from-env');
});
