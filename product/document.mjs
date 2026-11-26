import { choice, key, list, number, object, requireThat, unique } from '../server/input.mjs';
import { decodeWave } from './wave-read.mjs';

export function normalize(input) {
  const duration=number(input.duration,100,12000,'混音时长 ms',true);
  const tracks=unique(list(input.tracks,1,12,'片段').map(row=>{
    object(row,'片段');
    const wave=decodeWave(row.wav,{pcmOnly:true});
    const start=number(row.start,0,duration-1,'时间线起点',true);
    const trim=number(row.trim,0,Math.ceil(wave.frames*1000/wave.rate)-1,'源起点',true);
    const length=number(row.length,1,duration-start,'片段长度',true);
    requireThat((trim+length)*wave.rate<=wave.frames*1000,'片段超过源 WAV 时长');
    return {id:key(row.id),bus:choice(row.bus,['voice','bed'],'总线'),wav:row.wav,start,trim,length,
      gain:number(row.gain,-36,12,'增益 dB'),pan:number(row.pan,-1,1,'声像')};
  }),'片段');
  const policy=object(input.duck,'侧链');
  return {id:key(input.id),duration,rate:choice(input.rate,[16000,24000,48000],'输出采样率'),tracks,
    duck:{ threshold:number(policy.threshold,-60,-6,'触发阈值 dB'), depth:number(policy.depth,0,36,'压低 dB'),
      attack:number(policy.attack,0,500,'起压 ms',true), release:number(policy.release,0,1000,'回升 ms',true) }};
}
