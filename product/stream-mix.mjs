import { open } from 'node:fs/promises';
import { amplitude, stereoBalance } from './level.mjs';
import { FrameReader } from './wave-stream.mjs';
import { resampleStream } from './resample.mjs';
import { peaks as measurePeaks } from './meters.mjs';
import { WAVE_HEADER, packStereo, writeWaveHeader } from './wave-stream-write.mjs';

// 每块 1 秒输出；配合窗口表与有界源缓冲区，全程不持有整稿。
const CHUNK_MS = 1000;

function outputFrames(document) {
  return Math.round(document.duration * document.rate / 1000);
}

// 与旧 buses.mjs 相同的源游标、裁边与重采样语义，只是源帧按需读入。
async function renderBusChunk(document, tracks, readers, gains, frameStart, frameEnd, left, right) {
  const { rate } = document;
  left.fill(0, 0, frameEnd - frameStart);
  right.fill(0, 0, frameEnd - frameStart);
  for (let t = 0; t < tracks.length; t++) {
    const track = tracks[t];
    const reader = readers[t];
    const start = track.start * rate / 1000;
    const end = start + track.length * rate / 1000;
    if (frameEnd <= start || frameStart >= end) continue;
    const sourceEnd = Math.min(reader.info.frames - 1, Math.ceil((track.trim + track.length) * reader.info.rate / 1000) - 1);
    const first = Math.max(frameStart, Math.ceil(start));
    const last = Math.min(frameEnd, Math.ceil(end)) - 1;
    // 一次预取整块输出所需源帧（含线性插值右端点），随后全部同步取样。
    const cursorAt = frame => (track.trim + (frame - start) * 1000 / rate) * reader.info.rate / 1000;
    let lo = Infinity, hi = -Infinity;
    for (let frame = first; frame <= last; frame++) {
      const index = Math.floor(Math.min(sourceEnd, cursorAt(frame)));
      if (index < lo) lo = index;
      if (index > hi) hi = index;
    }
    await reader.load(lo, Math.min(hi + 1, reader.info.frames - 1));
    for (let i = first; i <= last; i++) {
      const cursor = cursorAt(i);
      const slot = i - frameStart;
      for (let c = 0; c < 2; c++) {
        const sample = resampleStream(reader, cursor, c, sourceEnd);
        const value = sample * gains[t][c];
        if (c === 0) left[slot] += value; else right[slot] += value;
      }
    }
  }
}

function selectBus(document, readers, trackGains, bus) {
  const tracks = [], picked = [], gains = [];
  document.tracks.forEach((track, index) => {
    if (track.bus !== bus) return;
    tracks.push(track);
    picked.push(readers[index]);
    gains.push(trackGains[index]);
  });
  return { tracks, readers: picked, gains };
}

// 第一遍：只渲染对白总线，按节目零点起算的 10 ms 窗求 RMS，末窗按实际帧数。
// 始终重建完整窗口表——包络增益与逐帧确定性都依赖它；缓冲区只按单块大小分配。
async function detectVoice(document, budget, readers, trackGains, total, chunkFrames) {
  const { rate, duck } = document;
  const voice = selectBus(document, readers, trackGains, 'voice');
  const window = rate / 100;
  const windowCount = Math.ceil(total / window);
  const flags = new Uint8Array(windowCount);
  const releaseFlags = budget.hold(flags, 'detection-flags');
  const threshold = amplitude(duck.threshold);
  const left = new Float64Array(chunkFrames);
  const right = new Float64Array(chunkFrames);
  const releaseLeft = budget.hold(left, 'voice-left');
  const releaseRight = budget.hold(right, 'voice-right');
  for (let frame = 0; frame < total; frame += chunkFrames) {
    const end = Math.min(total, frame + chunkFrames);
    await renderBusChunk(document, voice.tracks, voice.readers, voice.gains, frame, end, left, right);
    const firstWindow = Math.floor(frame / window);
    const lastWindow = Math.floor((end - 1) / window);
    for (let k = firstWindow; k <= lastWindow; k++) {
      const wStart = k * window, wEnd = Math.min(wStart + window, total);
      let square = 0;
      for (let i = wStart; i < wEnd; i++) square += (left[i - frame] ** 2 + right[i - frame] ** 2) / 2;
      flags[k] = square / (wEnd - wStart) >= threshold ** 2 ? 1 : 0;
    }
  }
  releaseLeft(); releaseRight(); releaseFlags();
  return { flags, window };
}

// 窗起始增益：逐窗推进，窗内每帧按固定斜率变化并夹到目标刻度。
function windowGains(flags, rate, { depth, attack, release }) {
  const floor = amplitude(-depth);
  const span = 1 - floor;
  const down = attack ? span / (rate * attack / 1000) : span;
  const up = release ? span / (rate * release / 1000) : span;
  const starts = new Float64Array(flags.length);
  let gain = 1;
  for (let k = 0; k < flags.length; k++) {
    starts[k] = gain;
    gain = flags[k] ? Math.max(floor, gain - down * rate / 100) : Math.min(1, gain + up * rate / 100);
  }
  return { starts, floor, down, up };
}

function gainAt(frame, window, flags, table) {
  const k = Math.floor(frame / window);
  const step = frame - k * window;
  if (!step) return table.starts[k];
  return flags[k]
    ? Math.max(table.floor, table.starts[k] - table.down * step)
    : Math.min(1, table.starts[k] + table.up * step);
}

// 与 meters.overview 相同的 200 桶边界与正/负峰值、最小底声增益。
function accumulateOverview(buckets, total, frame, leftValue, rightValue, gain) {
  const width = buckets.length;
  const bucket = Math.min(width - 1, Math.floor(frame * width / total));
  const row = buckets[bucket];
  row[0] = Math.max(row[0], leftValue, rightValue);
  row[1] = Math.min(row[1], leftValue, rightValue);
  row[2] = Math.min(row[2], gain);
}

// 一次性构建检测窗口与增益表；之后任意区间渲染复用，结果与从头计算逐帧相同。
export async function prepareMix(document, budget) {
  const total = outputFrames(document);
  const { rate } = document;
  const tracks = document.tracks;
  const trackGains = tracks.map(track => stereoBalance(track.gain, track.pan, track.channels === 1));
  const readers = tracks.map(track => new FrameReader(track.sourcePath, track, budget));
  await Promise.all(readers.map(reader => reader.open()));
  const detectChunk = Math.min(total, Math.round(rate * CHUNK_MS / 1000));
  const detection = await detectVoice(document, budget, readers, trackGains, total, detectChunk);
  const table = windowGains(detection.flags, rate, document.duck);
  const activeWindows = detection.flags.reduce((sum, flag) => sum + flag, 0);
  return {
    total, rate, tracks, trackGains, readers, detection, table, activeWindows,
    async close() { await Promise.all(readers.map(reader => reader.close())); },
  };
}

// 在已准备好的混音上下文上渲染任意 [rangeStart, rangeEnd)。
export async function renderPrepared(context, document, budget, options = {}) {
  const { total, rate, tracks, trackGains, readers, detection, table, activeWindows } = context;
  const rangeStart = options.rangeStart ?? 0;
  const rangeEnd = options.rangeEnd ?? total;
  if (rangeStart < 0 || rangeEnd > total || rangeStart >= rangeEnd) throw new Error('渲染区间无效');
  const releases = [];
  let pcmRelease = null;
  try {
    const chunkFrames = Math.min(rate, total);
    const left = new Float64Array(chunkFrames);
    const right = new Float64Array(chunkFrames);
    releases.push(budget.hold(left, 'mix-left'), budget.hold(right, 'mix-right'));
    const target = options.target ?? null;
    const pcm = target ? null : Buffer.allocUnsafe((rangeEnd - rangeStart) * 4);
    if (pcm) pcmRelease = budget.hold(pcm, 'pcm-output');
    const peak = { leftPeak: 0, rightPeak: 0, clips: 0 };
    const overviewWidth = 200;
    const overview = options.collect
      ? Array.from({ length: overviewWidth }, () => [0, 0, 1])
      : null;
    const voice = selectBus(document, readers, trackGains, 'voice');
    const bed = selectBus(document, readers, trackGains, 'bed');
    let bedLeft = null, bedRight = null;
    if (bed.tracks.length) {
      bedLeft = new Float64Array(chunkFrames);
      bedRight = new Float64Array(chunkFrames);
      releases.push(budget.hold(bedLeft, 'bed-left'), budget.hold(bedRight, 'bed-right'));
    }
    if (target) await writeWaveHeader(target, rate, 2, total * 4);
    for (let frame = rangeStart; frame < rangeEnd; frame += chunkFrames) {
      const end = Math.min(rangeEnd, frame + chunkFrames);
      const count = end - frame;
      // 先只渲染对白总线，再把按包络压低后的底声叠回（与旧 mix.mjs 同序）。
      await renderBusChunk(document, voice.tracks, voice.readers, voice.gains, frame, end, left, right);
      if (bed.tracks.length) {
        await renderBusChunk(document, bed.tracks, bed.readers, bed.gains, frame, end, bedLeft, bedRight);
        for (let i = 0; i < count; i++) {
          const gain = gainAt(frame + i, detection.window, detection.flags, table);
          left[i] += bedLeft[i] * gain;
          right[i] += bedRight[i] * gain;
          if (overview) accumulateOverview(overview, total, frame + i, left[i], right[i], gain);
        }
      } else if (overview) {
        for (let i = 0; i < count; i++) {
          accumulateOverview(overview, total, frame + i, left[i], right[i],
            gainAt(frame + i, detection.window, detection.flags, table));
        }
      }
      const local = measurePeaks(left.subarray(0, count), right.subarray(0, count));
      peak.leftPeak = Math.max(peak.leftPeak, local.leftPeak);
      peak.rightPeak = Math.max(peak.rightPeak, local.rightPeak);
      peak.clips += local.clips;
      const packed = Buffer.allocUnsafe(count * 4);
      const releasePacked = budget.hold(packed, 'pcm-chunk');
      try {
        packStereo(left, right, 0, count, packed);
        if (target) await target.write(packed, 0, count * 4, WAVE_HEADER + frame * 4);
        else packed.copy(pcm, (frame - rangeStart) * 4);
      } finally {
        releasePacked();
      }
    }
    const summary = { id: document.id, rate, duration: document.duration, frames: total, ...peak, activeWindows };
    if (overview) summary.overview = overview;
    if (target) return { summary, total, rangeStart, rangeEnd, pcm: null, releasePcm: () => {} };
    const releasePcm = pcmRelease;
    pcmRelease = null;
    return { summary, total, rangeStart, rangeEnd, pcm, releasePcm };
  } finally {
    releases.reverse().forEach(release => release());
    if (pcmRelease) pcmRelease();
  }
}

// 独立渲染一个区间：内部自建并释放上下文，适合一次性调用。
export async function renderRange(document, budget, options = {}) {
  const context = await prepareMix(document, budget);
  try {
    return await renderPrepared(context, document, budget, options);
  } finally {
    await context.close();
  }
}

// 生成完整校样到磁盘：两遍流式，全程音频字节受预算约束。
export async function renderSession(document, outputPath, budget) {
  const handle = await open(outputPath, 'w');
  const context = await prepareMix(document, budget);
  try {
    const { summary } = await renderPrepared(context, document, budget, {
      target: handle, rangeStart: 0, rangeEnd: context.total, collect: true,
    });
    return summary;
  } finally {
    await handle.close();
    await context.close();
  }
}

export { outputFrames, WAVE_HEADER };
