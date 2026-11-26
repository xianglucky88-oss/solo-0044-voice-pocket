import { amplitude } from './level.mjs';
import { mix } from './mix.mjs';
import { overview, peaks } from './meters.mjs';
import { encodeWave } from './wave-write.mjs';
import { normalize } from './document.mjs';

export { amplitude } from './level.mjs';

export const BLIND_CEILING_DBFS = -1;
export const CEILING_DBFS = BLIND_CEILING_DBFS;
export const TARGET_DBFS = BLIND_CEILING_DBFS;
export const BLIND_FADE_MS = 5;
export const FADE_MS = BLIND_FADE_MS;

function channelsOf(source) {
  if (Array.isArray(source)) {
    if (source.length === 2 && source[0]?.length !== undefined) return source;
    if (source.left && source.right) return [source.left, source.right];
  }
  if (source?.left && source?.right) return [source.left, source.right];
  if (source && typeof source.length === 'number' && Number.isFinite(source[0])) return [source];
  throw new TypeError('盲听倍率需要左右声道数组或混音结果');
}

export function absolutePeak(source) {
  if (typeof source === 'number') return Math.abs(source);
  const channels = channelsOf(source);
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]));
  }
  return peak;
}

/**
 * One pre-quantization linear gain for every blind variant and every time.
 * A peak at exactly -1 dBFS is already safe and therefore uses unity gain.
 */
export function sharedBlindScale(variants, ceilingDb = BLIND_CEILING_DBFS) {
  const ceiling = amplitude(ceilingDb);
  const maxPeak = variants.reduce((max, variant) => Math.max(max, absolutePeak(variant)), 0);
  const scale = maxPeak <= ceiling ? 1 : ceiling / maxPeak;
  return { maxPeak, ceiling, targetPeak: ceiling, ceilingDb, scale, gain: scale };
}

export const commonBlindScale = sharedBlindScale;
export const blindScale = sharedBlindScale;

export function scaleFromPeak(maxPeak, ceilingDb = BLIND_CEILING_DBFS) {
  const ceiling = amplitude(ceilingDb);
  return { maxPeak, ceiling, targetPeak: ceiling, ceilingDb, scale: maxPeak <= ceiling ? 1 : ceiling / maxPeak };
}

export const commonScaleFromPeak = scaleFromPeak;

export function scaleFromPeaks(...peaks) {
  const ceilingDb = typeof peaks.at(-1) === 'number' && peaks.at(-1) <= 0 ? peaks.pop() : BLIND_CEILING_DBFS;
  return scaleFromPeak(Math.max(...peaks.flat().filter(Number.isFinite)), ceilingDb);
}

export const commonScaleForPeaks = scaleFromPeaks;

export function applyLinearScale(variant, scale) {
  if (variant.left && variant.right) {
    for (let i = 0; i < variant.left.length; i++) {
      variant.left[i] *= scale;
      variant.right[i] *= scale;
    }
    return variant;
  }
  const channels = channelsOf(variant);
  for (const channel of channels) for (let i = 0; i < channel.length; i++) channel[i] *= scale;
  return channels.length === 1 ? channels[0] : channels;
}

export const applySharedScale = applyLinearScale;

function finalizeVariant(raw, scale, duckEnabled, scaleInfo, document) {
  const rate = document.rate;
  const rawMeter = peaks(raw.left, raw.right);
  applyLinearScale(raw, scale);
  const meter = peaks(raw.left, raw.right);
  const summary = {
    id: document.id,
    duration: document.duration,
    rate,
    frames: raw.left.length,
    ...meter,
    rawLeftPeak: rawMeter.leftPeak,
    rawRightPeak: rawMeter.rightPeak,
    rawClips: rawMeter.clips,
    overview: overview(raw.left, raw.right, raw.gain),
    activeWindows: raw.report.activeWindows,
    duckEnabled,
    blindScaled: scale !== 1,
    sharedScale: scale,
    ceilingDb: scaleInfo.ceilingDb,
    targetPeak: scaleInfo.targetPeak,
    rawMaxPeak: scaleInfo.maxPeak,
    fadeMs: BLIND_FADE_MS,
  };
  const bytes = encodeWave(raw.left, raw.right, rate);
  return { bytes, summary };
}

export function buildBlindMixes(document) {
  const enabled = mix(document, { duck: true });
  const disabled = mix(document, { duck: false });
  const scaling = sharedBlindScale([enabled, disabled]);
  return {
    enabled,
    disabled,
    on: enabled,
    off: disabled,
    mixes: [enabled, disabled],
    ...scaling,
    scaling,
  };
}

/**
 * Render the ducked and un-ducked proofs with a joint pre-quantization gain.
 * The ordinary render() path intentionally does not use this normalization.
 */
export function renderBlind(document) {
  const built = buildBlindMixes(document);
  const scaleInfo = {
    maxPeak: built.maxPeak,
    ceiling: built.ceiling,
    targetPeak: built.targetPeak,
    ceilingDb: built.ceilingDb,
    scale: built.scale,
  };
  const enabled = finalizeVariant(built.enabled, scaleInfo.scale, true, scaleInfo, document);
  const disabled = finalizeVariant(built.disabled, scaleInfo.scale, false, scaleInfo, document);
  const base = {
    id: document.id,
    duration: document.duration,
    ...scaleInfo,
    fadeMs: BLIND_FADE_MS,
    rate: document.rate,
    frames: built.enabled.left.length,
    channels: 2,
  };
  const proofs = Object.assign([enabled, disabled], { enabled, disabled, on: enabled, off: disabled });
  return {
    ...base,
    enabled,
    disabled,
    a: enabled,
    b: disabled,
    on: enabled,
    off: disabled,
    variants: { enabled, disabled },
    proofs,
    pair: proofs,
  };
}

/** JSON/HTTP-safe form of renderBlind(). */
export function blindPreview(document) {
  const rendered = renderBlind(document);
  const variant = item => ({
    summary: item.summary,
    base64: item.bytes.toString('base64'),
  });
  const enabled = variant(rendered.enabled);
  const disabled = variant(rendered.disabled);
  const proofs = Object.assign([enabled, disabled], { enabled, disabled, on: enabled, off: disabled });
  return {
    id: rendered.id,
    duration: rendered.duration,
    ceilingDb: rendered.ceilingDb,
    targetPeak: rendered.targetPeak,
    maxPeak: rendered.maxPeak,
    scale: rendered.scale,
    gain: rendered.scale,
    fadeMs: rendered.fadeMs,
    rate: rendered.rate,
    frames: rendered.frames,
    channels: rendered.channels,
    enabled,
    disabled,
    a: enabled,
    b: disabled,
    duck: enabled,
    noDuck: disabled,
    on: enabled,
    off: disabled,
    variants: { enabled, disabled },
    proofs,
    pair: proofs,
  };
}

/** Normalize untrusted input and then build the JSON-safe blind preview. */
export function createBlindPreview(input) {
  return blindPreview(normalize(input));
}

/**
 * Time/frame based complementary linear blend.
 *
 * The second weight is always 1-weightA, so the pair sums to one. Switching
 * again captures the current mid-ramp weight and continues from there.
 */
export class LinearBlend {
  constructor(options = {}) {
    const { fadeMs = BLIND_FADE_MS, sampleRate = null, duration = null } = options;
    this.fadeMs = fadeMs;
    this.sampleRate = sampleRate;
    this.fade = sampleRate ? Math.max(0, Math.round(sampleRate * fadeMs / 1000)) : fadeMs / 1000;
    this.duration = duration;
    this.selected = 0;
    this.start = 0;
    this.end = 0;
    this.from = [1, 0];
    this.startWeights = [1, 0];
    this.target = [1, 0];
  }

  weightsAt(when = this.start) {
    if (when <= this.start || this.end === this.start) return [...this.startWeights];
    if (when >= this.end) return [...this.target];
    const progress = (when - this.start) / (this.end - this.start);
    const first = this.startWeights[0] + (this.target[0] - this.startWeights[0]) * progress;
    return [first, 1 - first];
  }

  select(index, when = 0) {
    if (index !== 0 && index !== 1) throw new RangeError('盲听选项只能是 0 或 1');
    this.startWeights = this.weightsAt(when);
    this.selected = index;
    this.target = index === 0 ? [1, 0] : [0, 1];
    this.start = when;
    this.end = when + this.fade;
    return this.weightsAt(when);
  }

  switchTo(index, when = 0) {
    return this.select(index, when);
  }

  settle(index) {
    if (index !== 0 && index !== 1) throw new RangeError('盲听选项只能是 0 或 1');
    this.selected = index;
    this.start = 0;
    this.end = 0;
    this.startWeights = index === 0 ? [1, 0] : [0, 1];
    this.target = [...this.startWeights];
    return [...this.target];
  }
}

export const BlindFader = LinearBlend;
export const BlendFader = LinearBlend;
export const SwitchFader = LinearBlend;
export const ABFader = LinearBlend;

/** Mix one planar stereo frame pair with complementary weights. */
export function blendFrame(frameA, frameB, weightA) {
  const weightB = 1 - weightA;
  if (typeof frameA === 'number') return frameA * weightA + frameB * weightB;
  if (Array.isArray(frameA)) return frameA.map((value, channel) => value * weightA + frameB[channel] * weightB);
  return {
    left: frameA.left * weightA + frameB.left * weightB,
    right: frameA.right * weightA + frameB.right * weightB,
  };
}

function planar(variant) {
  if (variant?.left && variant?.right) return [variant.left, variant.right];
  if (Array.isArray(variant) && variant.length === 2) return variant;
  throw new TypeError('时间线混音需要两个平面声道');
}

/**
 * Offline sample-accurate switch timeline. It emits exactly one output frame
 * per input frame, making short markers immune to restart/drop artifacts.
 *
 * events: [{ frame?:number, time?:number, version:0|1 }], time in seconds.
 */
export function mixBlindTimeline(versionA, versionB, events = [], options = {}) {
  const [aLeft, aRight] = planar(versionA);
  const [bLeft, bRight] = planar(versionB);
  const frames = options.frames ?? Math.min(aLeft.length, bLeft.length);
  const rate = options.sampleRate ?? 48000;
  const fader = new LinearBlend({ fadeMs: options.fadeMs ?? BLIND_FADE_MS, sampleRate: options.frameDomain === false ? null : rate });
  const sorted = events.map(event => ({
    frame: event.frame ?? Math.round((event.time ?? 0) * rate),
    version: event.version ?? event.index ?? event.target,
  })).sort((a, b) => a.frame - b.frame);
  const left = new Float64Array(frames);
  const right = new Float64Array(frames);
  let cursor = 0;
  for (let frame = 0; frame < frames; frame++) {
    while (cursor < sorted.length && sorted[cursor].frame <= frame) {
      const event = sorted[cursor++];
      fader.select(Number(event.version), event.frame);
    }
    const [weightA] = fader.weightsAt(frame);
    const weightB = 1 - weightA;
    left[frame] = aLeft[frame] * weightA + bLeft[frame] * weightB;
    right[frame] = aRight[frame] * weightA + bRight[frame] * weightB;
  }
  return { left, right };
}

export const crossfadeTimeline = mixBlindTimeline;

// Descriptive compatibility aliases.
export const renderBlindPair = renderBlind;
export const buildBlindPair = renderBlind;
export const createBlindPair = renderBlind;
export const makeBlindProof = renderBlind;
export const blindPair = renderBlind;
export const previewBlind = blindPreview;
export const buildBlindProof = blindPreview;
export const createBlindProof = blindPreview;
export const commonGain = sharedBlindScale;
export const computeSharedGain = sharedBlindScale;
export const calculateSharedScale = sharedBlindScale;
export const computeBlindScale = sharedBlindScale;
export const jointScale = sharedBlindScale;
export const matchBlindLevels = sharedBlindScale;
export const crossfade = mixBlindTimeline;
export const blind = renderBlind;
export const createBlind = renderBlind;
export const renderAB = renderBlind;
export const abPreview = blindPreview;

export default {
  BLIND_CEILING_DBFS,
  BLIND_FADE_MS,
  absolutePeak,
  sharedBlindScale,
  scaleFromPeak,
  applyLinearScale,
  buildBlindMixes,
  renderBlind,
  blindPreview,
  createBlindPreview,
  LinearBlend,
  BlindFader,
  mixBlindTimeline,
};
