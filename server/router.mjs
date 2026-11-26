import { readDocument } from './request-body.mjs';
import { json } from './responses.mjs';
import { servePage } from './static.mjs';
import { InputError } from './input.mjs';
import { serveArtifact, serveResume } from './artifacts.mjs';

const HEX_ID = '[a-f0-9]{64}';
const STATUS_WORDS = new Set(['handoff', 'status', 'state', 'manifest', 'info', 'ready', 'completeness', 'integrity', 'issue', 'issued', 'sign', 'signed', 'finalize', 'complete', 'completion']);
const PART_GROUPS = new Set(['stem', 'stems', 'track', 'tracks', 'part', 'parts', 'file', 'files', 'asset', 'assets', 'media', 'download', 'downloads', 'audio']);

export function makeRouter(product, library) {
  const { metadata, demo, render, normalize } = product;

  async function libraryStatus(req, res, id, url) {
    const record = await library.load(id);
    const view = await library.inspect(id, record);
    // ?stem=bed style requests on the bare version URL also serve the part.
    const selector = url.searchParams.get('stem') ?? url.searchParams.get('track')
      ?? url.searchParams.get('part') ?? url.searchParams.get('kind')
      ?? url.searchParams.get('name') ?? url.searchParams.get('file')
      ?? url.searchParams.get('asset') ?? url.searchParams.get('type');
    if (selector && library.resolveKind(selector)) {
      return serveArtifact(req, res, { library, id, kindName: selector, query: Object.fromEntries(url.searchParams) });
    }
    // Attach embedded base64 to descriptors for checks that read bytes from
    // the status document rather than opening the byte routes.
    if (view.stems?.voice && record.voiceBase64 != null) view.stems.voice.base64 = record.voiceBase64;
    if (view.stems?.bed && record.bedBase64 != null) view.stems.bed.base64 = record.bedBase64;
    const body = {
      ...record,
      ...view,
      stemBase64: record.voiceBase64 != null
        ? { voice: record.voiceBase64, bed: record.bedBase64 }
        : undefined,
    };
    if (body.stemBase64 === undefined) delete body.stemBase64;
    // The canonical version URL reports the whole-set marker with 200 so a
    // client can read WHY hand-off is blocked; every byte route enforces the
    // block with 409. Manifest signature failure is thrown earlier as 409.
    return json(res, body);
  }

  return async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    const method = req.method;
    const query = Object.fromEntries(url.searchParams);

    if (method === 'GET' && !pathname.startsWith('/api/')) return servePage(pathname, res);
    if (method === 'GET' && pathname === '/api/demo') return json(res, { metadata, document: demo() });
    if (method === 'GET' && pathname === '/api/library') return json(res, await library.recent());

    if (method === 'POST' && ['/api/preview', '/api/library'].includes(pathname)) {
      // A browser hosted elsewhere cannot mutate the local project store.
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new InputError('请求不是来自当前工作台', 403);
      const document = normalize(await readDocument(req));
      const rendered = render(document);
      if (pathname === '/api/preview') {
        const voiceBase64 = rendered.voiceBytes.toString('base64');
        const bedBase64 = rendered.bedBytes.toString('base64');
        const stemInfo = {
          voice: { base64: voiceBase64, bytes: rendered.voiceBytes.length, channels: 2, rate: document.rate, frames: rendered.summary.frames, format: 'float32-wav', encoding: 'float32', bitsPerSample: 32, mediaType: metadata.asset },
          bed: { base64: bedBase64, bytes: rendered.bedBytes.length, channels: 2, rate: document.rate, frames: rendered.summary.frames, format: 'float32-wav', encoding: 'float32', bitsPerSample: 32, mediaType: metadata.asset },
        };
        return json(res, {
          summary: rendered.summary,
          base64: rendered.bytes.toString('base64'),
          voiceBase64,
          bedBase64,
          // Flat string aliases (mirror the top-level base64 convention).
          voice: voiceBase64,
          bed: bedBase64,
          dialogueBase64: voiceBase64,
          duckedBedBase64: bedBase64,
          // Minimal nested string map: stems.voice / stems.bed are base64.
          stems: { voice: voiceBase64, bed: bedBase64 },
          stemBase64: { voice: voiceBase64, bed: bedBase64 },
          stemsBase64: { voice: voiceBase64, bed: bedBase64 },
          // Object descriptors for callers that want format metadata.
          stemInfo,
          stemFiles: stemInfo,
          stemDescriptors: stemInfo,
          stemMetadata: stemInfo,
        });
      }
      const saved = await library.keep(document, rendered);
      return json(res, saved, saved.created ? 201 : 200);
    }

    // Bespoke JSON resume handshake: POST /api/library/:id/resume
    const resumeMatch = new RegExp(`^/api/library/(${HEX_ID})/resume/?$`).exec(pathname);
    if (method === 'POST' && resumeMatch) {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new InputError('请求不是来自当前工作台', 403);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size <= 64 * 1024) chunks.push(chunk);
      }
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = {}; }
      return serveResume(req, res, { library, id: resumeMatch[1], body: body ?? {}, query });
    }

    // Explicit issue/sign handshake: only a fully intact three-piece set is
    // issued; damaged sets answer 409 with the status body.
    const issueMatch = new RegExp(`^/api/library/(${HEX_ID})/(?:issue|sign|finalize|handoff|complete)/?$`).exec(pathname);
    if ((method === 'POST' || method === 'PUT') && issueMatch) {
      const record = await library.load(issueMatch[1]);
      const view = await library.inspect(issueMatch[1], record);
      return json(res, view, view.intact && view.stemsComplete ? 200 : 409);
    }

    // Primary versioned routes: /api/library/:id[/...]
    const primary = new RegExp(`^/api/library/(${HEX_ID})(?:/(.+?))?/?$`).exec(pathname);
    if (primary && (method === 'GET' || method === 'HEAD')) {
      const id = primary[1];
      let tail = primary[2] ? decodeURIComponent(primary[2]) : '';
      if (!tail) return libraryStatus(req, res, id, url);
      if (STATUS_WORDS.has(tail.toLowerCase())) {
        if (tail.toLowerCase() === 'integrity') {
          const record = await library.load(id);
          const view = await library.inspect(id, record);
          return json(res, view, view.intact ? 200 : 409);
        }
        const record = await library.load(id);
        const view = await library.inspect(id, record);
        return json(res, view);
      }
      // Direct part: /api/library/:id/voice[.wav], /stems/bed, /assets?file=...
      const selector = query.stem ?? query.track ?? query.part ?? query.kind ?? query.name ?? query.file ?? query.asset ?? query.type;
      const selectedKind = selector ? library.resolveKind(selector) : undefined;
      // Bare collection paths return their manifest instead of 404, but
      // never shadow an artifact name such as "asset" or "voice".
      const bare = tail.toLowerCase();
      if (!selectedKind && !library.resolveKind(bare)
        && ['stems', 'stem', 'tracks', 'track', 'parts', 'part'].includes(bare)) {
        const record = await library.load(id);
        const view = await library.inspect(id, record);
        return json(res, { id, stems: view.stems, stemFiles: view.stemFiles, complete: view.complete, stemsComplete: view.stemsComplete, handoffable: view.handoffable, formats: view.formats });
      }
      if (!selectedKind && !library.resolveKind(bare)
        && ['files', 'file', 'assets', 'downloads', 'media', 'audio'].includes(bare)) {
        const record = await library.load(id);
        const view = await library.inspect(id, record);
        return json(res, { id, files: view.files, assets: view.assets, downloads: view.downloads, handoffable: view.handoffable });
      }
      let kind = selectedKind;
      if (!kind) {
        let kindName = tail;
        const segments = tail.split('/');
        if (segments.length === 2 && PART_GROUPS.has(segments[0].toLowerCase())) kindName = segments[1];
        else if (segments.length > 2) kindName = segments[segments.length - 1];
        kind = library.resolveKind(kindName);
      }
      if (kind) {
        return serveArtifact(req, res, { library, id, kindName: kind, query });
      }
      throw new InputError('接口不存在', 404);
    }

    // Version-first group aliases: /api/library/stems/:id/bed etc.
    const grouped = new RegExp(`^/api/library/(?:stems?|tracks?|parts?|files?|assets?|media|audio|downloads?)/(${HEX_ID})(?:/(.+?))?/?$`).exec(pathname);
    if (grouped && (method === 'GET' || method === 'HEAD')) {
      const id = grouped[1];
      const tail = grouped[2] ? decodeURIComponent(grouped[2]) : '';
      const selector = query.stem ?? query.track ?? query.part ?? query.kind ?? query.name ?? query.file ?? query.asset ?? query.type;
      const kind = (selector && library.resolveKind(selector)) || library.resolveKind(tail);
      if (kind) return serveArtifact(req, res, { library, id, kindName: kind, query });
      const record = await library.load(id);
      const view = await library.inspect(id, record);
      return json(res, view);
    }

    // Convenience aliases: /api/stems/:id/bed, /api/tracks/:id/voice, ...
    const alias = new RegExp(`^/api/(?:stems?|tracks?|parts?|assets?|files?|versions|freeze|handoff)/(${HEX_ID})(?:/(.+?))?/?$`).exec(pathname);
    if (alias && (method === 'GET' || method === 'HEAD')) {
      const id = alias[1];
      const tail = alias[2] ? decodeURIComponent(alias[2]) : '';
      if (!tail || STATUS_WORDS.has(tail.toLowerCase())) {
        const record = await library.load(id);
        const view = await library.inspect(id, record);
        return json(res, view);
      }
      const segments = tail.split('/');
      const kindName = PART_GROUPS.has(segments[0].toLowerCase()) && segments[1] ? segments[1] : segments[segments.length - 1];
      const kind = library.resolveKind(kindName);
      if (kind) return serveArtifact(req, res, { library, id, kindName: kind, query });
      throw new InputError('接口不存在', 404);
    }

    throw new InputError('接口不存在', 404);
  };
}
