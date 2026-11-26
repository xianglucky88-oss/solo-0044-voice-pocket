// Marked stereo WAV reader/writer.
//
// Markers follow the RIFF convention used by Sound Forge / Audition / ...:
//   "cue " chunk  -> one 24 byte cue point per marker, carrying the source
//                    frame start (dwSampleOffset / dwPosition).
//   "LIST"/"adtl" -> "ltxt" sub-chunks whose first two u32 are the same id
//                    and the region length in source frames.
//
// This module is isomorphic on purpose: the workbench parses markers in the
// browser with the same code the server/CLI uses.

export class MarkerContractError extends Error {
  constructor(message, code = 'MARKER_CONTRACT', details = undefined) {
    super(message);
    this.name = 'MarkerContractError';
    this.code = code;
    this.status = 422;
    if (details !== undefined) this.details = details;
  }
}

export function toBytes(value) {
  if (value == null) throw new MarkerContractError('缺少 WAV 字节', 'INVALID_WAV');
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value === 'string') {
    let text = value.trim();
    const marker = ';base64,';
    if (text.toLowerCase().startsWith('data:') && text.includes(marker)) {
      text = text.slice(text.toLowerCase().indexOf(marker) + marker.length);
    }
    text = text.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
      throw new MarkerContractError('WAV 需要标准 Base64 编码', 'INVALID_WAV');
    }
    if (typeof Buffer !== 'undefined') return Uint8Array.from(Buffer.from(text, 'base64'));
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  throw new MarkerContractError('无法识别的 WAV 输入', 'INVALID_WAV');
}

function fourcc(view, offset) {
  let out = '';
  for (let i = 0; i < 4; i++) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

function listChunks(view, start, end) {
  const chunks = [];
  let offset = start;
  while (offset + 8 <= end) {
    const id = fourcc(view, offset);
    const size = view.getUint32(offset + 4, true);
    if (size > end - (offset + 8)) {
      throw new MarkerContractError(`WAV 块 ${JSON.stringify(id)} 越界`, 'INVALID_WAV');
    }
    chunks.push({ id, offset, body: offset + 8, size, end: offset + 8 + size });
    offset = offset + 8 + size + (size % 2);
  }
  return chunks;
}

function parseCueChunk(view, chunk) {
  const points = [];
  const { body, size } = chunk;
  if (size < 4) throw new MarkerContractError('cue 块缺少点位计数', 'INVALID_MARKERS');
  const count = view.getUint32(body, true);
  if (size < 4 + count * 24) throw new MarkerContractError('cue 点位不完整', 'INVALID_MARKERS');
  for (let i = 0; i < count; i++) {
    const at = body + 4 + i * 24;
    const id = view.getUint32(at, true);
    const position = view.getUint32(at + 4, true);
    const chunkId = fourcc(view, at + 8);
    const chunkStart = view.getUint32(at + 12, true);
    const blockStart = view.getUint32(at + 16, true);
    const sampleOffset = view.getUint32(at + 20, true);
    // Standard PCM writers put the frame offset in dwSampleOffset (and mirror
    // it into dwPosition).  Simpler fixture writers sometimes only set
    // dwPosition, so fall back to it when the sample offset is zero.
    const start = sampleOffset > 0 ? sampleOffset : position;
    points.push({ id, position, chunkId, chunkStart, blockStart, sampleOffset, start });
  }
  return points;
}

function parseAdtl(view, chunk) {
  const regions = [];
  const notes = [];
  const { body, size } = chunk;
  if (size < 4 || fourcc(view, body) !== 'adtl') return { regions, notes };
  for (const sub of listChunks(view, body + 4, chunk.end)) {
    if (sub.id === 'ltxt' && sub.size >= 8) {
      regions.push({
        id: view.getUint32(sub.body, true),
        length: view.getUint32(sub.body + 4, true),
        purpose: sub.size >= 12 ? fourcc(view, sub.body + 8) : '',
        size: sub.size,
      });
    } else if (sub.id === 'note' || sub.id === 'labl') {
      let text = '';
      for (let i = 4; i < sub.size; i++) {
        const code = view.getUint8(sub.body + i);
        if (code === 0) break;
        text += String.fromCharCode(code);
      }
      notes.push({ id: view.getUint32(sub.body, true), kind: sub.id, text });
    }
  }
  return { regions, notes };
}

export function readMarkedWav(input) {
  const bytes = toBytes(input);
  if (bytes.length < 44 || fourcc({ getUint8: i => bytes[i] }, 0) !== 'RIFF'
    || fourcc({ getUint8: i => bytes[i] }, 8) !== 'WAVE') {
    throw new MarkerContractError('不是 RIFF/WAVE 文件', 'INVALID_WAV');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  const riffEnd = Math.min(bytes.length, 8 + riffSize);
  if (riffEnd < 36) throw new MarkerContractError('WAV 的 RIFF 尺寸无效', 'INVALID_WAV');

  let format = null;
  let data = null;
  let cues = [];
  let regions = [];
  let notes = [];

  for (const chunk of listChunks(view, 12, riffEnd)) {
    if (chunk.id === 'fmt ' && chunk.size >= 16) {
      let audioFormat = view.getUint16(chunk.body, true);
      const channels = view.getUint16(chunk.body + 2, true);
      const rate = view.getUint32(chunk.body + 4, true);
      const byteRate = view.getUint32(chunk.body + 8, true);
      const blockAlign = view.getUint16(chunk.body + 12, true);
      const bits = view.getUint16(chunk.body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: first bytes of the extension hold the real
      // format GUID; 0x0001 (PCM) is the only form we accept.
      if (audioFormat === 0xfffe && chunk.size >= 40) {
        audioFormat = view.getUint16(chunk.body + 24, true);
      }
      format = { audioFormat, channels, rate, byteRate, blockAlign, bits };
    } else if (chunk.id === 'data') {
      if (data) throw new MarkerContractError('WAV 有多个 data 块', 'INVALID_WAV');
      data = { offset: chunk.body, length: chunk.size };
    } else if (chunk.id === 'cue ') {
      cues = cues.concat(parseCueChunk(view, chunk));
    } else if (chunk.id === 'LIST' && chunk.size >= 4 && fourcc(view, chunk.body) === 'adtl') {
      const adtl = parseAdtl(view, chunk);
      regions = regions.concat(adtl.regions);
      notes = notes.concat(adtl.notes);
    }
  }

  if (!format) throw new MarkerContractError('WAV 缺少 fmt 块', 'INVALID_WAV');
  if (format.audioFormat !== 1) throw new MarkerContractError('只支持 16 位 PCM', 'INVALID_WAV');
  if (format.bits !== 16) throw new MarkerContractError('只支持 16 位 PCM', 'INVALID_WAV');
  if (format.channels !== 1 && format.channels !== 2) {
    throw new MarkerContractError('只支持单声道或立体声 WAV', 'INVALID_WAV');
  }
  if (!Number.isInteger(format.rate) || format.rate < 8000 || format.rate > 48000) {
    throw new MarkerContractError('采样率需要在 8–48 kHz 之间', 'INVALID_WAV');
  }
  if (!data || data.length <= 0) throw new MarkerContractError('WAV 没有 PCM 数据', 'INVALID_WAV');
  const frameBytes = format.channels * 2;
  if (data.length % frameBytes !== 0) throw new MarkerContractError('WAV PCM 帧不完整', 'INVALID_WAV');

  const frames = data.length / frameBytes;
  if (frames > format.rate * 12) throw new MarkerContractError('单个声音最长 12 秒', 'DURATION_LIMIT');

  const cueCount = new Map();
  for (const cue of cues) cueCount.set(cue.id, (cueCount.get(cue.id) ?? 0) + 1);
  const regionCount = new Map();
  for (const region of regions) regionCount.set(region.id, (regionCount.get(region.id) ?? 0) + 1);
  const ambiguities = [];
  for (const [id, count] of cueCount) {
    if (count > 1) ambiguities.push(`标识 ${id} 有 ${count} 个 cue 起点`);
  }
  for (const [id, count] of regionCount) {
    if (count > 1) ambiguities.push(`标识 ${id} 有 ${count} 个 ltxt 区段长度`);
  }

  return {
    bytes, view,
    rate: format.rate,
    channels: format.channels,
    bits: format.bits,
    frames,
    dataOffset: data.offset,
    dataLength: data.length,
    cues,
    regions,
    notes,
    ambiguities,
    sample(frame, channel = 0) {
      if (frame < 0 || frame >= frames) throw new RangeError(`源帧 ${frame} 越界`);
      return view.getInt16(data.offset + (frame * format.channels + channel) * 2, true) / 32768;
    },
    int16(frame, channel = 0) {
      return view.getInt16(data.offset + (frame * format.channels + channel) * 2, true);
    },
  };
}

// Resolve one marker id to {start, length}.  Duplicate cue / ltxt rows make
// the identity ambiguous; a missing side means start or length is unknown.
export function resolveMarker(wave, id) {
  const cueRows = wave.cues.filter(cue => cue.id === id);
  if (cueRows.length > 1) {
    throw new MarkerContractError(`标识 ${id} 歧义：存在 ${cueRows.length} 个同号 cue 点`, 'MARKER_AMBIGUOUS', { id });
  }
  const regionRows = wave.regions.filter(region => region.id === id);
  if (regionRows.length > 1) {
    throw new MarkerContractError(`标识 ${id} 歧义：存在 ${regionRows.length} 个同号 ltxt 区段`, 'MARKER_AMBIGUOUS', { id });
  }
  if (cueRows.length === 0) {
    if (regionRows.length > 0) {
      throw new MarkerContractError(`标识 ${id} 只有 ltxt 长度，缺少 cue 源帧起点`, 'MARKER_INCOMPLETE', { id });
    }
    throw new MarkerContractError(`标识 ${id} 不在 WAV 标记中`, 'MARKER_MISSING', { id });
  }
  if (regionRows.length === 0) {
    throw new MarkerContractError(`标识 ${id} 缺少同标识 ltxt 区段帧数`, 'MARKER_INCOMPLETE', { id });
  }
  const cue = cueRows[0];
  const region = regionRows[0];
  const start = cue.start;
  const length = region.length;
  if (!Number.isInteger(start) || start < 0) {
    throw new MarkerContractError(`标识 ${id} 的源帧起点无效`, 'MARKER_INVALID', { id });
  }
  if (!Number.isInteger(length) || length <= 0) {
    throw new MarkerContractError(`标识 ${id} 的 ltxt 区段帧数无效`, 'MARKER_INVALID', { id, length });
  }
  if (start + length > wave.frames) {
    throw new MarkerContractError(
      `标识 ${id} 区段 ${start}+${length} 越过源末尾 ${wave.frames} 帧`,
      'REGION_OUT_OF_RANGE', { id, start, length, sourceFrames: wave.frames });
  }
  return { id, start, length };
}

export function normalizeId(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const id = Number(value.trim());
    if (id <= 0xffffffff) return id;
  }
  if (typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value.trim())) return Number(value.trim());
  throw new MarkerContractError(`标识 ${JSON.stringify(value)} 不是 cue 数字标识`, 'MARKER_INVALID');
}

function writeFourcc(target, offset, text) {
  for (let i = 0; i < 4; i++) target.setUint8(offset + i, text.charCodeAt(i));
}

// Build a complete RIFF/WAVE with fmt/data/cue/LIST-adtl-ltxt.
// pcm is an ArrayBuffer/Uint8Array of interleaved signed 16 bit samples.
// markers: [{id, start, length}] measured in PRODUCT frames.
export function buildMarkedWav({ rate, channels = 2, pcm, markers = [] }) {
  if (!Number.isInteger(rate) || rate < 1 || rate > 192000) {
    throw new MarkerContractError('成品采样率无效', 'HANDOFF_LIMIT');
  }
  const pcmBytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
  if (pcmBytes.length % (channels * 2) !== 0) throw new MarkerContractError('PCM 字节不完整', 'HANDOFF_LIMIT');
  const frames = pcmBytes.length / (channels * 2);

  const cueSize = markers.length > 0 ? 4 + markers.length * 24 : 0;
  // Every ltxt body is the canonical 20 bytes (all word fields even-sized).
  const adtlBody = markers.length > 0
    ? 4 + markers.reduce((sum) => sum + 8 + 20, 0)
    : 0;
  const listTotal = adtlBody ? 8 + adtlBody : 0;
  const total = 12 + (8 + 16) + (8 + pcmBytes.length + (pcmBytes.length % 2))
    + (cueSize ? 8 + cueSize : 0)
    + listTotal;

  const buffer = new ArrayBuffer(total);
  const out = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  writeFourcc(out, 0, 'RIFF');
  out.setUint32(4, total - 8, true);
  writeFourcc(out, 8, 'WAVE');

  let at = 12;
  writeFourcc(out, at, 'fmt ');
  out.setUint32(at + 4, 16, true);
  out.setUint16(at + 8, 1, true);
  out.setUint16(at + 10, channels, true);
  out.setUint32(at + 12, rate, true);
  out.setUint32(at + 16, rate * channels * 2, true);
  out.setUint16(at + 20, channels * 2, true);
  out.setUint16(at + 22, 16, true);
  at += 24;

  writeFourcc(out, at, 'data');
  out.setUint32(at + 4, pcmBytes.length, true);
  bytes.set(pcmBytes, at + 8);
  at += 8 + pcmBytes.length + (pcmBytes.length % 2);

  if (cueSize) {
    writeFourcc(out, at, 'cue ');
    out.setUint32(at + 4, cueSize, true);
    out.setUint32(at + 8, markers.length, true);
    markers.forEach((marker, i) => {
      const p = at + 12 + i * 24;
      out.setUint32(p, marker.id, true);
      out.setUint32(p + 4, marker.start, true);       // dwPosition
      writeFourcc(out, p + 8, 'data');                 // fccChunk
      out.setUint32(p + 12, 0, true);                  // dwChunkStart
      out.setUint32(p + 16, 0, true);                  // dwBlockStart
      out.setUint32(p + 20, marker.start, true);      // dwSampleOffset
    });
    at += 8 + cueSize;
  }

  if (adtlBody) {
    writeFourcc(out, at, 'LIST');
    out.setUint32(at + 4, adtlBody, true);
    writeFourcc(out, at + 8, 'adtl');
    let sub = at + 12;
    markers.forEach((marker) => {
      writeFourcc(out, sub, 'ltxt');
      out.setUint32(sub + 4, 20, true);
      out.setUint32(sub + 8, marker.id, true);
      out.setUint32(sub + 12, marker.length, true);
      writeFourcc(out, sub + 16, 'rgn ');
      out.setUint16(sub + 20, 0, true);
      out.setUint16(sub + 22, 0, true);
      out.setUint16(sub + 24, 0, true);
      out.setUint16(sub + 26, 0, true);
      sub += 28;
    });
    at += listTotal;
  }

  return { bytes, frames, rate, channels, markers: markers.map(m => ({ ...m })) };
}

export function markedWavBase64(built) {
  if (typeof Buffer !== 'undefined') return Buffer.from(built.bytes).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < built.bytes.length; i += chunk) {
    binary += String.fromCharCode(...built.bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
