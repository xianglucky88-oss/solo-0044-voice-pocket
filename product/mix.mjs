import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { overview, peaks, encodeEvidence } from './meters.mjs';

export function mix(document) {
  const { voice,bed }=buses(document), [left,right]=voice;
  const detection=detect(voice,document.rate,amplitude(document.duck.threshold));
  const gain=envelope(detection,left.length,document.rate,document.duck);
  for(let i=0;i<left.length;i++) { left[i]+=bed[0][i]*gain[i]; right[i]+=bed[1][i]*gain[i]; }
  const evidence=encodeEvidence(left,right,gain);
  return {left,right,report:{...peaks(left,right),overview:overview(left,right,gain),
    ...evidence,
    activeWindows:detection.flags.reduce((total,flag)=>total+flag,0)}};
}
