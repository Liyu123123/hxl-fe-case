/**
 * 运行时配置（API Key 等）。
 *
 * 优先级：运行中保存的 .auth/settings.json > .env / 进程环境变量。
 * 文件放在 .auth/（已 gitignore），权限 600；接口只返回脱敏后的值，不回传明文。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const SETTING_KEYS = [
  'MIDSCENE_MODEL_API_KEY',
  'MIDSCENE_MODEL_BASE_URL',
  'MIDSCENE_MODEL_NAME',
  'MIDSCENE_MODEL_FAMILY',
  'AI_PROVIDER',
  'LLM_API_KEY',
  'LLM_BASE_URL',
  'LLM_MODEL',
];

export const SECRET_KEYS = new Set(['MIDSCENE_MODEL_API_KEY', 'LLM_API_KEY']);

export function settingsPath() {
  const fromEnv = process.env.SETTINGS_FILE;
  return fromEnv ? path.resolve(fromEnv) : path.join(ROOT, '.auth', 'settings.json');
}

function readRaw() {
  try {
    const data = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeRaw(data) {
  const file = settingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // 非 POSIX 文件系统忽略
  }
}

/** 启动时调用：把本地保存的配置合并进 process.env（覆盖 .env 同名项） */
export function applySettings() {
  const raw = readRaw();
  for (const k of SETTING_KEYS) {
    if (typeof raw[k] === 'string' && raw[k] !== '') process.env[k] = raw[k];
  }
  return raw;
}

export function maskSecret(value) {
  const s = String(value || '');
  if (!s) return '';
  if (s.length <= 6) return '****';
  return `${s.slice(0, 3)}****${s.slice(-2)}`;
}

export function settingsInfo() {
  const raw = readRaw();
  const values = {};
  const secretSet = {};
  for (const k of SETTING_KEYS) {
    const v = process.env[k] || '';
    if (SECRET_KEYS.has(k)) {
      secretSet[k] = Boolean(v);
      values[k] = maskSecret(v);
    } else {
      values[k] = v;
    }
  }
  return {
    file: settingsPath(),
    saved: Object.keys(raw).length > 0,
    values,
    secretSet,
    llmEnabled: Boolean(
      process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL,
    ),
  };
}

/**
 * 更新配置：只接受白名单字段；留空（空字符串/undefined）视为“不修改”，
 * 避免前端把脱敏值或空输入写回去把已配置的 key 清掉。要清空请传 null。
 */
export function updateSettings(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('配置格式不正确');
  }
  const raw = readRaw();
  const changed = [];
  for (const k of SETTING_KEYS) {
    if (!(k in patch)) continue;
    const input = patch[k];
    if (input === null) {
      delete raw[k];
      delete process.env[k];
      changed.push(k);
      continue;
    }
    const val = String(input ?? '').trim();
    if (val === '') continue;
    raw[k] = val;
    process.env[k] = val;
    changed.push(k);
  }
  if (changed.length) writeRaw(raw);
  return { changed, info: settingsInfo() };
}
