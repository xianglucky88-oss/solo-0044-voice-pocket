import { resample } from './resample.mjs';
import { decodeWave } from './wave-read.mjs';
import { stereoBalance } from './level.mjs';
import { routePlan } from './channels.mjs';

// Sum one clip into a stereo pair. One audible channel runs through the
// equal-power mono pan law; two channels run in left/right order through the
// original level balance, so a centered pair keeps both sides equal.
function addTrack(target,wave,plan,track,rate,from,to,limit) {
  const mono=plan.channels.length===1;
  const gains=stereoBalance(track.gain,track.pan,mono);
  const channels=mono ? [plan.channels[0],plan.channels[0]] : plan.channels;
  for(let i=from;i<to;i++) {
    const cursor=(track.trim+(i-from)*1000/rate)*wave.rate/1000;
    for(let c=0;c<2;c++) target[c][i]+=resample(wave,cursor,channels[c],limit)*gains[c];
  }
}

export function buses(document) {
  const { rate,duration,tracks }=document;
  const count=duration*rate/1000;
  const buffers=()=>[new Float64Array(count),new Float64Array(count)];
  const result={voice:buffers(),bed:buffers(),detection:buffers()};
  for (const track of tracks) {
    const wave=decodeWave(track.wav), plan=routePlan(track,wave);
    const start=track.start*rate/1000, end=start+track.length*rate/1000;
    // Never read past the trimmed stretch of the source.
    const limit=Math.min(wave.frames-1,Math.ceil((track.trim+track.length)*wave.rate/1000)-1);
    addTrack(result[track.bus],wave,plan,track,rate,start,end,limit);
    // Detection follows each dialogue clip's audible signal unless the clip
    // names a reference channel. The reference replaces only that clip's
    // detection signal, through the same trim, program position, gain and mono
    // pan; it never enters the mix, and unselected channels stay silent in both.
    if(track.bus==='voice') {
      const detect=plan.reference===null ? plan : {channels:[plan.reference]};
      addTrack(result.detection,wave,detect,track,rate,start,end,limit);
    }
  }
  return result;
}
