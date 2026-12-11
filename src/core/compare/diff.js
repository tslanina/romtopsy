// Byte diff of two buffers (D85). `shift` = where B starts in A's coordinates: A byte i is compared with B byte
// i - shift over the overlap. No DOM.

export const MAX_RANGES = 100000;

/**
 * @returns {{ start: number, end: number, equal: number, ranges: number[][], count: number, truncated: boolean }}
 *   overlap [start, end) and ranges [s, e) in A offsets; count = all ranges, `ranges` the first MAX_RANGES
 */
export function diffRanges(a, b, shift = 0) {
  const start = Math.max(0, shift);
  const end = Math.min(a.length, b.length + shift);
  const ranges = [];
  let equal = 0;
  let count = 0;
  let from = -1;
  for (let i = start; i < end; i++) {
    if (a[i] === b[i - shift]) {
      equal++;
      if (from >= 0) {
        if (count++ < MAX_RANGES) ranges.push([from, i]);
        from = -1;
      }
    } else if (from < 0) from = i;
  }
  if (from >= 0 && count++ < MAX_RANGES) ranges.push([from, end]);
  return { start, end: Math.max(start, end), equal, ranges, count, truncated: count > ranges.length };
}

/**
 * The shift that lines up the most of B with A: up to 64 anchors of 8 varied bytes spread over B are looked up in
 * A, each match votes for a shift. Null when no anchor is found.
 * @returns {{ shift: number, votes: number, anchors: number } | null}
 */
export function bestShift(a, b) {
  const m = b.length;
  if (m < 8 || a.length < 8) return null;
  const anchors = new Map(); // first 4 bytes → positions in B
  let na = 0;
  const step = Math.max(1, Math.floor((m - 8) / 64));
  for (let p = 0; p + 8 <= m && na < 64; p += step) {
    let q = p;
    // the next spot with some variety
    for (; q + 8 <= m && q < p + step; q++) if (new Set(b.subarray(q, q + 8)).size >= 4) break;
    if (q + 8 > m || q >= p + step) continue;
    const key = ((b[q] << 24) | (b[q + 1] << 16) | (b[q + 2] << 8) | b[q + 3]) >>> 0;
    if (!anchors.has(key)) anchors.set(key, []);
    anchors.get(key).push(q);
    na++;
  }
  if (!na) return null;
  const votes = new Map();
  let v = ((a[0] << 16) | (a[1] << 8) | a[2]) >>> 0;
  for (let p = 0; p + 8 <= a.length; p++) {
    v = ((v << 8) | a[p + 3]) >>> 0;
    const list = anchors.get(v);
    if (!list) continue;
    for (const q of list) {
      if (a[p + 4] !== b[q + 4] || a[p + 5] !== b[q + 5] || a[p + 6] !== b[q + 6] || a[p + 7] !== b[q + 7]) continue;
      const s = p - q;
      votes.set(s, (votes.get(s) ?? 0) + 1);
    }
  }
  let best = null;
  for (const [shift, n] of votes) if (!best || n > best.votes || (n === best.votes && Math.abs(shift) < Math.abs(best.shift))) best = { shift, votes: n, anchors: na };
  return best;
}
