import { requireThat } from '../server/input.mjs';
import { readMarkedWav } from './marked-wav.mjs';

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
      requireThat(!format && size>=16 && bytes.readUInt16LE(start)===1 && bytes.readUInt16LE(start+14)===16,'只支持 16 位 PCM');
      const channels=bytes.readUInt16LE(start+2), rate=bytes.readUInt32LE(start+4);
      requireThat([1,2].includes(channels) && rate>=8000 && rate<=48000 && bytes.readUInt16LE(start+12)===channels*2 && bytes.readUInt32LE(start+8)===rate*channels*2,'WAV 声道或采样率不受支持');
      format={channels,rate};
    }
    if(tag==='data') {
      requireThat(!data,'WAV 有多个数据块');
      data=bytes.subarray(start,end);
    }
    i=end+(size%2);
  }
  requireThat(format && data && data.length>0 && data.length%(format.channels*2)===0,'WAV PCM 帧不完整');
  const frames=data.length/(format.channels*2);
  requireThat(frames<=format.rate*12,'单个声音最长 12 秒');

  // Marker metadata is optional and must never break classic callers.
  let cuePoints=[], ltxt=[], regions=[], cues=[], ambiguities=[];
  try {
    const marked=readMarkedWav(bytes);
    cuePoints=marked.cues;
    ltxt=marked.regions;
    regions=marked.regions;
    ambiguities=marked.ambiguities;
    const lengthById=new Map(marked.regions.map(r=>[r.id,r.length]));
    cues=marked.cues.map(cue=>({id:cue.id,start:cue.start,sampleOffset:cue.sampleOffset,position:cue.position,length:lengthById.get(cue.id)??null}));
  } catch { /* classic WAV without usable markers */ }

  return { ...format, frames, cuePoints, ltxt, regions, cues, marks:cues, ambiguities,
    sample:(i,c)=>data.readInt16LE((i*format.channels+c)*2)/32768 };
}
