import { amplitude } from './level.mjs';

export function envelope(detector,count,rate,{depth,attack,release}) {
  const floor=amplitude(-depth), span=1-floor;
  const down=attack ? span/(rate*attack/1000) : span;
  const up=release ? span/(rate*release/1000) : span;
  const steps=new Float64Array(count);
  let gain=1;
  for(let i=0;i<count;i++) {
    gain=detector.flags[Math.floor(i/detector.window)] ? Math.max(floor,gain-down) : Math.min(1,gain+up);
    steps[i]=gain;
  }
  return steps;
}
