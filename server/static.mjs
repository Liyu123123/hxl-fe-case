import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=utf-8',
};

/** 防目录穿越：拼出来的路径必须在 root 内 */
export function safeJoin(root, urlPath) {
  const cleaned = decodeURIComponent(urlPath.split('?')[0]);
  const target = path.resolve(root, '.' + (cleaned.startsWith('/') ? cleaned : `/${cleaned}`));
  const rel = path.relative(path.resolve(root), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return target;
}

export async function serveFile(res, filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });
    createReadStream(filePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

/**
 * 极简静态服务：/ -> web，/fixture -> 演示站点，/runs -> 截图产物。
 * 骨架阶段不引 express，减少依赖。
 */
export function createStaticHandler({ webDir, fixtureDir, runsRoot, demoFile }) {
  return async function handleStatic(req, res) {
    const url = req.url.split('?')[0];

    if (url === '/' || url === '/index.html') {
      return serveFile(res, path.join(webDir, 'index.html'));
    }

    if (url === '/demo-cases.json' && demoFile) {
      return serveFile(res, demoFile);
    }

    if (url.startsWith('/fixture')) {
      const rel = url.replace(/^\/fixture/, '') || '/index.html';
      const file = safeJoin(fixtureDir, rel.endsWith('/') ? `${rel}index.html` : rel);
      if (file && (await serveFile(res, file))) return true;
    }

    if (url.startsWith('/runs/')) {
      const rel = url.replace(/^\/runs\//, '');
      const file = safeJoin(runsRoot, rel);
      if (file && (await serveFile(res, file))) return true;
    }

    // web 目录下的静态资源
    const file = safeJoin(webDir, url);
    if (file && (await serveFile(res, file))) return true;

    // 无扩展名的路径回退到 index.html（前端不用路由，够用）
    if (!path.extname(url)) return serveFile(res, path.join(webDir, 'index.html'));

    return false;
  };
}
