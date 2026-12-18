import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

import { MODEL_PROVIDERS, findProvider } from '../server/model-presets.mjs';
import {
  DEFAULT_LOGIN_URL,
  authStateInfo,
  normalizeLoginUrl,
  resetAuthState,
} from '../server/auth.mjs';
import {
  NUT_DEFAULT_LINK,
  normalizeNutLoginUrl,
  nutStateInfo,
  readNutToken,
  resetNutToken,
  saveNutToken,
} from '../server/nut.mjs';
import {
  getLoginJob,
  isLoginJobRunning,
  resetLoginJobs,
  startLoginJob,
} from '../server/login-jobs.mjs';

test('presets: 每个模型供应商都有完整配置，family 都是 Midscene 1.19.1 支持的取值', () => {
  assert.ok(MODEL_PROVIDERS.length >= 12);
  const ids = new Set();
  for (const p of MODEL_PROVIDERS) {
    assert.ok(p.id && p.name && p.model && p.family && p.baseUrl, `缺少字段：${p.id}`);
    assert.match(p.baseUrl, /^https:\/\//);
    assert.equal(ids.has(p.id), false, `id 重复：${p.id}`);
    ids.add(p.id);
  }

  const require = createRequire(import.meta.url);
  const { MODEL_FAMILY_VALUES } = require(
    path.resolve('node_modules/@midscene/shared/dist/lib/env/types.js'),
  );
  for (const p of MODEL_PROVIDERS) {
    assert.ok(
      MODEL_FAMILY_VALUES.includes(p.family),
      `${p.id} 的 family「${p.family}」不在 Midscene 支持列表里`,
    );
  }

  assert.equal(findProvider('qwen3')?.model, 'qwen3.7-plus');
  assert.equal(findProvider('qwen3')?.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.equal(findProvider('not-exist'), null);
});

test('auth: normalizeLoginUrl 校验并规范化测试环境地址', () => {
  assert.equal(normalizeLoginUrl(''), DEFAULT_LOGIN_URL);
  assert.equal(normalizeLoginUrl('   '), DEFAULT_LOGIN_URL);
  assert.equal(
    normalizeLoginUrl('https://gdp.ali-test.xlbsoft.com'),
    'https://gdp.ali-test.xlbsoft.com/',
  );
  assert.equal(normalizeLoginUrl('http://localhost:3999/fixture/'), 'http://localhost:3999/fixture/');
  assert.throws(() => normalizeLoginUrl('不是链接'), /格式不正确/);
  assert.throws(() => normalizeLoginUrl('ftp://example.com'), /只支持 http/);
  assert.throws(() => normalizeLoginUrl('javascript:alert(1)'), /只支持 http/);
});

test('auth: resetAuthState 清空之前的授权数据', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-auth-reset-'));
  const prev = process.env.AUTH_STATE;
  process.env.AUTH_STATE = path.join(dir, 'state.json');
  t.after(() => {
    if (prev === undefined) delete process.env.AUTH_STATE;
    else process.env.AUTH_STATE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 文件不存在时返回 false
  assert.equal(resetAuthState(), false);

  fs.writeFileSync(
    process.env.AUTH_STATE,
    JSON.stringify({ cookies: [{ name: 'sid', value: 'old' }], origins: [] }),
  );
  assert.equal(authStateInfo().exists, true);
  assert.equal(resetAuthState(), true);
  assert.equal(authStateInfo().exists, false);
  assert.equal(fs.existsSync(process.env.AUTH_STATE), false);
});

test('nut: normalizeNutLoginUrl 只接受坚果平台地址', () => {
  assert.equal(normalizeNutLoginUrl(''), NUT_DEFAULT_LINK);
  assert.match(
    normalizeNutLoginUrl('https://nut.xlbsoft.com/case/repo?id=1482118'),
    /^https:\/\/nut\.xlbsoft\.com\/case\/repo\?id=1482118$/,
  );
  assert.match(normalizeNutLoginUrl('https://nut.xlbsoft.com/'), /^https:\/\/nut\.xlbsoft\.com\//);
  assert.throws(() => normalizeNutLoginUrl('https://example.com/x'), /只支持坚果平台/);
  assert.throws(() => normalizeNutLoginUrl('not a url'), /格式不正确/);
});

test('nut: resetNutToken 同时清掉 token 文件和运行时环境变量', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-nut-reset-'));
  const prevFile = process.env.NUT_TOKEN_FILE;
  const prevToken = process.env.NUT_TOKEN;
  delete process.env.NUT_TOKEN;
  process.env.NUT_TOKEN_FILE = path.join(dir, 'nut.json');
  t.after(() => {
    if (prevFile === undefined) delete process.env.NUT_TOKEN_FILE;
    else process.env.NUT_TOKEN_FILE = prevFile;
    if (prevToken === undefined) delete process.env.NUT_TOKEN;
    else process.env.NUT_TOKEN = prevToken;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(resetNutToken(), false);
  saveNutToken('old-token');
  process.env.NUT_TOKEN = 'env-token';
  assert.equal(nutStateInfo().exists, true);

  assert.equal(resetNutToken(), true);
  assert.equal(readNutToken(), null);
  assert.equal(nutStateInfo().exists, false);
  assert.equal(process.env.NUT_TOKEN, undefined);
  assert.equal(resetNutToken(), false);
});

function fakeSpawn() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

test('login-jobs: 启动/日志/完成状态与并发保护', async (t) => {
  resetLoginJobs();
  t.after(() => resetLoginJobs());

  const calls = [];
  let child;
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    child = fakeSpawn();
    return child;
  };

  assert.equal(getLoginJob('auth').running, false);
  const started = startLoginJob('auth', {
    script: '/repo/scripts/login.mjs',
    args: ['https://gdp.ali-test.xlbsoft.com/'],
    env: { TEST: '1' },
    cwd: '/repo',
    spawnImpl,
  });
  assert.equal(started.running, true);
  assert.equal(isLoginJobRunning('auth'), true);
  assert.equal(started.url, 'https://gdp.ali-test.xlbsoft.com/');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.deepEqual(calls[0].args.slice(0, 2), ['--env-file-if-exists=.env', '/repo/scripts/login.mjs']);
  assert.equal(calls[0].args[2], 'https://gdp.ali-test.xlbsoft.com/');
  assert.deepEqual(calls[0].opts.env, { TEST: '1' });

  // 同一个 kind 正在运行时不允许多开
  assert.throws(
    () => startLoginJob('auth', { script: '/repo/scripts/login.mjs', spawnImpl }),
    (err) => err.code === 'LOGIN_RUNNING',
  );

  child.stdout.emit('data', Buffer.from('\u001b[32m已清空之前的授权数据\u001b[0m\n打开页面\n'));
  child.stderr.emit('data', Buffer.from('警告：网络慢\n'));
  const mid = getLoginJob('auth');
  assert.deepEqual(mid.log, ['已清空之前的授权数据', '打开页面', '警告：网络慢']);

  child.emit('exit', 0);
  const done = getLoginJob('auth');
  assert.equal(done.running, false);
  assert.equal(done.ok, true);
  assert.equal(done.code, 0);
  assert.ok(done.finishedAt);
  assert.equal(isLoginJobRunning('auth'), false);

  // 另一个 kind 可以独立运行；非 0 退出视为失败
  let child2;
  const spawn2 = () => {
    child2 = fakeSpawn();
    return child2;
  };
  startLoginJob('nut', { script: '/repo/scripts/nut-login.mjs', args: [], spawnImpl: spawn2 });
  assert.equal(isLoginJobRunning('nut'), true);
  child2.emit('exit', 1);
  assert.equal(getLoginJob('nut').running, false);
  assert.equal(getLoginJob('nut').ok, false);
  assert.equal(getLoginJob('nut').code, 1);
});

test('login-jobs: spawn 异常和 error 事件不会卡在运行中', (t) => {
  resetLoginJobs();
  t.after(() => resetLoginJobs());

  const failed = startLoginJob('auth', {
    script: '/repo/scripts/login.mjs',
    spawnImpl: () => {
      throw new Error('spawn ENOENT');
    },
  });
  assert.equal(failed.running, false);
  assert.equal(failed.ok, false);
  assert.match(failed.log.join('\n'), /启动失败/);

  let child;
  startLoginJob('nut', {
    script: '/repo/scripts/nut-login.mjs',
    spawnImpl: () => {
      child = fakeSpawn();
      return child;
    },
  });
  child.emit('error', new Error('child error'));
  const job = getLoginJob('nut');
  assert.equal(job.running, false);
  assert.equal(job.ok, false);
  assert.match(job.log.join('\n'), /启动失败.*child error/);
});
