// CPU card (D215): Toshiba TLCS-900/H (Neo Geo Pocket / Color). Facts from the Toshiba TLCS-900/H CPU manual; the
// Neo Geo Pocket memory map and header as the emulators document them.

export default {
  family: 'tlcs900h',
  cpus: ['tlcs900h'],
  name: 'Toshiba TLCS-900/H',
  bits: '16 / 32-bit',
  intro: 'Toshiba\'s 16-bit microcontroller core with 32-bit registers. The Neo Geo Pocket and Color (SNK, 1998–1999) run it in the TMP95C061 at 6.144 MHz, with a Z80 for sound.',
  registersNote: 'Four banks of the first four registers; RFP in SR picks the current one. A register of another bank has its number (`rw3`, `xbc1`), of the previous one a `-1` (`xhl-1`).',
  registers: [
    ['XWA XBC XDE XHL', '32', 'general registers, **banked** (4 banks); WA / BC / DE / HL their low words, W A B C D E H L the bytes, QWA… the high words'],
    ['XIX XIY XIZ', '32', 'index registers, not banked: `(xix+0x04)`, `(xiy+)`'],
    ['XSP', '32', '**stack pointer**, grows down'],
    ['PC', '32', 'program counter (24 bits used)'],
    ['SR', '16', 'status: interrupt mask IFF (bits 12–14), register bank RFP (bits 8–9), flags F in the low byte'],
    ["F'", '8', "a second flag register: `ex f,f'`"],
  ],
  flags: [['S', '7'], ['Z', '6'], ['H', '4'], ['V', '2'], ['N', '1'], ['C', '0']],
  flagsNote: 'V is overflow after arithmetic, parity after logic (`jp pe`). N and H serve `daa`.',
  short: [
    ['Data', '8, 16 and 32-bit operations on any register'],
    ['Addresses', '24-bit: 16 MB'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–7 bytes: most start with a byte for the operand (a register, a memory mode) and the operation after it'],
    ['Extras', 'micro DMA: interrupts can move a byte or word without code (registers set with `ldc`)'],
  ],
  memory: [
    ['0x000000–0x0000FF', 'internal I/O registers (timers, serial, A/D, interrupt control)'],
    ['0x004000–0x006FFF', 'work RAM (12 KB); the game\'s interrupt handler addresses at its end (0x6FB8…), the BIOS jumps through them'],
    ['0x007000–0x007FFF', 'RAM shared with the sound Z80'],
    ['0x008000–0x00BFFF', 'video: registers, sprites, tile maps, tiles'],
    ['0x200000–0x3FFFFF', '**cartridge** (the first 2 MB): header at 0x200000, **start address at 0x20001C**'],
    ['0x800000–0x9FFFFF', 'the second 2 MB of a 4 MB cartridge'],
    ['0xFF0000–0xFFFFFF', 'BIOS (system calls, the boot)'],
  ],
  memoryNote: 'Here: a cartridge at Base 0x200000; Identify reads the start address in its header.',
  watch: [
    'The bank of `xwa`… depends on RFP at run time: interrupt handlers often switch to their own bank.',
    'BIOS calls: `ld rw3, n` / `swi 1` — the number in RW3 of bank 3 picks the service.',
    '`ldc` moves to and from the control registers (micro DMA, the NGP\'s).',
  ],
  habits: {
    title: 'In Neo Geo Pocket programs',
    items: [
      'Tables are reached as `ld xbc, tab` / `add xbc, xwa` / `ld a, (xbc)`, or `(xix + w)` with the index in a register (Tables).',
      'The sound driver is Z80 code the game copies into the shared RAM at 0x7000.',
    ],
  },
  syntax: ['ld xbc, 0x00200040 · ld a, (xix+0x04) · add wa, wa', 'ldir (xde+), (xhl+) · swi 1 · push xwa'],
  syntaxNote: 'Toshiba syntax in lower case; register file names for the other banks (`rw3`, `qwa1`, `xhl-1`).',
  source: 'Toshiba TLCS-900/H CPU manual; Neo Geo Pocket memory map and header: emulator documentation (NeoPop).',
};
