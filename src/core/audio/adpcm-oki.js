// OKI 4-bit ADPCM (MSM6295 / MSM5205), as MAME devices/sound/okiadpcm.cpp: 12-bit signal, 49 steps.

/** Step sizes floor(16 * 1.1^n), n = 0..48. */
export const OKI_STEPS = Object.freeze([
  16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157,
  173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166,
  1282, 1411, 1552,
]);

const INDEX_SHIFT = [-1, -1, -1, -1, 2, 4, 6, 8];

// diff[step * 16 + nibble]: sign from bit 3, magnitude step*b2 + step/2*b1 + step/4*b0 + step/8
const DIFF = new Int32Array(49 * 16);
for (let step = 0; step < 49; step++) {
  const s = OKI_STEPS[step];
  for (let nib = 0; nib < 16; nib++) {
    const mag = (nib & 4 ? s : 0) + (nib & 2 ? s >> 1 : 0) + (nib & 1 ? s >> 2 : 0) + (s >> 3);
    DIFF[step * 16 + nib] = nib & 8 ? -mag : mag;
  }
}

/**
 * Decodes `count` nibbles starting at nibble index `first` (nibble k is in byte k >> 1; 'high' order: even
 * nibbles are the byte's high half, as on the MSM6295). The state starts at signal 0 / step 0 unless given,
 * and is updated, so decoding can continue in pieces. Nibbles past the end of the data decode as 0.
 * @param {Uint8Array} data
 * @param {number} first
 * @param {number} count
 * @param {'high'|'low'} order
 * @param {Int16Array} out 12-bit signed samples
 * @param {number} [o] start index in out
 * @param {{ signal: number, step: number }} [state]
 */
export function decodeOki(data, first, count, order, out, o = 0, state = { signal: 0, step: 0 }) {
  let { signal, step } = state;
  const high = order === 'high' ? 0 : 1;
  const n = data.length;
  for (let k = 0; k < count; k++) {
    const idx = first + k;
    const byte = idx >> 1 < n ? data[idx >> 1] : 0;
    const nib = (idx & 1) === high ? byte >> 4 : byte & 15;
    signal += DIFF[step * 16 + nib];
    if (signal > 2047) signal = 2047;
    else if (signal < -2048) signal = -2048;
    step += INDEX_SHIFT[nib & 7];
    if (step > 48) step = 48;
    else if (step < 0) step = 0;
    out[o + k] = signal;
  }
  state.signal = signal;
  state.step = step;
  return state;
}
