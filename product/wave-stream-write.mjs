// 交给播放器的是一条 16 位立体声 WAV；头部采样率与音频字节数必须与实际一致。
export const WAVE_HEADER = 44;

export function writeWaveHeader(target, rate, channels, dataLength, position = 0) {
  const header = Buffer.alloc(WAVE_HEADER);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataLength, 40);
  return target.write(header, 0, header.length, position);
}

export const quantize = value => Math.max(-32768, Math.min(32767, Math.round(value * 32768)));

// 将一段左右浮点样本写入 16 位交错 PCM 缓冲区。
export function packStereo(left, right, offset, count, target, targetOffset = 0) {
  for (let i = 0; i < count; i++) {
    target.writeInt16LE(quantize(left[offset + i]), targetOffset + i * 4);
    target.writeInt16LE(quantize(right[offset + i]), targetOffset + i * 4 + 2);
  }
}
