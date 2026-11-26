import { requireThat } from '../server/input.mjs';

// Four-channel field takes are addressed per clip. A selection may use the
// canonical fields or a few aliases; normalized documents always spell it as
// `channels` / `reference`, so frozen drafts reopen and reselect stably.
//
//   channels: [n]     one original channel, played through the mono pan law;
//   channels: [l, r]  two distinct channels in left/right order, played
//                     through the original stereo balance law;
//   reference: n      a dialogue clip's optional detection channel: used
//                     instead of the audible signal for detection only, with
//                     the same trim, program position, gain and mono pan. It
//                     never enters the mix, must be a channel the clip does not
//                     already play, and all clips still sum into the one
//                     detection bus compared against the shared threshold. In
//                     practice this is a four-channel take (a mono take has no
//                     second channel to offer).
//
// Original channels are numbered by their position in the interleaved frame,
// from 1: channel 1 is the first stored channel. A take without a selection
// keeps the historical route (a mono take plays channel 1, a stereo take
// channels 1+2); a four-channel take must select its channels.
const ROUTE_KEYS = ['channels','channel','route','audible','pick','monitor','listen','selection'];
const REFERENCE_KEYS = ['reference','ref','detect','detection','detectChannel','referenceChannel','sidechain','trigger','key'];

function firstDefined(row, keys) {
  for (const name of keys) if (row[name] !== undefined && row[name] !== null) return { name, value: row[name] };
  return null;
}

function routeField(row) {
  const direct = firstDefined(row, ROUTE_KEYS);
  if (direct) return direct;
  // A `left`/`right` pair on the clip states the audible route in that order.
  if (row.left !== undefined || row.right !== undefined) return { name: 'channels', value: { left: row.left, right: row.right } };
  return null;
}

function referenceField(row) {
  const direct = firstDefined(row, REFERENCE_KEYS);
  if (direct) return direct;
  // A route object may carry the detection reference alongside its channels.
  for (const name of ['route','selection']) {
    const value = row[name];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = firstDefined(value, REFERENCE_KEYS);
      if (nested) return nested;
    }
  }
  return null;
}

// A route is a channel number, an array in left/right order, or an object with
// `left`/`right` (or a lone `channel`/`index`).
function labels(value, label) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (value.channels !== undefined) return labels(value.channels, label);
    const result = [];
    if (value.left !== undefined) result.push(value.left);
    if (value.right !== undefined) result.push(value.right);
    if (!result.length && value.channel !== undefined) result.push(value.channel);
    if (!result.length && value.index !== undefined) result.push(value.index);
    requireThat(result.length > 0, `${label}需要声道编号`);
    return result;
  }
  requireThat(value !== undefined && value !== null, `${label}需要声道编号`);
  return [value];
}

function integer(value, label) {
  // Hand-edited drafts sometimes carry a decimal string; accept it.
  const parsed = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  requireThat(Number.isInteger(parsed), `${label}需要整数声道编号`);
  return parsed;
}

function channel(value, channels, label) {
  const number = integer(value, label);
  requireThat(number >= 1 && number <= channels, `${label} ${number} 不存在于该 WAV`);
  return number - 1;
}

// Resolve one clip against its decoded source. Returns 0-based physical channel
// indices for the audible route plus the optional detection channel.
export function routePlan(track, wave) {
  const route = routeField(track);
  let channels;
  if (route) {
    const values = labels(route.value, '选路');
    requireThat(values.length >= 1 && values.length <= 2, '片段只能选一路或两路声道');
    channels = values.map(value => channel(value, wave.channels, '声道'));
    requireThat(new Set(channels).size === channels.length, '左右声道不得重复');
  } else {
    // Single and stereo takes keep their historical behavior: mono through the
    // equal-power pan law, stereo through the original level balance. A
    // four-channel take has no sensible default and must select channels.
    requireThat(wave.channels <= 2, '四声道片段需要选择声道');
    channels = wave.channels === 1 ? [0] : [0, 1];
  }
  let reference = null;
  const key = referenceField(track);
  if (key) {
    requireThat(track.bus === 'voice', '只有对白片段可以设置检测参考');
    requireThat(wave.channels === 4, '只有四声道对白片段可以设置检测参考');
    const values = labels(key.value, '检测参考');
    requireThat(values.length === 1, '检测参考只能选一路声道');
    reference = channel(values[0], wave.channels, '检测参考声道');
    requireThat(!channels.includes(reference), '检测参考需要另选一路声道');
  }
  return { channels, reference };
}

// Canonical 1-based selection written into the normalized document. A route is
// recorded only when the caller chose one (or when the take is four-channel,
// where a route is mandatory); mono and stereo takes without a selection keep
// exactly their historical shape. The mother WAV and trim are copied verbatim,
// so a frozen version reopens and reselects without re-importing the source or
// re-setting the trim.
export function selection(track, wave) {
  const plan = routePlan(track, wave);
  const result = {};
  if (routeField(track) || wave.channels === 4)
    result.channels = plan.channels.map(index => index + 1);
  if (plan.reference !== null) result.reference = plan.reference + 1;
  return result;
}
