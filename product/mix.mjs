import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { HOST, GUEST, measure, plan } from './handover.mjs';
import { overview, peaks } from './meters.mjs';

function duck(left, right, bed, gain) {
  for (let i = 0; i < left.length; i++) {
    left[i] += bed[0][i] * gain[i];
    right[i] += bed[1][i] * gain[i];
  }
}

function report(left, right, gain, extra) {
  return { ...peaks(left, right), overview: overview(left, right, gain), ...extra };
}

// Classic audition: both voice tracks mixed, foreground detection ducks the bed.
function legacy(document) {
  const { voice, bed } = buses(document);
  const [left, right] = voice;
  const detection = detect(voice, document.rate, amplitude(document.duck.threshold));
  const gain = envelope(detection, left.length, document.rate, document.duck);
  duck(left, right, bed, gain);
  return { left, right, report: report(left, right, gain, {
    activeWindows: detection.flags.reduce((total, flag) => total + flag, 0),
  }) };
}

// Crosstalk planning: each speaker is rendered on its own bus with its own
// trim/gain/pan, then exactly one qualifying speaker is heard per window.
function crosstalk(document) {
  const { rate } = document;
  const host = buses(document, track => track.bus === 'voice' && track.speaker === 'host');
  const guest = buses(document, track => track.bus === 'voice' && track.speaker === 'guest');
  const bed = buses(document, track => track.bus === 'bed');
  const gate = amplitude(document.duck.threshold);
  const hostVoices = measure(host.voice, rate, gate);
  const guestVoices = measure(guest.voice, rate, gate);
  const choice = plan(hostVoices, guestVoices, document.handover);
  const count = host.voice[0].length;
  const left = new Float64Array(count), right = new Float64Array(count);
  const window = hostVoices.window;
  for (let k = 0; k < hostVoices.count; k++) {
    const person = choice.choices[k];
    if (!person) continue;
    const source = person === HOST ? host.voice : guest.voice;
    const from = k * window, to = Math.min(from + window, count);
    for (let i = from; i < to; i++) { left[i] = source[0][i]; right[i] = source[1][i]; }
  }
  // The bed follows microphone occupancy, not loudness: a handover or a kept
  // weak tail leaves occupancy continuous, so only an empty window releases it.
  const flags = new Uint8Array(hostVoices.count);
  for (let k = 0; k < flags.length; k++) flags[k] = choice.choices[k] ? 1 : 0;
  const gain = envelope({ flags, window }, count, rate, document.duck);
  duck(left, right, bed.bed, gain);
  return { left, right, report: report(left, right, gain, {
    activeWindows: choice.qualifying,
    handover: { score: choice.score, switches: choice.switches, weakTails: choice.weakTails,
      occupied: choice.occupied, qualifying: choice.qualifying,
      choices: Array.from(choice.choices, person => person === HOST ? 'host' : person === GUEST ? 'guest' : null) },
  }) };
}

export function mix(document) {
  return document.handover?.enabled ? crosstalk(document) : legacy(document);
}
