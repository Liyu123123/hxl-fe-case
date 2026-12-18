import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { applySettings, maskSecret, settingsInfo, updateSettings } from '../server/settings.mjs';

const KEYS = [
  'MIDSCENE_MODEL_API_KEY',
  'MIDSCENE_MODEL_BASE_URL',
  'MIDSCENE_MODEL_NAME',
  'MIDSCENE_MODEL_FAMILY',
  'AI_PROVIDER',
  'LLM_API_KEY',
  'LLM_BASE_URL',
  'LLM_MODEL',
];

function withTempSettings(t) {
  const savedEnv = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const savedFile = process.env.SETTINGS_FILE;
  for (const k of KEYS) delete process.env[k];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-settings-'));
  process.env.SETTINGS_FILE = path.join(dir, 'settings.json');
  t.after(() => {
    for (const k of KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (savedFile === undefined) delete process.env.SETTINGS_FILE;
    else process.env.SETTINGS_FILE = savedFile;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return process.env.SETTINGS_FILE;
}

test('settings: maskSecret 只保留首尾几位', () => {
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret('abc'), '****');
  assert.equal(maskSecret('sk-788b4aeb0eeb'), 'sk-****eb');
  assert.equal(maskSecret('sk-788b4aeb0eeb').includes('788b4aeb'), false);
});

test('settings: 保存 API Key 后写入文件、应用到 env，查询时脱敏', (t) => {
  const file = withTempSettings(t);

  let res = updateSettings({
    MIDSCENE_MODEL_API_KEY: 'sk-secret-123456',
    MIDSCENE_MODEL_BASE_URL: 'https://api.deepseek.com',
    MIDSCENE_MODEL_NAME: 'deepseek-flash',
    MIDSCENE_MODEL_FAMILY: 'deepseek',
    AI_PROVIDER: 'midscene',
    LLM_API_KEY: 'sk-llm-abcdef',
    LLM_BASE_URL: 'https://api.deepseek.com',
    LLM_MODEL: 'deepseek-chat',
  });
  assert.equal(res.changed.length, 8);
  assert.equal(process.env.MIDSCENE_MODEL_API_KEY, 'sk-secret-123456');
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const info = settingsInfo();
  assert.equal(info.saved, true);
  assert.equal(info.secretSet.MIDSCENE_MODEL_API_KEY, true);
  assert.equal(info.secretSet.LLM_API_KEY, true);
  assert.equal(info.values.MIDSCENE_MODEL_API_KEY.includes('secret-123456'), false);
  assert.equal(info.values.LLM_API_KEY.includes('llm-abcdef'), false);
  assert.equal(info.values.MIDSCENE_MODEL_NAME, 'deepseek-flash');
  assert.equal(info.llmEnabled, true);

  // 留空不能把已配置的 Key 清掉
  res = updateSettings({ MIDSCENE_MODEL_API_KEY: '', LLM_MODEL: '   ' });
  assert.deepEqual(res.changed, []);
  assert.equal(process.env.MIDSCENE_MODEL_API_KEY, 'sk-secret-123456');
  assert.equal(process.env.LLM_MODEL, 'deepseek-chat');

  // 未知字段忽略
  res = updateSettings({ PATH: '/evil', MIDSCENE_MODEL_NAME: 'qwen3.7-plus' });
  assert.deepEqual(res.changed, ['MIDSCENE_MODEL_NAME']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).PATH, undefined);

  // 传 null 表示清空
  res = updateSettings({ LLM_API_KEY: null });
  assert.equal(process.env.LLM_API_KEY, undefined);
  assert.equal(settingsInfo().llmEnabled, false);
});

test('settings: 重启后 applySettings 恢复本地配置，覆盖 .env', (t) => {
  withTempSettings(t);
  updateSettings({ MIDSCENE_MODEL_API_KEY: 'sk-saved-999999', LLM_MODEL: 'saved-model' });
  // 模拟重启：env 上是 .env 的旧值
  process.env.MIDSCENE_MODEL_API_KEY = 'sk-from-dotenv';
  process.env.LLM_MODEL = 'dotenv-model';
  applySettings();
  assert.equal(process.env.MIDSCENE_MODEL_API_KEY, 'sk-saved-999999');
  assert.equal(process.env.LLM_MODEL, 'saved-model');
});

test('settings: 非法 patch 会报错', () => {
  assert.throws(() => updateSettings(null), /配置格式不正确/);
  assert.throws(() => updateSettings([]), /配置格式不正确/);
});
