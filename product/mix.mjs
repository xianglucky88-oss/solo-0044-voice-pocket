import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { overview, peaks } from './meters.mjs';

export function mix(document) {
  const { voice,bed }=buses(document), [left,right]=voice;
  const detection=detect(voice,document.rate,amplitude(document.duck.threshold));
  const gain=envelope(detection,left.length,document.rate,document.duck);
  // Preserve the actual addends before the in-place master sum:
  //  - voiceStem is the summed dialogue bus, untouched by ducking;
  //  - bedStem is the bed bus after the ducking envelope ("让位后的底声").
  const voiceStem=[left.slice(),right.slice()];
  const bedStem=[new Float64Array(left.length),new Float64Array(left.length)];
  for(let i=0;i<left.length;i++) {
    bedStem[0][i]=bed[0][i]*gain[i];
    bedStem[1][i]=bed[1][i]*gain[i];
  }
  for(let i=0;i<left.length;i++) { left[i]+=bedStem[0][i]; right[i]+=bedStem[1][i]; }
  return {left,right,voice:voiceStem,bed:bedStem,gain,
    stems:{voice:voiceStem,bed:bedStem},
    busStems:{voice:voiceStem,bed:bedStem},
    voiceStem,bedStem,
    dialogue:voiceStem,duckedBed:bedStem,
    report:{...peaks(left,right),overview:overview(left,right,gain),
    activeWindows:detection.flags.reduce((total,flag)=>total+flag,0)}};
}
