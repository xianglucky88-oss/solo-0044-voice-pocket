import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.mjs';
import { writeSparseWave, formData } from './wav-fixtures.mjs';
import { makeBudget, AUDIO_BUDGET } from '../product/budget.mjs';
import { normalizeSession } from '../product/long-document.mjs';
import { renderPrepared, renderSession, prepareMix, outputFrames } from '../product/stream-mix.mjs';
import { WAVE_HEADER } from '../product/wave-stream-write.mjs';
import * as fsx from 'node:fs/promises';

const storage = await mkdtemp(join(tmpdir(), 'media-longform-'));
let server;
async function open() { server = await start({ port: 0, storage }); }
async function close() { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
const get = (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);

const OUT_RATE = 48000;
const DURATION_MS = 20 * 60 * 1000 + 7; // 二十分钟另七毫秒
const BED_RATE = 44100;
const ATTACK_MS = 15;
const RELEASE_MS = 300;
const THRESHOLD_DB = -28;
const DEPTH_DB = 15;
const VOICE_AMPLITUDE = 0.4;

// 末窗实际 RMS 高于门限 6%。检测按合成后左右均方能量，单声道等功率声像
// （pan=0）每声道为 0.7071 倍，故源振幅需补偿 sqrt(2) 才能使检测 RMS 命中目标。
const thresholdAmp = 10 ** (THRESHOLD_DB / 20);
const PAN_0 = Math.SQRT1_2;
const lastWindowAmp = (thresholdAmp * 1.06) / PAN_0;
const voiceBurstAmp = VOICE_AMPLITUDE / PAN_0;

function buildVoicePath(dir) {
  // 对白只在十分钟起的四窗（节目轴 600000–600040 ms）和最后七毫秒达标，其余静音。
  // 末窗按实际帧数：节目余下恰好 7 ms（336 帧），整窗 RMS 高于门限 6%。
  const frames = Math.round(DURATION_MS * OUT_RATE / 1000);
  const window = OUT_RATE / 100;
  const voiceStart = 600 * window;
  const lastWindowStart = frames - (frames % window || window);
  const path = join(dir, 'voice.wav');
  return writeSparseWave(path, OUT_RATE, 1, frames, frame => {
    if (frame >= voiceStart && frame < voiceStart + 4 * window) return voiceBurstAmp;
    if (frame >= lastWindowStart) return lastWindowAmp;
    return null;
  }).then(() => path);
}

function buildBedPath(dir) {
  // 44.1 kHz 底声，裁剪掉前 2 秒后铺满节目；恒定低电平便于量回升。
  const frames = Math.ceil((2 + DURATION_MS / 1000) * BED_RATE);
  const path = join(dir, 'bed.wav');
  return writeSparseWave(path, BED_RATE, 1, frames, frame => (frame < 2 * BED_RATE ? null : 0.12)).then(() => path);
}

function document(voicePath, bedPath) {
  return {
    id: 'gallery-long',
    duration: DURATION_MS,
    rate: OUT_RATE,
    tracks: [
      { id: 'narration', bus: 'voice', wav: 'part:voice', start: 0, trim: 0, length: DURATION_MS, gain: 0, pan: 0 },
      { id: 'floor', bus: 'bed', wav: 'part:bed', start: 0, trim: 2000, length: DURATION_MS, gain: 0, pan: 0 },
    ],
    duck: { threshold: THRESHOLD_DB, depth: DEPTH_DB, attack: ATTACK_MS, release: RELEASE_MS },
  };
}

async function upload(doc, voicePath, bedPath) {
  const { boundary, body } = formData([
    ['document', { data: JSON.stringify(doc) }],
    ['voice', { filename: 'voice.wav', data: await readFile(voicePath) }],
    ['bed', { filename: 'bed.wav', data: await readFile(bedPath) }],
  ]);
  const response = await get('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body,
  });
  const payload = await response.json();
  assert.equal(response.status, 201, JSON.stringify(payload).slice(0, 300));
  return payload;
}

function readWavHead(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buffer.toString('ascii', 8, 12), 'WAVE');
  const rate = buffer.readUInt32LE(24);
  const dataLength = buffer.readUInt32LE(40);
  return { rate, dataLength, channels: buffer.readUInt16LE(22) };
}

async function checkLongform() {
  const dir = await mkdtemp(join(tmpdir(), 'longform-fixture-'));
  try {
    const [voicePath, bedPath] = await Promise.all([buildVoicePath(dir), buildBedPath(dir)]);
    const doc = document(voicePath, bedPath);

    // 产品层直跑：预算、窗口检测、末窗帧数与任意区间确定性。
    // 检测只做一遍，之后所有区间复用同一窗口表，逐帧结果与从头连续计算一致。
    const budget = makeBudget('长稿测试');
    const normalized = await normalizeSession({ ...doc, tracks: [
      { ...doc.tracks[0], wav: voicePath }, { ...doc.tracks[1], wav: bedPath }],
    }, async path => path);
    const total = outputFrames(normalized);
    assert.equal(total, Math.round(DURATION_MS * OUT_RATE / 1000));
    const context = await prepareMix(normalized, budget);
    const renderPart = async (start, end, label = '区间') => {
      const partBudget = makeBudget(label);
      const part = await renderPrepared(context, normalized, partBudget, { rangeStart: start, rangeEnd: end });
      return { part, partBudget };
    };
    // 完整输出只走落盘路径；区间渲染的工作缓冲固定整秒块，峰值与整稿长度无关。
    {
      const { part, partBudget } = await renderPart(0, OUT_RATE, '探针');
      part.releasePcm();
      assert.ok(partBudget.peak <= AUDIO_BUDGET, `峰值 ${partBudget.peak} 超过 ${AUDIO_BUDGET}`);
    }

    // 头部采样率与音频字节数与实际一致，且为 16 位立体声。
    const wavPath = join(dir, 'proof.wav');
    const summary = await renderSession(normalized, wavPath, makeBudget('落盘测试'));
    const head = Buffer.alloc(WAVE_HEADER);
    const handle = await fsx.open(wavPath, 'r');
    await handle.read(head, 0, WAVE_HEADER, 0);
    await handle.close();
    const meta = readWavHead(head);
    assert.equal(meta.rate, OUT_RATE);
    assert.equal(meta.channels, 2);
    assert.equal(meta.dataLength, summary.frames * 4);
    assert.equal(head.readUInt32LE(4) + 8, WAVE_HEADER + meta.dataLength);

    // 任意顺序和长度取得的 PCM，逐帧等于从头连续计算的对应结果。
    const ranges = [
      [0, 48000], [48000, 96000], [total - 1000, total],
      [600 * 480, 600 * 480 + 12345], [123, 456], [total - 336, total],
    ];
    for (const [start, end] of ranges) {
      const { part, partBudget } = await renderPart(start, end);
      assert.equal(part.pcm.length, (end - start) * 4);
      const fullHandle = await fsx.open(wavPath, 'r');
      const expected = Buffer.allocUnsafe((end - start) * 4);
      await fullHandle.read(expected, 0, expected.length, WAVE_HEADER + start * 4);
      await fullHandle.close();
      assert.ok(part.pcm.equals(expected), `区间 ${start}-${end} 与整稿逐帧不一致`);
      part.releasePcm();
      assert.ok(partBudget.peak <= AUDIO_BUDGET);
    }

    // 对白窗：十分钟起四窗 + 末窗；末窗只有 336 帧（七毫秒）。
    assert.equal(summary.activeWindows, 5);
    const windowCount = Math.ceil(total / (OUT_RATE / 100));
    assert.equal(total - (windowCount - 1) * (OUT_RATE / 100), 336);

    // HTTP 路径：接收、供播预算与 Range。
    const session = await upload(doc, voicePath, bedPath);
    assert.equal(session.summary.activeWindows, 5);
    assert.ok(session.budget.render.peak <= AUDIO_BUDGET);
    const size = WAVE_HEADER + total * 4;

    const fullResponse = await get(session.asset);
    assert.equal(fullResponse.status, 200);
    assert.equal(fullResponse.headers.get('accept-ranges'), 'bytes');
    assert.equal(fullResponse.headers.get('content-type'), 'audio/wav');
    fullResponse.body?.cancel();

    // 跳到十分钟零 120 ms 听底声回升：Range 精确返回该字节段。
    const seekFrame = Math.round((600_000 + 120) * OUT_RATE / 1000);
    const rangeStart = WAVE_HEADER + seekFrame * 4;
    const ranged = await get(session.asset, { headers: { Range: `bytes=${rangeStart}-${rangeStart + 4095}` } });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-range'), `bytes ${rangeStart}-${rangeStart + 4095}/${size}`);
    const rangedBytes = Buffer.from(await ranged.arrayBuffer());
    const whole = await fsx.readFile(wavPath);
    assert.ok(rangedBytes.equals(whole.subarray(rangeStart, rangeStart + 4096)));

    // 回升：活动窗结束后底声增益从压低状态连续回升，300 ms 内回到 1。
    // 基线电平由无对白处实测得到，避免把等功率声像与重采样系数写死进断言。
    const baselineProbe = await renderPart(48000, 48002, '探针');
    const bedBaseline = baselineProbe.part.pcm.readInt16LE(0) / 32768;
    baselineProbe.part.releasePcm();
    const floor = 10 ** (-DEPTH_DB / 20);
    const windowFrames = OUT_RATE / 100;
    const activeEnd = (600 * windowFrames + 4 * windowFrames);
    const gainSamples = [];
    for (const offset of [0, 100, windowFrames, 10 * windowFrames, 30 * windowFrames]) {
      const probe = await renderPart(activeEnd + offset, activeEnd + offset + 2, '探针');
      const left = probe.part.pcm.readInt16LE(0) / 32768;
      probe.part.releasePcm();
      gainSamples.push(left);
    }
    assert.ok(gainSamples[0] < bedBaseline * (floor + 0.25), '起压后底声应处于压低状态');
    for (let i = 1; i < gainSamples.length; i++) assert.ok(gainSamples[i] >= gainSamples[i - 1], '回升应单调');
    const afterRelease = await renderPart(
      activeEnd + RELEASE_MS * OUT_RATE / 1000,
      activeEnd + RELEASE_MS * OUT_RATE / 1000 + 2,
      '探针',
    );
    assert.ok(Math.abs(afterRelease.part.pcm.readInt16LE(0) / 32768 - bedBaseline) < 0.005, '回升结束应回到原底声电平');
    afterRelease.part.releasePcm();
    await context.close();

    // 改稿不影响当次试听入口：再次提交产生新入口，旧入口字节不变。
    const revised = await upload({ ...doc, id: 'gallery-long-rev', duck: { ...doc.duck, depth: 6 } }, voicePath, bedPath);
    assert.notEqual(revised.id, session.id);
    const oldAgain = await get(session.asset, { headers: { Range: `bytes=0-${WAVE_HEADER - 1}` } });
    assert.equal(oldAgain.status, 206);
    oldAgain.body?.cancel();
    const oldSummary = await (await get(`/api/sessions/${session.id}/summary`)).json();
    assert.equal(oldSummary.summary.activeWindows, 5);

    // 试听页面可达，且不依赖制作页状态。
    const page = await get(`/listen/${session.id}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /展陈音轨试听/);

    // 非法输入拒绝。
    const badBoundary = formData([['document', { data: JSON.stringify({ ...doc, duration: 9999999 }) }],
      ['voice', { filename: 'v.wav', data: await readFile(voicePath) }],
      ['bed', { filename: 'b.wav', data: await readFile(bedPath) }]]);
    const bad = await get('/api/sessions', { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${badBoundary.boundary}` }, body: badBoundary.body });
    assert.equal(bad.status, 422);
    const missing = await get(`/api/sessions/${'f'.repeat(32)}/wav`);
    assert.equal(missing.status, 404);

    return { session, revised, size, summary };
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

try {
  await open();
  await checkLongform();
  console.log('Workflow longform: OK');
} finally {
  await close();
  await rm(storage, { force: true, recursive: true });
}
