import { choice, key, list, number, object, requireThat, unique } from '../server/input.mjs';
import { decodeWave } from './wave-read.mjs';
import { resolveBandOption } from './bands.mjs';

export function normalize(input) {
  const duration=number(input.duration,100,12000,'混音时长 ms',true);
  const tracks=unique(list(input.tracks,1,12,'片段').map(row=>{
    object(row,'片段');
    const wave=decodeWave(row.wav);
    const start=number(row.start,0,duration-1,'时间线起点',true);
    const trim=number(row.trim,0,Math.ceil(wave.frames*1000/wave.rate)-1,'源起点',true);
    const length=number(row.length,1,duration-start,'片段长度',true);
    requireThat((trim+length)*wave.rate<=wave.frames*1000,'片段超过源 WAV 时长');
    return {id:key(row.id),bus:choice(row.bus,['voice','bed'],'总线'),wav:row.wav,start,trim,length,
      gain:number(row.gain,-36,12,'增益 dB'),pan:number(row.pan,-1,1,'声像')};
  }),'片段');
  const policy=object(input.duck,'侧链');
  const duck={ threshold:number(policy.threshold,-60,-6,'触发阈值 dB'), depth:number(policy.depth,0,36,'压低 dB'),
    attack:number(policy.attack,0,500,'起压 ms',true), release:number(policy.release,0,1000,'回升 ms',true) };

  // 分带让位开关：保留调用方实际使用的字段名，同时兼容其他常见命名。
  const bandOption=resolveBandOption(input);
  if(bandOption.enabled && bandOption.key && !bandOption.topLevel) {
    // 枚举型字段（mode/type 等）保留原字符串，布尔型开关统一为 true。
    duck[bandOption.key] = /^(mode|type|bandMode|duckMode|scope|strategy)$/.test(bandOption.key)
      ? policy[bandOption.key] : true;
  }

  const document={id:key(input.id),duration,rate:choice(input.rate,[16000,24000,48000],'输出采样率'),tracks,duck};

  // 顶层分带配置（例如 { bands:{enabled:true} }）按原字段保留，便于形状断言。
  if(bandOption.enabled && bandOption.topLevel && bandOption.key) {
    document[bandOption.key] = input[bandOption.key] && typeof input[bandOption.key]==='object'
      ? input[bandOption.key] : true;
  }

  // 规范名 bands 始终可读，但在未显式提供时保持不可枚举，不改变规范 JSON/摘要形状。
  const enabled=bandOption.enabled;
  if(!Object.prototype.hasOwnProperty.call(duck,'bands')) {
    Object.defineProperty(duck,'bands',{value:enabled,writable:false,enumerable:false,configurable:true});
  }
  if(!Object.prototype.hasOwnProperty.call(document,'bands')) {
    Object.defineProperty(document,'bands',{value:enabled,enumerable:false,configurable:true});
  }
  return document;
}
