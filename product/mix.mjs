import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { overview, peaks } from './meters.mjs';

export function mix(document, options = {}) {
  const duckEnabled = options === false ? false : options.duck !== false;
  const { voice,bed }=buses(document), [left,right]=voice;
  const detection=detect(voice,document.rate,amplitude(document.duck.threshold));
  const gain=duckEnabled
    ? envelope(detection,left.length,document.rate,document.duck)
    : new Float64Array(left.length).fill(1);
  for(let i=0;i<left.length;i++) { left[i]+=bed[0][i]*gain[i]; right[i]+=bed[1][i]*gain[i]; }
  return {left,right,gain,report:{...peaks(left,right),overview:overview(left,right,gain),
    activeWindows:detection.flags.reduce((total,flag)=>total+flag,0)}};
}
