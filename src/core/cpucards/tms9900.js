// CPU card (D215): TI TMS9900 / TMS9995. Facts from the TI TMS9900 Microprocessor Data Manual and the TMS9995 data
// manual; the TI-99/4A memory map from TI's technical data.

export default {
  family: 'tms9900',
  variants: [['tms9900', 'TMS9900', ['tms9900']], ['tms9995', 'TMS9995', ['tms9995']]],
  name: { tms9900: 'TI TMS9900', tms9995: 'TI TMS9995' },
  bits: '16-bit',
  intro: {
    tms9900: '1976: the TI-99/4A, terminals, and (as the TMS9980 / 9981) arcade and pinball boards. Its registers live in RAM.',
    tms9995: 'The faster single-chip successor (1981): the Geneve, the TI-99/8, arcade boards; on-chip RAM, a timer, and `mpys`, `divs`, `lst`, `lwp`.',
  },
  registersNote: 'No register file on the chip: R0–R15 are 16 words of RAM at the workspace pointer WP. `blwp` switches to a new workspace (a context switch in one instruction).',
  registers: [
    ['R0', '16', 'general; the shift count of `src r3,0` style shifts (`r0` as the count)'],
    ['R1–R10', '16', 'general registers; any can be an index (not R0) or a pointer (`*r2+`)'],
    ['R11', '16', '**return address** of `bl`: `b *r11` returns (no stack: nested calls save R11 themselves)'],
    ['R12', '16', '**CRU base**: the bit I/O instructions (`sbo`, `tb`, `ldcr`) count from it'],
    ['R13 R14 R15', '16', 'after `blwp` or an interrupt: the old WP, PC and ST — `rtwp` returns through them'],
    ['WP', '16', '**workspace pointer**: where R0–R15 are'],
    ['PC', '16', 'program counter'],
    ['ST', '16', 'status: flags (below) and the interrupt mask (bits 12–15)'],
  ],
  flags: [['L>', '0'], ['A>', '1'], ['EQ', '2'], ['C', '3'], ['OV', '4'], ['OP', '5'], ['X', '6'], ['mask', '12–15']],
  flagsNote: 'TI numbers bits from the top (0 = most significant). L>: logical (unsigned) greater, A>: arithmetic greater, OP: odd parity of a byte, X: an XOP is running.',
  short: [
    ['Data', '16-bit words; byte operations use the high byte of a register'],
    ['Addresses', '16-bit: 64 KB of bytes, words at even addresses; 4 K CRU bits for I/O'],
    ['Byte order', '**big-endian**'],
    ['Instructions', '2–6 bytes: one word and up to two address words'],
  ],
  memory: [
    ['0x0000', '**reset**: a vector of two words — the workspace (WP) and the PC'],
    ['0x0004–0x003C', 'interrupt levels 1–15: WP / PC pairs'],
    ['0x0040–0x007E', '`xop` 0–15: WP / PC pairs'],
    { address: '0x8300', text: 'the TI-99/4A: the 256-byte fast RAM (workspaces live here); the console ROM 0x0000–0x1FFF, cartridges 0x6000–0x7FFF', only: ['tms9900'] },
  ],
  watch: [
    'Source first: `mov @0x8300(r1),*r2+` copies to where R2 points.',
    '`bl` saves the return in R11 only: a routine that calls another must save R11 first.',
    'A `blwp` vector in the data is followed to its PC; the workspace of the new context comes with it.',
    { tms9900: 'Unused bits of the immediate and control instructions are ignored by the TMS9900: shown, marked undocumented.' },
  ],
  habits: {
    title: 'In TMS9900 programs',
    items: [
      'Bit I/O through the CRU: `li r12,0x0024` / `sbo 0x05` sets a line of the device at that base.',
      'Some boards store the bits of each byte reversed (Looping, Super Tank): reverse them on the Pipeline page first.',
    ],
  },
  syntax: ['mov @0x8300(r1),*r2+ · li r0,0x1234 · jeq 0x6020', 'sbo 0x05 · src r3,4 · blwp @0x0060 · b *r11'],
  syntaxNote: 'TI syntax in lower case, 0x numbers; source first.',
  source: { tms9900: 'TI TMS9900 Microprocessor Data Manual.', tms9995: 'TI TMS9995 16-Bit Microcomputer Data Manual.' },
};
