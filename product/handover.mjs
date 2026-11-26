import { amplitude } from './level.mjs';

export const HOST = 1;
export const GUEST = 2;

// Per-window foreground measurement for one speaker. Windows start at the
// program origin, are 10 ms wide, use the mean left/right energy, and the
// final window is judged over its actual (shorter) length.
export function measure([left, right], rate, gate) {
  const window = rate / 100;
  const count = Math.ceil(left.length / window);
  const score = new Float64Array(count);
  const qualifies = new Uint8Array(count);
  for (let k = 0; k < count; k++) {
    const from = k * window, to = Math.min(from + window, left.length);
    let energy = 0;
    for (let i = from; i < to; i++) energy += (left[i] ** 2 + right[i] ** 2) / 2;
    const rms = Math.sqrt(energy / (to - from));
    if (rms >= gate) {
      qualifies[k] = 1;
      score[k] = Math.round(20 * Math.log10(rms / gate));
    }
  }
  return { count, window, score, qualifies };
}

function prefer(candidate, best) {
  if (candidate.score !== best.score) return candidate.score > best.score;
  for (let i = 0; i < candidate.path.length; i++) {
    if (candidate.path[i] !== best.path[i]) return candidate.path[i] < best.path[i];
  }
  return false;
}

// Choose exactly one qualifying speaker per window so the whole programme
// scores highest. A person change between consecutive qualifying windows in
// the same talk segment costs the handover penalty; a segment is split when
// the empty gap between them exceeds the allowed consecutive blank windows.
// Ties are resolved from the start of the programme, preferring the host at
// the first differing choice. Same-person short gaps keep that speaker's weak
// tail so an already connected half-sentence is not cut.
export function plan(host, guest, { penalty = 0, maxGap = 0 } = {}) {
  const count = host.count;
  const choices = new Uint8Array(count);
  const qualifying = [];
  for (let k = 0; k < count; k++) if (host.qualifies[k] || guest.qualifies[k]) qualifying.push(k);
  if (!qualifying.length) {
    return { choices, score: 0, switches: 0, weakTails: 0, qualifying: 0, occupied: 0 };
  }
  const options = qualifying.map(k => {
    const list = [];
    if (host.qualifies[k]) list.push({ person: HOST, score: host.score[k] });
    if (guest.qualifies[k]) list.push({ person: GUEST, score: guest.score[k] });
    return list;
  });
  let states = new Map();
  for (const option of options[0]) states.set(option.person, { score: option.score, path: [option.person] });
  for (let i = 1; i < qualifying.length; i++) {
    const same = qualifying[i] - qualifying[i - 1] - 1 <= maxGap;
    const next = new Map();
    for (const option of options[i]) {
      let best = null;
      for (const [person, state] of states) {
        const candidate = {
          score: state.score + option.score - (same && person !== option.person ? penalty : 0),
          path: [...state.path, option.person],
        };
        if (!best || prefer(candidate, best)) best = candidate;
      }
      next.set(option.person, best);
    }
    states = next;
  }
  let best = null;
  for (const state of states.values()) if (!best || prefer(state, best)) best = state;
  let switches = 0;
  for (let i = 0; i < qualifying.length; i++) {
    choices[qualifying[i]] = best.path[i];
    if (i && qualifying[i] - qualifying[i - 1] - 1 <= maxGap && best.path[i] !== best.path[i - 1]) switches++;
  }
  let weakTails = 0;
  for (let i = 1; i < qualifying.length; i++) {
    const gap = qualifying[i] - qualifying[i - 1] - 1;
    if (gap > 0 && gap <= maxGap && best.path[i] === best.path[i - 1]) {
      for (let k = qualifying[i - 1] + 1; k < qualifying[i]; k++) {
        choices[k] = best.path[i];
        weakTails++;
      }
    }
  }
  let occupied = 0;
  for (let k = 0; k < count; k++) if (choices[k]) occupied++;
  return { choices, score: best.score, switches, weakTails, qualifying: qualifying.length, occupied };
}

export function gate(threshold) {
  return amplitude(threshold);
}
