// Ways a ROM can sit inside larger data (D85): as it is, byte-swapped in 16-bit words, or as one lane of an
// interleave (every 2nd byte, every 2nd 16-bit word, ...), the layouts of MAME's ROM_LOAD16_BYTE,
// ROM_LOAD32_WORD, ... Shared by the CRC search and the relations. No DOM.

/** Interleave families: `count` lanes of `unit` bytes. */
export const LANE_FAMILIES = Object.freeze([
  Object.freeze({ count: 2, unit: 1, macro: 'ROM_LOAD16_BYTE' }),
  Object.freeze({ count: 2, unit: 2, macro: 'ROM_LOAD32_WORD' }),
  Object.freeze({ count: 4, unit: 1, macro: 'ROM_LOAD32_BYTE' }),
  Object.freeze({ count: 4, unit: 2, macro: 'ROM_LOAD64_WORD' }),
  Object.freeze({ count: 8, unit: 1, macro: 'ROM_LOAD64_BYTE' }),
]);

function laneLabel(count, unit, phase) {
  if (count === 2 && unit === 1) return phase ? 'odd bytes' : 'even bytes';
  return `${unit === 1 ? 'byte' : '16-bit word'} ${phase} of every ${count}`;
}

/**
 * Variants of data of n bytes, the plain one first. A lane variant holds only whole groups of `count` units.
 * @returns {{ kind: 'plain'|'swap16'|'lanes', label: string, count: number, unit: number, phase: number, length: number }[]}
 */
export function variantsOf(n, minLength = 1) {
  const out = [{ kind: 'plain', label: 'plain', count: 1, unit: 1, phase: 0, length: n }];
  if (n >= 2 && n % 2 === 0) out.push({ kind: 'swap16', label: 'byte-swapped (16-bit)', count: 1, unit: 1, phase: 0, length: n });
  for (const f of LANE_FAMILIES) {
    const length = Math.floor(n / (f.count * f.unit)) * f.unit;
    if (length < minLength) continue;
    for (let p = 0; p < f.count; p++) out.push({ kind: 'lanes', label: laneLabel(f.count, f.unit, p), count: f.count, unit: f.unit, phase: p, length, macro: f.macro });
  }
  return out;
}

/** The bytes of a variant (the data itself for the plain one). */
export function materialize(d, v) {
  if (v.kind === 'plain') return d;
  const out = new Uint8Array(v.length);
  if (v.kind === 'swap16') {
    for (let i = 0; i < v.length; i += 2) {
      out[i] = d[i + 1];
      out[i + 1] = d[i];
    }
    return out;
  }
  const { count, unit, phase } = v;
  const stride = count * unit;
  if (unit === 1) for (let i = 0, s = phase; i < v.length; i++, s += stride) out[i] = d[s];
  else for (let i = 0, s = phase * unit; i < v.length; i += unit, s += stride) for (let b = 0; b < unit; b++) out[i + b] = d[s + b];
  return out;
}

/** Bytes [start, end) of the original data that a variant window [o, o + w) is taken from. */
export function sourceRange(v, o, w) {
  if (v.kind !== 'lanes') return { start: o, end: o + w };
  const g = v.count * v.unit;
  return { start: (o / v.unit) * g, end: ((o + w) / v.unit) * g };
}

/** "odd bytes of 0x080000–0x0FFFFF", "0x8000–0xFFFF", "byte-swapped (16-bit) 0x0–0x3FF". */
export function windowText(v, o, w, digits = 1) {
  const r = sourceRange(v, o, w);
  const h = (n) => `0x${n.toString(16).toUpperCase().padStart(digits, '0')}`;
  const span = `${h(r.start)}–${h(r.end - 1)}`;
  return v.kind === 'plain' ? span : v.kind === 'swap16' ? `${span} byte-swapped (16-bit)` : `${v.label} of ${span}`;
}
