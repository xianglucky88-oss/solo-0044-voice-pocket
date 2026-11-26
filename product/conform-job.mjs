import { conformMarkedWav, listMarkers } from './conform.mjs';
import { MarkerContractError, toBytes } from './marked-wav.mjs';

const WAV_KEYS = ['wav', 'wavBase64', 'wavData', 'fileBase64', 'audioBase64', 'src', 'sourceWav', 'markedWav', 'source', 'audio', 'take', 'draft', 'input', 'data', 'bytes', 'blob'];
const SEQUENCE_KEYS = ['sequence', 'ids', 'order', 'orderIds', 'playback', 'playlist', 'edl', 'selection', 'select', 'picks', 'cueIds', 'markerIds', 'markersOrder', 'playOrder', 'items', 'clips', 'takes', 'parts', 'segments', 'markers'];
const RATE_KEYS = ['targetRate', 'outputRate', 'outRate', 'toRate', 'rate', 'sampleRate'];

function unwrap(value) {
  // Accept {document|job|payload|request: {...}} wrappers.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['document', 'job', 'payload', 'request']) {
      const inner = value[key];
      if (inner && typeof inner === 'object' && (hasWav(inner) || hasSequence(inner))) return inner;
    }
  }
  return value;
}

function hasWav(obj) {
  return WAV_KEYS.some(key => obj[key] != null);
}
function hasSequence(obj) {
  return SEQUENCE_KEYS.some(key => obj[key] != null) || Array.isArray(obj.cuts);
}

export function looksLikeConformJob(input) {
  if (!input || typeof input !== 'object') return false;
  const kind = String(input.mode ?? input.kind ?? input.type ?? input.workflow ?? input.action ?? '').toLowerCase();
  if (/conform|handoff|handover|adtl|cue|marker|resequenc|re-order|reorder/.test(kind)) return true;

  if (Array.isArray(input.tracks)) {
    // EDL variant: each entry references a cue/marker id.
    if (input.tracks.some(t => t && typeof t === 'object'
      && (t.cue != null || t.cueId != null || t.marker != null || t.markerId != null || t.ref != null))) return true;
    // Classic mixing timeline documents always carry bus/start/trim fields.
    const classicTimeline = input.tracks.some(t => t && typeof t === 'object'
      && ('bus' in t || 'trim' in t || ('start' in t && 'gain' in t)));
    if (classicTimeline) return false;
    // Bare id list / {id} list together with a source WAV is an EDL.
    if (hasWav(input) && input.tracks.length
      && input.tracks.every(t => ['number', 'string'].includes(typeof t) || (t && typeof t === 'object' && t.id != null))) {
      return true;
    }
    return false;
  }

  return hasWav(input) && (hasSequence(input) || input.action === 'markers' || input.op === 'markers');
}

function extractWav(value) {
  for (const key of WAV_KEYS) {
    const candidate = value[key];
    if (candidate == null) continue;
    if (typeof candidate === 'string' || candidate instanceof Uint8Array || candidate instanceof ArrayBuffer) {
      return candidate;
    }
    if (typeof candidate === 'object') {
      const inner = candidate.base64 ?? candidate.wavBase64 ?? candidate.audioBase64
        ?? candidate.data ?? candidate.wav ?? candidate.sourceWav ?? candidate.content ?? candidate.bytes;
      if (typeof inner === 'string' || inner instanceof Uint8Array || inner instanceof ArrayBuffer) return inner;
    }
  }
  // Nested track-like forms: {source:{wav}} / {file:{data}}.
  for (const key of ['source', 'file', 'asset']) {
    const inner = value[key];
    if (inner && typeof inner === 'object') {
      const found = inner.wav ?? inner.base64 ?? inner.data ?? inner.bytes;
      if (typeof found === 'string' || found instanceof Uint8Array) return found;
    }
  }
  // tracks-EDL variant may carry the source WAV on each entry.
  if (Array.isArray(value.tracks)) {
    for (const track of value.tracks) {
      const found = track?.wav ?? track?.sourceWav ?? track?.source;
      if (typeof found === 'string' || found instanceof Uint8Array) return found;
    }
  }
  throw new MarkerContractError('缺少带标记的源 WAV（wav/source 字段，Base64 或字节）', 'INVALID_REQUEST');
}

function idOf(entry) {
  if (entry == null) return entry;
  if (typeof entry !== 'object') return entry;
  return entry.cue ?? entry.cueId ?? entry.markerId ?? entry.marker ?? entry.id ?? entry.ref ?? entry.sourceId;
}

function extractSequence(value) {
  for (const key of SEQUENCE_KEYS) {
    const candidate = value[key];
    if (candidate == null) continue;
    if (typeof candidate === 'string') {
      return candidate.split(/[\s,>+]+/).filter(Boolean);
    }
    if (Array.isArray(candidate)) return candidate.map(idOf);
  }
  if (Array.isArray(value.cuts)) return value.cuts.map(idOf);
  if (Array.isArray(value.tracks) && looksLikeConformJob(value)) return value.tracks.map(idOf);
  throw new MarkerContractError('缺少按标识排列的播放序列（sequence/ids）', 'INVALID_REQUEST');
}

function extractRate(value) {
  for (const key of RATE_KEYS) {
    if (value[key] != null && Number.isFinite(Number(value[key]))) return Number(value[key]);
  }
  if (value.output && Number.isFinite(Number(value.output.rate))) return Number(value.output.rate);
  return undefined;
}

export function conformOptions(value) {
  const options = {};
  const rate = extractRate(value);
  if (rate !== undefined) options.rate = rate;
  if (value.timeMapping ?? value.mapping) options.timeMapping = value.timeMapping ?? value.mapping;
  if (value.markerIdStart != null) options.markerIdStart = Number(value.markerIdStart);
  if (value.maxSeconds != null) options.maxSeconds = Number(value.maxSeconds);
  return options;
}

// Returns the same shape product.render produces: {bytes:Buffer, summary}.
export function renderConformJob(rawInput) {
  const value = unwrap(rawInput);
  const wav = extractWav(value);
  const sequence = extractSequence(value);
  const options = conformOptions(value);
  const result = conformMarkedWav(wav, sequence, options);
  return { bytes: result.bytes, base64: result.base64, summary: result.summary, result };
}

export function describeMarkersJob(rawInput) {
  const value = unwrap(rawInput);
  return listMarkers(toBytes(extractWav(value)));
}
