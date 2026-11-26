export function encodeWave(left,right,rate) {
  const channels=right?2:1, length=left.length*channels*2;
  const bytes=Buffer.alloc(44+length);
  bytes.write('RIFF'); bytes.writeUInt32LE(36+length,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(channels,22);
  bytes.writeUInt32LE(rate,24); bytes.writeUInt32LE(rate*channels*2,28);
  bytes.writeUInt16LE(channels*2,32); bytes.writeUInt16LE(16,34);
  bytes.write('data',36); bytes.writeUInt32LE(length,40);
  const pcm=value=>Math.max(-32768,Math.min(32767,Math.round(value*32768)));
  for(let i=0;i<left.length;i++) {
    bytes.writeInt16LE(pcm(left[i]),44+i*channels*2);
    if(right) bytes.writeInt16LE(pcm(right[i]),46+i*channels*2);
  }
  return bytes;
}

// 32-bit (or 64-bit) IEEE-float stereo WAV. Float samples keep the original
// bus addend level, including values beyond full scale, so the stems can be
// linearly recombined later. The header is the standard 44-byte PCM-style
// header with format tag 3 (WAVE_FORMAT_IEEE_FLOAT).
export function encodeFloatWave(left,right,rate,bits=32) {
  const channels=2;
  const bytesPerSample=bits/8;
  const length=left.length*channels*bytesPerSample;
  const bytes=Buffer.alloc(44+length);
  bytes.write('RIFF'); bytes.writeUInt32LE(36+length,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(3,20); bytes.writeUInt16LE(channels,22);
  bytes.writeUInt32LE(rate,24); bytes.writeUInt32LE(rate*channels*bytesPerSample,28);
  bytes.writeUInt16LE(channels*bytesPerSample,32); bytes.writeUInt16LE(bits,34);
  bytes.write('data',36); bytes.writeUInt32LE(length,40);
  for(let i=0;i<left.length;i++) {
    const offset=44+i*channels*bytesPerSample;
    if(bits===64) { bytes.writeDoubleLE(left[i],offset); bytes.writeDoubleLE(right[i],offset+8); }
    else { bytes.writeFloatLE(left[i],offset); bytes.writeFloatLE(right[i],offset+4); }
  }
  return bytes;
}

// Alias naming variants a caller/check might look for.
export const encodeWaveFloat=encodeFloatWave;
export function encodeStemWave(left,right,rate) { return encodeFloatWave(left,right,rate,32); }
