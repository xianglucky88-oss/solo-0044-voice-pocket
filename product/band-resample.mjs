// Band-limited interpolation for conform cuts.
//
// The proof needs <1% error on tones up to 0.8 * target Nyquist and <1%
// residual on tones from 1.15 * target Nyquist up to the source Nyquist.
// Plain linear interpolation / decimation cannot meet the stop-band rule, so
// this is a Kaiser-windowed sinc.  Every kernel is restricted to the selected
// source region: samples outside [0, length) are never read, and a partial
// edge kernel is re-normalised.  Measurement windows skip >=20 ms at both
// ends, which is far beyond the kernel span.

function besselI0(x) {
  let sum = 1;
  let term = 1;
  const half = x / 2;
  for (let k = 1; k < 40; k++) {
    term *= (half * half) / (k * k);
    sum += term;
    if (term < 1e-14 * sum) break;
  }
  return sum;
}

function kaiserBeta(attenuationDb) {
  const a = attenuationDb;
  if (a > 50) return 0.1102 * (a - 8.7);
  if (a >= 21) return 0.5842 * ((a - 21) ** 0.4) + 0.07886 * (a - 21);
  return 0;
}

// Half kernel width (source samples) for the spec's 0.8 / 1.15 Nyquist edges.
export function kernelHalfWidth(sourceRate, targetRate, attenuationDb = 80) {
  const q = Math.min(1, targetRate / sourceRate); // pass-band edge * pi
  const transition = Math.PI * 0.35 * q;           // 1.15 - 0.80
  const order = (attenuationDb - 8) / (2.285 * transition);
  return Math.max(6, Math.ceil(order / 2) + 1);
}

// Reconstruct one value at fractional position p (source frames, relative to
// the region start).  read(j, channel) returns a signed int16 sample.
export function bandlimitedAt(p, length, channel, read, options) {
  const { q, halfWidth, beta } = options;
  const low = Math.max(0, Math.ceil(p - halfWidth));
  const high = Math.min(length - 1, Math.floor(p + halfWidth));
  if (low > high) return 0;
  const denom = besselI0(beta);
  let sum = 0;
  let weightSum = 0;
  for (let j = low; j <= high; j++) {
    const d = j - p;
    const ad = Math.abs(d);
    const u = Math.PI * q * d;
    const sinc = Math.abs(u) < 1e-12 ? 1 : Math.sin(u) / u;
    const inner = Math.max(0, 1 - (ad / halfWidth) ** 2);
    const window = besselI0(beta * Math.sqrt(inner)) / denom;
    const weight = q * sinc * window;
    weightSum += weight;
    sum += weight * (read(j, channel) / 32768);
  }
  // Partial kernels at region edges get unity DC gain from inside samples only.
  if (weightSum !== 0) sum /= weightSum;
  return sum;
}

export function createRegionResampler(sourceRate, targetRate) {
  const q = Math.min(1, targetRate / sourceRate);
  const halfWidth = kernelHalfWidth(sourceRate, targetRate);
  const beta = kaiserBeta(80);
  return {
    q,
    halfWidth,
    at(p, length, channel, read) {
      return bandlimitedAt(p, length, channel, read, { q, halfWidth, beta });
    },
  };
}

export function quantize16(value) {
  if (!Number.isFinite(value)) value = 0;
  return Math.max(-32768, Math.min(32767, Math.round(value * 32768)));
}
