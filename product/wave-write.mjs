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
