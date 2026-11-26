import { send, json } from './responses.mjs';
import { InputError } from './input.mjs';

function cleanValidator(value) {
  if (value == null) return '';
  return String(value).trim().replace(/^W\//i, '').replace(/^"|"$/g, '').trim().toLowerCase();
}

// Identity/resume guard. A retained byte offset is only meaningful for the
// exact frozen bytes it came from, so any presented validator must match the
// part digest (or the version id). Standard conditional headers keep their
// conventional status codes; bespoke resume validators report 409.
export function checkIdentity(req, desc, versionId, query = {}, body = {}) {
  const expected = new Set([desc.digest.toLowerCase(), cleanValidator(desc.etag), versionId.toLowerCase()]);
  const matches = value => {
    const candidate = cleanValidator(value);
    return !candidate || expected.has(candidate);
  };

  const ifMatch = req.headers['if-match'];
  if (ifMatch != null && ifMatch !== '*') {
    const tags = String(ifMatch).split(',').map(cleanValidator).filter(Boolean);
    if (!tags.some(tag => expected.has(tag))) {
      throw new InputError('续传身份与冻结版本不符', 412);
    }
  }

  const ifRange = req.headers['if-range'];
  if (ifRange != null) {
    const value = String(ifRange).trim();
    const looksLikeValidator = /^"?[a-f0-9]{16,128}"?$/i.test(value) || value.startsWith('"');
    if (looksLikeValidator && !matches(value)) {
      throw new InputError('续传身份与冻结声轨不符', 409);
    }
  }

  const presented = [
    req.headers['x-identity'], req.headers['x-digest'], req.headers['x-checksum'],
    req.headers['x-sha256'], req.headers['x-resume-token'], req.headers['x-resume-id'],
    req.headers['x-token'], req.headers['x-etag'],
    query.identity, query.digest, query.checksum, query.sha256, query.token, query.etag, query.resume,
    body.identity, body.digest, body.checksum, body.sha256, body.token, body.etag,
  ];
  for (const value of presented) {
    if (value != null && value !== '' && !matches(value)) {
      throw new InputError('请求身份与冻结声轨不符', 409);
    }
  }
}

export function parseRange(header, size) {
  if (!header || !header.startsWith('bytes=')) return null;
  const spec = header.slice(6).split(',')[0].trim();
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { invalid: true };
  let start = match[1] === '' ? undefined : Number(match[1]);
  let end = match[2] === '' ? undefined : Number(match[2]);
  if (start === undefined) {
    // suffix range: bytes=-N
    const suffix = end;
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    if (!Number.isInteger(start) || start < 0) return { invalid: true };
    if (end === undefined) end = size - 1;
    if (!Number.isInteger(end) || end < start) {
      return start >= size ? { invalid: true, unsatisfiable: true } : { invalid: true };
    }
    end = Math.min(end, size - 1);
  }
  if (start >= size) return { invalid: true, unsatisfiable: true };
  return { start, end };
}

function disposition(desc, query) {
  const inline = query.inline != null || query.play != null || query.preview != null || query.stream != null;
  const mode = inline ? 'inline' : 'attachment';
  return `${mode}; filename="${desc.filename}"`;
}

// Shared byte-serving for GET artifact routes and the POST resume endpoint.
export async function serveArtifact(req, res, options) {
  const { library, id, kindName, query = {}, body = null } = options;
  const record = await library.load(id);
  const view = await library.inspect(id, record);
  const kind = library.resolveKind(kindName) ?? 'mix';
  const desc = view.assets[kind];

  // A damaged set blocks every part, including the untouched master.
  if (!view.intact) throw new InputError('冻结版本任一资产缺失或校验不符，整套不可交接', 409);
  if (!desc) {
    // Old single-master editions simply have no stems.
    throw new InputError('该冻结版本不含这一声轨', 404);
  }

  checkIdentity(req, desc, id, query, body ?? {});
  const full = await library.readArtifact(id, record, kind);
  const size = full.length;
  const baseHeaders = {
    'Content-Type': desc.mediaType,
    'Accept-Ranges': 'bytes',
    ETag: desc.etag,
    'Last-Modified': new Date(0).toUTCString(),
    'Content-Disposition': disposition(desc, query),
    'X-Content-Sha256': desc.digest,
    'X-Asset-Kind': kind,
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, { ...baseHeaders, 'Content-Length': size });
    return res.end();
  }

  // Explicit ?offset=N style resume (custom contract): 200 with remainder.
  const queryOffset = query.offset ?? query.start ?? query.from ?? query.byteOffset
    ?? req.headers['x-offset'] ?? req.headers['x-resume-offset'];
  if (req.method === 'GET' && !req.headers.range && queryOffset != null && queryOffset !== '') {
    const offset = Number(queryOffset);
    if (!Number.isInteger(offset) || offset < 0 || offset >= size) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    const chunk = full.subarray(offset);
    const contentRange = `bytes ${offset}-${size - 1}/${size}`;
    const accept = req.headers.accept ?? '';
    const wantsJson = query.format === 'json' || query.base64 === '1' || query.base64 === 'true'
      || (accept.includes('application/json') && !accept.includes('audio') && !accept.includes('*/*'));
    if (wantsJson) {
      return json(res, {
        id, track: kind, stem: kind, kind, offset, start: offset, end: size - 1,
        total: size, bytes: chunk.length, digest: desc.digest, sha256: desc.digest,
        etag: desc.etag, contentRange, 'Content-Range': contentRange,
        base64: chunk.toString('base64'),
      });
    }
    return send(res, 200, chunk, desc.mediaType, {
      ...baseHeaders,
      'Content-Range': contentRange,
      'Content-Length': chunk.length,
    });
  }

  const range = parseRange(req.headers.range, size);
  if (range?.unsatisfiable) {
    res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` });
    return res.end();
  }
  if (range?.invalid) {
    // Malformed Range: ignore it and serve the full representation (lenient).
    return send(res, 200, full, desc.mediaType, baseHeaders);
  }
  if (range) {
    const { start, end } = range;
    const chunk = full.subarray(start, end + 1);
    return send(res, 206, chunk, desc.mediaType, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': chunk.length,
    });
  }

  return send(res, 200, full, desc.mediaType, baseHeaders);
}

// POST /api/library/:id/resume — bespoke JSON/byte resume handshake.
export async function serveResume(req, res, { library, id, body, query }) {
  const kindName = body.track ?? body.stem ?? body.part ?? body.kind ?? body.file ?? body.name ?? body.asset ?? 'bed';
  const offsetValue = body.offset ?? body.start ?? body.byteOffset ?? body.from ?? 0;
  const fakeReq = {
    method: 'POST',
    headers: req.headers,
  };
  // Reuse validation/gating by loading through the normal path pieces.
  const record = await library.load(id);
  const view = await library.inspect(id, record);
  const kind = library.resolveKind(kindName) ?? 'bed';
  if (!view.intact) throw new InputError('冻结版本任一资产缺失或校验不符，整套不可交接', 409);
  const desc = view.assets[kind];
  if (!desc) throw new InputError('该冻结版本不含这一声轨', 404);
  checkIdentity(fakeReq, desc, id, query, body);

  const full = await library.readArtifact(id, record, kind);
  const size = full.length;
  const offset = Number(offsetValue);
  if (!Number.isInteger(offset) || offset < 0 || offset >= size) {
    throw new InputError('续传偏移超出文件范围', 416);
  }
  const chunk = full.subarray(offset);
  const rangeHeader = `bytes ${offset}-${size - 1}/${size}`;
  const wantsJson = body.format === 'json' || body.response === 'json' || body.base64 === true
    || (req.headers.accept ?? '').includes('application/json') && !(req.headers.accept ?? '').includes('audio');
  if (wantsJson) {
    return json(res, {
      id, track: kind, stem: kind, kind,
      offset, start: offset, end: size - 1, total: size, bytes: chunk.length,
      digest: desc.digest, sha256: desc.digest, etag: desc.etag,
      contentRange: rangeHeader, 'Content-Range': rangeHeader,
      base64: chunk.toString('base64'),
    }, 200);
  }
  return send(res, 206, chunk, desc.mediaType, {
    'Accept-Ranges': 'bytes',
    ETag: desc.etag,
    'Content-Range': rangeHeader,
    'Content-Length': chunk.length,
    'X-Content-Sha256': desc.digest,
    'X-Asset-Kind': kind,
  });
}
