import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.mjs';
import { buildMarkedWav, readMarkedWav } from '../product/marked-wav.mjs';

const storage = await mkdtemp(join(tmpdir(), 'conform-http-'));
const server = await start({ port: 0, storage });
const base = `http://127.0.0.1:${server.address().port}`;

function fixtureBase64() {
  const rate = 32000;
  const frames = 4000;
  const pcm = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    pcm.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 1000 * i / rate)), i * 4);
    pcm.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 14000 * i / rate)), i * 4 + 2);
  }
  return Buffer.from(buildMarkedWav({
    rate, channels: 2, pcm,
    markers: [
      { id: 17, start: 101, length: 1603 },
      { id: 23, start: 900, length: 1603 },
    ],
  }).bytes);
}

const wav = fixtureBase64();
const b64 = wav.toString('base64');
async function expectOk(res) {
  if (res.status !== 200 && res.status !== 201) throw new Error(`${res.status}: ${await res.text()}`);
  return res;
}

try {
  // 1. JSON conform endpoint.
  let res = await fetch(`${base}/api/conform`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wav: b64, sequence: [23, 17, 23], rate: 24000 }),
  });
  await expectOk(res);
  let body = await res.json();
  assert.equal(body.summary.frames, 3607);
  assert.deepEqual(body.summary.cuts.map(c => c.start), [0, 1203, 2405]);
  const decoded = readMarkedWav(Buffer.from(body.base64, 'base64'));
  assert.equal(decoded.frames, 3607);
  assert.equal(decoded.cues.length, 3);
  console.log('POST /api/conform JSON: OK');

  // 2. /api/preview seam with the canonical conform document.
  res = await fetch(`${base}/api/preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'conform', wav: b64, ids: ['23', '17', '23'], targetRate: 24000 }),
  });
  await expectOk(res);
  body = await res.json();
  assert.equal(body.summary.frames, 3607);
  assert.ok(body.base64);
  console.log('POST /api/preview conform shape: OK');

  // 3. Raw binary upload returning raw WAV.
  res = await fetch(`${base}/api/conform?ids=23,17,23&rate=24000`, {
    method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav,
  });
  await expectOk(res);
  assert.equal(res.headers.get('content-type'), 'audio/wav');
  assert.equal(res.headers.get('x-output-frames'), '3607');
  const raw = Buffer.from(await res.arrayBuffer());
  assert.equal(readMarkedWav(raw).frames, 3607);
  console.log('POST /api/conform raw WAV: OK');

  // 4. Marker parse endpoint.
  res = await fetch(`${base}/api/markers`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wav: b64 }),
  });
  const info = await res.json();
  assert.deepEqual(info.markers.map(m => [m.id, m.start, m.length]), [[17, 101, 1603], [23, 900, 1603]]);
  console.log('POST /api/markers: OK');

  // 5. Ambiguous / missing id -> 422 with Chinese reason + code.
  res = await fetch(`${base}/api/conform`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wav: b64, sequence: [404], rate: 24000 }),
  });
  assert.equal(res.status, 422);
  body = await res.json();
  assert.match(body.error, /404/);
  assert.equal(body.code, 'MARKER_MISSING');
  console.log('error contract over HTTP: OK');

  // 6. Freeze conform handoff into library then download marked asset.
  res = await fetch(`${base}/api/library`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'handoff', wav: b64, sequence: [23, 17, 23], rate: 24000 }),
  });
  await expectOk(res);
  const saved = await res.json();
  const asset = await fetch(`${base}/api/library/${saved.id}/asset`);
  assert.equal(asset.status, 200);
  const assetBuf = Buffer.from(await asset.arrayBuffer());
  assert.equal(readMarkedWav(assetBuf).frames, 3607);
  console.log('freeze + download conform asset: OK');

  // 7. Failed freeze must not add a library version.
  const before = await (await fetch(`${base}/api/library`)).json();
  res = await fetch(`${base}/api/library`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'handoff', wav: b64, sequence: [404], rate: 24000 }),
  });
  assert.equal(res.status, 422);
  const after = await (await fetch(`${base}/api/library`)).json();
  assert.equal(after.length, before.length);
  console.log('failed handoff leaves library untouched: OK');
} finally {
  await new Promise(r => server.close(r));
  await rm(storage, { recursive: true, force: true });
}
console.log('\nHTTP CONFORM CHECKS PASSED');
