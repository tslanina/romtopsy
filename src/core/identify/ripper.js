// Ripper (D82): scans the whole data for embedded known formats (rules.json "formats"), validates every magic
// hit with its extent function and lists the items. Runs as a job in slices. Items inside an item of the same
// format are skipped (ZIP entries, Ogg pages, chunks); other nested items are kept with their parent. No DOM.
// D113: a second phase looks for packed streams without a magic (core/compress/scan.js) of the chosen families;
// a stream inside a packed or archive item is dropped (its bytes are compressed), the lists are merged by offset.

import { parsePattern } from './bytes.js';
import { EXTENTS } from './formats.js';
import { createPackedScan, guessFamilies } from '../compress/scan.js';
import { okiTables, OKI_RATE, scanBrr, scanSpu } from '../audio/samples.js';
import { optionsText } from '../compress/index.js';

const sizeText = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(2)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

/** formats indexed by the first byte of the magic (a wildcard first byte goes to every slot) */
function index(rules) {
  const slots = Array.from({ length: 256 }, () => []);
  for (const f of rules.formats ?? []) {
    const pat = parsePattern(f.magic);
    const entry = { f, pat, at: f.magicAt ?? 0 };
    if (pat.mask[0]) slots[pat.bytes[0]].push(entry);
    else for (const s of slots) s.push(entry);
  }
  return slots;
}

/**
 * @param {object} [opts] { packed: family ids for the packed stream phase (none: no such phase) }
 * @returns {{ items: Array<{ offset, size, unknown?, truncated?, approx?, info?, format: {id, name, ext, kind, unpack?,
 *            opts?}, parent: number, unpacked?, preview?, previewKind? }>, done: boolean, step(maxBytes): boolean,
 *            progress: number, phase: 'magic'|'packed' }}
 */
export function createRipJob(data, rules, opts = {}) {
  const slots = index(rules);
  let items = [];
  const open = []; // items whose range we are inside: [end, index, formatId]
  let pos = 0;
  const families = opts.packed ?? [];
  const sound = opts.sound ?? []; // D192: streams of sound blocks to look for: 'brr', 'spu'
  let packed = null;
  let soundPos = -1; // the sound phase: -1 not yet, then the offset reached
  let brrReach = null;
  const extra = okiExtra(data); // D192: OKI sample tables, merged in after the scans
  const phases = 1 + (sound.length ? 1 : 0) + (families.length ? 1 : 0);
  const finishSound = () => {
    if (extra.length) items = mergeExtra(items, extra);
    if (families.length) {
      packed = createPackedScan(data, families);
      job.phase = 'packed';
      if (packed.done) { items = merge(items, packed.hits); job.done = true; }
    } else job.done = true;
  };
  const job = {
    get items() { return items; },
    done: data.length === 0,
    phase: 'magic',
    get progress() {
      if (!data.length) return 1;
      return (pos / data.length + (sound.length ? Math.max(0, soundPos) / data.length : 0) + (packed ? packed.progress : 0)) / phases;
    },
    step(maxBytes = 1 << 20) {
      if (packed) {
        if (packed.step(maxBytes >> 2)) {
          items = merge(items, packed.hits);
          job.done = true;
        }
        return job.done;
      }
      if (soundPos >= 0) {
        const end = Math.min(data.length, soundPos + maxBytes);
        const known = new Set(items.map((it) => it.offset));
        const add = (hits, fmt, info) => {
          for (const h of hits) if (!known.has(h.start)) extra.push({ offset: h.start, size: h.end - h.start, info: info(h), format: fmt });
        };
        if (sound.includes('brr')) {
          const r = scanBrr(data, soundPos, end, 4000, brrReach ?? undefined);
          brrReach = r.reach;
          add(r.hits, { id: 'brr', name: 'SNES BRR sample', ext: 'wav', kind: 'sound', audio: 'brr', rate: 32000 },
            (h) => `${h.blocks} blocks · ${((h.blocks * 16) / 32000).toFixed(2)} s at 32 kHz${h.loop ? ' · loops' : ''}`);
        }
        if (sound.includes('spu')) {
          add(scanSpu(data, soundPos, end, 4000).hits, { id: 'spu-adpcm', name: 'PlayStation SPU ADPCM', ext: 'wav', kind: 'sound', audio: 'spu', rate: 22050 },
            (h) => `${h.blocks} blocks · ${((h.blocks * 28) / 22050).toFixed(2)} s at 22 kHz${h.loop ? ' · loops' : ''}`);
        }
        soundPos = end;
        if (soundPos >= data.length) finishSound();
        return job.done;
      }
      const end = Math.min(data.length, pos + maxBytes);
      for (; pos < end; pos++) {
        const cands = slots[data[pos]];
        if (!cands.length) continue;
        for (const { f, pat, at } of cands) {
          const s = pos - at;
          if (s < 0) continue;
          let ok = true;
          for (let i = 0; i < pat.bytes.length; i++) {
            if ((data[pos + i] & pat.mask[i]) !== pat.bytes[i]) { ok = false; break; }
          }
          if (!ok) continue;
          while (open.length && open[open.length - 1][0] <= s) open.pop();
          if (open.some((o) => o[2] === f.extent)) continue; // inside an item of the same format
          const r = EXTENTS[f.extent]?.(data, s);
          if (!r) continue;
          const item = {
            offset: s, size: r.size, info: r.info ?? '',
            format: { id: f.id, name: f.name, ext: r.ext ?? f.ext, kind: f.kind, unpack: f.unpack },
            parent: open.length ? open[open.length - 1][1] : -1,
          };
          if (r.unknown) item.unknown = true;
          if (r.truncated) item.truncated = true;
          if (r.approx) item.approx = true;
          items.push(item);
          // D191: parts the format lists itself (the samples of a sample ROM), nested in it
          const own = items.length - 1;
          for (const c of r.items ?? []) items.push({ offset: c.offset, size: c.size, info: c.info ?? '', format: c.format, parent: own });
          if (!r.unknown && r.size > 0) {
            open.push([s + r.size, own, f.extent]);
            open.sort((x, y) => y[0] - x[0]);
          }
        }
      }
      if (pos >= data.length) {
        sizeUnknown(items, data.length);
        if (sound.length) { soundPos = 0; job.phase = 'sound'; } else finishSound();
      }
      return job.done;
    },
  };
  if (job.done) sizeUnknown(items, data.length);
  return job;
}

/** The OKI MSM6295 sample tables of the data (at 0 and every 256 KB) as items with their samples (D192). */
function okiExtra(data) {
  return okiTables(data).map((t) => {
    const secs = t.samples.reduce((s, x) => s + ((x.end - x.start) * 2) / OKI_RATE, 0);
    return {
      offset: t.start, size: t.end - t.start, info: `${t.samples.length} samples, ${secs.toFixed(1)} s at ${OKI_RATE} Hz`,
      format: { id: 'oki6295', name: 'OKI MSM6295 sample ROM', ext: 'bin', kind: 'sound' },
      children: t.samples.map((x) => ({
        offset: x.start, size: x.end - x.start, info: `sample ${x.index} · ${(((x.end - x.start) * 2) / OKI_RATE).toFixed(2)} s at ${OKI_RATE} Hz`,
        format: { id: 'oki-sample', name: 'OKI sample', ext: 'wav', kind: 'sound', audio: 'oki', rate: OKI_RATE },
      })),
    };
  });
}

/** Items of the magic phase + items found otherwise (with children), by offset; parents re-indexed. */
function mergeExtra(items, extra) {
  const all = items.map((it, i) => ({ it, old: i, ref: null }));
  for (const x of extra) {
    const top = { it: { offset: x.offset, size: x.size, info: x.info, format: x.format, parent: -1 }, old: -1, ref: null };
    all.push(top);
    for (const c of x.children ?? []) all.push({ it: { offset: c.offset, size: c.size, info: c.info, format: c.format, parent: -1 }, old: -1, ref: top });
  }
  all.sort((a, b) => a.it.offset - b.it.offset || (a.ref ? 1 : 0) - (b.ref ? 1 : 0));
  const byOld = new Map();
  const byObj = new Map();
  all.forEach((x, i) => { byObj.set(x, i); if (x.old >= 0) byOld.set(x.old, i); });
  return all.map((x) => ({ ...x.it, parent: x.ref ? byObj.get(x.ref) : x.old >= 0 && x.it.parent >= 0 ? byOld.get(x.it.parent) ?? -1 : -1 }));
}

/**
 * The sound streams worth looking for in the data when the user has not chosen (D192): BRR in a SNES ROM or SPC,
 * SPU ADPCM in a PlayStation executable or CD image. Elsewhere such scans find mostly chance hits.
 */
export function guessSound(d) {
  const ascii = (o, n) => (o + n <= d.length ? String.fromCharCode(...d.subarray(o, o + n)) : '');
  const out = [];
  if (guessFamilies(d)?.includes('snes') || ascii(0, 27) === 'SNES-SPC700 Sound File Data') out.push('brr');
  if (ascii(0, 8) === 'PS-X EXE' || ascii(0x8001, 5) === 'CD001' || ascii(0x9319, 5) === 'CD001' || ascii(0, 4) === 'pBAV') out.push('spu');
  return out;
}

/** magic items + packed stream hits, by offset; parents re-indexed */
function merge(magic, hits) {
  const inside = (h, it) => h.offset >= it.offset && h.offset < it.offset + it.size;
  const all = magic.map((it, i) => ({ it, old: i }));
  for (const h of hits) {
    if (magic.some((it) => (it.format.kind === 'packed' || it.format.kind === 'archive') && inside(h, it))) continue;
    const parent = magic.reduce((best, it, i) => (inside(h, it) && it.size > h.size && (best < 0 || magic[best].offset <= it.offset) ? i : best), -1);
    const extra = [h.info, optionsText(h.format.id, h.opts)].filter(Boolean).join(', ');
    all.push({
      old: -1,
      parentOld: parent,
      it: {
        offset: h.offset, size: h.size, info: `unpacks to ${sizeText(h.unpacked)}${extra ? `, ${extra}` : ''}`,
        format: { id: h.format.id, name: h.format.name, ext: 'bin', kind: 'packed', unpack: h.format.id, opts: h.opts },
        parent: -1, unpacked: h.unpacked, preview: h.preview, previewKind: h.previewKind,
      },
    });
  }
  all.sort((a, b) => a.it.offset - b.it.offset || (a.old < 0) - (b.old < 0));
  const map = new Map();
  all.forEach((x, i) => { if (x.old >= 0) map.set(x.old, i); });
  return all.map((x) => {
    const p = x.old >= 0 ? x.it.parent : x.parentOld;
    return { ...x.it, parent: p >= 0 ? map.get(p) ?? -1 : -1 };
  });
}

/** items without a length: up to the next item that starts after them, or the end of the data */
function sizeUnknown(items, length) {
  const starts = items.map((x) => x.offset).sort((a, b) => a - b);
  for (const it of items) {
    if (!it.unknown) continue;
    const next = starts.find((s) => s > it.offset);
    it.size = (next ?? length) - it.offset;
  }
}

/** the whole scan at once (tests) */
export function rip(data, rules, opts) {
  const job = createRipJob(data, rules, opts);
  while (!job.step(1 << 24));
  return job.items;
}
