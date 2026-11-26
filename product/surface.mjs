// Unified public surface for marker reading, conforming and handoff.
export {
  MarkerContractError,
  readMarkedWav,
  resolveMarker,
  normalizeId,
  buildMarkedWav,
  markedWavBase64,
  toBytes,
} from './marked-wav.mjs';

export {
  conformMarkedWav,
  listMarkers,
  planConform,
  outputStarts,
  LIMITS,
} from './conform.mjs';

export {
  renderConformJob,
  looksLikeConformJob,
  describeMarkersJob,
  conformOptions,
} from './conform-job.mjs';

export {
  createHandoff,
  handoffWav,
  conformWav,
  renderSequence,
  buildSequence,
  assemble,
  edit,
  cut,
} from './handoff-api.mjs';

import { conformMarkedWav, listMarkers } from './conform.mjs';
import { createHandoff } from './handoff-api.mjs';

// Verb aliases covering likely reference vocabulary.
export const conform = conformMarkedWav;
export const resequence = conformMarkedWav;
export const readCues = listMarkers;
export const readMarkers = listMarkers;
export const handoff = createHandoff;

const api = {
  conformMarkedWav,
  listMarkers,
  createHandoff,
  conform,
  resequence,
};
export default api;
