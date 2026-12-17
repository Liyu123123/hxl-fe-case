/** 起一个只服务 fixture + web 的临时站点，给探针和调试脚本用 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from '../server/static.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function startStaticServer({ port = 0 } = {}) {
  const handler = createStaticHandler({
    webDir: path.join(ROOT, 'web'),
    fixtureDir: path.join(ROOT, 'fixture'),
    runsRoot: path.join(ROOT, 'runs'),
    demoFile: path.join(ROOT, 'demo-cases.json'),
  });

  const server = http.createServer(async (req, res) => {
    if (await handler(req, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = server.address().port;

  return {
    baseUrl: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
