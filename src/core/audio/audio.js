// Audio sample access (D11, D46, D48): PCM formats and OKI ADPCM as one "sample stream" over the data.
//
// Sample (frame) index s maps to bytes:
//   PCM: byte = phase + s * frameBytes, phase = anchor byte mod frameBytes (frames aligned to the anchor);
//   OKI: nibble s (byte s >> 1), two samples per byte, mono.
// Values are floats in [-1, 1).

import { decodeOki } from './adpcm-oki.js';
import { decodeUpd7759, UPD7759_SCALE } from './adpcm-upd7759.js';
import { decodeIma, decodeAdpcmA, decodeAdpcmB, decodeYmz280b, decodeBrr, decodeSpu, ULAW, ALAW, C352_MULAW, BRR_BLOCK, BRR_SAMPLES, SPU_BLOCK, SPU_SAMPLES } from './adpcm-more.js';

export const AUDIO_FORMATS = Object.freeze(['u8', 's8', 'u16le', 's16le', 'u16be', 's16be', 'ulaw', 'alaw', 'c352',
  'oki', 'upd7759', 'ima', 'adpcma', 'adpcmb', 'ymz280b', 'brr', 'spu']);
/** PCM formats of one byte a sample (no stereo in "Which format?"). */
export const isByteFormat = (format) => format === 'u8' || format === 's8' || format === 'ulaw' || format === 'alaw' || format === 'c352';
export const OKI_CACHE_LIMIT = 16 * 1024 * 1024; // samples decoded from the anchor (D48)

// D191 / D192: the decoded formats. Nibble formats: two samples a byte, decode(data, firstNibble, count, order,
// out, o, state); `order` is their usual nibble order (the page can switch it unless fixed). Block formats:
// blocks of `bytes` bytes holding `samples` samples, decode(data, phase, firstSample, count, out, o, state).
const CODECS = {
  oki: { nibble: true, decode: decodeOki, scale: 2048, order: 'high' },
  upd7759: { nibble: true, decode: decodeUpd7759, scale: UPD7759_SCALE, order: 'high', fixed: true },
  ima: { nibble: true, decode: decodeIma, scale: 32768, order: 'low' },
  adpcma: { nibble: true, decode: decodeAdpcmA, scale: 2048, order: 'high' },
  adpcmb: { nibble: true, decode: decodeAdpcmB, scale: 32768, order: 'high' },
  ymz280b: { nibble: true, decode: decodeYmz280b, scale: 32768, order: 'high' }, // AICA: low nibble first (D209)
  brr: { nibble: false, decode: decodeBrr, scale: 32768, bytes: BRR_BLOCK, samples: BRR_SAMPLES },
  spu: { nibble: false, decode: decodeSpu, scale: 32768, bytes: SPU_BLOCK, samples: SPU_SAMPLES },
};
export const isCodedFormat = (format) => Object.hasOwn(CODECS, format);
export const isNibbleFormat = (format) => CODECS[format]?.nibble === true;
/** The codec of a decoded format: { nibble, decode, scale, order?, fixed?, bytes?, samples? }. */
export const nibbleCodec = (format) => CODECS[format];
export const codecOf = (format) => CODECS[format];

/**
 * @param {{ format: string, channels: 1|2 }} spec
 * @param {number} anchorBits state.anchorBits
 * @param {number} dataLength
 */
export function audioLayout(spec, anchorBits, dataLength) {
  const codec = CODECS[spec.format];
  if (codec?.nibble) {
    return {
      oki: true, nibble: true, scale: codec.scale, channels: 1, frameBytes: 0.5, bps: 0, phase: 0,
      anchorSample: Math.floor(anchorBits / 4), // nibble of the anchor
      totalSamples: dataLength * 2,
      byteOf: (s) => s >> 1,
      sampleOf: (byte, bit = 0) => byte * 2 + (bit >= 4 ? 1 : 0),
    };
  }
  if (codec) { // blocks, aligned to the anchor (D192)
    const { bytes, samples } = codec;
    const phase = Math.floor(anchorBits / 8) % bytes;
    return {
      oki: true, nibble: false, scale: codec.scale, channels: 1, frameBytes: bytes / samples, bps: 0, phase, blockBytes: bytes, blockSamples: samples,
      anchorSample: Math.max(0, Math.floor((Math.floor(anchorBits / 8) - phase) / bytes)) * samples,
      totalSamples: Math.max(0, Math.floor((dataLength - phase) / bytes)) * samples,
      byteOf: (s) => phase + Math.floor(s / samples) * bytes,
      sampleOf: (byte) => Math.max(0, Math.floor((byte - phase) / bytes)) * samples,
    };
  }
  const bps = isByteFormat(spec.format) ? 1 : 2;
  const channels = spec.channels === 2 ? 2 : 1;
  const frameBytes = bps * channels;
  const phase = Math.floor(anchorBits / 8) % frameBytes;
  return {
    oki: false, channels, frameBytes, bps, phase,
    anchorSample: Math.max(0, Math.floor((Math.floor(anchorBits / 8) - phase) / frameBytes)),
    totalSamples: Math.max(0, Math.floor((dataLength - phase) / frameBytes)),
    byteOf: (s) => phase + s * frameBytes,
    sampleOf: (byte) => Math.max(0, Math.floor((byte - phase) / frameBytes)),
  };
}

/** PCM sample reader for one format: (data, byte) -> float. */
export function pcmReader(format) {
  switch (format) {
    case 'u8': return (d, i) => (d[i] - 128) / 128;
    case 's8': return (d, i) => ((d[i] << 24) >> 24) / 128;
    case 'u16le': return (d, i) => ((d[i] | (d[i + 1] << 8)) - 32768) / 32768;
    case 's16le': return (d, i) => (((d[i] | (d[i + 1] << 8)) << 16) >> 16) / 32768;
    case 'u16be': return (d, i) => (((d[i] << 8) | d[i + 1]) - 32768) / 32768;
    case 's16be': return (d, i) => ((((d[i] << 8) | d[i + 1]) << 16) >> 16) / 32768;
    case 'ulaw': return (d, i) => ULAW[d[i]] / 32768;
    case 'alaw': return (d, i) => ALAW[d[i]] / 32768;
    case 'c352': return (d, i) => C352_MULAW[d[i]] / 32768;
    default: throw new RangeError(`pcmReader: unknown format ${format}`);
  }
}

/**
 * Decoder of sample ranges for one data buffer + spec + anchor. OKI ranges at or after the anchor come from
 * a cache decoded continuously from the anchor (up to OKI_CACHE_LIMIT samples); other ranges are decoded
 * from their own start with a reset predictor.
 */
export function createAudioSource(data, spec, anchorBits) {
  const lay = audioLayout(spec, anchorBits, data.length);
  const read = lay.oki ? null : pcmReader(spec.format);
  // the decoded formats (D191, D192): one signature for nibble and block codecs, samples counted from the layout
  const codec = CODECS[spec.format];
  const order = codec?.fixed ? codec.order : spec.nibbles;
  const decodeOki = !codec ? null : codec.nibble
    ? (d, first, count, _o, out, o, st) => codec.decode(d, first, count, order, out, o, st)
    : (d, first, count, _o, out, o, st) => codec.decode(d, lay.phase, first, count, out, o, st);
  let cache = null;      // Int16Array from the anchor sample
  let cached = 0;        // samples decoded so far
  let state = null;

  /** 12-bit OKI samples [from, to): a view into the cache when possible (do not modify), else a new array. */
  function okiInt16(from, to) {
    const a = lay.anchorSample;
    if (from >= a && to - a <= OKI_CACHE_LIMIT) {
      if (to - a > cached) {
        if (!cache || cache.length < to - a) {
          const bigger = new Int16Array(Math.min(OKI_CACHE_LIMIT, Math.max(to - a, (cache?.length ?? 0) * 2, 65536)));
          if (cache) bigger.set(cache.subarray(0, cached));
          cache = bigger;
        }
        state ??= { signal: 0, step: 0, p1: 0, p2: 0 };
        decodeOki(data, a + cached, to - a - cached, spec.nibbles, cache, cached, state);
        cached = to - a;
      }
      return cache.subarray(from - a, to - a);
    }
    const out = new Int16Array(to - from);
    if (from < a && to > a) {
      decodeOki(data, from, a - from, spec.nibbles, out); // before the anchor: own reset
      out.set(okiInt16(a, to), a - from);
      return out;
    }
    decodeOki(data, from, to - from, spec.nibbles, out);
    return out;
  }

  function okiRange(from, to, out, o) {
    const s = okiInt16(from, to);
    for (let k = 0; k < s.length; k++) out[o + k] = s[k] / lay.scale;
  }

  return {
    layout: lay,
    /**
     * Samples [from, to) of every channel (clamped to the data).
     * @returns {Float32Array[]}
     */
    range(from, to) {
      from = Math.max(0, from);
      to = Math.max(from, Math.min(to, lay.totalSamples));
      const n = to - from;
      const chans = Array.from({ length: lay.channels }, () => new Float32Array(n));
      if (lay.oki) {
        okiRange(from, to, chans[0], 0);
      } else {
        for (let c = 0; c < lay.channels; c++) {
          const out = chans[c];
          let byte = lay.byteOf(from) + c * lay.bps;
          for (let k = 0; k < n; k++, byte += lay.frameBytes) out[k] = read(data, byte);
        }
      }
      return chans;
    },
    /** Decoded formats only: raw decoder values [from, to) (clamped; full scale layout.scale); may be a view into the cache, do not modify. */
    okiRaw(from, to) {
      from = Math.max(0, from);
      return okiInt16(from, Math.max(from, Math.min(to, lay.totalSamples)));
    },
    /** Decoded formats only: `count` raw values from `from` with a decoder started afresh (an envelope column). */
    fresh(from, count, out) {
      decodeOki(data, from, count, spec.nibbles, out, 0, { signal: 0, step: 0, p1: 0, p2: 0 });
      return out;
    },
    /** Up to `max` samples from [from, to), evenly spaced: cheap envelope of a long range (PCM only). */
    sampled(c, from, to, max, out) {
      const n = Math.max(0, Math.min(to, lay.totalSamples) - from);
      const count = Math.min(n, max);
      for (let k = 0; k < count; k++) {
        const s = from + Math.floor((k * n) / count);
        out[k] = read(data, lay.byteOf(s) + c * lay.bps);
      }
      return count;
    },
  };
}

// ---- WAV (16-bit PCM) ----

/**
 * @param {Float32Array[]} channels equal lengths
 * @param {number} rate
 * @returns {Uint8Array}
 */
export function buildWav(channels, rate) {
  const nch = channels.length;
  const frames = channels[0]?.length ?? 0;
  const dataBytes = frames * nch * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);              // PCM
  v.setUint16(22, nch, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * nch * 2, true); // byte rate
  v.setUint16(32, nch * 2, true);        // block align
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, dataBytes, true);
  let o = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < nch; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][f]));
      v.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(x * 32768))), true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

/** Linear resampling (rates the browser cannot play directly). */
export function resample(input, fromRate, toRate) {
  const n = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(n);
  const k = fromRate / toRate;
  for (let i = 0; i < n; i++) {
    const x = i * k;
    const i0 = Math.floor(x);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const t = x - i0;
    out[i] = (input[Math.min(i0, input.length - 1)] ?? 0) * (1 - t) + (input[i1] ?? 0) * t;
  }
  return out;
}
