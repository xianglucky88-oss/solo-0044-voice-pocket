import { readDocument } from './request-body.mjs';
import { json, send } from './responses.mjs';
import { servePage, serveAsset } from './static.mjs';
import { InputError } from './input.mjs';
import { parseMultipart, boundaryOf } from './multipart.mjs';
import { fileSink, fieldSink } from './sessions.mjs';
import { serveRanged } from './range-serve.mjs';
import { makeBudget } from '../product/budget.mjs';
import { join } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';

const MAX_UPLOAD_BYTES = 600 * 1024 * 1024;
const SAFE_FIELD = /^[a-zA-Z0-9][\w.-]{0,62}$/;

// 对外文档隐藏服务端磁盘路径，只保留制作端提交的 part: 引用与混音参数。
function publicDocument(document) {
  return { ...document, tracks: document.tracks.map(({ sourcePath, ...track }) => track) };
}

export function makeRouter(product, library, sessions) {
  const { metadata, demo, render, normalize } = product;
  const sameOrigin = req => !req.headers.origin || req.headers.origin === `http://${req.headers.host}`;

  async function createSession(req) {
    if (!sameOrigin(req)) throw new InputError('请求不是来自当前工作台', 403);
    const contentType = req.headers['content-type'] ?? '';
    if (contentType.split(';')[0].trim() !== 'multipart/form-data') {
      req.resume();
      throw new InputError('长稿请发送 multipart/form-data', 415);
    }
    const boundary = boundaryOf(contentType);
    const budget = makeBudget('长稿接收');
    const sinks = { document: fieldSink() };
    const paths = {};
    const dir = join(sessions.directory, `.incoming-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    await mkdir(dir, { recursive: true });
    const proxy = new Proxy(sinks, {
      get(target, property) {
        if (property in target) return target[property];
        const field = String(property);
        if (!SAFE_FIELD.test(field)) throw new InputError(`非法的片段字段名 ${field}`, 422);
        const path = join(dir, field);
        paths[field] = path;
        const sink = fileSink(path, budget);
        target[field] = sink;
        return sink;
      },
    });
    try {
      await parseMultipart(req, boundary, proxy, { maxFileBytes: MAX_UPLOAD_BYTES });
      const documentText = sinks.document.value();
      const session = await sessions.create(dir, paths, documentText);
      return session;
    } finally {
      // 已采用的源文件被 rename 进会话目录；其余（含未引用片段）随临时目录清理。
      await rm(dir, { force: true, recursive: true }).catch(() => {});
    }
  }
  return async function route(req, res) {
    const { pathname } = new URL(req.url, 'http://localhost');
    const method = req.method;
    if (method === 'GET' && !pathname.startsWith('/api/')) {
      if (pathname.startsWith('/listen/')) return serveAsset('listen.html', res);
      return servePage(pathname, res);
    }
    if (method === 'GET' && pathname === '/api/demo') return json(res, { metadata, document: demo() });
    if (method === 'GET' && pathname === '/api/library') return json(res, await library.recent());
    if (method === 'GET' && pathname === '/api/sessions') return json(res, await sessions.recent());

    if (method === 'POST' && pathname === '/api/sessions') {
      const session = await createSession(req);
      return json(res, {
        id: session.id,
        summary: session.summary,
        listen: `/listen/${session.id}`,
        asset: `/api/sessions/${session.id}/wav`,
        budget: session.budget,
      }, 201);
    }

    if (method === 'POST' && ['/api/preview', '/api/library'].includes(pathname)) {
      // A browser hosted elsewhere cannot mutate the local project store.
      if (!sameOrigin(req)) throw new InputError('请求不是来自当前工作台', 403);
      const document = normalize(await readDocument(req));
      const rendered = render(document);
      if (pathname === '/api/preview') return json(res, { summary: rendered.summary, base64: rendered.bytes.toString('base64') });
      const saved = await library.keep(document, rendered);
      return json(res, saved, saved.created ? 201 : 200);
    }

    const sessionMatch = /^\/api\/sessions\/([a-f0-9]{32})(?:\/(wav|summary))?$/.exec(pathname);
    if (method === 'GET' && sessionMatch) {
      const session = await sessions.load(sessionMatch[1]);
      if (sessionMatch[2] === 'summary' || !sessionMatch[2]) {
        return json(res, {
          id: session.id,
          document: publicDocument(session.document),
          summary: session.summary,
          listen: `/listen/${session.id}`,
          asset: `/api/sessions/${session.id}/wav`,
          createdAt: session.createdAt,
          budget: session.budget,
        });
      }
      return serveRanged(req, res, session, metadata.asset,
        `${metadata.slug}-session-${session.id.slice(0, 8)}.${metadata.suffix}`,
        (start, end) => sessions.readStream(session.id, start, end));
    }

    const match = /^\/api\/library\/([a-f0-9]{64})(?:\/(asset))?$/.exec(pathname);
    if (method === 'GET' && match) {
      const { base64, ...record } = await library.load(match[1]);
      if (!match[2]) return json(res, record);
      return send(res, 200, Buffer.from(base64, 'base64'), metadata.asset, {
        'Content-Disposition': `attachment; filename="${metadata.slug}-${match[1].slice(0, 12)}.${metadata.suffix}"`,
      });
    }
    throw new InputError('接口不存在', 404);
  };
}
