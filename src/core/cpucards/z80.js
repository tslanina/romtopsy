// CPU card (D215): Zilog Z80. Facts from the Zilog Z80 CPU User Manual (UM0080).

export default {
  family: 'z80',
  cpus: ['z80'],
  name: 'Zilog Z80',
  bits: '8-bit',
  intro: '1976. ZX Spectrum, MSX, Amstrad CPC, Master System / Game Gear, the sound CPU of countless arcade boards. Runs 8080 code; the Game Boy\'s SM83 is a cousin.',
  registers: [
    ['A', '8', '**accumulator**: 8-bit arithmetic and logic, and most loads from an address, go through it'],
    ['F', '8', 'flags (below)'],
    ['B C D E H L', '8', 'pairs BC, DE, HL; **HL** is the main pointer (`(hl)`), B the `djnz` counter, BC the block count, DE the block target'],
    ["AF' BC' DE' HL'", '16', "second set: `ex af,af'` and `exx` swap it in — often for interrupts"],
    ['IX IY', '16', 'index registers: `(ix+0x05)` — structures, stack frames'],
    ['SP', '16', '**stack pointer**, grows down'],
    ['PC', '16', 'program counter'],
    ['I', '8', 'the page of the IM 2 table'],
    ['R', '7 + 1', 'memory refresh counter; programs read it as a cheap random number'],
  ],
  flags: [['S', '7'], ['Z', '6'], ['Y', '5', true], ['H', '4'], ['X', '3', true], ['P/V', '2'], ['N', '1'], ['C', '0']],
  flagsNote: 'P/V is parity after logic, overflow after arithmetic. Y and X copy bits 5 and 3 of a result (undocumented).',
  short: [
    ['Data', '8-bit, with 16-bit pairs for addresses and some arithmetic'],
    ['Addresses', '16-bit: 64 KB of memory, plus 256 I/O ports (`in` / `out`; A or B on the upper address lines)'],
    ['Bus', '8-bit data, 16-bit address, separate'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–4 bytes; prefixes CB (bits, shifts), ED (block moves, I/O, 16-bit), DD / FD (IX / IY)'],
  ],
  memory: [
    ['0x0000', '**reset**: PC = 0, interrupts off, IM 0'],
    ['0x0000–0x0038', '`rst 0x00` … `rst 0x38`: one-byte calls every 8 bytes'],
    ['0x0038', 'maskable interrupt in **IM 1**'],
    ['0x0066', '**NMI**'],
    ['I × 256 + n', '**IM 2**: a table of handler addresses; the device on the bus gives n'],
  ],
  memoryNote: 'Banking (Spectrum 128, MSX mappers, Master System) is outside the CPU: one 64 KB view at a time.',
  watch: [
    '`dd cb 05 c6` is `set 0,(ix+0x05)`: the displacement comes before the last opcode byte.',
    'IXH / IXL (`ld ixh,a`) and `sll` are undocumented but work, and games use them.',
    'Which register set is in use after `exx` cannot be told from the code alone.',
    '`ld a,(0x4000)` reads memory; `ld a,0x40` is a constant.',
  ],
  habits: {
    title: 'In Z80 programs',
    items: [
      'Tables are reached as `ld hl,tab` / `add hl,de` / `ld a,(hl)`, or on a page boundary: `ld h,0x60` / `ld l,a` (Tables).',
      '`rst` calls are short calls into the program\'s most used routines (or the BIOS on MSX, the ROM on the Spectrum).',
    ],
  },
  syntax: ["ld a,(ix+0x05) · ld hl,0x4000 · jp nz,0x1234", "out (0xFE),a · ex af,af' · ldir · djnz 0x8010"],
  syntaxNote: 'Zilog syntax in lower case, 0x numbers.',
  source: 'Zilog Z80 CPU User Manual (UM0080).',
};
