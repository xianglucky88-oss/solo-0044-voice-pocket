import { encodeWave } from './wave-write.mjs';
import { mix } from './mix.mjs';
export { metadata } from './config.mjs';
export { normalize } from './document.mjs';
export { demo } from './demo.mjs';
export { sourceWave, sourceSlice, alignment } from './align.mjs';

export function render(document) {
  const { left,right,report }=mix(document);
  return {bytes:encodeWave(left,right,document.rate),summary:{id:document.id,rate:document.rate,duration:document.duration,frames:left.length,...report}};
}
