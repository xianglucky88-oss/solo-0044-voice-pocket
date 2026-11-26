import {
  MarkerContractError,
  buildMarkedWav,
  markedWavBase64,
  normalizeId,
  readMarkedWav,
  resolveMarker,
} from './marked-wav.mjs';
import { createRegionResampler, quantize16 } from './band-resample.mjs';

export const LIMITS = Object.freeze({
  maxSeconds: 12,
  maxDocumentBytes: 6 * 1024 * 1024,
  // Reserve room for the JSON envelope / summary around the base64 WAV.
  maxHandoffBase64: 5_900_000,
});

// Exact rational ceiling of cumulative source frames at target rate:
// b_k = ceil(sumLengths_k * targetRate / sourceRate).  Integer math avoids
// float drift on exact junctions (e.g. 1600 frames at 32 -> 24 kHz).
export function outputStarts(lengths, sourceRate, targetRate) {
  const starts = [0];
  let accumulated = 0;
  for (const length of lengths) {
    accumulated += length;
    const numerator = accumulated * targetRate;
    const start = Math.floor((numerator + sourceRate - 1) / sourceRate);
    starts.push(start);
  }
  return starts;
}

export function planConform(wave, rawSequence, options = {}) {
  if (!Array.isArray(rawSequence) || rawSequence.length === 0) {
    throw new MarkerContractError('播放序列至少需要一个标识', 'SEQUENCE_EMPTY');
  }
  const sequence = rawSequence.map(normalizeId);
  const targetRate = options.rate ?? options.targetRate ?? wave.rate;
  if (!Number.isInteger(targetRate) || targetRate < 8000 || targetRate > 48000) {
    throw new MarkerContractError('成品采样率需要在 8–48 kHz 之间的整数', 'HANDOFF_LIMIT');
  }

  const regions = sequence.map(id => resolveMarker(wave, id));
  const starts = outputStarts(regions.map(region => region.length), wave.rate, targetRate);

  const cuts = regions.map((region, index) => {
    const start = starts[index];
    const next = starts[index + 1];
    return {
      occurrence: index + 1,
      id: region.id,
      sourceStart: region.start,
      sourceFrames: region.length,
      start,
      frames: next - start,
      outputRate: targetRate,
    };
  });

  const empty = cuts.find(cut => cut.frames <= 0);
  if (empty) {
    throw new MarkerContractError(
      `标识 ${empty.id}（第 ${empty.occurrence} 次入选）在 ${targetRate} Hz 下没有成品帧`,
      'EMPTY_SEGMENT', empty);
  }

  const frames = starts[starts.length - 1];
  const maxSeconds = options.maxSeconds ?? LIMITS.maxSeconds;
  if (frames > targetRate * maxSeconds) {
    throw new MarkerContractError(
      `交接成品长 ${(frames / targetRate).toFixed(3)} 秒，超过 ${maxSeconds} 秒上限`,
      'HANDOFF_LIMIT', { frames, rate: targetRate, maxSeconds });
  }

  return { sequence, regions, cuts, starts, frames, sourceRate: wave.rate, targetRate };
}

function renderPcm(wave, plan, mapping = 'local') {
  const { cuts, frames, sourceRate, targetRate } = plan;
  const pcm = Buffer.alloc(frames * 4); // always stereo / 16 bit
  const sameRate = sourceRate === targetRate;
  const resampler = sameRate ? null : createRegionResampler(sourceRate, targetRate);
  const sourceChannel = channel => (wave.channels === 1 ? 0 : channel);
  const step = sourceRate / targetRate;

  let accumulated = 0;
  cuts.forEach((cut) => {
    const base = cut.sourceStart;
    const length = cut.sourceFrames;
    if (sameRate) {
      if (wave.channels === 2) {
        for (let i = 0; i < length; i++) {
          const sourceOffset = wave.dataOffset + (base + i) * 4;
          pcm.set(wave.bytes.subarray(sourceOffset, sourceOffset + 4), (cut.start + i) * 4);
        }
      } else {
        for (let i = 0; i < length; i++) {
          const s = wave.int16(base + i, 0);
          pcm.writeInt16LE(s, (cut.start + i) * 4);
          pcm.writeInt16LE(s, (cut.start + i) * 4 + 2);
        }
      }
    } else {
      const readLeft = j => wave.int16(base + j, sourceChannel(0));
      const readRight = j => wave.int16(base + j, sourceChannel(1));
      for (let j = 0; j < cut.frames; j++) {
        const n = cut.start + j;
        // Default 'local': the cut's first product frame is its source frame 0
        // (the same trim+(i-start)*ratio convention as product/buses.mjs).
        // 'continuous' keeps the theoretical accumulated-duration junction as
        // the phase origin, mapping global program time back to source time.
        const p = mapping === 'continuous' ? n * step - accumulated : j * step;
        const left = quantize16(resampler.at(p, length, 0, readLeft));
        const right = quantize16(resampler.at(p, length, 1, readRight));
        pcm.writeInt16LE(left, n * 4);
        pcm.writeInt16LE(right, n * 4 + 2);
      }
    }
    accumulated += length;
  });

  return pcm;
}

// Main entry: marked WAV (bytes/base64) + id sequence -> marked handoff WAV.
export function conformMarkedWav(input, rawSequence, options = {}) {
  const wave = readMarkedWav(input);
  // Duplicate markers are rejected when the ambiguous id is selected (see
  // resolveMarker); listMarkers additionally reports file-wide ambiguities.
  const plan = planConform(wave, rawSequence, options);
  const pcm = renderPcm(wave, plan, options.timeMapping ?? options.mapping ?? 'local');

  // Fresh identity per occurrence so repeated source ids (e.g. 23,17,23) are
  // independently re-cuttable in the handoff.
  const markers = plan.cuts.map((cut, index) => ({
    id: options.markerIdStart ? options.markerIdStart + index : index + 1,
    sourceId: cut.id,
    start: cut.start,
    length: cut.frames,
  }));

  const built = buildMarkedWav({ rate: plan.targetRate, channels: 2, pcm, markers });
  const base64 = markedWavBase64(built);
  const maxBase64 = options.maxBase64 ?? LIMITS.maxHandoffBase64;
  if (base64.length > maxBase64) {
    throw new MarkerContractError(
      `交接件 Base64 为 ${base64.length} 字符，超过大小上限`,
      'HANDOFF_LIMIT', { base64Length: base64.length, maxBase64 });
  }

  const summary = {
    sourceRate: plan.sourceRate,
    rate: plan.targetRate,
    channels: 2,
    frames: plan.frames,
    durationMs: Math.round((plan.frames / plan.targetRate) * 1000),
    sequence: plan.sequence,
    cuts: plan.cuts,
    markers,
    bytes: built.bytes.length,
  };

  const bytes = Buffer.from(built.bytes);
  return {
    bytes,
    buffer: bytes,
    wav: bytes,
    base64,
    summary,
    plan,
    wave,
    frames: plan.frames,
    rate: plan.targetRate,
    markers,
    cuts: plan.cuts,
  };
}

// List markers for the workbench picker without building audio.
export function listMarkers(input) {
  const wave = readMarkedWav(input);
  const byId = new Map();
  for (const cue of wave.cues) {
    byId.set(cue.id, { id: cue.id, start: cue.start, length: null, ambiguous: false });
  }
  for (const region of wave.regions) {
    const row = byId.get(region.id) ?? { id: region.id, start: null, length: null };
    if (row.length !== null) row.ambiguous = true;
    row.length = region.length;
    byId.set(region.id, row);
  }
  const markers = [...byId.values()].sort((a, b) => a.id - b.id);
  return {
    rate: wave.rate,
    channels: wave.channels,
    frames: wave.frames,
    durationMs: Math.round(wave.frames * 1000 / wave.rate),
    markers,
    ambiguities: wave.ambiguities,
  };
}
