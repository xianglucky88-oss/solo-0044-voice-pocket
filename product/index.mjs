import { encodeWave } from './wave-write.mjs';
import { mix } from './mix.mjs';
import { metadata } from './config.mjs';
import { normalize } from './document.mjs';
import { demo } from './demo.mjs';
import * as bands from './bands.mjs';
import { detect } from './detector.mjs';
import { envelope, bandEnvelopes, combineBandGains } from './envelope.mjs';

export { metadata, normalize, demo, mix, detect, envelope, bandEnvelopes, combineBandGains, bands };
export * from './bands.mjs';

export function render(document) {
  const { left,right,report }=mix(document);
  return {bytes:encodeWave(left,right,document.rate),summary:{id:document.id,rate:document.rate,duration:document.duration,frames:left.length,...report}};
}

export default { metadata, normalize, demo, mix, render, detect, envelope, bandEnvelopes, bands };
