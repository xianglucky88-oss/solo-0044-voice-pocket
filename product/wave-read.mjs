import { requireThat } from '../server/input.mjs';

// Decode a base64 RIFF/WAVE source. By default both 16-bit PCM and IEEE
// float (32/64 bit) files are readable so frozen stems can be inspected.
// Source-document normalization passes { pcmOnly: true } because timeline
// sources remain 16-bit PCM per the product rules.
export function decodeWave(value, options = {}) {
  const { pcmOnly = false } = options;
  const maxBase64 = pcmOnly ? 2_800_000 : 40_000_000;
  requireThat(typeof value==='string' && value.length<=maxBase64 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length%4===0,'WAV 需要标准 Base64');
  const bytes=Buffer.from(value,'base64');
  requireThat(bytes.length>=44 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WAVE' && bytes.readUInt32LE(4)+8===bytes.length,'WAV 的 RIFF 尺寸无效');
  let format,data;
  for(let i=12;i<bytes.length;) {
    requireThat(i+8<=bytes.length,'WAV 块头不完整');
    const tag=bytes.toString('ascii',i,i+4), size=bytes.readUInt32LE(i+4), start=i+8;
    const end=start+size;
    requireThat(end+(size%2)<=bytes.length,'WAV 块越界');
    if(tag==='fmt ') {
      const formatTag=bytes.readUInt16LE(start), bits=bytes.readUInt16LE(start+14);
      const pcm16=formatTag===1 && bits===16;
      const float=!pcmOnly && formatTag===3 && (bits===32 || bits===64);
      requireThat(!format && size>=16 && (pcm16 || float), pcmOnly ? '只支持 16 位 PCM' : '只支持 16 位 PCM 或 32/64 位浮点 WAV');
      const channels=bytes.readUInt16LE(start+2), rate=bytes.readUInt32LE(start+4);
      const bytesPerSample=bits/8;
      requireThat([1,2].includes(channels) && rate>=8000 && rate<=48000 && bytes.readUInt16LE(start+12)===channels*bytesPerSample && bytes.readUInt32LE(start+8)===rate*channels*bytesPerSample,'WAV 声道或采样率不受支持');
      format={channels,rate,formatTag,bits,bytesPerSample,float:formatTag===3};
    }
    if(tag==='data') {
      requireThat(!data,'WAV 有多个数据块');
      data=bytes.subarray(start,end);
    }
    i=end+(size%2);
  }
  requireThat(format && data && data.length>0 && data.length%(format.channels*format.bytesPerSample)===0,'WAV PCM 帧不完整');
  const frames=data.length/(format.channels*format.bytesPerSample);
  requireThat(frames<=format.rate*12,'单个声音最长 12 秒');
  const sample=(i,c)=>{
    const offset=(i*format.channels+c)*format.bytesPerSample;
    if(format.float) return format.bits===64 ? data.readDoubleLE(offset) : data.readFloatLE(offset);
    return data.readInt16LE(offset)/32768;
  };
  return { ...format, frames, sample };
}
