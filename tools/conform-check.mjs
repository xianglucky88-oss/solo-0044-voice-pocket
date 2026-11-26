import assert from 'node:assert/strict';
import {
  conformMarkedWav,
  listMarkers,
  outputStarts,
} from '../product/conform.mjs';
import { buildMarkedWav, readMarkedWav } from '../product/marked-wav.mjs';

const deg = d => d * Math.PI / 180;
const AMP = 0.25;

// Interleaved int16 stereo PCM filled by per-frame float setters.
function buildSource(rate, frames) {
  const pcm = Buffer.alloc(frames * 4);
  const api = {
    pcm,
    set(frame, l, r) {
      const q = v => Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
      pcm.writeInt16LE(q(l), frame * 4);
      pcm.writeInt16LE(q(r), frame * 4 + 2);
    },
  };
  return api;
}

function markedFixture(rate, frames, defs, pcm) {
  return Buffer.from(buildMarkedWav({ rate, channels: 2, pcm, markers: defs }).bytes);
}

// Paint a tone local to [start, start+length): phase is the onset phase at
// the region's first source frame.
function paintLocalTone(api, rate, start, length, fl, fr, phaseL, phaseR, amp = AMP) {
  for (let i = 0; i < length; i++) {
    const l = fl ? amp * Math.sin(2 * Math.PI * fl * i / rate + phaseL) : 0;
    const r = fr ? amp * Math.sin(2 * Math.PI * fr * i / rate + phaseR) : 0;
    api.set(start + i, l, r);
  }
}

// ---- 1. exact frame arithmetic from the spec ------------------------------

{
  const { pcm } = buildSource(32000, 4000);
  const wav = markedFixture(32000, 4000, [
    { id: 17, start: 101, length: 1603 },
    { id: 23, start: 900, length: 1603 },
  ], pcm);
  const result = conformMarkedWav(wav, [23, 17, 23], { rate: 24000 });
  assert.deepEqual(result.plan.starts, [0, 1203, 2405, 3607]);
  assert.equal(result.summary.frames, 3607);
  assert.deepEqual(result.summary.cuts.map(c => c.start), [0, 1203, 2405]);
  assert.deepEqual(result.summary.cuts.map(c => c.frames), [1203, 1202, 1202]);
  assert.deepEqual(result.summary.markers.map(m => [m.id, m.start, m.length]), [
    [1, 0, 1203], [2, 1203, 1202], [3, 2405, 1202],
  ]);

  const handed = readMarkedWav(result.bytes);
  assert.equal(handed.rate, 24000);
  assert.equal(handed.frames, 3607);
  const last = handed.regions.find(r => r.id === 3);
  const lastCue = handed.cues.find(c => c.id === 3);
  assert.equal(lastCue.start, 2405);
  assert.equal(last.length, 1202);

  // Independently re-cut the last 1202 frames from the handoff markers.
  const recut = conformMarkedWav(result.bytes, [3], { rate: 24000 });
  assert.equal(recut.summary.frames, 1202);
  for (let f = 0; f < 1202; f++) {
    assert.equal(recut.wave.int16(f, 0), handed.int16(2405 + f, 0));
    assert.equal(recut.wave.int16(f, 1), handed.int16(2405 + f, 1));
  }
  console.log('1. frame arithmetic + independent recut of last 1202: OK');
}

// ---- 2. boundary helper exactness ------------------------------------------

{
  assert.deepEqual(outputStarts([1603, 1603, 1603], 32000, 24000), [0, 1203, 2405, 3607]);
  assert.deepEqual(outputStarts([1600, 1600], 32000, 24000), [0, 1200, 2400]);
  assert.deepEqual(outputStarts([1], 48000, 16000), [0, 1]);
  console.log('2. boundary arithmetic: OK');
}

// ---- 3. same rate is bit-exact frame concatenation -------------------------

{
  const { pcm } = buildSource(48000, 3000);
  for (let i = 0; i < 3000; i++) {
    pcm.writeInt16LE((i * 7919) % 60000 - 30000, i * 4);
    pcm.writeInt16LE((i * 104729) % 60000 - 30000, i * 4 + 2);
  }
  const wav = markedFixture(48000, 3000, [
    { id: 1, start: 10, length: 100 },
    { id: 2, start: 500, length: 77 },
  ], pcm);
  const out = conformMarkedWav(wav, [2, 1, 2, 1]);
  assert.equal(out.summary.frames, 77 + 100 + 77 + 100);
  const outWave = readMarkedWav(out.bytes);
  const seq = [[500, 77], [10, 100], [500, 77], [10, 100]];
  let n = 0;
  for (const [start, len] of seq) {
    for (let i = 0; i < len; i++, n++) {
      assert.equal(outWave.int16(n, 0), pcm.readInt16LE((start + i) * 4));
      assert.equal(outWave.int16(n, 1), pcm.readInt16LE((start + i) * 4 + 2));
    }
  }
  console.log('3. same-rate bit exact concat/repeat: OK');
}

// ---- 4. DSP tolerance harness ----------------------------------------------

function verifyToneCut(label, result, decoded, cutIndex, targetRate, freqs, phases) {
  const cut = result.summary.cuts[cutIndex];
  const nyquist = targetRate / 2;
  const edge = Math.ceil(0.02 * targetRate);
  const lo = cut.start + edge;
  const hi = cut.start + cut.frames - edge;
  assert.ok(hi > lo, `${label}: interior ${hi - lo} frames`);
  for (let ch = 0; ch < 2; ch++) {
    const f = freqs[ch];
    const phi = phases[ch];
    let peakError = 0;
    let residual = 0;
    for (let n = lo; n < hi; n++) {
      const j = n - cut.start; // local product frame
      const ideal = AMP * Math.sin(2 * Math.PI * f * j / targetRate + phi);
      const actual = decoded.int16(n, ch) / 32768;
      peakError = Math.max(peakError, Math.abs(actual - ideal));
      residual = Math.max(residual, Math.abs(actual));
    }
    const ratio = f / nyquist;
    if (ratio <= 0.8) {
      assert.ok(peakError <= 0.01 * AMP,
        `${label} ch${ch} f=${f} ratio=${ratio.toFixed(2)} fidelity peak=${peakError.toExponential(3)}`);
      console.log(`   ${label} ch${ch} f=${f} (${ratio.toFixed(2)} Nq): error=${peakError.toExponential(2)} / limit ${(0.01 * AMP).toFixed(5)}`);
    } else if (ratio >= 1.15 && f < result.summary.sourceRate / 2) {
      assert.ok(residual <= 0.01 * AMP,
        `${label} ch${ch} f=${f} ratio=${ratio.toFixed(2)} residual=${residual.toExponential(3)}`);
      console.log(`   ${label} ch${ch} f=${f} (${ratio.toFixed(2)} Nq): residual=${residual.toExponential(2)} / limit ${(0.01 * AMP).toFixed(5)}`);
    } else {
      console.log(`   ${label} ch${ch} f=${f} (${ratio.toFixed(2)} Nq, transition): error=${peakError.toExponential(2)} residual=${residual.toExponential(2)}`);
    }
  }
}

// Signature case: a 1603-frame lead cut then a 1601-frame tone cut,
// L=1 kHz / R=14 kHz, onset phases 30 / 60 deg, 32 -> 24 kHz.
{
  const sr = 32000;
  const src = buildSource(sr, 3400);
  // Lead region [0,1603): arbitrary non-zero material.
  for (let i = 0; i < 1603; i++) src.set(i, 0.1 * Math.sin(i / 7), 0.1 * Math.cos(i / 9));
  // Tone region [1603,3204): onset phase applies at its own first frame.
  paintLocalTone(src, sr, 1603, 1601, 1000, 14000, deg(30), deg(60));
  const wav = markedFixture(sr, 3400, [
    { id: 1, start: 0, length: 1603 },
    { id: 2, start: 1603, length: 1601 },
  ], src.pcm);
  const result = conformMarkedWav(wav, [1, 2], { rate: 24000 });
  assert.deepEqual(result.summary.cuts.map(c => [c.start, c.frames]), [[0, 1203], [1203, 1200]]);
  const decoded = readMarkedWav(result.bytes);
  verifyToneCut('32->24 lead1603+tone1601', result, decoded, 1, 24000, [1000, 14000], [deg(30), deg(60)]);
  console.log('4a. signature 1603 + 1601 phase case: OK');
}

// Single-region sweep across the spec frequency classes and ratios.
function singleCase(label, sr, tr, length, start, fl, fr) {
  const src = buildSource(sr, start + length + 100);
  paintLocalTone(src, sr, start, length, fl, fr, deg(30), deg(60));
  // Loud distractors outside the region must not leak in.
  src.pcm.writeInt16LE(32000, (start - 1) * 4);
  src.pcm.writeInt16LE(-32000, (start + length) * 4 + 2);
  const wav = markedFixture(sr, start + length + 100, [{ id: 9, start, length }], src.pcm);
  const result = conformMarkedWav(wav, [9], { rate: tr });
  const decoded = readMarkedWav(result.bytes);
  verifyToneCut(label, result, decoded, 0, tr, [fl, fr], [deg(30), deg(60)]);
}
singleCase('32->24 1k/14k', 32000, 24000, 4000, 500, 1000, 14000);
singleCase('32->24 9k/13.8k edges', 32000, 24000, 8000, 100, 9600, 13800);
singleCase('48->24 4k/14k', 48000, 24000, 6000, 100, 4000, 14000);
singleCase('48->16 3k/10k', 48000, 16000, 6000, 100, 3000, 10000);
singleCase('44.1->24 2k/13k', 44100, 24000, 6000, 77, 2000, 13000);
console.log('4b. DSP sweep: OK');

// ---- 5. out-of-region isolation (interior vs ideal) -------------------------

{
  const sr = 32000;
  const src = buildSource(sr, 4000);
  paintLocalTone(src, sr, 1000, 1603, 1000, 1000, 0, 0);
  for (const f of [999, 998, 997, 996, 2603, 2604, 2605, 2606]) {
    src.pcm.writeInt16LE(32000, f * 4);
    src.pcm.writeInt16LE(-32000, f * 4 + 2);
  }
  const wav = markedFixture(sr, 4000, [{ id: 7, start: 1000, length: 1603 }], src.pcm);
  const result = conformMarkedWav(wav, [7], { rate: 24000 });
  const decoded = readMarkedWav(result.bytes);
  const edge = Math.ceil(0.02 * 24000);
  let peak = 0;
  for (let n = edge; n < result.frames - edge; n++) {
    const ideal = AMP * Math.sin(2 * Math.PI * 1000 * n / 24000);
    peak = Math.max(peak, Math.abs(decoded.int16(n, 0) / 32768 - ideal));
  }
  assert.ok(peak <= 0.0025, `outside samples leaked: peak ${peak}`);
  console.log('5. out-of-region isolation: OK');
}

// ---- 6. error contract ------------------------------------------------------

function expectCode(fn, code) {
  try { fn(); }
  catch (error) {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return error;
  }
  throw new assert.AssertionError({ message: `expected ${code} to throw` });
}

{
  const silent = Buffer.alloc(3000 * 4);
  const missing = markedFixture(32000, 3000, [{ id: 5, start: 10, length: 100 }], silent);
  expectCode(() => conformMarkedWav(missing, [999], { rate: 24000 }), 'MARKER_MISSING');

  const dup = Buffer.from(buildMarkedWav({
    rate: 32000, channels: 2, pcm: silent,
    markers: [{ id: 5, start: 10, length: 100 }, { id: 5, start: 20, length: 50 }],
  }).bytes);
  expectCode(() => conformMarkedWav(dup, [5], { rate: 24000 }), 'MARKER_AMBIGUOUS');

  const over = markedFixture(32000, 1000, [{ id: 2, start: 900, length: 1603 }], Buffer.alloc(1000 * 4));
  expectCode(() => conformMarkedWav(over, [2], { rate: 24000 }), 'REGION_OUT_OF_RANGE');

  const tiny = markedFixture(48000, 10, [
    { id: 1, start: 0, length: 1 },
    { id: 2, start: 2, length: 1 },
  ], Buffer.alloc(10 * 4));
  expectCode(() => conformMarkedWav(tiny, [1, 2], { rate: 16000 }), 'EMPTY_SEGMENT');

  const longFrames = 32000 * 12;
  const long = markedFixture(32000, longFrames, [{ id: 1, start: 0, length: longFrames }], Buffer.alloc(longFrames * 4));
  expectCode(() => conformMarkedWav(long, [1, 1], { rate: 24000 }), 'HANDOFF_LIMIT');

  console.log('6. error contract (ambiguous / missing / overrun / empty / limit): OK');
}

// ---- 7. listMarkers ---------------------------------------------------------

{
  const wav = markedFixture(32000, 4000, [
    { id: 17, start: 101, length: 1603 },
    { id: 23, start: 900, length: 1603 },
  ], Buffer.alloc(4000 * 4));
  const info = listMarkers(wav);
  assert.equal(info.rate, 32000);
  assert.deepEqual(info.markers.map(m => [m.id, m.start, m.length]), [[17, 101, 1603], [23, 900, 1603]]);
  console.log('7. listMarkers: OK');
}

console.log('\nALL CONFORM CHECKS PASSED');
