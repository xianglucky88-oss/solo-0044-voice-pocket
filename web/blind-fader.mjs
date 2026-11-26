export const BLIND_FADE_MS = 5;
export const FADE_MS = BLIND_FADE_MS;

/**
 * Complementary linear A/B weights. At every time, weights[0]+weights[1]=1.
 * A new selection captures the active mid-ramp and continues from there.
 */
export class BlindFader {
  constructor({ fadeMs = BLIND_FADE_MS } = {}) {
    this.fadeMs = fadeMs;
    this.fade = fadeMs / 1000;
    this.selected = 0;
    this.start = 0;
    this.end = 0;
    this.startWeights = [1, 0];
    this.target = [1, 0];
  }

  weightsAt(when = this.start) {
    if (this.end === this.start || when <= this.start) return [...this.startWeights];
    if (when >= this.end) return [...this.target];
    const p = (when - this.start) / (this.end - this.start);
    const first = this.startWeights[0] + (this.target[0] - this.startWeights[0]) * p;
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

export const LinearBlend = BlindFader;
export const BlendFader = BlindFader;
export const SwitchFader = BlindFader;
export const ABFader = BlindFader;

export function rampWeights(startWeights, targetWeights, elapsed, durationMs = BLIND_FADE_MS) {
  if (!durationMs || elapsed >= durationMs) return [...targetWeights];
  if (elapsed <= 0) return [...startWeights];
  const progress = elapsed / durationMs;
  const first = startWeights[0] + (targetWeights[0] - startWeights[0]) * progress;
  return [first, 1 - first];
}

export function complementaryWeight(weightA) {
  return [weightA, 1 - weightA];
}

/** Sample/frame-domain variant used by offline marker tests. */
export class FrameBlindFader extends BlindFader {
  constructor({ sampleRate = 48000, fadeMs = BLIND_FADE_MS } = {}) {
    super({ fadeMs });
    this.sampleRate = sampleRate;
    this.fade = Math.max(0, Math.round(sampleRate * fadeMs / 1000));
  }
}

export function blendSample(a, b, weightA) {
  return a * weightA + b * (1 - weightA);
}

/**
 * Render exactly one output frame per input frame through a sequence of
 * switches. This keeps short markers aligned without restart/drop artifacts.
 */
export function mixFrameTimeline(versionA, versionB, events = [], {
  sampleRate = 48000,
  fadeMs = BLIND_FADE_MS,
  frames,
} = {}) {
  const planar = value => {
    if (value?.left && value?.right) return [value.left, value.right];
    if (Array.isArray(value) && value.length === 2) return value;
    throw new TypeError('时间线混音需要两个平面声道');
  };
  const [aLeft, aRight] = planar(versionA);
  const [bLeft, bRight] = planar(versionB);
  const count = frames ?? Math.min(aLeft.length, bLeft.length);
  const fader = new FrameBlindFader({ sampleRate, fadeMs });
  const switches = events.map(event => ({
    frame: event.frame ?? Math.round((event.time ?? 0) * sampleRate),
    version: Number(event.version ?? event.index ?? event.target ?? 0),
  })).sort((a, b) => a.frame - b.frame);
  const left = new Float64Array(count);
  const right = new Float64Array(count);
  let cursor = 0;
  for (let frame = 0; frame < count; frame++) {
    while (cursor < switches.length && switches[cursor].frame <= frame) {
      const event = switches[cursor++];
      fader.select(event.version, event.frame);
    }
    const [weightA] = fader.weightsAt(frame);
    left[frame] = blendSample(aLeft[frame], bLeft[frame], weightA);
    right[frame] = blendSample(aRight[frame], bRight[frame], weightA);
  }
  return { left, right };
}
