// Pipeline steps and the combine region (D5, D64). No DOM.
//
// A step: { type, on, cond?: { mask, value }, ...params }. A conditional step works only on addresses with
// (addr & mask) == value (addr = offset in the data of that stage); elsewhere bytes pass through.
//
// Each type: size(n, p, input), apply(input, p) -> output, map(i, p, n, input) -> input offsets the output byte i
// comes from, invert(s, p, n, input) -> output offset of input byte s (or null). Only Unpack (D113) needs the
// input itself: its size and positions depend on the content.

import { bitswapFunction, bitswapTable, invertBits, identityBits, isPermutation } from './bitswap.js';
import { unpackAt, FORMAT_BY_ID, formatOptions, optionsText } from './compress/index.js';

export const MAX_OUTPUT = 64 * 1024 * 1024; // D1
export const MAX_STEPS = 64;
export const MAX_LOADS = 64;
export const MAX_ADDRESS_BITS = 26;          // 64 MB
export const STEP_TYPES = Object.freeze(['range', 'lanes', 'byteswap', 'data8', 'data16', 'addr', 'xor', 'unpack']);
export const CONDITIONAL = new Set(['data8', 'data16', 'addr', 'xor']);
export const DATA16_PAIRS = Object.freeze(['be', 'le', 'halves']);
export const STEP_LABELS = Object.freeze({
  range: 'Range', lanes: 'Lanes', byteswap: 'Byte swap', data8: 'Data lines 8', data16: 'Data lines 16',
  addr: 'Address lines', xor: 'XOR', unpack: 'Unpack',
});
/** formats the Unpack step offers (all of the registry) */
export const UNPACK_FORMATS = Object.freeze(Object.keys(FORMAT_BY_ID));
const UNPACK_LIMIT = 16 << 20;

// Unpack results per input buffer and step: { data, src, end, ok, error?, note?, info? } (src always tracked)
const unpackCache = new WeakMap();

/** The Unpack step's result on this input (cached; also shown by the Pipeline page). */
export function unpackResult(input, p) {
  let per = unpackCache.get(input);
  if (!per) { per = new Map(); unpackCache.set(input, per); }
  const key = JSON.stringify([p.format, p.offset, p.opts]);
  let r = per.get(key);
  if (!r) {
    r = unpackAt(p.format, input, p.offset, { ...p.opts, limit: UNPACK_LIMIT, track: true });
    r.src ??= new Uint32Array(r.data.length);
    per.set(key, r);
  }
  return r;
}

/** Address lines needed for n bytes. */
export const addressBits = (n) => (n <= 2 ? 1 : Math.min(MAX_ADDRESS_BITS, Math.ceil(Math.log2(n))));

const hex = (n) => n.toString(16).toUpperCase();

function condTest(cond) {
  if (!cond || !cond.mask) return null;
  const m = cond.mask >>> 0;
  const v = cond.value >>> 0;
  return (i) => ((i & m) >>> 0) === v;
}

/** "A5=0, A3=1" */
export function condText(cond) {
  if (!cond || !cond.mask) return '';
  const parts = [];
  for (let b = MAX_ADDRESS_BITS - 1; b >= 0; b--) if (cond.mask & (1 << b)) parts.push(`A${b}=${(cond.value >> b) & 1}`);
  return parts.join(', ');
}

// ---- step types ----

const TYPES = {
  range: {
    size: (n, p) => Math.max(0, Math.min(n, p.length ? p.start + p.length : n) - p.start),
    apply: (inp, p) => inp.slice(p.start, p.length ? p.start + p.length : inp.length),
    map: (i, p) => [i + p.start],
    invert: (s, p, n) => {
      const i = s - p.start;
      return i >= 0 && i < TYPES.range.size(n, p) ? i : null;
    },
  },

  lanes: {
    size(n, p) {
      const units = Math.floor(n / p.unit);
      return units > p.phase ? Math.ceil((units - p.phase) / p.count) * p.unit : 0;
    },
    apply(inp, p) {
      const out = new Uint8Array(TYPES.lanes.size(inp.length, p));
      const { unit, count, phase } = p;
      for (let k = 0, o = 0; o < out.length; k++) {
        const s = (k * count + phase) * unit;
        for (let b = 0; b < unit; b++) out[o++] = inp[s + b];
      }
      return out;
    },
    map: (i, p) => [(Math.floor(i / p.unit) * p.count + p.phase) * p.unit + (i % p.unit)],
    invert(s, p, n) {
      const u = Math.floor(s / p.unit) - p.phase;
      if (u < 0 || u % p.count) return null;
      const i = (u / p.count) * p.unit + (s % p.unit);
      return i < TYPES.lanes.size(n, p) ? i : null;
    },
  },

  byteswap: {
    size: (n) => n,
    apply(inp, p) {
      const g = p.group;
      const out = inp.slice();
      const full = inp.length - (inp.length % g);
      for (let i = 0; i < full; i += g) for (let b = 0; b < g; b++) out[i + b] = inp[i + g - 1 - b];
      return out;
    },
    map: (i, p, n) => [swapIndex(i, p.group, n)],
    invert: (s, p, n) => swapIndex(s, p.group, n),
  },

  data8: {
    size: (n) => n,
    apply(inp, p) {
      const t = bitswapTable(p.bits);
      const test = condTest(p.cond);
      const out = new Uint8Array(inp.length);
      if (!test) for (let i = 0; i < inp.length; i++) out[i] = t[inp[i]];
      else for (let i = 0; i < inp.length; i++) out[i] = test(i) ? t[inp[i]] : inp[i];
      return out;
    },
    map: (i) => [i],
    invert: (s) => s,
  },

  data16: {
    size: (n) => n,
    apply(inp, p) {
      const t = bitswapTable(p.bits);
      const test = condTest(p.cond);
      const n = inp.length;
      const out = inp.slice();
      const pairs = Math.floor(n / 2);
      const half = Math.floor(n / 2);
      for (let k = 0; k < pairs; k++) {
        let hi;
        let lo;
        if (p.pair === 'halves') [hi, lo] = [k, k + half];
        else if (p.pair === 'be') [hi, lo] = [2 * k, 2 * k + 1];
        else [hi, lo] = [2 * k + 1, 2 * k];
        if (test && !test(Math.min(hi, lo))) continue;
        const w = t[(inp[hi] << 8) | inp[lo]];
        out[hi] = w >> 8;
        out[lo] = w & 255;
      }
      return out;
    },
    map(i, p, n) {
      const j = pairOf(i, p.pair, n);
      return j === null ? [i] : [i, j];
    },
    invert: (s) => s,
  },

  addr: {
    size: (n) => n,
    apply(inp, p) {
      const f = bitswapFunction(p.bits);
      const test = condTest(p.cond);
      const x = p.xor >>> 0;
      const n = inp.length;
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (test && !test(i)) {
          out[i] = inp[i];
          continue;
        }
        const j = (f(i) ^ x) >>> 0;
        out[i] = j < n ? inp[j] : 0;
      }
      return out;
    },
    map(i, p, n) {
      const test = condTest(p.cond);
      if (test && !test(i)) return [i];
      const j = (bitswapFunction(p.bits)(i) ^ (p.xor >>> 0)) >>> 0;
      return j < n ? [j] : [];
    },
    invert(s, p, n) {
      const test = condTest(p.cond);
      const i = bitswapFunction(invertBits(p.bits))((s ^ (p.xor >>> 0)) >>> 0);
      if (i < n && (!test || test(i))) return i;
      if (test && !test(s)) return s;
      return null;
    },
  },

  xor: {
    size: (n) => n,
    apply(inp, p) {
      const key = Uint8Array.from(p.key);
      const k = key.length;
      const test = condTest(p.cond);
      const out = new Uint8Array(inp.length);
      for (let i = 0; i < inp.length; i++) out[i] = test && !test(i) ? inp[i] : inp[i] ^ key[i % k];
      return out;
    },
    map: (i) => [i],
    invert: (s) => s,
  },

  // D113: the stream at `offset` unpacked; an output byte maps to the input offset of the command that wrote it
  // (src is non-decreasing), an input byte inside the stream to the first output byte of its command
  unpack: {
    size: (n, p, input) => (input ? unpackResult(input, p).data.length : 0),
    apply: (inp, p) => unpackResult(inp, p).data,
    map(i, p, n, input) {
      const r = unpackResult(input, p);
      return i >= 0 && i < r.src.length ? [r.src[i]] : [];
    },
    invert(s, p, n, input) {
      const r = unpackResult(input, p);
      const src = r.src;
      if (!src.length || s < p.offset || s >= (r.end ?? input.length)) return null;
      if (r.unsorted) { // snapshots (D146): banks in file order — the first output byte of the nearest source at or before s
        let best = -1;
        let at = -1;
        for (let i = 0; i < src.length; i++) if (src[i] <= s && src[i] > at) { at = src[i]; best = i; }
        return best >= 0 ? best : null;
      }
      if (s < src[0]) return null;
      let lo = 0;
      let hi = src.length;  // last output byte whose command starts at or before s
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (src[m] <= s) lo = m + 1;
        else hi = m;
      }
      const at = src[lo - 1];
      while (lo > 1 && src[lo - 2] === at) lo--;
      return lo - 1;
    },
  },
};

function swapIndex(i, g, n) {
  const base = i - (i % g);
  return base + g <= n ? base + g - 1 - (i % g) : i;
}

function pairOf(i, pair, n) {
  if (pair === 'halves') {
    const half = Math.floor(n / 2);
    if (i < half) return i + half;
    return i - half < half ? i - half : null;
  }
  const j = i ^ 1;
  return j < n - (n % 2) && i < n - (n % 2) ? j : null;
}

/** Applies one step (a step that is off returns its input). */
export function applyStep(step, input) {
  return step.on ? TYPES[step.type].apply(input, step) : input;
}

export const stepSize = (step, n, input) => (step.on ? TYPES[step.type].size(n, step, input) : n);
export const mapStep = (step, i, n, input) => (step.on ? TYPES[step.type].map(i, step, n, input) : [i]);
export const invertStep = (step, s, n, input) => (step.on ? TYPES[step.type].invert(s, step, n, input) : s);

/** New step of a type, sized for its input. */
export function defaultStep(type, inputSize = 0) {
  switch (type) {
    case 'range':
      return { type, on: true, start: 0, length: 0 };
    case 'lanes':
      return { type, on: true, count: 2, unit: 1, phase: 0 };
    case 'byteswap':
      return { type, on: true, group: 2 };
    case 'data8':
      return { type, on: true, cond: { mask: 0, value: 0 }, bits: identityBits(8) };
    case 'data16':
      return { type, on: true, cond: { mask: 0, value: 0 }, bits: identityBits(16), pair: 'be' };
    case 'addr':
      return { type, on: true, cond: { mask: 0, value: 0 }, bits: identityBits(addressBits(inputSize)), xor: 0 };
    case 'xor':
      return { type, on: true, cond: { mask: 0, value: 0 }, key: [0xff] };
    case 'unpack':
      return { type, on: true, format: 'lz10', offset: 0, opts: formatOptions('lz10') };
    default:
      throw new RangeError(`defaultStep: unknown type ${type}`);
  }
}

/** Short description of a step for the list. */
export function stepSummary(step) {
  const moved = (bits) => bits.filter((b, k) => b !== bits.length - 1 - k).length;
  let s;
  switch (step.type) {
    case 'range':
      s = `0x${hex(step.start)}${step.length ? ` +0x${hex(step.length)}` : ' to the end'}`;
      break;
    case 'lanes':
      s = `every ${step.count}${step.unit > 1 ? ` × ${step.unit} B` : ''}, phase ${step.phase}`;
      break;
    case 'byteswap':
      s = `groups of ${step.group}`;
      break;
    case 'data8':
    case 'data16':
      s = `${step.type === 'data16' ? `${step.pair} · ` : ''}${moved(step.bits) ? step.bits.join(',') : 'identity'}`;
      break;
    case 'addr':
      s = `A0–A${step.bits.length - 1} · ${moved(step.bits)} moved${step.xor ? ` · XOR 0x${hex(step.xor)}` : ''}`;
      break;
    case 'xor':
      s = step.key.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      break;
    case 'unpack': {
      const o = optionsText(step.format, step.opts);
      s = `${FORMAT_BY_ID[step.format]?.name ?? step.format} at 0x${hex(step.offset)}${o ? ` · ${o}` : ''}`;
      break;
    }
    default:
      s = '';
  }
  const c = condText(step.cond);
  return c ? `${s} · when ${c}` : s;
}

// ---- combine: region in the MAME style ----
//
// { type: 'region', size (0 = up to the last load), fill, loads: [{ src, offset, from, length (0 = rest of
// the file), skip, group, reverse }] } — ROM_LOAD with ROM_SKIP / ROM_GROUPWORD / ROM_REVERSE semantics:
// `group` bytes of the file go to the region, then `skip` bytes of the region are left out.

function loadLength(l, sizes) {
  const avail = Math.max(0, (sizes[l.src] ?? 0) - l.from);
  return l.length ? Math.min(l.length, avail) : avail;
}

function loadEnd(l, sizes) {
  const len = loadLength(l, sizes);
  if (!len) return l.offset;
  const groups = Math.ceil(len / l.group);
  return l.offset + (groups - 1) * (l.group + l.skip) + (len - (groups - 1) * l.group);
}

export function regionSize(region, sizes) {
  if (region.size) return region.size;
  let end = 0;
  for (const l of region.loads) end = Math.max(end, loadEnd(l, sizes));
  return end;
}

/** @param {Uint8Array[]} inputs one per source */
export function applyRegion(region, inputs) {
  const sizes = inputs.map((d) => d.length);
  const size = regionSize(region, sizes);
  if (size > MAX_OUTPUT) throw new RangeError(`the result would be ${size} bytes; the limit is ${MAX_OUTPUT}`);
  const out = new Uint8Array(size);
  if (region.fill) out.fill(region.fill);
  for (const l of region.loads) {
    const data = inputs[l.src];
    if (!data) continue;
    const len = loadLength(l, sizes);
    const { group, skip, reverse } = l;
    let pos = l.offset;
    for (let k = 0; k < len; k += group) {
      const g = Math.min(group, len - k);
      for (let b = 0; b < g; b++) {
        const at = pos + b;
        if (at < size) out[at] = data[l.from + k + (reverse ? g - 1 - b : b)];
      }
      pos += group + skip;
    }
  }
  return out;
}

/** Source byte of region byte o: [{ source, offset }] or [] (fill). The last load covering it wins. */
export function mapRegion(region, sizes, o) {
  for (let i = region.loads.length - 1; i >= 0; i--) {
    const l = region.loads[i];
    const rel = o - l.offset;
    if (rel < 0) continue;
    const stride = l.group + l.skip;
    const q = Math.floor(rel / stride);
    const r = rel % stride;
    if (r >= l.group) continue;
    const len = loadLength(l, sizes);
    const g = Math.min(l.group, len - q * l.group);
    if (g <= 0 || r >= g) continue;
    const k = q * l.group + (l.reverse ? g - 1 - r : r);
    if (k < len) return [{ source: l.src, offset: l.from + k }];
  }
  return [];
}

/** Region offset of a source byte, or null when no load puts it there (or a later load covers it). */
export function invertRegion(region, sizes, ref) {
  const size = regionSize(region, sizes);
  for (let i = region.loads.length - 1; i >= 0; i--) {
    const l = region.loads[i];
    if (l.src !== ref.source) continue;
    const k = ref.offset - l.from;
    const len = loadLength(l, sizes);
    if (k < 0 || k >= len) continue;
    const q = Math.floor(k / l.group);
    const g = Math.min(l.group, len - q * l.group);
    const b = k % l.group;
    const pos = l.offset + q * (l.group + l.skip) + (l.reverse ? g - 1 - b : b);
    if (pos >= size) continue;
    const back = mapRegion(region, sizes, pos);
    if (back.length && back[0].source === ref.source && back[0].offset === ref.offset) return pos;
  }
  return null;
}

export const COMBINE_PRESETS = Object.freeze([
  { id: 'concat', label: 'Concat' },
  { id: 'il2x1', label: 'Interleave 2 × 1 B (ROM_LOAD16_BYTE)', n: 2, unit: 1 },
  { id: 'il2x2', label: 'Interleave 2 × 2 B (ROM_LOAD32_WORD)', n: 2, unit: 2 },
  { id: 'il2x2s', label: 'Interleave 2 × 2 B swapped (ROM_LOAD32_WORD_SWAP)', n: 2, unit: 2, reverse: true },
  { id: 'il4x1', label: 'Interleave 4 × 1 B (ROM_LOAD32_BYTE)', n: 4, unit: 1 },
  { id: 'il4x2', label: 'Interleave 4 × 2 B (ROM_LOAD64_WORD)', n: 4, unit: 2 },
  { id: 'il8x1', label: 'Interleave 8 × 1 B (ROM_LOAD64_BYTE)', n: 8, unit: 1 },
]);

const load = (src, offset, extra = {}) => ({ src, offset, from: 0, length: 0, skip: 0, group: 1, reverse: false, ...extra });

/** Loads of a preset for files of these sizes (interleave: consecutive groups of n files). */
export function presetLoads(id, sizes) {
  const pr = COMBINE_PRESETS.find((p) => p.id === id) ?? COMBINE_PRESETS[0];
  const loads = [];
  if (!pr.n) {
    let at = 0;
    sizes.forEach((s, src) => {
      loads.push(load(src, at));
      at += s;
    });
    return loads;
  }
  let base = 0;
  for (let g = 0; g < sizes.length; g += pr.n) {
    const members = sizes.slice(g, g + pr.n);
    members.forEach((_, k) => loads.push(load(g + k, base + k * pr.unit, {
      group: pr.unit, skip: (pr.n - 1) * pr.unit, reverse: !!pr.reverse && pr.unit > 1,
    })));
    base += pr.n * Math.max(...members);
  }
  return loads;
}

/** Preset id the region matches, or 'custom'. */
export function presetOf(region, sizes) {
  if (region.size || region.fill) return 'custom';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const p of COMBINE_PRESETS) if (same(presetLoads(p.id, sizes), region.loads)) return p.id;
  return 'custom';
}

/**
 * Pipeline after the source list changed: `order[newIndex] = oldIndex` (-1 = a new source). Per-source steps
 * follow their source; loads of removed sources go away. A region that matched a preset is rebuilt from that
 * preset for the new list; a custom one keeps its loads and gets a concat load for each new source.
 */
export function remapSources(spec, order, oldSizes, newSizes) {
  const preset = presetOf(spec.combine, oldSizes);
  const perSource = order.map((o) => (o >= 0 ? spec.perSource[o] ?? [] : []));
  let combine;
  if (preset !== 'custom') {
    combine = { ...spec.combine, loads: presetLoads(preset, newSizes) };
  } else {
    const newIndex = new Map(order.map((o, n) => [o, n]));
    const loads = spec.combine.loads.filter((l) => newIndex.has(l.src)).map((l) => ({ ...l, src: newIndex.get(l.src) }));
    let end = regionSize({ ...spec.combine, size: 0, loads }, newSizes);
    order.forEach((o, n) => {
      if (o >= 0) return;
      loads.push(load(n, end));
      end += newSizes[n];
    });
    combine = { ...spec.combine, loads };
  }
  return { perSource, combine, common: spec.common };
}

export function defaultPipeline(sizes) {
  return {
    perSource: sizes.map(() => []),
    combine: { type: 'region', size: 0, fill: 0, loads: presetLoads('concat', sizes) },
    common: [],
  };
}

// ---- sanitizing (pipelines from state files and bookmarks) ----

const int = (v, min, max, dflt) => (Number.isInteger(v) && v >= min && v <= max ? v : dflt);

function sanitizeBits(bits, lens) {
  return Array.isArray(bits) && lens.includes(bits.length) && isPermutation(bits) ? bits.slice() : null;
}

/** A valid step or null. */
export function sanitizeStep(s) {
  if (!s || typeof s !== 'object' || !STEP_TYPES.includes(s.type)) return null;
  const out = { type: s.type, on: s.on !== false };
  if (CONDITIONAL.has(s.type)) {
    const lim = 2 ** MAX_ADDRESS_BITS - 1;
    const mask = int(s.cond?.mask, 0, lim, 0);
    out.cond = { mask, value: int(s.cond?.value, 0, lim, 0) & mask };
  }
  switch (s.type) {
    case 'range':
      out.start = int(s.start, 0, MAX_OUTPUT, 0);
      out.length = int(s.length, 0, MAX_OUTPUT, 0);
      break;
    case 'lanes':
      out.count = int(s.count, 2, 16, 2);
      out.unit = [1, 2, 4].includes(s.unit) ? s.unit : 1;
      out.phase = int(s.phase, 0, out.count - 1, 0);
      break;
    case 'byteswap':
      out.group = [2, 4, 8].includes(s.group) ? s.group : 2;
      break;
    case 'data8':
      out.bits = sanitizeBits(s.bits, [8]) ?? identityBits(8);
      break;
    case 'data16':
      out.bits = sanitizeBits(s.bits, [16]) ?? identityBits(16);
      out.pair = DATA16_PAIRS.includes(s.pair) ? s.pair : 'be';
      break;
    case 'addr': {
      const lens = Array.from({ length: MAX_ADDRESS_BITS }, (_, k) => k + 1);
      out.bits = sanitizeBits(s.bits, lens) ?? identityBits(16);
      out.xor = int(s.xor, 0, 2 ** MAX_ADDRESS_BITS - 1, 0);
      break;
    }
    case 'xor': // keys of up to 256 bytes (D157)
      out.key = Array.isArray(s.key) && s.key.length >= 1 && s.key.length <= 256 && s.key.every((b) => Number.isInteger(b) && b >= 0 && b < 256)
        ? s.key.slice() : [0xff];
      break;
    case 'unpack':
      out.format = UNPACK_FORMATS.includes(s.format) ? s.format : 'lz10';
      out.offset = int(s.offset, 0, MAX_OUTPUT, 0);
      out.opts = formatOptions(out.format, s.opts && typeof s.opts === 'object' ? s.opts : {});
      break;
    default:
  }
  return out;
}

const steps = (list) => (Array.isArray(list) ? list.slice(0, MAX_STEPS).map(sanitizeStep).filter(Boolean) : []);

/**
 * A valid pipeline for `count` sources, or the default one (concat) for anything unusable.
 * @param {number[]} sizes source sizes (for the default)
 */
export function sanitizePipeline(p, sizes) {
  const count = sizes.length;
  if (!p || typeof p !== 'object') return defaultPipeline(sizes);
  const perSource = Array.from({ length: count }, (_, i) => steps(p.perSource?.[i]));
  const c = p.combine;
  let combine;
  if (c && typeof c === 'object' && Array.isArray(c.loads)) {
    const loads = c.loads.slice(0, MAX_LOADS).filter((l) => l && Number.isInteger(l.src) && l.src >= 0 && l.src < count).map((l) => ({
      src: l.src,
      offset: int(l.offset, 0, MAX_OUTPUT, 0),
      from: int(l.from, 0, MAX_OUTPUT, 0),
      length: int(l.length, 0, MAX_OUTPUT, 0),
      skip: int(l.skip, 0, 64, 0),
      group: int(l.group, 1, 8, 1),
      reverse: l.reverse === true,
    }));
    combine = { type: 'region', size: int(c.size, 0, MAX_OUTPUT, 0), fill: int(c.fill, 0, 255, 0), loads };
  } else {
    combine = defaultPipeline(sizes).combine;
  }
  return { perSource, combine, common: steps(p.common) };
}
