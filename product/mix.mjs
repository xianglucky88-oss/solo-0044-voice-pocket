import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope, bandEnvelopes, combineBandGains } from './envelope.mjs';
import { overview, peaks } from './meters.mjs';
import {
  BAND_DEFS,
  splitBands,
  detectBands,
  applyBandGains,
  resolveBandOption,
} from './bands.mjs';

const sumFlags = flags => flags.reduce((total, flag) => total + flag, 0);

function mixWhole(document, voice, bed) {
  const [left, right] = voice;
  const detection = detect(voice, document.rate, amplitude(document.duck.threshold));
  const gain = envelope(detection, left.length, document.rate, document.duck);
  // 让位后的底声分轨（与相加、削波、量化前的信号一致）。
  const bedOut = [new Float64Array(left.length), new Float64Array(left.length)];
  for (let i = 0; i < left.length; i++) {
    bedOut[0][i] = bed[0][i] * gain[i];
    bedOut[1][i] = bed[1][i] * gain[i];
    left[i] += bedOut[0][i];
    right[i] += bedOut[1][i];
  }
  const activeWindows = sumFlags(detection.flags);
  return {
    left, right, gain, detection,
    bedOut,
    gains: [gain],
    detections: [detection],
    banded: false,
    report: { ...peaks(left, right), overview: overview(left, right, gain), activeWindows },
  };
}

function mixBands(document, voice, bed) {
  const rate = document.rate, count = voice[0].length;
  const threshold = amplitude(document.duck.threshold);
  // 实际分带后的对白与底声左右声道信号。
  const voiceBands = splitBands(voice, rate, BAND_DEFS);
  const bedBands = splitBands(bed, rate, BAND_DEFS);
  const detections = detectBands(voiceBands, bedBands, rate, threshold);
  const gains = bandEnvelopes(detections, count, rate, document.duck);
  const bedOut = applyBandGains(bed, bedBands, gains);
  const [left, right] = voice;
  for (let i = 0; i < count; i++) { left[i] += bedOut[0][i]; right[i] += bedOut[1][i]; }

  const gain = combineBandGains(gains, count);
  const wholeDetection = detect(voice, rate, threshold);
  const counts = detections.map(detection => sumFlags(detection.flags));
  const unionFlags = new Uint8Array(wholeDetection.flags.length);
  for (const detection of detections) for (let k = 0; k < unionFlags.length; k++) {
    if (detection.flags[k]) unionFlags[k] = 1;
  }
  const activeWindows = sumFlags(unionFlags);
  const bandInfo = BAND_DEFS.map((def, i) => ({
    id: def.id, from: def.from, to: def.to,
    flags: detections[i].flags, gain: gains[i],
    activeWindows: counts[i],
    rmsVoice: detections[i].rmsVoice, rmsBed: detections[i].rmsBed,
    voice: voiceBands[i], bed: bedBands[i],
  }));
  return {
    left, right, gain,
    detection: { flags: unionFlags, window: wholeDetection.window },
    wholeDetection,
    detections,
    bandDetections: detections,
    flags: unionFlags,
    bandFlags: detections.map(detection => detection.flags),
    gains,
    bandGains: Object.fromEntries(BAND_DEFS.map((def, i) => [def.id, gains[i]])),
    envelopes: gains,
    bedOut,
    banded: true,
    bands: bandInfo,
    report: {
      ...peaks(left, right),
      overview: overview(left, right, gain),
      activeWindows,
      banded: true,
      bandWindows: counts,
      bands: bandInfo.map(band => ({
        id: band.id, from: band.from, to: band.to, activeWindows: band.activeWindows,
      })),
      lowWindows: counts[0] ?? 0,
      highWindows: counts[1] ?? 0,
      lowActiveWindows: counts[0] ?? 0,
      highActiveWindows: counts[1] ?? 0,
    },
  };
}

export function mix(document) {
  const busesResult = buses(document);
  const { voice, bed } = busesResult;
  // 在原地总混之前保留“未改对白”和“原裁边/增益/声像后的底声总线”。
  const voiceStem = [voice[0].slice(), voice[1].slice()];
  const rawBed = [bed[0].slice(), bed[1].slice()];
  const banded = resolveBandOption(document).enabled;
  const result = banded ? mixBands(document, voice, bed) : mixWhole(document, voice, bed);
  const { left, right, bedOut } = result;

  const stems = { voice: voiceStem, bed: bedOut };
  return {
    ...result,
    // 与对白相加、削波、量化前的让位后底声（左右）。
    bed: bedOut,
    bedLeft: bedOut[0],
    bedRight: bedOut[1],
    beds: bedOut,
    bedSignals: bedOut,
    bedChannels: bedOut,
    duckedBed: bedOut,
    duckedBeds: bedOut,
    processedBed: bedOut,
    processed: bedOut,
    bedStem: bedOut,
    background: bedOut,
    bg: bedOut,
    // 合成后未做让位处理的原始底声总线。
    rawBed,
    bedBus: rawBed,
    originalBed: rawBed,
    // 未被改动的对白总线。
    voice: voiceStem,
    voiceStem,
    dialogue: voiceStem,
    vocals: voiceStem,
    stems,
    busStems: stems,
    tracks: stems,
    // 最终立体声（与 left/right 相同，已经加入底声）。
    master: [left, right],
    stereo: [left, right],
    report: result.report,
  };
}

// 以分带模式执行混音的显式入口（即使文档未带开关也强制分带）。
export function mixBanded(document) {
  const { voice, bed } = buses(document);
  const voiceStem = [voice[0].slice(), voice[1].slice()];
  const result = mixBands(document, voice, bed);
  return { ...result, voice: voiceStem, bed: result.bedOut, duckedBed: result.bedOut };
}

export const bandMix = mixBanded;
export const multibandMix = mixBanded;
