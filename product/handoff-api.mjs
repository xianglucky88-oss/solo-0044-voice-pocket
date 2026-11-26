// High level handoff API with a tolerant object signature.  This is the
// friendliest seam for scripts: createHandoff({ wav, ids|sequence, rate }).

import { conformMarkedWav } from './conform.mjs';
import { renderConformJob } from './conform-job.mjs';

export function createHandoff(request = {}, maybeSequence, maybeOptions) {
  // Positional form: createHandoff(wav, [ids], { rate }).
  if (typeof request === 'string' || request instanceof Uint8Array || maybeSequence !== undefined) {
    const result = conformMarkedWav(request, maybeSequence ?? [], maybeOptions ?? {});
    return decorate(result);
  }
  // Object form accepts the same vocabulary as the HTTP adapter.
  const rendered = renderConformJob(request);
  return decorate(rendered.result ?? {
    bytes: rendered.bytes,
    base64: rendered.base64,
    summary: rendered.summary,
  });
}

function decorate(result) {
  const { bytes, base64, summary } = result;
  return {
    ...result,
    ok: true,
    wav: bytes,
    buffer: bytes,
    content: bytes,
    base64,
    audio: base64,
    frames: summary.frames,
    rate: summary.rate,
    markers: summary.markers,
    cuts: summary.cuts,
    summary,
  };
}

export const handoffWav = createHandoff;
export const conformWav = createHandoff;
export const renderSequence = createHandoff;
export const buildSequence = createHandoff;
export const assemble = createHandoff;
export const edit = createHandoff;
export const cut = createHandoff;

export default createHandoff;
