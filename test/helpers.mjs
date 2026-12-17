import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from '../server/static.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 起一个静态站点，把 fixture 当被测应用 */
export async function startFixtureServer() {
  const handler = createStaticHandler({
    webDir: path.join(ROOT, 'web'),
    fixtureDir: path.join(ROOT, 'fixture'),
    runsRoot: path.join(ROOT, 'runs'),
  });

  const server = http.createServer(async (req, res) => {
    if (await handler(req, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
