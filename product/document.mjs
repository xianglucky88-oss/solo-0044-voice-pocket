import { choice, flag, key, list, number, object, requireThat, unique } from '../server/input.mjs';
import { decodeWave } from './wave-read.mjs';

function speakerOf(row) {
  if (row.speaker === undefined) return undefined;
  return choice(row.speaker, ['host', 'guest'], '发言人');
}

export function normalize(input) {
  const duration=number(input.duration,100,12000,'混音时长 ms',true);
  const tracks=unique(list(input.tracks,1,12,'片段').map(row=>{
    object(row,'片段');
    const wave=decodeWave(row.wav);
    const bus=choice(row.bus,['voice','bed'],'总线');
    const start=number(row.start,0,duration-1,'时间线起点',true);
    const trim=number(row.trim,0,Math.ceil(wave.frames*1000/wave.rate)-1,'源起点',true);
    const length=number(row.length,1,duration-start,'片段长度',true);
    requireThat((trim+length)*wave.rate<=wave.frames*1000,'片段超过源 WAV 时长');
    const speaker=speakerOf(row);
    requireThat(speaker===undefined || bus==='voice','只有对白片段能标记发言人');
    return {id:key(row.id),bus,wav:row.wav,start,trim,length,
      gain:number(row.gain,-36,12,'增益 dB'),pan:number(row.pan,-1,1,'声像'),...(speaker?{speaker}:{})};
  }),'片段');
  const policy=object(input.duck,'侧链');
  const handover=input.handover===undefined ? {enabled:false,penalty:3,maxGap:1} : (()=>{
    object(input.handover,'抢话交接');
    return {enabled:input.handover.enabled===undefined?false:flag(input.handover.enabled,'抢话交接开关'),
      penalty:input.handover.penalty===undefined?3:number(input.handover.penalty,0,999,'交接扣分',true),
      maxGap:input.handover.maxGap===undefined?1:number(input.handover.maxGap,0,999,'容许空窗',true)};
  })();
  if(handover.enabled) {
    const marks=tracks.filter(track=>track.bus==='voice');
    requireThat(marks.length>0 && marks.every(track=>track.speaker),'启用抢话交接前需标记每位对白片段的主持人或嘉宾');
    requireThat(marks.some(track=>track.speaker==='host') && marks.some(track=>track.speaker==='guest'),'抢话交接需要主持人和嘉宾各至少一段对白');
  }
  return {id:key(input.id),duration,rate:choice(input.rate,[16000,24000,48000],'输出采样率'),tracks,handover,
    duck:{ threshold:number(policy.threshold,-60,-6,'触发阈值 dB'), depth:number(policy.depth,0,36,'压低 dB'),
      attack:number(policy.attack,0,500,'起压 ms',true), release:number(policy.release,0,1000,'回升 ms',true) }};
}
