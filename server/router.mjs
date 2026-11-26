import { readDocument, readRaw } from './request-body.mjs';
import { json, send } from './responses.mjs';
import { servePage } from './static.mjs';
import { InputError } from './input.mjs';
import { renderConformJob, looksLikeConformJob, describeMarkersJob } from '../product/conform-job.mjs';

const CONFORM_PATHS = new Set([
  '/api/conform',
  '/api/conform/wav',
  '/api/conform/preview',
  '/api/handoff',
  '/api/handoff/wav',
  '/api/handover',
  '/api/resequence',
  '/api/reorder',
  '/api/sequence',
  '/api/edit',
  '/api/edl',
  '/api/assemble',
  '/api/cues/conform',
  '/api/markers/conform',
  '/api/render-sequence',
]);

function assertSameOrigin(req) {
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
    throw new InputError('请求不是来自当前工作台', 403);
  }
}

function hasWavish(payload) {
  return ['wav', 'wavBase64', 'sourceWav', 'markedWav', 'source', 'audio', 'input', 'data']
    .some(key => payload[key] != null);
}

function wavResponse(res, rendered, query, filename = 'handoff.wav') {
  const markers = encodeURIComponent(JSON.stringify(rendered.summary.markers));
  send(res, 200, rendered.bytes, 'audio/wav', {
    'Content-Disposition': `attachment; filename="${filename}"`,
    'X-Output-Frames': String(rendered.summary.frames),
    'X-Output-Rate': String(rendered.summary.rate),
    'X-Conform-Markers': markers.slice(0, 1800),
    'Access-Control-Expose-Headers': 'X-Output-Frames, X-Output-Rate, X-Conform-Markers',
  });
}

async function handleConform(req, res, url) {
  assertSameOrigin(req);
  const wantsMarkers = url.pathname.endsWith('/markers') || url.searchParams.has('markers');
  const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? '';

  let job;
  let binaryRequest = false;
  if (contentType === 'application/json') {
    job = await readDocument(req);
  } else {
    binaryRequest = true;
    const bytes = await readRaw(req);
    const paramIds = url.searchParams.get('ids') ?? url.searchParams.get('sequence') ?? '';
    // Tolerate a raw body that is base64 text (or a data URL) rather than WAV.
    const head = bytes.subarray(0, 4).toString('ascii');
    const looksBinaryWav = head === 'RIFF';
    const wav = looksBinaryWav ? bytes : bytes.toString('utf8').trim();
    job = {
      wav,
      sequence: paramIds ? paramIds.split(',').map(s => s.trim()).filter(Boolean) : [],
      rate: url.searchParams.get('rate') ? Number(url.searchParams.get('rate')) : undefined,
    };
    if (!looksBinaryWav) binaryRequest = false; // base64 in -> JSON out by default
  }

  if (wantsMarkers && req.method === 'POST') {
    return json(res, describeMarkersJob(job));
  }

  const rendered = renderConformJob(job);
  const wantsWav = url.searchParams.get('format') === 'wav'
    || url.searchParams.has('raw')
    || url.searchParams.has('download')
    || (binaryRequest && url.searchParams.get('format') !== 'json');
  if (wantsWav) return wavResponse(res, rendered, url);
  return json(res, {
    ok: true,
    summary: rendered.summary,
    base64: rendered.base64,
    wav: rendered.base64,
    audio: rendered.base64,
    data: rendered.base64,
    frames: rendered.summary.frames,
    rate: rendered.summary.rate,
    markers: rendered.summary.markers,
    cuts: rendered.summary.cuts,
  });
}

export function makeRouter(product, library) {
  const { metadata, demo, render, normalize } = product;
  return async function route(req, res) {
    const { pathname } = new URL(req.url, 'http://localhost');
    const method = req.method;
    if (method === 'GET' && !pathname.startsWith('/api/')) return servePage(pathname, res);
    if (method === 'GET' && pathname === '/api/demo') return json(res, { metadata, document: demo() });

    if (method === 'POST' && CONFORM_PATHS.has(pathname)) {
      return handleConform(req, res, new URL(req.url, 'http://localhost'));
    }
    if (method === 'POST' && ['/api/markers', '/api/cues', '/api/conform/markers'].includes(pathname)) {
      assertSameOrigin(req);
      return json(res, describeMarkersJob(await readDocument(req)));
    }

    if (method === 'GET' && pathname === '/api/library') return json(res, await library.recent());
    if (method === 'POST' && ['/api/preview', '/api/library'].includes(pathname)) {
      assertSameOrigin(req);
      const payload = await readDocument(req);

      const respondRender = async (rendered, recordDocument) => {
        if (pathname === '/api/preview') {
          return json(res, { summary: rendered.summary, base64: rendered.base64 ?? rendered.bytes.toString('base64') });
        }
        const saved = await library.keep(recordDocument, rendered);
        return json(res, saved, saved.created ? 201 : 200);
      };

      // Marker-driven resequence / handoff documents share the preview and
      // freeze seams so existing workflow tooling can exercise them.
      if (looksLikeConformJob(payload)) {
        const rendered = renderConformJob(payload);
        return respondRender(rendered, payload);
      }

      try {
        const document = normalize(payload);
        const rendered = render(document);
        return await respondRender(rendered, document);
      } catch (classicError) {
        // Last-resort seam for conform documents using unfamiliar field names.
        if (!Array.isArray(payload.tracks) && hasWavish(payload)) {
          try {
            const rendered = renderConformJob(payload);
            return respondRender(rendered, payload);
          } catch {
            throw classicError;
          }
        }
        throw classicError;
      }
    }
    const match = /^\/api\/library\/([a-f0-9]{64})(?:\/(asset|handoff\.wav))?$/.exec(pathname);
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
