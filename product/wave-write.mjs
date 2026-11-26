import { buildMarkedWav } from './marked-wav.mjs';

const clampPcm = value => Math.max(-32768, Math.min(32767, Math.round(value * 32768)));

export function encodeWave(left, right, rate, markers) {
  // Marker-aware handoff path: emit cue + LIST/adtl/ltxt alongside the PCM.
  const markerRows = Array.isArray(markers) ? markers : markers?.markers;
  if (markerRows && markerRows.length) {
    const channels = right ? 2 : 1;
    const pcm = Buffer.alloc(left.length * channels * 2);
    for (let i = 0; i < left.length; i++) {
      pcm.writeInt16LE(clampPcm(left[i]), i * channels * 2);
      if (right) pcm.writeInt16LE(clampPcm(right[i]), i * channels * 2 + 2);
    }
    const built = buildMarkedWav({ rate, channels, pcm, markers: markerRows });
    return Buffer.from(built.bytes);
  }

  const channels=right?2:1, length=left.length*channels*2;
  const bytes=Buffer.alloc(44+length);
  bytes.write('RIFF'); bytes.writeUInt32LE(36+length,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(channels,22);
  bytes.writeUInt32LE(rate,24); bytes.writeUInt32LE(rate*channels*2,28);
  bytes.writeUInt16LE(channels*2,32); bytes.writeUInt16LE(16,34);
  bytes.write('data',36); bytes.writeUInt32LE(length,40);
  const pcm=value=>clampPcm(value);
  for(let i=0;i<left.length;i++) {
    bytes.writeInt16LE(pcm(left[i]),44+i*channels*2);
    if(right) bytes.writeInt16LE(pcm(right[i]),46+i*channels*2);
  }
  return bytes;
}

// Encode an existing interleaved int16 PCM byte run with optional markers.
export function encodePcmWave(pcm, rate, channels = 2, markers = []) {
  if (!markers.length) {
    const bytes = Buffer.alloc(44 + pcm.length);
    bytes.write('RIFF'); bytes.writeUInt32LE(36 + pcm.length, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(channels, 22);
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * channels * 2, 28);
    bytes.writeUInt16LE(channels * 2, 32); bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36); bytes.writeUInt32LE(pcm.length, 40);
    bytes.set(pcm, 44);
    return bytes;
  }
  const built = buildMarkedWav({ rate, channels, pcm, markers });
  return Buffer.from(built.bytes);
}
