// CPU card (D215): Sharp SM8500 (Tiger game.com). Facts from the operand layout of the MAME SM8500 core (the only
// public description of the CPU; romtopsy's decoder follows it) and the game.com memory map as emulators know it.

export default {
  family: 'sm8500',
  cpus: ['sm8500'],
  name: 'Sharp SM8500',
  bits: '8 / 16-bit',
  intro: 'The CPU of the Tiger game.com (1997): an 8-bit core with 16-bit word operations, related to Sharp\'s SM83 only by maker. Its registers are a window into internal RAM, like a Z8.',
  registersNote: 'The register file is RAM: `R0x12` / `RR0x12` name a byte / word of it directly; r0–r7 (rr0–rr14) are the short window a register pointer in PS0 places in it.',
  registers: [
    ['r0–r7', '8', 'short registers: the window of the register file the pointer in PS0 selects'],
    ['rr0–rr14', '16', 'the same as word pairs (even numbers): pointers, `(rr6)+`'],
    ['R0x00–R0xFF', '8', 'the register file by address: control registers (interrupts, timers, LCD, DMA, banks) and RAM'],
    ['SP', '16', '**stack pointer**, grows down'],
    ['PC', '16', 'program counter'],
    ['PS0', '8', 'register pointer (where r0–r7 are) and interrupt priority'],
    ['PS1', '8', 'flags (below) and the interrupt enable'],
  ],
  flags: [['C', ''], ['Z', ''], ['S', ''], ['V', ''], ['D', ''], ['H', ''], ['I', '']],
  flagsNote: 'Conditions of the jumps: f lt le ule ov mi z c t ge gt ugt nov pl nz nc.',
  short: [
    ['Data', '8-bit, with 16-bit word instructions (`addw`, `movw`)'],
    ['Addresses', '16-bit: 64 KB (the game.com switches its cartridge and kernel ROM into it in banks)'],
    ['Byte order', '**big-endian** words'],
    ['Instructions', '1–4 bytes; `cals` calls with a short address'],
  ],
  memory: [
    ['0x1000–0x101F', 'interrupt vectors: DMA, timers, external, UART, LCD controller, PIO, watchdog, NMI'],
    ['0x1020', '**reset**: the code starts here'],
  ],
  memoryNote: 'Here: the vectors as romtopsy reads them in the game.com kernel ROM.',
  watch: [
    '`R0x18` is a byte of the register file (possibly a control register), `r2` a short register: two different things.',
    'Memory operands: `@r3`, `(r3)+`, `-(r3)`, `0x12(r3)`, `@0x12`.',
    'Which bytes r0–r7 are depends on PS0 at run time.',
  ],
  habits: {
    title: 'In game.com programs',
    items: [
      'Games call the kernel ROM for drawing and input; the cartridge code is switched in by bank registers in the register file.',
    ],
  },
  syntax: ['adc R0x18, #0xC5 · mov R0x5D, r2 · bset R0x15, #5', 'sbc r0, (rr6)+ · cmp r3, 0xF1(r2) · cals 0x1E2D'],
  syntaxNote: 'Lower case, 0x numbers; `#` before an immediate, R / RR for register-file addresses.',
  source: 'The operand layout of MAME\'s SM8500 core (sm85ops.h); no public Sharp manual.',
};
