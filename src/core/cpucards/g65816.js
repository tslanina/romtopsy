// CPU card (D215): WDC 65C816 (SNES). Facts from the WDC W65C816S datasheet; the SNES memory map from fullsnes
// (Martin Korth).

export default {
  family: 'g65816',
  variants: [['lorom', 'SNES LoROM', ['g65816-lorom']], ['hirom', 'SNES HiROM', ['g65816-hirom']], ['linear', 'linear', ['g65816']]],
  name: 'WDC 65C816',
  bits: '8 / 16-bit',
  intro: 'The 16-bit 6502 (1984): the SNES (in the Ricoh 5A22, 3.58 MHz) and the Apple IIGS. It starts as a 6502 (emulation mode) and switches to native mode with `clc` / `xce`.',
  registersNote: 'The width of A and of X / Y is a flag, M and X: the same opcode reads an 8- or a 16-bit immediate. `rep #0x30` makes both 16-bit, `sep #0x20` A 8-bit.',
  registers: [
    ['A (C)', '8 / 16', '**accumulator**, by M; as 16-bit called C, its halves A and B (`xba` swaps them)'],
    ['X Y', '8 / 16', 'index registers, by X'],
    ['S', '16', '**stack pointer** (in bank 0)'],
    ['D', '16', '**direct page**: `lda 0x10` reads D + 0x10 in bank 0 — the 6502\'s zero page, movable'],
    ['DB', '8', '**data bank**: the bank of 16-bit addresses (`lda 0x8000` reads DB:8000)'],
    ['PB (K)', '8', 'program bank: the bank of the running code; `jml` / `jsl` change it'],
    ['PC', '16', 'program counter within PB'],
    ['P', '8', 'flags (below); E, the emulation bit, is reached through C (`xce`)'],
  ],
  flags: [['N', '7'], ['V', '6'], ['M', '5'], ['X', '4'], ['D', '3'], ['I', '2'], ['Z', '1'], ['C', '0']],
  flagsNote: 'M = 1: A is 8-bit; X = 1: X and Y are 8-bit. In emulation mode bits 5 and 4 are the 6502\'s.',
  short: [
    ['Data', '8 or 16-bit, by M and X'],
    ['Addresses', '24-bit: 16 MB in 256 banks of 64 KB'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–4 bytes; the size of an immediate depends on M or X'],
  ],
  memory: [
    ['0x00FFFC', '**reset** (emulation mode): the program starts in bank 0'],
    ['0x00FFEA / 0x00FFEE', 'native **NMI** / **IRQ** vectors (COP, BRK, ABORT before them); the emulation ones at 0xFFFA–0xFFFE'],
    { address: '0x7E0000–0x7FFFFF', text: 'SNES work RAM (128 KB); its first 8 KB also at 0x0000–0x1FFF of banks 0x00–0x3F', only: ['lorom', 'hirom'] },
    { address: '0x2100–0x21FF, 0x4200–0x43FF', text: 'SNES registers: PPU, sound ports; CPU, DMA (in banks 0x00–0x3F)', only: ['lorom', 'hirom'] },
    { address: '0x808000…', text: 'LoROM: 32 KB of the ROM in the upper half (0x8000–0xFFFF) of each bank', only: ['lorom'] },
    { address: '0xC00000…', text: 'HiROM: the ROM in whole 64 KB banks from 0xC0 (and its upper halves in banks 0x80–0xBF)', only: ['hirom'] },
  ],
  memoryNote: {
    lorom: 'Here: Base 0x808000 (0x807E00 with a 512-byte copier header); every 32 KB of the file a bank.',
    hirom: 'Here: Base 0xC00000 (0xBFFE00 with a 512-byte copier header); every 64 KB of the file a bank.',
    linear: 'Here: the file is the address space from the Base, without a cartridge memory map (Apple IIGS, plain dumps).',
  },
  watch: [
    'Which width an immediate has is known only along the flow: romtopsy follows `rep` / `sep` from the vectors and entries; a guess elsewhere.',
    '`jsl` / `rtl` call and return across banks; `jsr` / `rts` stay in the bank.',
    '`lda 0x10` is the direct page (D + 0x10), `lda 0x0010` the data bank, `lda 0x7E0010` a long address.',
    '`mvn` / `mvp` copy a block between two banks, the count in C.',
  ],
  habits: {
    title: { linear: 'In 65C816 programs', '*': 'In SNES programs' },
    items: [
      { lorom: 'Routines open with `rep #0x30` (16-bit) and narrow A with `sep #0x20` around writes to the 8-bit PPU registers.', hirom: 'Routines open with `rep #0x30` (16-bit) and narrow A with `sep #0x20` around writes to the 8-bit PPU registers.', linear: 'Routines set the widths they need with `rep` / `sep` at the start.' },
      { lorom: 'Graphics go to video RAM by DMA: the channel registers at 0x4300–0x437F, started by 0x420B.', hirom: 'Graphics go to video RAM by DMA: the channel registers at 0x4300–0x437F, started by 0x420B.' },
    ],
  },
  syntax: ['lda 0x7E8000,x · rep #0x30 · lda #0x34', 'jsl 0x808000 · sep #0x20 · xba'],
  syntaxNote: 'WDC syntax in lower case, 0x numbers; long addresses with 6 digits.',
  source: { linear: 'WDC W65C816S datasheet.', '*': 'WDC W65C816S datasheet; SNES memory map: fullsnes (Martin Korth).' },
};
