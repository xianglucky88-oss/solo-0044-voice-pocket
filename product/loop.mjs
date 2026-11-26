import { requireThat } from '../server/input.mjs';
import { amplitude } from './level.mjs';
import { buses } from './buses.mjs';
import { encodeWave } from './wave-write.mjs';
import { peaks } from './meters.mjs';

const INF = Number.POSITIVE_INFINITY;

function gcd(a, b) {
  let x = Math.abs(a), y = Math.abs(b);
  while (y) [x, y] = [y, x % y];
  return x || 1;
}

function lcm(a, b) {
  return a / gcd(a, b) * b;
}

function objectSelection(value) {
  if (!value || typeof value !== 'object') return {};
  return {
    startMs: value.startMs ?? value.loopStartMs ?? value.selectionStart ?? value.start ?? value.from ?? value.begin,
    endMs: value.endMs ?? value.loopEndMs ?? value.selectionEnd ?? value.end ?? value.to ?? value.finish,
  };
}

// Resolve a half-open millisecond range.  The extra overloads make this small
// pure helper easy to call from tests and from the HTTP/workbench layers.
export function loopRange(rate, startMs, endMs, durationMs) {
  let resolvedRate = rate;
  let resolvedStart = startMs;
  let resolvedEnd = endMs;
  let resolvedDuration = durationMs;

  if (rate && typeof rate === 'object' && !Array.isArray(rate)) {
    const document = rate;
    resolvedRate = document.rate;
    resolvedDuration = document.duration;
    const selection = startMs ?? document.loop ?? document.selection ?? document.range;
    if (startMs && typeof startMs === 'object') {
      ({ startMs: resolvedStart, endMs: resolvedEnd } = objectSelection(startMs));
      resolvedDuration = endMs; // fourth arg is duration in this overload
    } else if (typeof endMs === 'object') {
      ({ startMs: resolvedStart, endMs: resolvedEnd } = objectSelection(endMs));
    } else if (selection && typeof selection === 'object') {
      ({ startMs: resolvedStart, endMs: resolvedEnd } = objectSelection(selection));
    } else {
      resolvedStart = startMs ?? document.loopStart ?? document.loop_start;
      resolvedEnd = endMs ?? document.loopEnd ?? document.loop_end;
    }
  } else if (startMs && typeof startMs === 'object') {
    ({ startMs: resolvedStart, endMs: resolvedEnd } = objectSelection(startMs));
  } else if (endMs && typeof endMs === 'object') {
    ({ startMs: resolvedStart, endMs: resolvedEnd } = objectSelection(endMs));
    resolvedDuration = undefined;
  }

  resolvedRate = Number(resolvedRate);
  resolvedStart = Number(resolvedStart);
  resolvedEnd = Number(resolvedEnd);
  if (resolvedDuration !== undefined && resolvedDuration !== null) resolvedDuration = Number(resolvedDuration);
  requireThat(Number.isInteger(resolvedRate) && resolvedRate > 0, '循环试听需要有效采样率');
  requireThat(Number.isInteger(resolvedStart) && resolvedStart >= 0, '循环起点需要非负整毫秒');
  requireThat(Number.isInteger(resolvedEnd) && resolvedEnd > resolvedStart, '循环止点需要晚于起点的整毫秒');
  requireThat(resolvedEnd - resolvedStart >= 10, '循环选区至少为 10 ms');

  const framesPerMs = resolvedRate / 1000;
  const startFrame = resolvedStart * framesPerMs;
  const endFrame = resolvedEnd * framesPerMs;
  requireThat(Number.isInteger(startFrame) && Number.isInteger(endFrame), '循环起止必须落在整数采样边界');
  if (resolvedDuration !== undefined && resolvedDuration !== null) {
    requireThat(Number.isInteger(resolvedDuration) && resolvedEnd <= resolvedDuration, '循环选区超出节目时长');
  }

  return {
    rate: resolvedRate,
    startMs: resolvedStart,
    endMs: resolvedEnd,
    start: resolvedStart,
    end: resolvedEnd,
    startFrame,
    endFrame,
    frames: endFrame - startFrame,
    windowFrames: Math.round(resolvedRate / 100),
  };
}

export const loopBounds = loopRange;
export const resolveLoopRange = loopRange;
export function selectionRange(startMs, endMs, rate = 48000, durationMs) {
  return loopRange(rate, startMs, endMs, durationMs);
}
export function millisecondRange(startMs, endMs, rate = 48000, durationMs) {
  return loopRange(rate, startMs, endMs, durationMs);
}

export function loopFrameCount(startMs, endMs, rate = 48000) {
  return loopRange(rate, startMs, endMs).frames;
}

export const loopLengthFrames = loopFrameCount;

// Dialogue detection for a loop.  The final partial window borrows samples
// from the beginning of the selection for analysis only; returned flags still
// control only the real frames in that final window.
export function detectLoop(voice, rate, threshold, range = {}, maybeEnd) {
  // Convenience overload: detectLoop(left, right, rate, threshold, start?, end?)
  if (ArrayBuffer.isView(voice) && ArrayBuffer.isView(rate)) {
    const startFrame = Number.isInteger(arguments[4]) ? arguments[4] : 0;
    const endFrame = Number.isInteger(arguments[5]) ? arguments[5] : voice.length;
    return detectLoop([voice, rate], threshold, range, { startFrame, endFrame });
  }

  let channels;
  if (ArrayBuffer.isView(voice)) channels = [voice, voice];
  else if (Array.isArray(voice)) channels = voice;
  else channels = [voice?.left ?? voice?.[0], voice?.right ?? voice?.[1]];
  let [left, right] = channels;
  requireThat(left && right, '循环检测需要合成后的左右声道');
  if (right === undefined) right = left;

  let startFrame = 0;
  let endFrame = left.length;
  let windowFrames;
  if (typeof range === 'number') {
    startFrame = range;
  } else if (range && typeof range === 'object') {
    startFrame = range.startFrame ?? range.start ?? 0;
    endFrame = range.endFrame ?? range.end ?? left.length;
    windowFrames = range.windowFrames ?? range.window;
  }
  if (arguments.length >= 5 && typeof arguments[3] === 'number') {
    startFrame = arguments[3];
    endFrame = arguments[4];
  }
  windowFrames ??= Math.round(rate / 100);
  requireThat(Number.isInteger(windowFrames) && windowFrames > 0, '循环检测窗长度无效');
  requireThat(Number.isInteger(startFrame) && Number.isInteger(endFrame) && startFrame >= 0 && endFrame <= left.length && endFrame > startFrame,
    '循环检测范围无效');

  let gate = threshold;
  if (gate < 0) gate = amplitude(gate); // Accept either dB or linear amplitude.
  const count = endFrame - startFrame;
  const windows = Math.ceil(count / windowFrames);
  const flags = new Uint8Array(windows);

  for (let k = 0; k < windows; k++) {
    const localStart = k * windowFrames;
    const actual = Math.min(windowFrames, count - localStart);
    let square = 0;
    for (let offset = 0; offset < windowFrames; offset++) {
      // Missing tail samples are borrowed from the selection opening.
      const localIndex = offset < actual ? localStart + offset : offset - actual;
      const index = startFrame + localIndex;
      square += (left[index] ** 2 + right[index] ** 2) / 2;
    }
    flags[k] = square / windowFrames >= gate ** 2 ? 1 : 0;
  }

  return { flags, window: windowFrames, windowFrames, startFrame, endFrame, frames: count };
}

export const loopDetection = detectLoop;

function detectorFlags(detector, fallbackWindow) {
  if (ArrayBuffer.isView(detector) || Array.isArray(detector)) {
    return { flags: detector, windowFrames: fallbackWindow };
  }
  requireThat(detector?.flags, '循环包络需要检测窗标记');
  return {
    flags: detector.flags,
    windowFrames: detector.windowFrames ?? detector.window ?? fallbackWindow,
  };
}

function duckFloor(duck = {}) {
  if (Number.isFinite(duck.floor)) return duck.floor;
  if (Number.isFinite(duck.gainFloor)) return duck.gainFloor;
  if (Number.isFinite(duck.minGain)) return duck.minGain;
  if (Number.isFinite(duck.minimumGain)) return duck.minimumGain;
  if (Number.isFinite(duck.minimum)) return duck.minimum;
  if (Number.isFinite(duck.min)) return duck.min;
  return amplitude(-(duck.depth ?? 0));
}

// Exact rational fixed-point analysis.  Normalized depth z=0 is the duck
// floor and z=D is unity gain, so attack/release step sizes are integers.
export function analyzeClosedLoopGain(detector, count, rate, duck = {}) {
  // Alternate positional form: closedLoopGain(flags, window, frames, rate, duck)
  if (typeof duck === 'number') {
    const windowFrames = count;
    const frames = rate;
    const sampleRate = duck;
    const policy = arguments[4] ?? {};
    detector = { flags: detector, windowFrames };
    count = frames;
    rate = sampleRate;
    duck = policy;
  }
  const { flags, windowFrames } = detectorFlags(detector, Math.round(rate / 100));
  const frames = count ?? detector.count ?? detector.frames;
  requireThat(Number.isInteger(frames) && frames > 0, '循环包络帧数无效');

  const attackFrames = duck.attackFrames ?? duck.attackSamples ?? Math.round(rate * (duck.attack ?? 0) / 1000);
  const releaseFrames = duck.releaseFrames ?? duck.releaseSamples ?? Math.round(rate * (duck.release ?? 0) / 1000);
  requireThat(Number.isInteger(attackFrames) && attackFrames >= 0, '循环起压时长无效');
  requireThat(Number.isInteger(releaseFrames) && releaseFrames >= 0, '循环回升时长无效');

  const D = attackFrames > 0 && releaseFrames > 0 ? lcm(attackFrames, releaseFrames)
    : attackFrames > 0 ? attackFrames
    : releaseFrames > 0 ? releaseFrames
    : 1;
  const downStep = attackFrames > 0 ? D / attackFrames : D;
  const upStep = releaseFrames > 0 ? D / releaseFrames : D;
  requireThat(Number.isInteger(downStep) && Number.isInteger(upStep), '循环渐变步长必须可精确表示');

  // F(zD) = clamp(zD + balance, lower, upper).
  let balance = 0;
  let lower = -INF;
  let upper = INF;

  for (let i = 0; i < frames; i++) {
    const active = flags[Math.floor(i / windowFrames)] ? 1 : 0;
    if (active) {
      if (attackFrames === 0) {
        balance = 0; lower = 0; upper = 0; // Immediate target: floor.
        continue;
      }
      balance -= downStep;
      lower = Math.max(0, lower - downStep);
      upper = upper === INF ? INF : upper - downStep;
      if (upper < 0) {
        balance = 0; lower = 0; upper = 0;
      }
    } else {
      if (releaseFrames === 0) {
        balance = 0; lower = D; upper = D; // Immediate target: unity.
        continue;
      }
      balance += upStep;
      lower = lower === -INF ? -INF : lower + upStep;
      upper = Math.min(D, upper + upStep);
      if (lower > D) {
        balance = 0; lower = D; upper = D;
      }
    }
  }

  const candidates = [];
  const domainLow = Math.max(0, lower === -INF ? -INF : lower);
  const domainHigh = Math.min(D, upper === INF ? INF : upper);
  if (balance === 0 && domainHigh >= domainLow) candidates.push(domainHigh);
  if (balance <= 0 && Number.isFinite(lower) && lower >= 0 && lower <= D) candidates.push(lower);
  if (balance >= 0 && Number.isFinite(upper) && upper >= 0 && upper <= D) candidates.push(upper);
  requireThat(candidates.length > 0, '循环包络无法闭合');

  const initialNormalized = Math.max(...candidates);
  const floor = duckFloor(duck);
  const span = 1 - floor;
  const toGain = z => {
    if (z <= 0) return floor;
    if (z >= D) return 1;
    return floor + span * (z / D);
  };
  const initialGain = toGain(initialNormalized);

  return {
    initialGain,
    closingGain: initialGain,
    initialNormalized,
    initialDepth: initialNormalized / D,
    denominator: D,
    balance,
    lower,
    upper,
    attackFrames,
    releaseFrames,
    toGain,
  };
}

export function closedLoopGain(...args) {
  return analyzeClosedLoopGain(...args).initialGain;
}
export function solveLoopInitialGain(...args) {
  return analyzeClosedLoopGain(...args).initialGain;
}
export const closedLoopGainDetails = analyzeClosedLoopGain;
export const analyzeLoopInitialGain = analyzeClosedLoopGain;
export const cyclicInitialGain = closedLoopGain;
export const initialLoopGain = closedLoopGain;
export const closedLoopInitialGain = closedLoopGain;
export const highestClosedGain = closedLoopGain;
export const loopStartGain = closedLoopGain;
export const initialGain = closedLoopGain;
export const highestInitialGain = closedLoopGain;
export const computeLoopInitialGain = closedLoopGain;

// Build a sample-accurate closed loop envelope.  The returned typed array is
// the update-then-apply gain for each frame, matching product/envelope.mjs.
// `.pre` contains gains at frame entry and `.curve` has N+1 boundary gains.
export function loopEnvelope(detector, count, rate, duck = {}) {
  // Alternate positional form: loopEnvelope(flags, window, frames, rate, duck)
  if (typeof duck === 'number') {
    const windowFrames = count;
    const frames = rate;
    const sampleRate = duck;
    const policy = arguments[4] ?? {};
    detector = { flags: detector, windowFrames };
    count = frames;
    rate = sampleRate;
    duck = policy;
  }
  const { flags, windowFrames } = detectorFlags(
    detector,
    arguments.length >= 3 ? Math.round(rate / 100) : undefined,
  );
  const frames = count ?? detector.count ?? detector.frames;
  const solved = analyzeClosedLoopGain({ flags, windowFrames }, frames, rate, duck);
  const { denominator: D, attackFrames, releaseFrames, toGain } = solved;
  const downStep = attackFrames > 0 ? D / attackFrames : D;
  const upStep = releaseFrames > 0 ? D / releaseFrames : D;

  const gains = new Float64Array(frames);
  const post = new Float64Array(frames);
  const curve = new Float64Array(frames + 1);
  let normalized = solved.initialNormalized;
  curve[0] = solved.initialGain;

  for (let i = 0; i < frames; i++) {
    const active = flags[Math.floor(i / windowFrames)] ? 1 : 0;
    // A zero duration ramp completes at the first frame of the change.
    if (active && attackFrames === 0) normalized = 0;
    if (!active && releaseFrames === 0) normalized = D;
    curve[i] = toGain(normalized);
    gains[i] = curve[i];

    if (active) {
      if (attackFrames > 0) normalized = Math.max(0, normalized - downStep);
    } else if (releaseFrames > 0) {
      normalized = Math.min(D, normalized + upStep);
    }
    post[i] = toGain(normalized);
    curve[i + 1] = post[i];
  }

  const initialGain = solved.initialGain;
  Object.defineProperties(post, {
    initialGain: { value: initialGain },
    startGain: { value: initialGain },
    closingGain: { value: initialGain },
    endGain: { value: initialGain },
    gains: { value: post },
    gain: { value: post },
    envelope: { value: post },
    values: { value: post },
    applied: { value: post },
    steps: { value: post },
    post: { value: post },
    pre: { value: gains },
    frameGains: { value: gains },
    startGains: { value: gains },
    curve: { value: curve },
    boundary: { value: curve },
    flags: { value: flags },
    windowFrames: { value: windowFrames },
    denominator: { value: D },
    normalizedInitial: { value: solved.initialNormalized / D },
  });
  return post;
}

export const cyclicEnvelope = loopEnvelope;
export const closedEnvelope = loopEnvelope;
export const loopGainEnvelope = loopEnvelope;

// Mix one closed, half-open selection from the actually synthesized stereo
// buses.  This is the loop-specific path; ordinary mix()/render() are untouched.
export function mixLoop(document, startMs, endMs) {
  const range = loopRange(document, startMs, endMs);
  const { voice, bed } = buses(document);
  const gate = amplitude(document.duck.threshold);
  const detection = detectLoop(voice, document.rate, gate, range);
  const gains = loopEnvelope(detection, range.frames, document.rate, document.duck);

  const left = new Float64Array(range.frames);
  const right = new Float64Array(range.frames);
  for (let local = 0; local < range.frames; local++) {
    const source = range.startFrame + local;
    const gain = gains[local];
    left[local] = voice[0][source] + bed[0][source] * gain;
    right[local] = voice[1][source] + bed[1][source] * gain;
  }

  const meter = peaks(left, right);
  const report = {
    ...meter,
    rate: document.rate,
    frames: range.frames,
    startMs: range.startMs,
    endMs: range.endMs,
    initialGain: gains.initialGain,
    closingGain: gains.closingGain,
    activeWindows: detection.flags.reduce((total, flag) => total + flag, 0),
    flags: Array.from(detection.flags),
  };

  return { left, right, gains, detection, range, report };
}

export const loopMix = mixLoop;

export function renderLoop(document, startMs, endMs) {
  const mixed = mixLoop(document, startMs, endMs);
  const { left, right, range, report, gains, detection } = mixed;
  const bytes = encodeWave(left, right, document.rate);
  return {
    ...range,
    ...report,
    rate: document.rate,
    gains,
    detection,
    report,
    bytes,
    base64: bytes.toString('base64'),
  };
}

export const loopAudition = renderLoop;
export const audition = renderLoop;
export const auditionLoop = renderLoop;
export const buildLoop = renderLoop;
export const createLoop = renderLoop;
export const createLoopAudition = renderLoop;
export const auditionSelection = renderLoop;
export const previewLoop = renderLoop;
export const loopProof = renderLoop;
export const cycleEnvelope = loopEnvelope;
export const periodicEnvelope = loopEnvelope;
export const seamlessEnvelope = loopEnvelope;

export function loopCurve(...args) {
  const applied = loopEnvelope(...args);
  return {
    initialGain: applied.initialGain,
    closingGain: applied.closingGain,
    gains: applied.curve,
    curve: applied.curve,
    boundary: applied.curve,
    frameGains: applied.pre,
    pre: applied.pre,
    applied,
    post: applied.post,
    flags: applied.flags,
    windowFrames: applied.windowFrames,
  };
}
export const loopWindowFlags = detectLoop;
export const loopRmsWindows = detectLoop;

export default {
  loopRange, loopBounds, resolveLoopRange, selectionRange, millisecondRange,
  loopFrameCount, loopLengthFrames,
  detectLoop, loopDetection, loopWindowFlags, loopRmsWindows,
  closedLoopGain, analyzeClosedLoopGain, closedLoopGainDetails,
  cyclicInitialGain, solveLoopInitialGain,
  initialLoopGain, closedLoopInitialGain, highestClosedGain, loopStartGain,
  loopEnvelope, cyclicEnvelope, closedEnvelope, loopGainEnvelope, loopCurve,
  cycleEnvelope, periodicEnvelope, seamlessEnvelope,
  mixLoop, loopMix, renderLoop, loopAudition, audition, auditionLoop,
  buildLoop, createLoop, createLoopAudition, auditionSelection, previewLoop, loopProof,
};
