/**
 * 测试环境 / 坚果平台「授权登录」子进程管理。
 *
 * 两个登录脚本都会弹出可见的 Chromium 窗口让用户登录，完成后自动保存登录态并退出：
 *   scripts/login.mjs      -> .auth/state.json
 *   scripts/nut-login.mjs  -> .auth/nut.json
 *
 * 这里负责：同一类登录同时只跑一个；收集最近的输出日志给前端轮询展示；
 * 记录退出码判断是否成功。任务状态只存在内存里，服务重启后清空即可。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

const MAX_LOG_LINES = 60;

/** kind -> job 状态 */
const jobs = new Map();

const stripAnsi = (text) => String(text).replace(/\u001b\[[0-9;]*m/g, '');

function idleJob() {
  return {
    running: false,
    ok: null,
    code: null,
    url: '',
    startedAt: null,
    finishedAt: null,
    log: [],
  };
}

export function getLoginJob(kind) {
  const job = jobs.get(kind);
  if (!job) return idleJob();
  return { ...job, log: [...job.log] };
}

export function isLoginJobRunning(kind) {
  return Boolean(jobs.get(kind)?.running);
}

export function resetLoginJobs() {
  jobs.clear();
}

/**
 * 启动登录子进程。
 * 注意：调用方要先检查 isLoginJobRunning，并在启动前清空旧授权数据。
 */
export function startLoginJob(kind, { script, args = [], env = process.env, cwd = PROJECT_ROOT, spawnImpl = spawn }) {
  if (isLoginJobRunning(kind)) {
    const err = new Error('授权窗口已经打开，请先完成或关闭当前窗口');
    err.code = 'LOGIN_RUNNING';
    throw err;
  }
  if (!script) throw new Error('缺少登录脚本路径');

  const job = {
    running: true,
    ok: null,
    code: null,
    url: args[args.length - 1] || '',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    log: [],
  };
  jobs.set(kind, job);

  const append = (chunk) => {
    for (const line of stripAnsi(chunk.toString()).split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      job.log.push(text);
      if (job.log.length > MAX_LOG_LINES) job.log.splice(0, job.log.length - MAX_LOG_LINES);
    }
  };

  let child;
  try {
    child = spawnImpl(process.execPath, ['--env-file-if-exists=.env', script, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    job.running = false;
    job.ok = false;
    job.finishedAt = new Date().toISOString();
    append(`启动失败：${err?.message || err}`);
    return getLoginJob(kind);
  }

  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.on('error', (err) => {
    append(`启动失败：${err?.message || err}`);
    job.running = false;
    job.ok = false;
    job.finishedAt = new Date().toISOString();
  });
  child.on('exit', (code) => {
    job.running = false;
    job.code = code;
    job.ok = code === 0;
    job.finishedAt = new Date().toISOString();
  });

  return getLoginJob(kind);
}

/** 当前进程里如果还有登录窗口没退出，服务关闭时一并结束，避免留下孤儿浏览器 */
export function stopAllLoginJobs() {
  for (const job of jobs.values()) job.running = false;
}
