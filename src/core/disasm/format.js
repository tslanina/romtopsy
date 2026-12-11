// Number formatting for the disassemblers (D59): C-style hex, 0x prefix, uppercase digits.

/** Unsigned hex padded to `digits`. */
export const hx = (v, digits = 2) => `0x${(v >>> 0).toString(16).toUpperCase().padStart(digits, '0')}`;

/** Signed hex: -0x10 / 0x10. */
export const shx = (v, digits = 2) => (v < 0 ? `-${hx(-v, digits)}` : hx(v, digits));

/** Signed displacement for an index: +0x10 / -0x10. */
export const disp = (v, digits = 2) => (v < 0 ? `-${hx(-v, digits)}` : `+${hx(v, digits)}`);

export const s8 = (v) => (v & 0x80 ? v - 0x100 : v);
export const s16 = (v) => (v & 0x8000 ? v - 0x10000 : v);
export const s32 = (v) => v | 0;

/** A data line for bytes that do not form an instruction: db 0x12,0x34. */
export function dataBytes(data, off, len, mn = 'db') {
  const parts = [];
  for (let i = 0; i < len; i++) parts.push(hx(data[off + i]));
  return { len, mn, ops: parts.join(','), invalid: true };
}
