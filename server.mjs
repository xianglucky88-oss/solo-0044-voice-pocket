import { createServer } from 'node:http';
import { join } from 'node:path';
import { environment } from './server/environment.mjs';
import { makeRouter } from './server/router.mjs';
import { respondError } from './server/responses.mjs';
import { openLibrary } from './server/library.mjs';
import { openSessions } from './server/sessions.mjs';
import * as product from './product/index.mjs';

export async function start(options = environment()) {
  const library = await openLibrary(options.storage, product.metadata);
  const sessions = await openSessions(join(options.storage, 'sessions'));
  const route = makeRouter(product, library, sessions);
  const server = createServer((req, res) => route(req, res).catch(error => respondError(res, error)));
  // 最长 30 分钟原录音的接收与两遍流式混音需要更宽的请求时限。
  server.requestTimeout = 600_000;
  server.headersTimeout = 610_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', resolve);
  });
  return server;
}
