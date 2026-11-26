import { amplitude } from './level.mjs';
import { loopEnvelope } from './loop.mjs';

export function envelope(detector,count,rate,duck={},options={}) {
  // Ordinary proofs/freeze use the default non-cyclic path.  Explicit loop
  // callers can use the same familiar entry point with `{ loop: true }`.
  if (options === true || options.loop || options.closed || options.cyclic) {
    return loopEnvelope(detector,count,rate,{...duck,...(options === true ? {loop:true} : options)});
  }
  const {depth,attack,release}=duck;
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

export * from './loop.mjs';
