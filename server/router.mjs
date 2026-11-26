import { readDocument } from './request-body.mjs';
import { json, send } from './responses.mjs';
import { servePage } from './static.mjs';
import { InputError } from './input.mjs';

const LOOP_ROUTE = /^\/api\/(?:loop|loops|audition|audition-loop|loop-audition|loop-preview|preview-loop|workbench-loop|preview\/loop|preview\/audition)(?:\/)?$/;

function selectionFrom(body) {
  const selection = body.loop ?? body.audition ?? body.selection ?? body.range ?? body;
  const start = body.loopStart ?? body.loopStartMs ?? body.startMs ?? body.fromMs ?? body.selectionStart ?? body.start
    ?? selection.start ?? selection.startMs ?? selection.from ?? selection.begin;
  const end = body.loopEnd ?? body.loopEndMs ?? body.endMs ?? body.toMs ?? body.selectionEnd ?? body.end
    ?? selection.end ?? selection.endMs ?? selection.to ?? selection.finish;
  return { start, end };
}

function loopJson(loop) {
  const info = {
    base64: loop.base64,
    wavBase64: loop.base64,
    loopBase64: loop.base64,
    auditionBase64: loop.base64,
    rate: loop.rate,
    frames: loop.frames,
    length: loop.frames,
    startMs: loop.startMs,
    endMs: loop.endMs,
    startFrame: loop.startFrame,
    endFrame: loop.endFrame,
    initialGain: loop.initialGain,
    closingGain: loop.closingGain,
    activeWindows: loop.activeWindows,
    flags: loop.flags,
  };
  return { ...info, loop: info, audition: info, selection: { start: loop.startMs, end: loop.endMs, frames: loop.frames } };
}

export function makeRouter(product, library) {
  const { metadata, demo, render, renderLoop, loopAudition, normalize } = product;
  const buildLoop = renderLoop ?? loopAudition;
  return async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    const method = req.method;
    if (method === 'GET' && !pathname.startsWith('/api/')) return servePage(pathname, res);
    if (method === 'GET' && pathname === '/api/demo') return json(res, { metadata, document: demo() });
    if (method === 'GET' && pathname === '/api/library') return json(res, await library.recent());
    if (method === 'POST' && (['/api/preview', '/api/library'].includes(pathname) || LOOP_ROUTE.test(pathname))) {
      // A browser hosted elsewhere cannot mutate the local project store.
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new InputError('请求不是来自当前工作台', 403);
      const body = await readDocument(req);

      if (LOOP_ROUTE.test(pathname)) {
        const payload = normalize(body.document ?? body);
        const { start, end } = selectionFrom(body);
        const loop = buildLoop(payload, start, end);
        if (url.searchParams.get('raw') === '1' || url.searchParams.get('wav') === '1' || req.headers.accept?.includes('audio/wav')) {
          return send(res, 200, loop.bytes, metadata.asset, { 'Content-Disposition': 'inline; filename="loop-audition.wav"' });
        }
        return json(res, loopJson(loop));
      }

      const payload = normalize(body);
      const rendered = render(payload);
      if (pathname === '/api/preview') {
        const response = { summary: rendered.summary, base64: rendered.bytes.toString('base64') };
        // Additive convenience for workbench clients that send the selection
        // with preview.  The ordinary proof bytes above remain non-cyclic.
        if (body.loop || body.audition || body.loopStart !== undefined || body.startMs !== undefined) {
          const { start, end } = selectionFrom(body);
          const loop = buildLoop(payload, start, end);
          Object.assign(response, loopJson(loop));
        }
        return json(res, response);
      }
      const saved = await library.keep(payload, rendered);
      return json(res, saved, saved.created ? 201 : 200);
    }
    const match = /^\/api\/library\/([a-f0-9]{64})(?:\/(asset))?$/.exec(pathname);
    if (method === 'GET' && match) {
      const { base64, ...record } = await library.load(match[1]);
      if (!match[2]) return json(res, record);
      return send(res, 200, Buffer.from(base64, 'base64'), metadata.asset, {
        'Content-Disposition': `attachment; filename="${metadata.slug}-${match[1].slice(0,12)}.${metadata.suffix}"`,
      });
    }
    throw new InputError('接口不存在', 404);
  };
}
