// CRC / SHA-1 search (D85): where in the open data is a ROM with this CRC32 or SHA-1? Every buffer is looked at
// in all its variants (core/compare/variants.js: plain, byte-swapped, interleave lanes); in each variant every
// window of a power-of-two size (32 B and up) aligned to its size, and the whole variant, are checked.
//
// CRC32: the CRC of every 32-byte block is computed once, larger windows by combining two halves
// (core/hash.js), so a variant is read only once. SHA-1 cannot be combined: a target with a SHA-1 only is checked
// on windows of 1 KB and up (and whole variants), which reads the data once per window size. A target with both
// is found by its CRC and confirmed by its SHA-1. No DOM.

import { crc32, crc32Combine, crc32Combiner, sha1 } from '../hash.js';
import { variantsOf, materialize } from './variants.js';

export const MIN_WINDOW = 32;
export const MIN_SHA_WINDOW = 1024;
const LOG_MIN = Math.log2(MIN_WINDOW);

/**
 * Targets from pasted text, one per line with a hash: the first 8-hex-digit word is the CRC32, the first
 * 40-hex-digit word the SHA-1 (so "CRC(1a2b3c4d) SHA1(...)" of a MAME driver works too). Lines without one
 * are skipped.
 * @returns {{ label: string, crc: number|null, sha1: string|null }[]}
 */
export function parseTargets(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const sha = /(?:^|[^0-9a-f])([0-9a-f]{40})(?![0-9a-f])/i.exec(line);
    const crc = /(?:^|[^0-9a-f])([0-9a-f]{8})(?![0-9a-f])/i.exec(line);
    if (!sha && !crc) continue;
    out.push({
      label: line.length > 120 ? `${line.slice(0, 117)}…` : line,
      crc: crc ? Number.parseInt(crc[1], 16) >>> 0 : null,
      sha1: sha ? sha[1].toLowerCase() : null,
    });
  }
  return out;
}

/**
 * @param {{ name: string, bytes: Uint8Array }[]} buffers
 * @param {{ crc: number|null, sha1: string|null }[]} targets
 * @returns {{ step(budget: number): void, done: boolean, progress: number,
 *   hits: { target: number, buffer: number, variant: object, offset: number, size: number, sha: boolean|null }[] }}
 */
export function createCrcSearch(buffers, targets) {
  const byCrc = new Map();
  const bySha = new Map();
  targets.forEach((t, i) => {
    if (t.crc !== null) {
      if (!byCrc.has(t.crc)) byCrc.set(t.crc, []);
      byCrc.get(t.crc).push(i);
    } else if (t.sha1) {
      if (!bySha.has(t.sha1)) bySha.set(t.sha1, []);
      bySha.get(t.sha1).push(i);
    }
  });
  // work: CRC pass reads each variant once; the SHA pass once per window size
  const shaLevels = (n) => (bySha.size ? Math.max(1, Math.floor(Math.log2(Math.max(1, n / MIN_SHA_WINDOW))) + 1) : 0);
  let total = 0;
  for (const b of buffers) for (const v of variantsOf(b.bytes.length)) total += v.length * (1 + shaLevels(v.length));
  const job = { done: false, progress: 0, hits: [], step };
  const seen = new Set();
  let work = 0;

  function hit(ti, bi, v, offset, size, data) {
    const key = `${ti}/${bi}/${v.label}/${offset}/${size}`;
    if (seen.has(key)) return;
    seen.add(key);
    const t = targets[ti];
    job.hits.push({ target: ti, buffer: bi, variant: v, offset, size, sha: t.crc !== null && t.sha1 ? sha1(data, offset, offset + size) === t.sha1 : null });
  }

  function checkCrc(c, bi, v, offset, size, data) {
    const list = byCrc.get(c);
    if (list) for (const ti of list) hit(ti, bi, v, offset, size, data);
  }

  function* run() {
    for (let bi = 0; bi < buffers.length; bi++) {
      const d = buffers[bi].bytes;
      for (const v of variantsOf(d.length)) {
        const data = materialize(d, v);
        const L = data.length;
        // CRC pass
        if (byCrc.size) {
          const nb = Math.floor(L / MIN_WINDOW);
          let level = new Uint32Array(nb);
          const comb5 = crc32Combiner(LOG_MIN);
          let whole = 0;
          for (let i = 0; i < nb; i++) {
            const c = crc32(data, i * MIN_WINDOW, (i + 1) * MIN_WINDOW);
            level[i] = c;
            whole = i ? comb5(whole, c) : c;
            checkCrc(c, bi, v, i * MIN_WINDOW, MIN_WINDOW, data);
            if ((i & 0x7fff) === 0x7fff) {
              work += 0x8000 * MIN_WINDOW;
              yield;
            }
          }
          work += (nb & 0x7fff) * MIN_WINDOW + (L - nb * MIN_WINDOW);
          const tail = L - nb * MIN_WINDOW;
          if (tail) whole = nb ? crc32Combine(whole, crc32(data, nb * MIN_WINDOW, L), tail) : crc32(data);
          if (L) checkCrc(whole, bi, v, 0, L, data);
          for (let k = LOG_MIN, size = MIN_WINDOW * 2; level.length >= 2; k++, size *= 2) {
            const comb = crc32Combiner(k);
            const next = new Uint32Array(level.length >> 1);
            for (let i = 0; i < next.length; i++) {
              next[i] = comb(level[2 * i], level[2 * i + 1]);
              checkCrc(next[i], bi, v, i * size, size, data);
            }
            level = next;
          }
        } else {
          work += L;
        }
        yield;
        // SHA-1 pass (targets without a CRC)
        if (bySha.size) {
          const check = (offset, size) => {
            const list = bySha.get(sha1(data, offset, offset + size));
            if (list) for (const ti of list) hit(ti, bi, v, offset, size, data);
          };
          check(0, L);
          work += L;
          yield;
          let pending = 0;
          for (let size = MIN_SHA_WINDOW; size < L; size *= 2) {
            for (let o = 0; o + size <= L; o += size) {
              check(o, size);
              work += size;
              pending += size;
              if (pending >= 1 << 20) {
                pending = 0;
                yield;
              }
            }
            work += L % size;
          }
        }
      }
    }
  }

  const gen = run();

  function step(budget = 1 << 20) {
    if (job.done) return;
    const until = work + budget;
    while (work < until) {
      if (gen.next().done) {
        job.done = true;
        job.progress = 1;
        sortHits();
        return;
      }
    }
    job.progress = total ? Math.min(0.999, work / total) : 0;
  }

  function sortHits() {
    // per target: larger windows first (a whole ROM before its pieces that happen to match), then the order found
    job.hits.sort((a, b) => a.target - b.target || b.size - a.size || a.buffer - b.buffer);
  }

  if (!targets.length || !buffers.length) {
    job.done = true;
    job.progress = 1;
  }
  return job;
}
