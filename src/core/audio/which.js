// Which sound format (D192): decode a piece of the data in every format (each nibble order, each block phase)
// and rank the results by how smooth they are. Sound sampled well above its highest frequencies changes little
// from sample to sample; a wrong decoder gives noise or a random walk. The measure: the energy of the second
// differences over that of the first (white noise 3, a random walk 2, real sound well below 1), plus a penalty
// for samples stuck at full scale (a wrong ADPCM decoder runs into its limits).

import { AUDIO_FORMATS, createAudioSource, codecOf, isByteFormat } from './audio.js';

export const WHICH_MAX_BYTES = 1 << 16;

export function roughness(x) {
  let d1 = 0;
  let d2 = 0;
  let clip = 0;
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i];
  mean /= Math.max(1, x.length);
  let varSum = 0;
  for (let i = 0; i < x.length; i++) {
    varSum += (x[i] - mean) ** 2;
    if (Math.abs(x[i]) >= 0.995) clip++;
    if (i >= 1) d1 += (x[i] - x[i - 1]) ** 2;
    if (i >= 2) d2 += (x[i] - 2 * x[i - 1] + x[i - 2]) ** 2;
  }
  const variance = varSum / Math.max(1, x.length);
  if (variance < 1e-7 || d1 === 0) return null; // silence: says nothing
  // wander: how much of the variance is in the means of windows of 128 samples — a wrong ADPCM decoder is a
  // random walk (most of it), sound swings around its middle (little), noise has none
  const W = 128;
  let wv = 0;
  let nw = 0;
  for (let s = 0; s + W <= x.length; s += W) {
    let m = 0;
    for (let i = s; i < s + W; i++) m += x[i];
    wv += (m / W - mean) ** 2;
    nw++;
  }
  const wander = nw ? wv / nw / variance : 1;
  const r = d2 / d1;
  const c = clip / x.length;
  return { rough: r, wander, clip: c, score: r / 3 + wander + 4 * c };
}

/**
 * Share of the blocks of [0, n) at `phase` whose header could be one of a stream: BRR shift ≤ 12 and no end
 * flag; SPU shift ≤ 12, filter ≤ 4, flags ≤ 7 and no end flag. Random bytes or another format seldom pass (an
 * SPU flag byte ≤ 7 is 1 in 32), so a block format is tried only where nearly all headers pass.
 */
function headersOk(d, format, phase) {
  const B = format === 'brr' ? 9 : 16;
  let ok = 0;
  let all = 0;
  for (let p = phase; p + B <= d.length; p += B) {
    all++;
    if (format === 'brr') { if (d[p] >> 4 <= 12 && !(d[p] & 1)) ok++; } else if ((d[p] & 15) <= 12 && d[p] >> 4 <= 4 && d[p + 1] <= 7 && !(d[p + 1] & 1)) ok++;
  }
  return all ? ok / all : 0;
}

/**
 * @returns [{ format, nibbles?, phase?, score, rough, wander, clip }] best first (formats that decode to silence, and
 *   block formats whose headers do not fit, left out)
 */
export function rankFormats(data, start, end) {
  const a = Math.max(0, start);
  const b = Math.min(data.length, end, a + WHICH_MAX_BYTES);
  const piece = data.subarray(a, b);
  const out = [];
  // one repeated byte (fill, D199): PCM reads it as silence, but an ADPCM decoder turns a constant nibble into a
  // ramp or a tone, and would win by default
  if (piece.every((v) => v === piece[0])) return out;
  for (const format of AUDIO_FORMATS) {
    const codec = codecOf(format);
    const variants = !codec ? [{}] : codec.nibble
      ? (codec.fixed ? [{ nibbles: codec.order }] : [{ nibbles: 'high' }, { nibbles: 'low' }])
      : Array.from({ length: codec.bytes }, (_, p) => ({ phase: p }));
    const channelsList = !codec && !isByteFormat(format) ? [1, 2] : [1];
    let best = null;
    for (const v of variants) {
      if (codec && !codec.nibble && headersOk(piece, format, v.phase) < 0.9) continue;
      for (const channels of channelsList) {
        // decoded on the whole data from the piece (a uPD7759 ROM header at 0 still says where its block headers are)
        const src = createAudioSource(data, { format, channels, nibbles: v.nibbles ?? 'high' }, (a + (v.phase ?? 0)) * 8);
        const lay = src.layout;
        const chans = src.range(lay.anchorSample, Math.min(lay.totalSamples, lay.sampleOf(b)));
        const m = roughness(chans[0]);
        if (!m) continue;
        const cand = { format, ...(v.nibbles && !codec?.fixed ? { nibbles: v.nibbles } : {}), ...(v.phase !== undefined ? { phase: (a + v.phase) % codec.bytes } : {}), ...(channels === 2 ? { channels } : {}), ...m };
        if (!best || cand.score < best.score) best = cand;
      }
    }
    if (best) out.push(best);
  }
  return out.sort((x, y) => x.score - y.score);
}
