import { encodeWave } from './wave-write.mjs';

const rate=16000;
const tau=2*Math.PI;

function media(seconds,fn) {
  return encodeWave(Float64Array.from({length:rate*seconds},(_,i)=>fn(i/rate)),null,rate).toString('base64');
}

export function demo() {
  // Synthetic syllable-like bursts and a harmonic bed; no external recordings.
  const voice=media(2,t=>{
    const p=(t%0.43)/0.43, pulse=p<.7 ? Math.sin(Math.PI*p/.7)**2 : 0;
    return pulse*(.58*Math.sin(tau*165*t)+.18*Math.sin(tau*495*t));
  });
  const bed=media(4,t=>(.17*Math.sin(tau*110*t)+.08*Math.sin(tau*164.81*t))*Math.min(1,t*12,(4-t)*12));
  return { id:'gallery-narration', duration:4000, rate:24000,
    tracks:[{id:'read-one',bus:'voice',wav:voice,start:340,trim:0,length:1200,gain:0,pan:-.12,speaker:'host'},
      {id:'read-two',bus:'voice',wav:voice,start:1300,trim:430,length:1250,gain:-2,pan:.08,speaker:'guest'},
      {id:'floor-tone',bus:'bed',wav:bed,start:0,trim:0,length:4000,gain:0,pan:0}],
    duck:{threshold:-28,depth:15,attack:45,release:260},
    handover:{enabled:true,penalty:3,maxGap:1},
  };
}
