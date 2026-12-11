// CPU card (D215): Hitachi H8/300, H8/300H, H8S. Facts from the Hitachi / Renesas H8/300 Programming Manual, the
// H8/300H Series Programming Manual and the H8S/2600 Series Programming Manual.

export default {
  family: 'h8',
  variants: [['h8', 'H8/300', ['h8']], ['h8h', 'H8/300H', ['h8h']], ['h8s', 'H8S', ['h8s']]],
  name: { h8: 'Hitachi H8/300', h8h: 'Hitachi H8/300H', h8s: 'Hitachi H8S' },
  bits: { h8: '16-bit', '*': '16 / 32-bit' },
  intro: {
    h8: 'Hitachi\'s 16-bit microcontrollers (1990): sound and I/O processors of Namco boards, Yamaha synthesizers, the LEGO RCX.',
    h8h: 'The H8/300 with 32-bit registers and 16 MB (1993): Namco System 11 / 12 / 22 / 23 sound and I/O, Metro, Subsino and Taito boards.',
    h8s: 'The H8/300H with more: MAC, EXR, `ldm` / `stm`, `tas` (1995): Namco ND-1 and later boards, industrial controllers.',
  },
  registers: [
    [{ h8: 'R0–R6', '*': 'ER0–ER6' }, { h8: '16', '*': '32' }, { h8: 'general; R0H / R0L… their bytes', '*': 'general; E0–E6 the high words, R0–R6 the low, R0H / R0L… the bytes' }],
    [{ h8: 'R7', '*': 'ER7' }, { h8: '16', '*': '32' }, '**stack pointer** (SP), grows down'],
    ['PC', { h8: '16', '*': '24' }, 'program counter'],
    ['CCR', '8', 'flags (below), interrupt mask I'],
    { name: 'EXR', size: '8', role: 'interrupt mask level (3 bits) and trace', only: ['h8s'] },
    { name: 'MACH MACL', size: '32', role: 'multiply-accumulate result (on chips with the MAC)', only: ['h8s'] },
  ],
  flags: [['I', '7'], ['UI', '6'], ['H', '5'], ['U', '4'], ['N', '3'], ['Z', '2'], ['V', '1'], ['C', '0']],
  flagsNote: 'I masks the interrupts; UI and U are user bits (UI also an interrupt mask on some chips).',
  short: [
    ['Data', { h8: '8 and 16-bit', '*': '8, 16 and 32-bit' }],
    ['Addresses', { h8: '16-bit: 64 KB', '*': '24-bit in advanced mode (16 MB), 16-bit in normal mode' }],
    ['Byte order', '**big-endian**'],
    ['Instructions', '2–10 bytes, in 16-bit words'],
  ],
  memory: [
    ['0x0000', { h8: '**vectors**: 16-bit addresses — reset at 0, then NMI and the interrupts', '*': '**vectors**: 32-bit entries in advanced mode — reset at 0, then NMI, traps and the interrupts' }],
    [{ h8: '0xFF00–0xFFFF', '*': '0xFFFF00–0xFFFFFF' }, 'the top 256 bytes: on-chip I/O registers and RAM, reached by `@aa:8`'],
  ],
  memoryNote: 'Here: Identify recognizes a program that sets its stack pointer right after reset. Many Namco program ROMs are dumped with the bytes of each word swapped: swap them back on the Pipeline page.',
  watch: [
    '`@aa:8` addresses the top 256 bytes (the I/O), `@aa:16` is sign-extended: shown as the address the CPU forms, with the field size.',
    'Bit instructions work on memory directly: `bset #0x3,@er1`, `btst`, `bld` / `bst` with C.',
    '`eepmov` copies a block (R4 bytes from ER5 to ER6).',
  ],
  habits: {
    title: 'In H8 programs',
    items: [
      'A sound CPU (Namco) reads commands from RAM shared with the main CPU and drives the sound chip through its I/O registers.',
      'Tables as `mov.l #tab,er0` / `add.l er1,er0` / `mov.w @er0,r2`, or `mov.b @(tab:16,er2),r0l` (Tables).',
    ],
  },
  syntax: { h8: ['mov.w @(0x10:16,r6),r0 · mov.b r0l,@0xFF20:8', 'bset #0x3,@r1 · jsr @0x1234:16 · push.w r6'], '*': ['mov.w @(0x10:16,er6),r0 · mov.b r0l,@0xFFFF20:8', 'bset #0x3,@er1 · jsr @0x001234:24 · push.l er6'] },
  syntaxNote: 'Hitachi syntax in lower case: source first, `@` for memory, the size of an address field after a colon.',
  source: { h8: 'Hitachi H8/300 Programming Manual.', h8h: 'Hitachi H8/300H Series Programming Manual.', h8s: 'Renesas H8S/2600 Series, H8S/2000 Series Programming Manual.' },
};
