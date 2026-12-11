// Game Boy / Game Boy Color cartridges (D134): the header, and how far the CPU addresses reach into the file.

// the start of the Nintendo logo at 0x104 (D129)
export const GB_LOGO = [0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b];

/** A Game Boy / Color cartridge: the Nintendo logo at 0x104. */
export const gbHeader = (d) => d.length >= 0x150 && GB_LOGO.every((b, k) => d[0x104 + k] === b);

/**
 * How far the cartridge reaches from offset 0 when it is loaded at 0 (D134): up to 0x7FFF, the ROM the CPU sees
 * (bank 0 and the switchable bank, 1 by default). 0x8000 and up is video RAM, cartridge RAM, work RAM, OAM, the
 * I/O registers and high RAM, even when the file goes on: the other banks are not at those addresses. Or undefined.
 */
export function gbReach(d, base) {
  if (base !== 0 || !gbHeader(d)) return undefined;
  return 0x8000;
}
