// Value inspector (D45): the bytes at an offset read as integers of several sizes and byte orders.

const DEFS = [
  ['u8', 1, 'le', false],
  ['s8', 1, 'le', true],
  ['u16 LE', 2, 'le', false],
  ['u16 BE', 2, 'be', false],
  ['s16 LE', 2, 'le', true],
  ['s16 BE', 2, 'be', true],
  ['u24 LE', 3, 'le', false],
  ['u24 BE', 3, 'be', false],
  ['u32 LE', 4, 'le', false],
  ['u32 BE', 4, 'be', false],
  ['s32 LE', 4, 'le', true],
  ['s32 BE', 4, 'be', true],
];

/**
 * @param {Uint8Array} data
 * @param {number} at
 * @returns {{ label: string, size: number, signed: boolean, value: number|null }[]} value null past the end
 */
export function inspect(data, at) {
  return DEFS.map(([label, size, endian, signed]) => {
    if (at < 0 || at + size > data.length) return { label, size, signed, value: null };
    let v = 0;
    for (let k = 0; k < size; k++) {
      const b = data[at + (endian === 'le' ? size - 1 - k : k)];
      v = v * 256 + b;
    }
    if (signed && v >= 2 ** (size * 8 - 1)) v -= 2 ** (size * 8);
    return { label, size, signed, value: v };
  });
}

/** "0b0100_1101" */
export function binary8(b) {
  const s = b.toString(2).padStart(8, '0');
  return `0b${s.slice(0, 4)}_${s.slice(4)}`;
}
