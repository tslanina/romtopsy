// File formats of the ripper and of Identify (D82): extent functions named by rules.json. Each takes the data
// and the start of a candidate and returns { size, info?, unknown?, truncated? } or null when the structure
// is not valid there (the validation keeps random magic bytes out). unknown: the format has no length (the
// item is cut at the next item or the end of the data). No DOM.

import { u8, u16le, u16be, u32le, u32be, isFourCC, fourCC, asciiAt } from './bytes.js';
import { rncHeader, rncValid } from '../compress/rnc.js';
import { upd7759Rom } from '../audio/adpcm-upd7759.js';
import { brrChain } from '../audio/adpcm-more.js';
import { parsePE, parseELF } from './exe.js';

const MAX_CHUNKS = 1 << 20;

/** size within the data, or the rest as truncated */
const fit = (d, s, size, info) => (s + size <= d.length ? { size, info } : { size: d.length - s, info, truncated: true });

function png(d, s) {
  let o = s + 8;
  if (u32be(d, o) !== 13 || fourCC(d, o + 4) !== 'IHDR') return null;
  const w = u32be(d, o + 8);
  const h = u32be(d, o + 12);
  for (let n = 0; n < MAX_CHUNKS; n++) {
    const len = u32be(d, o);
    if (len < 0 || len > 0x7fffffff || !isFourCC(d, o + 4)) return n > 1 ? { size: d.length - s, info: `${w}×${h}`, truncated: true } : null;
    const type = fourCC(d, o + 4);
    o += 12 + len;
    if (type === 'IEND') return fit(d, s, o - s, `${w}×${h}`);
    if (o > d.length) return { size: d.length - s, info: `${w}×${h}`, truncated: true };
  }
  return null;
}

function gif(d, s) {
  if (d[s + 4] !== 0x37 && d[s + 4] !== 0x39) return null;
  const w = u16le(d, s + 6);
  const h = u16le(d, s + 8);
  const flags = u8(d, s + 10);
  if (w <= 0 || h <= 0 || flags < 0) return null;
  let o = s + 13 + (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  const blocks = () => { // data sub-blocks
    for (;;) {
      const n = u8(d, o);
      if (n < 0) return false;
      o += n + 1;
      if (n === 0) return true;
    }
  };
  for (let k = 0; k < MAX_CHUNKS; k++) {
    const t = u8(d, o);
    if (t === 0x3b) return fit(d, s, o + 1 - s, `${w}×${h}`);
    if (t === 0x21) { o += 2; if (!blocks()) break; continue; }
    if (t === 0x2c) {
      const f = u8(d, o + 9);
      o += 10 + (f & 0x80 ? 3 * (2 << (f & 7)) : 0) + 1; // + LZW minimum code size
      if (!blocks()) break;
      continue;
    }
    return k > 0 ? { size: o - s, info: `${w}×${h}`, truncated: true } : null;
  }
  return { size: d.length - s, info: `${w}×${h}`, truncated: true };
}

function jpeg(d, s) {
  let o = s + 2;
  let w = 0;
  let h = 0;
  for (let k = 0; k < 4096; k++) {
    if (d[o] !== 0xff) return null;
    let m = d[o + 1];
    while (m === 0xff) { o++; m = d[o + 1]; }
    if (m === 0xd9) return fit(d, s, o + 2 - s, w ? `${w}×${h}` : '');
    if (m === 0xd8 || m === undefined) return null;
    if (m >= 0xd0 && m <= 0xd7) { o += 2; continue; }
    const len = u16be(d, o + 2);
    if (len < 2) return null;
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      h = u16be(d, o + 5);
      w = u16be(d, o + 7);
    }
    o += 2 + len;
    if (m === 0xda) { // entropy-coded data up to the next marker that is not RST / stuffing
      while (o + 1 < d.length) {
        if (d[o] === 0xff && d[o + 1] !== 0 && !(d[o + 1] >= 0xd0 && d[o + 1] <= 0xd7)) break;
        o++;
      }
      if (o + 1 >= d.length) return { size: d.length - s, info: `${w}×${h}`, truncated: true };
    }
    if (o >= d.length) return { size: d.length - s, truncated: true };
  }
  return null;
}

function bmp(d, s) {
  const size = u32le(d, s + 2);
  const dataOff = u32le(d, s + 10);
  const hdr = u32le(d, s + 14);
  if (u32le(d, s + 6) !== 0 || ![12, 40, 52, 56, 108, 124].includes(hdr)) return null;
  if (size < 26 || dataOff < 14 + hdr || dataOff >= size) return null;
  const w = hdr === 12 ? u16le(d, s + 18) : u32le(d, s + 18) | 0;
  const h = hdr === 12 ? u16le(d, s + 20) : u32le(d, s + 22) | 0;
  const bpp = u16le(d, s + (hdr === 12 ? 24 : 28));
  if (![1, 2, 4, 8, 16, 24, 32].includes(bpp) || w <= 0 || w > 65536 || Math.abs(h) > 65536 || h === 0) return null;
  return fit(d, s, size, `${w}×${Math.abs(h)}, ${bpp} bpp`);
}

/**
 * The first chunk of a RIFF / IFF form (D201): when the form has room for one, a FourCC and a length that fits
 * in the form (+1 for the pad byte). Text such as "PLATFORM\0   ROM Bank…" passes as a FORM with a type
 * but not this.
 */
function firstChunkFits(d, s, size, le) {
  if (size < 12) return true; // an empty form
  const o = s + 12;
  if (o + 8 > d.length) return true; // cut off by the end of the data
  const len = le ? u32le(d, o + 4) : u32be(d, o + 4);
  return isFourCC(d, o) && len <= size - 12 + 1;
}

function riff(d, s) {
  const size = u32le(d, s + 4);
  if (size < 4 || !isFourCC(d, s + 8) || !isFourCC(d, s + 12) || !firstChunkFits(d, s, size, true)) return null;
  const form = fourCC(d, s + 8).trim();
  const ext = { WAVE: 'wav', AVI: 'avi', RMID: 'rmi', WEBP: 'webp', ACON: 'ani', CDXA: 'xa', sfbk: 'sf2', DLS: 'dls' }[form];
  return { ...fit(d, s, size + 8, form), ext };
}

function iff(d, s) {
  const size = u32be(d, s + 4);
  if (size < 4 || !isFourCC(d, s + 8)) return null;
  const form = fourCC(d, s + 8).trim();
  const ext = { ILBM: 'iff', '8SVX': '8svx', AIFF: 'aiff', AIFC: 'aifc', ANIM: 'anim', SMUS: 'smus' }[form];
  if (s + 12 < d.length && !isFourCC(d, s + 12)) return null;
  if (!firstChunkFits(d, s, size, false)) return null;
  return { ...fit(d, s, size + 8, form), ext };
}

function mod(d, s) {
  const tag = fourCC(d, s + 1080);
  let channels = 4;
  const m = /^([1-9])CHN$/.exec(tag);
  if (m) channels = Number(m[1]);
  const len = u8(d, s + 950);
  if (len < 1 || len > 128) return null;
  let patterns = 0;
  for (let i = 0; i < 128; i++) {
    const p = u8(d, s + 952 + i);
    if (p > 127) return null;
    patterns = Math.max(patterns, p + 1);
  }
  let samples = 0;
  for (let i = 0; i < 31; i++) {
    const o = s + 20 + i * 30;
    if (u8(d, o + 24) > 15 || u8(d, o + 25) > 64) return null; // finetune, volume
    samples += u16be(d, o + 22) * 2;
  }
  const title = asciiAt(d, s, 20) ?? '';
  return fit(d, s, 1084 + patterns * 64 * channels * 4 + samples, `${title ? `“${title}”, ` : ''}${channels} channels, ${patterns} patterns`);
}

function xm(d, s) {
  if (u8(d, s + 37) !== 0x1a) return null;
  const hdr = u32le(d, s + 60);
  const patterns = u16le(d, s + 70);
  const instruments = u16le(d, s + 72);
  if (hdr < 20 || hdr > 0x1000 || patterns > 256 || instruments > 128) return null;
  let o = s + 60 + hdr;
  for (let p = 0; p < patterns; p++) {
    const ph = u32le(d, o);
    const packed = u16le(d, o + 7);
    if (ph < 0 || packed < 0) return { size: d.length - s, truncated: true };
    o += ph + packed;
  }
  for (let i = 0; i < instruments; i++) {
    const ih = u32le(d, o);
    const ns = u16le(d, o + 27);
    if (ih < 0 || ns < 0 || ns > 16) return { size: Math.min(d.length, o) - s, truncated: true };
    const sh = ns ? u32le(d, o + 29) : 0;
    o += ih;
    let data = 0;
    for (let k = 0; k < ns; k++) { data += u32le(d, o); o += sh || 40; }
    o += data;
  }
  return fit(d, s, o - s, `“${asciiAt(d, s + 17, 20) ?? ''}”`);
}

function s3m(d, s) {
  if (u8(d, s + 28) !== 0x1a || u8(d, s + 29) !== 16) return null;
  const ord = u16le(d, s + 32);
  const ins = u16le(d, s + 34);
  const pat = u16le(d, s + 36);
  if (ord > 256 || ins > 256 || pat > 256) return null;
  let end = s + 0x60 + ord + 2 * (ins + pat);
  const ptr = s + 0x60 + ord;
  for (let i = 0; i < ins; i++) {
    const p = s + u16le(d, ptr + i * 2) * 16;
    end = Math.max(end, p + 0x50);
    if (u8(d, p) === 1) { // sample
      const mem = s + ((u8(d, p + 13) << 16) | u16le(d, p + 14)) * 16;
      end = Math.max(end, mem + u32le(d, p + 16) * (u8(d, p + 31) & 4 ? 2 : 1));
    }
  }
  for (let i = 0; i < pat; i++) {
    const p = s + u16le(d, ptr + (ins + i) * 2) * 16;
    if (p > s) end = Math.max(end, p + Math.max(2, u16le(d, p)));
  }
  return fit(d, s, end - s, `“${asciiAt(d, s, 28) ?? ''}”`);
}

function it(d, s) {
  const ord = u16le(d, s + 0x20);
  const ins = u16le(d, s + 0x22);
  const smp = u16le(d, s + 0x24);
  const pat = u16le(d, s + 0x26);
  if (ord > 256 || ins > 256 || smp > 256 || pat > 256) return null;
  let end = s + 0xc0 + ord + 4 * (ins + smp + pat);
  const ptr = s + 0xc0 + ord;
  for (let i = 0; i < ins + smp + pat; i++) {
    const p = u32le(d, ptr + i * 4);
    if (p <= 0) continue;
    const a = s + p;
    if (i >= ins && i < ins + smp && fourCC(d, a) === 'IMPS') { // sample header + data
      const len = u32le(d, a + 0x30);
      const at = s + u32le(d, a + 0x48);
      end = Math.max(end, a + 0x50, at + len * (u8(d, a + 0x12) & 2 ? 2 : 1));
    } else if (i >= ins + smp) {
      end = Math.max(end, a + 8 + u16le(d, a));
    } else end = Math.max(end, a + 554);
  }
  return { ...fit(d, s, end - s, `“${asciiAt(d, s + 4, 26) ?? ''}”`), approx: true };
}

function midi(d, s) {
  const tracks = u16be(d, s + 10);
  if (u16be(d, s + 8) > 2 || tracks < 1) return null;
  let o = s + 14;
  for (let t = 0; t < tracks; t++) {
    if (fourCC(d, o) !== 'MTrk') return t ? { size: o - s, truncated: true, info: `${t} of ${tracks} tracks` } : null;
    o += 8 + u32be(d, o + 4);
  }
  return fit(d, s, o - s, `${tracks} track${tracks > 1 ? 's' : ''}`);
}

function vgm(d, s) {
  const eof = u32le(d, s + 4);
  const ver = u32le(d, s + 8);
  if (eof < 0x40 || ver < 0x100 || ver > 0x200) return null;
  return fit(d, s, eof + 4, `version ${(ver >> 8).toString(16)}.${(ver & 0xff).toString(16).padStart(2, '0')}`);
}

function spc(d, s) {
  if (d[s + 0x21] !== 0x1a) return null;
  const xid6 = s + 0x10200;
  let size = 0x10200;
  if (fourCC(d, xid6) === 'xid6') size += 8 + u32le(d, xid6 + 4);
  const r = fit(d, s, size, `“${asciiAt(d, s + 0x2e, 32) ?? ''}”`);
  // D192: the samples of the sample directory (DSP register DIR × 256 in the 64 KB of RAM at 0x100): entries of a
  // start and a loop address, each start a BRR sample that ends inside the RAM
  if (!r.truncated) {
    const ram = d.subarray(s + 0x100, s + 0x10100);
    const dir = d[s + 0x10100 + 0x5d] * 0x100;
    const seen = new Set();
    const items = [];
    for (let i = 0; i < 256 && dir + 4 * i + 4 <= ram.length; i++) {
      const start = ram[dir + 4 * i] | (ram[dir + 4 * i + 1] << 8);
      if (seen.has(start) || start < 0x200) continue;
      const c = brrChain(ram, start, 8192);
      if (!c) continue;
      seen.add(start);
      items.push({ offset: s + 0x100 + start, size: c.end - start, info: `sample ${i} · ${c.blocks} blocks · ${((c.blocks * 16) / 32000).toFixed(2)} s at 32 kHz${c.loop ? ' · loops' : ''}`,
        format: { id: 'brr', name: 'SNES BRR sample', ext: 'wav', kind: 'sound', audio: 'brr', rate: 32000 } });
    }
    if (items.length) { r.items = items; r.info += ` · ${items.length} BRR samples`; }
  }
  return r;
}

/**
 * PlayStation VAB sound bank (D192): the VH header ('pBAV', programs, tones, the VAG sizes) and the VB body of
 * SPU ADPCM samples right after it. Each sample is a child item.
 */
function vab(d, s) {
  const total = u32le(d, s + 12);
  const ps = u16le(d, s + 18);
  const vs = u16le(d, s + 22);
  if (ps < 1 || ps > 128 || vs < 1 || vs > 254 || total < 32) return null;
  const sizesAt = s + 32 + 2048 + ps * 512;
  // the VB body after the header: its first sample must start with valid SPU blocks. Some banks have it a few
  // bytes on (Tecmo: 4); a VH header alone (the body loaded from elsewhere) has none — then no samples
  const blockOk = (p) => p + 16 <= d.length && (d[p] & 15) <= 12 && d[p] >> 4 <= 4 && d[p + 1] <= 7;
  const firstSize = u16le(d, sizesAt + 2) * 8;
  const isVab = (p) => d[p] === 0x70 && d[p + 1] === 0x42 && d[p + 2] === 0x41 && d[p + 3] === 0x56;
  const shift = isVab(sizesAt + 512) ? undefined : [0, 4, 8, 12].find((k) => { // another VH right after: no body here
    const p = sizesAt + 512 + k;
    const n = Math.min(64, firstSize / 16);
    let sound = false; // zero blocks pass as blocks (a sample may start with silence): one of them at least must hold data
    for (let b = 0; b < n; b++) {
      if (!blockOk(p + 16 * b) || isVab(p + 16 * b)) return false;
      for (let j = 2; j < 16 && !sound; j++) if (d[p + 16 * b + j]) sound = true;
    }
    return firstSize > 0 && sound;
  });
  if (shift === undefined) return fit(d, s, sizesAt + 512 - s, `${ps} programs, ${vs} samples — no SPU blocks after the header: the samples (the VB body) are elsewhere, or in another format`);
  let at = sizesAt + 512 + shift;
  const items = [];
  let cut = false;
  for (let i = 1; i <= vs && !cut; i++) {
    const size = u16le(d, sizesAt + 2 * i) * 8;
    // another bank inside what this one takes for a sample: the body is not all here — the samples end before it
    for (let p = at; p + 4 <= Math.min(d.length, at + size); p++) if (isVab(p)) { cut = true; break; }
    if (cut) break;
    if (size && at + size <= d.length) {
      items.push({ offset: at, size, info: `VAG ${i - 1} · ${((size / 16) * 28 / 22050).toFixed(2)} s at 22 kHz`,
        format: { id: 'spu-adpcm', name: 'PlayStation SPU ADPCM', ext: 'wav', kind: 'sound', audio: 'spu', rate: 22050 } });
    }
    at += size;
  }
  if (!items.length) return fit(d, s, sizesAt + 512 - s, `${ps} programs, ${vs} samples — the samples after the header run into another bank: not here`);
  return { ...fit(d, s, cut ? at - s : Math.max(total, at - s), `${ps} programs, ${vs} samples${shift ? ` (the body ${shift} bytes after the header)` : ''}${cut ? `, ${items.length} of them here (another bank follows)` : ''}`), items };
}

const unknown = (info) => ({ size: 0, unknown: true, info });

function nsf(d, s) {
  const songs = u8(d, s + 6);
  if (songs < 1) return null;
  return unknown(`“${asciiAt(d, s + 0x0e, 32) ?? ''}”, ${songs} songs`);
}

function sid(d, s) {
  if (d[s] !== 0x50 && d[s] !== 0x52) return null;
  const v = u16be(d, s + 4);
  const off = u16be(d, s + 6);
  if (v < 1 || v > 4 || (off !== 0x76 && off !== 0x7c)) return null;
  return unknown(`“${asciiAt(d, s + 0x16, 32) ?? ''}”`);
}

function gbs(d, s) {
  const songs = u8(d, s + 4);
  if (songs < 1) return null;
  return unknown(`“${asciiAt(d, s + 0x10, 32) ?? ''}”, ${songs} songs`);
}

function ogg(d, s) {
  let o = s;
  for (let n = 0; n < MAX_CHUNKS; n++) {
    if (fourCC(d, o) !== 'OggS' || d[o + 4] !== 0) return n ? { size: o - s, truncated: true } : null;
    const type = d[o + 5];
    const segs = u8(d, o + 26);
    if (segs < 0) return { size: d.length - s, truncated: true };
    let body = 0;
    for (let i = 0; i < segs; i++) body += u8(d, o + 27 + i);
    o += 27 + segs + body;
    if (type & 4) return fit(d, s, o - s, `${n + 1} pages`);
    if (o > d.length) return { size: d.length - s, truncated: true };
  }
  return null;
}

function flac(d, s) {
  if ((u8(d, s + 4) & 0x7f) !== 0 || u32be(d, s + 4) === -1) return null; // STREAMINFO first
  if (((u8(d, s + 5) << 16) | u16be(d, s + 6)) !== 34) return null;
  return unknown('frames have no length field');
}

function vag(d, s) {
  const size = u32be(d, s + 12);
  const rate = u32be(d, s + 16);
  if (size <= 0 || rate < 4000 || rate > 96000) return null;
  return fit(d, s, size + 48, `${rate} Hz, “${asciiAt(d, s + 32, 16) ?? ''}”`);
}

/**
 * NEC uPD7759 sample ROM (D191): nn 5A A5 69 55, a table of sample offsets, samples of ADPCM blocks. Each sample
 * is a child item (kind sound, saved as WAV); every sample must decode to its end marker.
 */
function upd7759(d, s) {
  const rom = upd7759Rom(d, s);
  if (!rom) return null;
  const hz = [...new Set(rom.samples.map((x) => Math.round(x.rate)))].join(' / ');
  const secs = rom.samples.reduce((t, x) => t + x.seconds, 0);
  return {
    size: rom.end - s,
    info: `${rom.count} sample${rom.count > 1 ? 's' : ''}, ${secs.toFixed(1)} s, ${hz} Hz (uPD7759 ADPCM)`,
    actions: { audio: { format: 'upd7759', rate: Math.round(rom.samples[0].rate), at: rom.samples[0].start } },
    details: [['Samples', rom.samples.map((x) => `${x.index}: ${x.start.toString(16).toUpperCase()}h ${x.seconds.toFixed(2)} s`).join(' · ')]],
    items: rom.samples.map((x) => ({
      offset: x.start, size: x.end - x.start, info: `sample ${x.index} · ${x.seconds.toFixed(2)} s · ${Math.round(x.rate)} Hz`,
      format: { id: 'upd7759-sample', name: 'uPD7759 sample', ext: 'wav', kind: 'sound', audio: 'upd7759', rate: Math.round(x.rate) },
    })),
  };
}

function zip(d, s) {
  // the end of central directory record whose central directory points back to this archive
  const lim = Math.min(d.length - 22, s + 0x7fffffff);
  for (let o = s + 30; o <= lim; o++) {
    if (d[o] !== 0x50 || d[o + 1] !== 0x4b || d[o + 2] !== 5 || d[o + 3] !== 6) continue;
    const entries = u16le(d, o + 10);
    const cdSize = u32le(d, o + 12);
    const cdOff = u32le(d, o + 16);
    if (s + cdOff + cdSize !== o || u32le(d, s + cdOff) !== 0x02014b50) continue;
    return fit(d, s, o + 22 + u16le(d, o + 20) - s, `${entries} entr${entries === 1 ? 'y' : 'ies'}`);
  }
  // no directory (broken or cut): walk the local headers
  return u16le(d, s + 26) >= 0 && u16le(d, s + 26) < 1024 ? unknown('no central directory found') : null;
}

function gzip(d, s) {
  const flags = u8(d, s + 3);
  if (flags < 0 || flags & 0xe0) return null;
  return unknown('deflate stream (no length field)');
}

/** RNC ProPack: the CRC16 of the packed bytes in the header must match (D84) */
function rnc(d, s) {
  const h = rncHeader(d, s);
  if (!h || !rncValid(d, s, h)) return null;
  const size = h.size >= 1 << 20 ? `${(h.size / (1 << 20)).toFixed(2)} MB` : h.size >= 1024 ? `${(h.size / 1024).toFixed(1)} KB` : `${h.size} B`;
  return { size: 18 + h.packed, info: `method ${h.method}, unpacks to ${size}${h.chunks > 1 ? `, ${h.chunks} chunks` : ''}` };
}

function elf(d, s) {
  const cls = d[s + 4];
  const le = d[s + 5] === 1;
  if ((cls !== 1 && cls !== 2) || (d[s + 5] !== 1 && d[s + 5] !== 2) || d[s + 6] !== 1) return null;
  const r16 = (o) => (le ? u16le(d, s + o) : u16be(d, s + o));
  const r32 = (o) => (le ? u32le(d, s + o) : u32be(d, s + o));
  const r64 = (o) => (le ? r32(o) + r32(o + 4) * 2 ** 32 : r32(o) * 2 ** 32 + r32(o + 4));
  const wide = cls === 2;
  const shoff = wide ? r64(0x28) : r32(0x20);
  const shentsize = r16(wide ? 0x3a : 0x2e);
  const shnum = r16(wide ? 0x3c : 0x30);
  const phoff = wide ? r64(0x20) : r32(0x1c);
  const phentsize = r16(wide ? 0x36 : 0x2a);
  const phnum = r16(wide ? 0x38 : 0x2c);
  let end = Math.max(shoff + shentsize * shnum, phoff + phentsize * phnum);
  for (let i = 0; i < phnum; i++) {
    const p = phoff + i * phentsize;
    const off = wide ? r64(p + 8) : r32(p + 4);
    const filesz = wide ? r64(p + 0x20) : r32(p + 0x10);
    if (off >= 0 && filesz >= 0) end = Math.max(end, off + filesz);
  }
  for (let i = 0; i < shnum; i++) {
    const p = shoff + i * shentsize;
    const type = r32(p + 4);
    const off = wide ? r64(p + 0x18) : r32(p + 0x10);
    const size = wide ? r64(p + 0x20) : r32(p + 0x14);
    if (type !== 8 && off >= 0 && size >= 0) end = Math.max(end, off + size); // not NOBITS
  }
  if (!(end > 0x34) || end > 2 ** 31) return null;
  // D197: the sections, symbols and the overlay (Identify, the Ripper)
  const exe = parseELF(d, s);
  if (!exe) return null;
  const objects = exe.symbols.filter((x) => x.type === 'object' && x.size > 0 && x.off >= 0).length;
  const r = fit(d, s, end, `${exe.machineName}, ${wide ? 64 : 32}-bit ${le ? 'LE' : 'BE'}, ${exe.type}${exe.symbols.length ? `, ${exe.symbols.length} symbols (${objects} data objects)` : ''}`);
  return { ...r, exe, items: exeItems(exe) };
}

/** The parts of an executable worth an item of their own: PE resources, the overlay after the last section. */
function exeItems(exe) {
  const items = [];
  for (const res of exe.resources ?? []) {
    const ext = res.typeId === 24 ? 'xml' : res.typeId === 23 ? 'html' : res.typeId === 2 ? 'dib' : 'bin';
    items.push({ offset: res.off, size: res.size, info: `${res.type}${res.name !== undefined ? ` ${res.name}` : ''}, language ${res.lang}`,
      format: { id: 'pe-resource', name: 'PE resource', ext, kind: 'resource' } });
  }
  if (exe.overlay) {
    items.push({ offset: exe.overlay.off, size: exe.overlay.size, info: exe.overlay.signature ? 'the Authenticode signature' : 'data after the last section (an installer payload, appended data)',
      format: { id: 'overlay', name: 'Overlay', ext: 'bin', kind: 'overlay' } });
  }
  return items;
}

function pe(d, s) {
  const lfanew = u32le(d, s + 0x3c);
  if (lfanew < 0x40 || lfanew > 0x1000 || u32be(d, s + lfanew) !== 0x50450000) return null;
  const h = s + lfanew + 4;
  const sections = u16le(d, h + 2);
  const optSize = u16le(d, h + 16);
  if (sections < 1 || sections > 96) return null;
  let end = lfanew + 24 + optSize + sections * 40;
  for (let i = 0; i < sections; i++) {
    const sec = h + 20 + optSize + i * 40;
    const raw = u32le(d, sec + 16);
    const ptr = u32le(d, sec + 20);
    if (raw > 0 && ptr > 0) end = Math.max(end, ptr + raw);
  }
  const exe = parsePE(d, s); // D197: sections, imports, exports, resources, the overlay
  if (!exe) {
    const MACH = { 0x14c: 'x86', 0x8664: 'x86-64', 0x1c0: 'ARM', 0x1c4: 'ARM Thumb-2', 0xaa64: 'ARM64', 0x166: 'MIPS', 0x1a2: 'SH3', 0x1a6: 'SH4' };
    const m = u16le(d, h);
    return fit(d, s, end, MACH[m] ?? `machine 0x${m.toString(16)}`);
  }
  // the size: the sections, and what follows them (overlay) is an item of its own
  const r = fit(d, s, end, `${exe.machineName}, ${exe.dll ? 'DLL' : 'program'}, ${exe.sections.length} sections, ${exe.imports.length} DLLs imported${exe.resources.length ? `, ${exe.resources.length} resources` : ''}`);
  return { ...r, exe, items: exeItems(exe) };
}

function hunk(d, s) {
  const first = u32be(d, s + 8);
  const last = u32be(d, s + 12);
  if (first < 0 || last < first || last - first > 1024) return null;
  return unknown(`${last - first + 1} hunks`);
}

export const EXTENTS = { png, gif, jpeg, bmp, riff, iff, mod, xm, s3m, it, midi, vgm, spc, nsf, sid, gbs, ogg, flac, vag, upd7759, vab, zip, gzip, rnc, elf, pe, hunk };
