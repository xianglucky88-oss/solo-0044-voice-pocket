function header(rate,channels,length) {
  const bytes=Buffer.alloc(44+length);
  bytes.write('RIFF'); bytes.writeUInt32LE(36+length,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(channels,22);
  bytes.writeUInt32LE(rate,24); bytes.writeUInt32LE(rate*channels*2,28);
  bytes.writeUInt16LE(channels*2,32); bytes.writeUInt16LE(16,34);
  bytes.write('data',36); bytes.writeUInt32LE(length,40);
  return bytes;
}

export function encodeWave(left,right,rate) {
  const channels=right?2:1, length=left.length*channels*2;
  const bytes=header(rate,channels,length);
  const pcm=value=>Math.max(-32768,Math.min(32767,Math.round(value*32768)));
  for(let i=0;i<left.length;i++) {
    bytes.writeInt16LE(pcm(left[i]),44+i*channels*2);
    if(right) bytes.writeInt16LE(pcm(right[i]),46+i*channels*2);
  }
  return bytes;
}

// Copy an exact run of PCM frames, keeping the source rate, channels and
// quantized sample values untouched.
export function encodeWaveFrames(wave,first,count) {
  const stride=wave.channels*2, length=count*stride;
  const bytes=header(wave.rate,wave.channels,length);
  bytes.set(wave.data.subarray(first*stride,first*stride+length),44);
  return bytes;
}
