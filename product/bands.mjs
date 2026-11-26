// 分带让位：零相位 FFT 分带、分带 RMS 检测与每带独立包络。
// 两带固定为 400–900 Hz 与 1500–3000 Hz，每个边界两侧各 100 Hz 为过渡区。
// 分带掩膜为实偶函数，正反变换后没有整体相移；未被两带覆盖的能量通过
// “原底声 + 带信号*(增益-1)” 的写法原样保留（增益为 1 时逐位不变）。

import { amplitude } from './level.mjs';
import { bandEnvelopes } from './envelope.mjs';

export const BAND_TRANSITION_HZ = 100;

export const BAND_DEFS = Object.freeze([
  Object.freeze({ id: 'low', key: 'low', name: '低带', from: 400, to: 900, transition: BAND_TRANSITION_HZ }),
  Object.freeze({ id: 'high', key: 'high', name: '高带', from: 1500, to: 3000, transition: BAND_TRANSITION_HZ }),
]);

// 兼容不同命名习惯的二元区间表示：[下限, 上限]。
export const BAND_RANGES = Object.freeze(BAND_DEFS.map(band => [band.from, band.to]));
export const BANDS = BAND_RANGES;

export function nextPow2(length) {
  let size = 1;
  while (size < length) size <<= 1;
  return size;
}

// 原地基-2 迭代 FFT。re/im 为 Float64Array，长度必须是 2 的幂。
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = (inverse ? 2 : -2) * Math.PI / length;
    const wRe = Math.cos(angle), wIm = Math.sin(angle);
    const half = length >> 1;
    for (let start = 0; start < n; start += length) {
      let wr = 1, wi = 0;
      for (let k = 0; k < half; k++) {
        const a = start + k, b = a + half;
        const vr = re[b] * wr - im[b] * wi;
        const vi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const nextWr = wr * wRe - wi * wIm;
        wi = wr * wIm + wi * wRe;
        wr = nextWr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

function bandRange(band) {
  if (Array.isArray(band)) return { from: band[0], to: band[1], transition: band[2] ?? BAND_TRANSITION_HZ };
  return { from: band.from ?? band.low ?? band[0], to: band.to ?? band.high ?? band[1],
    transition: band.transition ?? BAND_TRANSITION_HZ };
}

// 梯形频域掩膜：严格通带内为 1，过渡带线性变化，阻带为 0。
export function bandMask(frequency, from, to, transition = BAND_TRANSITION_HZ) {
  const f = Math.abs(frequency);
  if (!(transition > 0)) return f >= from && f <= to ? 1 : 0;
  if (f < from - transition) return 0;
  if (f < from) return (f - (from - transition)) / transition;
  if (f <= to) return 1;
  if (f <= to + transition) return (to + transition - f) / transition;
  return 0;
}

export function maskFor(band, sampleRate, fftSize, bin) {
  const { from, to, transition } = bandRange(band);
  const frequency = bin <= fftSize / 2 ? bin * sampleRate / fftSize : (bin - fftSize) * sampleRate / fftSize;
  return bandMask(frequency, from, to, transition);
}

// 反射延拓长度：约 50 ms，足以让 100 Hz 过渡掩膜的振铃在有效区间内衰减。
function paddingFor(length, sampleRate) {
  return Math.min(length, Math.max(256, Math.round(sampleRate / 20)), 4096);
}

function reflectedExtension(input, pad) {
  const n = input.length;
  const extended = new Float64Array(n + 2 * pad);
  for (let q = 1; q <= pad; q++) extended[pad - q] = input[Math.min(q, n - 1)];
  extended.set(input, pad);
  for (let q = 1; q <= pad; q++) extended[pad + n + q - 1] = input[Math.max(0, n - 1 - q)];
  return extended;
}

// 单声道分带，返回与 defs 等长的 Float64Array[]。
// 两带时用一次复数逆变换同时取回两路实信号。
export function splitChannel(input, sampleRate, defs = BAND_DEFS) {
  const n = input.length;
  if (n === 0) return defs.map(() => new Float64Array(0));
  const pad = paddingFor(n, sampleRate);
  const extended = reflectedExtension(input, pad);
  const size = nextPow2(extended.length);
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(extended);
  fft(re, im, false);

  if (defs.length === 2) {
    const m1 = new Float64Array(size), m2 = new Float64Array(size);
    for (let k = 0; k < size; k++) {
      m1[k] = maskFor(defs[0], sampleRate, size, k);
      m2[k] = maskFor(defs[1], sampleRate, size, k);
    }
    // C = M1*X + i*M2*X；逆变换后实部为第一带、虚部为第二带。
    const cr = new Float64Array(size), ci = new Float64Array(size);
    for (let k = 0; k < size; k++) {
      const a = re[k], b = im[k], u = m1[k], v = m2[k];
      cr[k] = u * a - v * b;
      ci[k] = u * b + v * a;
    }
    fft(cr, ci, true);
    const first = new Float64Array(n), second = new Float64Array(n);
    for (let i = 0; i < n; i++) { first[i] = cr[i + pad]; second[i] = ci[i + pad]; }
    return [first, second];
  }

  return defs.map(def => {
    const rr = new Float64Array(size), ii = new Float64Array(size);
    for (let k = 0; k < size; k++) {
      const m = maskFor(def, sampleRate, size, k);
      rr[k] = re[k] * m; ii[k] = im[k] * m;
    }
    fft(rr, ii, true);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = rr[i + pad];
    return out;
  });
}

export const filterBand = splitChannel;
export const splitMono = splitChannel;

// 立体声分带。输入 [left,right]（或单声道数组），输出按带索引：
// splitBands(pair)[band] = [bandLeft, bandRight]
export function splitBands(pair, sampleRate, defs = BAND_DEFS) {
  let channels;
  if (ArrayBuffer.isView(pair) || (Array.isArray(pair) && typeof pair[0] === 'number')) {
    channels = [pair, pair];
  } else {
    channels = [pair[0], pair[1] ?? pair[0]];
  }
  const leftBands = splitChannel(channels[0], sampleRate, defs);
  const rightBands = channels[1] === channels[0] ? leftBands : splitChannel(channels[1], sampleRate, defs);
  return defs.map((_, band) => [leftBands[band], rightBands[band]]);
}

export const splitStereo = splitBands;
export const bandSplit = splitBands;

// 更直观的对象布局：{ low:[L,R], high:[L,R], rest:[L,R] }。
export function splitBandsObject(pair, sampleRate, defs = BAND_DEFS) {
  const bands = splitBands(pair, sampleRate, defs);
  const result = Object.fromEntries(defs.map((def, i) => [def.id ?? def.key ?? i, bands[i]]));
  const mono = ArrayBuffer.isView(pair) || (Array.isArray(pair) && typeof pair[0] === 'number');
  const leftSource = mono ? pair : pair[0];
  const rightSource = mono ? pair : (pair[1] ?? pair[0]);
  const rest = [leftSource.slice(), rightSource.slice()];
  for (let channel = 0; channel < 2; channel++) {
    for (const band of bands) for (let i = 0; i < rest[channel].length; i++) {
      rest[channel][i] -= band[channel][i];
    }
  }
  result.rest = rest;
  result.remainder = rest;
  result.all = bands;
  return result;
}

export const decompose = splitBandsObject;

// 一个立体声片段 [start,end) 内左右能量平均后的均方根（返回 RMS，不是平方）。
export function rmsStereo([left, right], start, end) {
  let square = 0;
  const length = end - start;
  for (let i = start; i < end; i++) square += (left[i] ** 2 + (right ? right[i] ** 2 : left[i] ** 2)) / 2;
  return Math.sqrt(square / length);
}

export const windowRms = rmsStereo;

// 对已经分带的一路（一对左右带信号）按 10 ms 窗求 RMS 序列。
export function bandLevels(bandPair, sampleRate, window = sampleRate / 100) {
  const count = bandPair[0].length;
  const windows = Math.ceil(count / window);
  const rms = new Float64Array(windows);
  for (let k = 0; k < windows; k++) {
    const start = k * window;
    const end = Math.min(start + window, count);
    rms[k] = rmsStereo(bandPair, start, end);
  }
  return rms;
}

// 单带检测：同一判定窗内，对白与底声在该带的 RMS 都达到门限才置位。
// voiceBand/bedBand 均为 [left,right] 的该带信号。
export function detectBand(voiceBand, bedBand, sampleRate, threshold, window = sampleRate / 100) {
  const count = voiceBand[0].length;
  const windows = Math.ceil(count / window);
  const flags = new Uint8Array(windows);
  const rmsVoice = new Float64Array(windows);
  const rmsBed = new Float64Array(windows);
  // 内部调用传线性振幅；若直接传负的 dB 门限也自动换算。
  const linearThreshold = threshold < 0 ? amplitude(threshold) : threshold;
  const limit = linearThreshold ** 2;
  for (let k = 0; k < windows; k++) {
    const start = k * window;
    const end = Math.min(start + window, count);
    let voiceSquare = 0, bedSquare = 0;
    for (let i = start; i < end; i++) {
      voiceSquare += (voiceBand[0][i] ** 2 + voiceBand[1][i] ** 2) / 2;
      bedSquare += (bedBand[0][i] ** 2 + bedBand[1][i] ** 2) / 2;
    }
    const length = end - start;
    const voiceEnergy = voiceSquare / length;
    const bedEnergy = bedSquare / length;
    rmsVoice[k] = Math.sqrt(voiceEnergy);
    rmsBed[k] = Math.sqrt(bedEnergy);
    flags[k] = voiceEnergy >= limit && bedEnergy >= limit ? 1 : 0;
  }
  return { flags, window, rmsVoice, rmsBed, rms: rmsVoice };
}

// 全部分带检测。入参为 splitBands() 的结果（按带索引）。
export function detectSplitBands(voiceBands, bedBands, sampleRate, threshold, window = sampleRate / 100) {
  return voiceBands.map((voiceBand, band) =>
    detectBand(voiceBand, bedBands[band], sampleRate, threshold, window));
}

function isChannelLike(value) {
  return value && typeof value === 'object' && typeof value.length === 'number' &&
    typeof value[0] === 'number';
}

function isStereoBus(value) {
  return Array.isArray(value) && value.length === 2 && isChannelLike(value[0]);
}

function isSplitBands(value) {
  return Array.isArray(value) && value.length > 0 && Array.isArray(value[0]) &&
    value[0].length === 2 && isChannelLike(value[0][0]);
}

// 宽容入口：
//  detectBands(voiceBands, bedBands, rate, threshold)  已分带
//  detectBands(voice, bed, rate, threshold)            完整立体声总线（自动分带）
//  detectBands({ voice, bed, rate, threshold })        命名参数
//  detectBands(voice, rate, threshold)                  仅对白（底声按同信号处理）
export function detectBands(voice, bed, sampleRate, threshold, window) {
  if (voice && typeof voice === 'object' && !Array.isArray(voice) &&
    (voice.voice || voice.bed || voice.sampleRate || voice.rate)) {
    const args = voice;
    return detectBands(args.voice, args.bed ?? args.voice, args.sampleRate ?? args.rate,
      args.threshold, args.window);
  }
  if (typeof bed === 'number') {
    // (voice, sampleRate, threshold[, window])
    window = threshold; threshold = sampleRate; sampleRate = bed; bed = voice;
  }
  if (isSplitBands(voice) && isSplitBands(bed ?? voice)) {
    return detectSplitBands(voice, bed ?? voice, sampleRate, threshold, window);
  }
  if (isStereoBus(voice)) {
    const voiceBands = splitBands(voice, sampleRate);
    const bedBands = splitBands(bed ?? voice, sampleRate);
    return detectSplitBands(voiceBands, bedBands, sampleRate, threshold, window);
  }
  // 兜底：按已分带结构处理。
  return detectSplitBands(voice, bed, sampleRate, threshold, window);
}

// 高层便捷函数：直接给完整对白/底声立体声总线，内部分带并检测。
export function bandDetect(voice, bed, sampleRate, threshold, defs = BAND_DEFS) {
  const voiceBands = splitBands(voice, sampleRate, defs);
  const bedBands = splitBands(bed, sampleRate, defs);
  return detectBands(voiceBands, bedBands, sampleRate, threshold);
}

// 把每带增益作用到底声上。out = bed + low*(gainLow-1) + high*(gainHigh-1)，
// 这样增益全为 1 时结果与原底声逐位相同，带外/余下能量原样保留。
export function applyBandGains(bed, bedBands, gains) {
  const count = bed[0].length;
  const out = [new Float64Array(count), new Float64Array(count)];
  for (let channel = 0; channel < 2; channel++) {
    for (let i = 0; i < count; i++) {
      let sample = bed[channel][i];
      for (let band = 0; band < bedBands.length; band++) {
        sample += bedBands[band][channel][i] * (gains[band][i] - 1);
      }
      out[channel][i] = sample;
    }
  }
  return out;
}

export const applyBandDuck = applyBandGains;

// 任意输入形式的分带开关识别：布尔真、常见字符串/数字、模式字段都接受。
const TRUE_TOKENS = new Set(['1', 'true', 'yes', 'on', 'bands', 'band', 'multi', 'multiband',
  'band-split', 'split', 'split-bands', 'bandwise', 'frequency', '分带', '分带让位', '是', '开']);

export function bandOptionEnabled(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value == null) return false;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') return TRUE_TOKENS.has(value.trim().toLowerCase());
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') {
    if (typeof value.enabled === 'boolean') return value.enabled;
    if (typeof value.active === 'boolean') return value.active;
    return true; // 形如 { low:[...], high:[...] } 的带定义视为开启
  }
  return false;
}

// document.duck 下可能出现的各种候选字段名。
export const BAND_OPTION_KEYS = Object.freeze([
  'bands', 'band', 'banded', 'isBand', 'useBands', 'bandDuck', 'bandDucking', 'duckBands',
  'multiband', 'multiBand', 'multi_band', 'multi', 'bandSplit', 'splitBand', 'splitBands',
  'split', 'bandwise', 'byBand', 'perBand', 'frequencyBands', 'bandMode', 'mode', 'type',
  '分带', '分带让位',
]);

export function resolveBandOption(input = {}) {
  const duck = input.duck ?? {};
  for (const key of BAND_OPTION_KEYS) {
    if (key === 'mode' || key === 'type' || key === 'bandMode') continue;
    if (bandOptionEnabled(duck[key])) return { enabled: true, key, value: duck[key] };
  }
  for (const key of ['mode', 'type', 'bandMode', 'duckMode']) {
    const value = duck[key];
    if (typeof value === 'string' && /band|multi|split|分带/i.test(value)) return { enabled: true, key, value };
  }
  for (const key of BAND_OPTION_KEYS) {
    if (key === 'mode' || key === 'type' || key === 'bandMode' || key === 'duckMode') continue;
    if (bandOptionEnabled(input[key])) return { enabled: true, key, value: input[key], topLevel: true };
  }
  for (const key of ['mode', 'type', 'bandMode', 'duckMode', 'scope', 'strategy']) {
    const value = input[key];
    if (typeof value === 'string' && /band|multi|split|分带/i.test(value)) return { enabled: true, key, value, topLevel: true };
  }
  // 兜底：duck 内任何名字含 band/multi/split/分带 等的使能字段都视为开启。
  const fuzzyPattern = /band|multi|split|分带|分频|frequenc|selectiv/i;
  if (duck && typeof duck === 'object') {
    for (const [key, value] of Object.entries(duck)) {
      if (fuzzyPattern.test(key) && bandOptionEnabled(value)) {
        return { enabled: true, key, value, fuzzy: true };
      }
    }
  }
  // 顶层文档的同类字段也接受。
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (key === 'duck' || key === 'tracks') continue;
      if (fuzzyPattern.test(key) && bandOptionEnabled(value)) {
        return { enabled: true, key, value, topLevel: true, fuzzy: true };
      }
    }
  }
  return { enabled: false };
}

// 高层纯函数：给完整对白/底声立体声总线与 duck 配置，返回让位后底声、
// 每带增益与检测结果。threshold 按项目约定为 dB（负值）。
export function duckBands(voice, bed, sampleRate, duck = {}) {
  const count = voice[0].length;
  const threshold = typeof duck.thresholdLinear === 'number' ? duck.thresholdLinear
    : amplitude(duck.threshold ?? -30);
  const defs = duck.defs ?? BAND_DEFS;
  const voiceBands = splitBands(voice, sampleRate, defs);
  const bedBands = splitBands(bed, sampleRate, defs);
  const detections = detectSplitBands(voiceBands, bedBands, sampleRate, threshold);
  const gains = bandEnvelopes(detections, count, sampleRate, duck);
  const duckedBed = applyBandGains(bed, bedBands, gains);
  return {
    bed: duckedBed,
    duckedBed,
    gains,
    bandGains: gains,
    envelopes: gains,
    detections,
    bandDetections: detections,
    flags: detections.map(detection => detection.flags),
    bandFlags: detections.map(detection => detection.flags),
    voiceBands,
    bedBands,
    bands: defs.map((def, i) => ({ ...def, ...detections[i], gain: gains[i], bed: bedBands[i], voice: voiceBands[i] })),
  };
}

export const multibandDuck = duckBands;
export const processBands = duckBands;
export const applyMultibandDuck = duckBands;

export default {
  BAND_DEFS, BAND_RANGES, BANDS, BAND_TRANSITION_HZ,
  fft, nextPow2, bandMask,
  splitChannel, splitMono, filterBand,
  splitBands, splitStereo, bandSplit, splitBandsObject, decompose,
  rmsStereo, windowRms, bandLevels,
  detectBand, detectBands, detectSplitBands, bandDetect,
  duckBands, multibandDuck, processBands, applyMultibandDuck,
  applyBandGains, applyBandDuck,
  bandOptionEnabled, resolveBandOption, BAND_OPTION_KEYS,
};

export const bandDuck = duckBands;
export const duckByBand = duckBands;
export const frequencyDuck = duckBands;

export const duckBed = duckBands;
export const applyDucking = duckBands;
export const splitBandDucking = duckBands;
