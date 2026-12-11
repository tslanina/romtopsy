// Byte helpers of the identification rules (D82). No DOM.

export const u8 = (d, o) => (o >= 0 && o < d.length ? d[o] : -1);
export const u16le = (d, o) => (o >= 0 && o + 2 <= d.length ? d[o] | (d[o + 1] << 8) : -1);
export const u16be = (d, o) => (o >= 0 && o + 2 <= d.length ? (d[o] << 8) | d[o + 1] : -1);
export const u32le = (d, o) => (o >= 0 && o + 4 <= d.length ? (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0 : -1);
export const u32be = (d, o) => (o >= 0 && o + 4 <= d.length ? ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0 : -1);
export const hexN = (v, digits = 2) => `0x${v.toString(16).toUpperCase().padStart(digits, '0')}`;

/** "0x7FC0" / 1080 / "-0x220" -> number; negative values count from the end of `size` */
export function offsetOf(v, size = 0) {
  let n;
  if (typeof v === 'number') n = v;
  else {
    let s = String(v).trim();
    const neg = s.startsWith('-');
    s = s.replace(/^[+-]/, '');
    n = s.startsWith('0x') ? Number.parseInt(s.slice(2), 16) : Number.parseInt(s, 10);
    if (neg) n = -n;
  }
  return n < 0 ? size + n : n;
}

/** "+0x15" (relative to a header base) or an absolute offset */
export const isRelative = (v) => typeof v === 'string' && v.trim().startsWith('+');

/** "89 50 ?? 47" -> { bytes, mask } (mask 0 = any) */
export function parsePattern(text) {
  const parts = String(text).trim().split(/\s+/).filter(Boolean);
  const bytes = new Uint8Array(parts.length);
  const mask = new Uint8Array(parts.length);
  parts.forEach((p, i) => {
    if (p === '??') return;
    bytes[i] = Number.parseInt(p, 16);
    mask[i] = 0xff;
  });
  return { bytes, mask };
}

export function matchAt(d, off, pat) {
  if (off < 0 || off + pat.bytes.length > d.length) return false;
  for (let i = 0; i < pat.bytes.length; i++) if ((d[off + i] & pat.mask[i]) !== pat.bytes[i]) return false;
  return true;
}

export function textAt(d, off, text) {
  if (off < 0 || off + text.length > d.length) return false;
  for (let i = 0; i < text.length; i++) if (d[off + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** printable ASCII of d[off, off + len), trimmed; null when it is mostly not text */
export function asciiAt(d, off, len) {
  if (off < 0 || off >= d.length) return null;
  let s = '';
  let bad = 0;
  for (let i = off; i < Math.min(d.length, off + len); i++) {
    const b = d[i];
    if (b === 0) { s += ' '; continue; }
    if (b < 0x20 || b > 0x7e) { bad++; s += '·'; continue; }
    s += String.fromCharCode(b);
  }
  s = s.replace(/\s+/g, ' ').trim();
  return bad > len / 4 ? null : s;
}

/** four printable ASCII letters / digits / space (chunk ids) */
export const isFourCC = (d, o) => {
  if (o < 0 || o + 4 > d.length) return false;
  for (let i = 0; i < 4; i++) {
    const b = d[o + i];
    if (!((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x20)) return false;
  }
  return true;
};

export const fourCC = (d, o) => String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);

/**
 * A Game Boy Advance cartridge without the Nintendo logo in its header (homebrew: emulators and flash carts do
 * not check it; Space Twins, D128): an ARM `b` at 0 into the ROM past the header, the fixed 0x96 at 0xB2, a title
 * at 0xA0 of printable ASCII or zeros, and no logo (that is the regular GBA rule).
 */
export function gbaHomebrew(d) {
  if (d.length < 0x200 || d[3] !== 0xea || d[0xb2] !== 0x96) return false;
  if (d[4] === 0x24 && d[5] === 0xff && d[6] === 0xae && d[7] === 0x51) return false;
  const target = 8 + (((d[0] | (d[1] << 8) | (d[2] << 16)) << 8) >> 6);
  if (target < 0xc0 || target >= d.length) return false;
  let printable = 0;
  for (let i = 0xa0; i < 0xac; i++) {
    if (d[i] >= 0x20 && d[i] < 0x7f) printable++;
    else if (d[i] !== 0) return false;
  }
  return printable > 0;
}

/** CRC-16/MODBUS (NDS header) */
export function crc16Modbus(d, from, to) {
  let crc = 0xffff;
  for (let i = from; i < to; i++) {
    crc ^= d[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}
