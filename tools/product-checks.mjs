import assert from 'node:assert/strict';
import { decodeWave } from '../product/wave-read.mjs';
import { encodeWave } from '../product/wave-write.mjs';

const wave=(n,signal)=>encodeWave(Float64Array.from({length:n},(_,i)=>signal(i)),null,8000).toString('base64');
const track=(id,bus,wav,details={})=>({id,bus,wav,start:0,trim:0,length:100,gain:0,pan:0,...details});
const session=(tracks,duck={})=>({id:'proof',duration:200,rate:16000,tracks,duck:{threshold:-30,depth:12,attack:0,release:0,...duck}});

// Stereo fixture: one constant-level window per entry, null means silence.
// Samples alternate sign so the RMS of each 10 ms window is the entry level.
const gated=db=>10**(-30/20)*10**(db/20);
const windows=levels=>{
  const width=160, frames=levels.length*width, left=new Float64Array(frames), right=new Float64Array(frames);
  levels.forEach((level,k)=>{ if(level==null) return;
    for(let i=k*width;i<(k+1)*width;i++){ const s=level*(i%2?1:-1); left[i]=s; right[i]=s; } });
  return encodeWave(left,right,16000).toString('base64');
};
const crosstalk=(hostLevels,guestLevels,policy)=>{
  const pad=levels=>[...levels,...Array(Math.max(0,10-levels.length)).fill(null)];
  const host=pad(hostLevels),guest=pad(guestLevels),duration=host.length*10;
  return {
    id:'crosstalk',duration,rate:16000,
    tracks:[track('host','voice',windows(host),{length:duration,speaker:'host'}),
      track('guest','voice',windows(guest),{length:duration,speaker:'guest'})],
    duck:{threshold:-30,depth:20,attack:0,release:0},
    handover:{enabled:true,penalty:3,maxGap:1,...policy},
  };
};

export function checks({document,preview,rejected}) {
  return {
    proof:async()=>{
      const result=await preview(), pcm=decodeWave(result.base64);
      assert.equal(pcm.rate,24000);assert.equal(pcm.frames,96000);assert.equal(pcm.channels,2);
      assert.ok(result.summary.activeWindows>0);
      assert.ok(result.summary.overview.some(row=>row[2]<.5));
      assert.equal(result.summary.clips,0);
    },
    trim:async()=>{
      const t=track('staged','bed',wave(1600,i=>i>=800?.4:0),{start:50,trim:100,pan:-1});
      const pcm=decodeWave((await preview(session([t]))).base64);
      assert.equal(pcm.sample(799,0),0);assert.ok(pcm.sample(800,0)>.39);assert.equal(pcm.sample(800,1),0);
      assert.equal(pcm.sample(2400,0),0);
      await rejected(session([{...t,trim:101}]));
    },
    duck:async()=>{
      const bed=track('bed','bed',wave(1600,()=>.3),{length:200}), voice=track('voice','voice',wave(800,()=>.4),{pan:-1});
      const mix=await preview(session([bed,voice]));const pcm=decodeWave(mix.base64);
      assert.ok(pcm.sample(100,1)<.06);assert.ok(pcm.sample(1700,1)>.20);assert.equal(mix.summary.activeWindows,10);
      assert.equal((await preview(session([bed]))).summary.activeWindows,0);
    },
    slew:async()=>{
      const bed=track('bed','bed',wave(1600,()=>.3),{length:200}), voice=track('voice','voice',wave(800,()=>.4),{pan:-1});
      const pcm=decodeWave((await preview(session([bed,voice],{attack:30,release:30}))).base64);
      assert.ok(pcm.sample(0,1)>pcm.sample(400,1));assert.ok(pcm.sample(1600,1)<pcm.sample(1950,1));
      await rejected(session([bed,voice],{attack:-1}));
    },
    clipping:async()=>{
      const t=track('hot','bed',wave(800,()=>.9),{pan:-1,gain:8});
      const result=await preview(session([t]));
      assert.equal(result.summary.clips,1600);assert.ok(result.summary.leftPeak>1);
      assert.equal(decodeWave(result.base64).sample(10,0),32767/32768);
      await rejected({...document,tracks:[{...document.tracks[0],wav:'AAAA'}]});
    },
    handover:async()=>{
      // Worked example: host, both(+1 guest), empty(host weak tail), host, both(+1 guest), guest.
      const hostLevels=[gated(5),gated(5),gated(-3),gated(5),gated(5),null];
      const guestLevels=[null,gated(6),null,null,gated(6),gated(6)];
      const first=await preview(crosstalk(hostLevels,guestLevels));
      assert.deepEqual(first.summary.handover.choices.slice(0,6),['host','host','host','host','guest','guest']);
      assert.equal(first.summary.handover.weakTails,1);
      assert.equal(first.summary.handover.score,24);
      // Weak tail keeps the bed ducked through the empty window (third 10 ms
      // window is frames 320–480, about overview bin 52).
      assert.ok(first.summary.overview[52][2]<.5);
      // Louder first guest grab: guest wins, empty window has no weak tail.
      const second=await preview(crosstalk(hostLevels,[null,gated(12),null,null,gated(6),gated(6)]));
      assert.deepEqual(second.summary.handover.choices.slice(0,6),['host','guest',null,'host','guest','guest']);
      assert.equal(second.summary.handover.weakTails,0);
      assert.ok(second.summary.overview[52][2]>.9);
      // Mode off falls back to the original audition without a handover report.
      const off=await preview({...crosstalk(hostLevels,guestLevels),handover:{enabled:false,penalty:3,maxGap:1}});
      assert.equal(off.summary.handover,undefined);
      // Unmarked tracks, or a missing speaker, are refused when enabled.
      const unmarked=crosstalk(hostLevels,guestLevels);
      delete unmarked.tracks[0].speaker;
      await rejected(unmarked);
      const solo=crosstalk(hostLevels,guestLevels);
      solo.tracks=[solo.tracks[0]];
      await rejected(solo);
      await rejected({...crosstalk(hostLevels,guestLevels),handover:{enabled:true,penalty:-1,maxGap:1}});
      await rejected({...crosstalk(hostLevels,guestLevels),
        tracks:[{...crosstalk(hostLevels,guestLevels).tracks[0],bus:'bed'},crosstalk(hostLevels,guestLevels).tracks[1]]});
    },
  };
}
