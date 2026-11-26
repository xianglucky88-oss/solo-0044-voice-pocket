import { requireThat } from '../server/input.mjs';

// KSDATAFORMAT_SUBTYPE_PCM, stored little-endian inside the WAVE
// WAVEFORMATEXTENSIBLE SubFormat GUID.
const PCM_SUBFORMAT = Buffer.from([0x01,0x00,0x00,0x00,0x00,0x00,0x10,0x00,0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71]);

// Mono and stereo takes keep the classic 16-bit PCM fmt block. A four-channel
// field take (lav, backup, ambience left, ambience right) is normally written as
// WAVE_FORMAT_EXTENSIBLE integer PCM with a 16-bit container and 16 valid bits;
// classic 16-bit PCM with four channels reads the same samples. Either way the
// container and effective precision must be 16 bits, and channels are numbered
// by their position in the interleaved frame: channels 1–4 in storage order.
export function decodeWave(value) {
  requireThat(typeof value==='string' && value.length<=2_800_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length%4===0,'WAV 需要标准 Base64');
  const bytes=Buffer.from(value,'base64');
  requireThat(bytes.length>=44 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WAVE' && bytes.readUInt32LE(4)+8===bytes.length,'WAV 的 RIFF 尺寸无效');
  let format,data;
  for(let i=12;i<bytes.length;) {
    requireThat(i+8<=bytes.length,'WAV 块头不完整');
    const tag=bytes.toString('ascii',i,i+4), size=bytes.readUInt32LE(i+4), start=i+8;
    const end=start+size;
    requireThat(end+(size%2)<=bytes.length,'WAV 块越界');
    if(tag==='fmt ') {
      requireThat(!format && size>=16,'WAV 的格式块不完整');
      const formatTag=bytes.readUInt16LE(start), channels=bytes.readUInt16LE(start+2);
      const rate=bytes.readUInt32LE(start+4), byteRate=bytes.readUInt32LE(start+8);
      const blockAlign=bytes.readUInt16LE(start+12), bits=bytes.readUInt16LE(start+14);
      let extensible=false;
      if(formatTag===0xFFFE) {
        // cbSize (22) + valid bits + channel mask + 16-byte SubFormat GUID.
        requireThat(size>=40 && bytes.readUInt16LE(start+16)>=22,'WAVE_FORMAT_EXTENSIBLE 的格式块不完整');
        requireThat(bits===16 && bytes.readUInt16LE(start+18)===16,'WAVE_FORMAT_EXTENSIBLE 需要 16 位容器与 16 位有效精度');
        requireThat(bytes.subarray(start+24,start+40).equals(PCM_SUBFORMAT),'WAVE_FORMAT_EXTENSIBLE 只支持整数 PCM');
        extensible=true;
      } else {
        // Classic fmt: mono, stereo, or a four-channel integer take.
        requireThat(formatTag===1 && bits===16,'只支持 16 位 PCM');
      }
      requireThat([1,2,4].includes(channels),'WAV 只支持单、双或四声道');
      requireThat(rate>=8000 && rate<=48000 && blockAlign===channels*2 && byteRate===rate*channels*2,'WAV 声道或采样率不受支持');
      format={channels,rate,extensible};
    }
    if(tag==='data') {
      requireThat(!data,'WAV 有多个数据块');
      data=bytes.subarray(start,end);
    }
    i=end+(size%2);
  }
  requireThat(format && data && data.length>0 && data.length%(format.channels*2)===0,'WAV PCM 帧不完整');
  const {channels}=format, frames=data.length/(channels*2);
  requireThat(frames<=format.rate*12,'单个声音最长 12 秒');
  return { ...format, frames, sample:(i,c)=>data.readInt16LE((i*channels+c)*2)/32768 };
}
