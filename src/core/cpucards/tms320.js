// CPU card (D215): TI TMS320C1x / C2x. Facts from the TI TMS320C1x User's Guide and the TMS320C2x User's Guide.

export default {
  family: 'tms320',
  variants: [['c1x', 'C1x', ['tms32010']], ['c2x', 'C2x', ['tms32025']]],
  name: { c1x: 'TI TMS320C1x', c2x: 'TI TMS320C2x' },
  bits: '16-bit DSP',
  intro: {
    c1x: 'TI\'s first fixed-point DSPs (1983): the C10 / C15 on Toaplan, Midway, Atari and Exidy boards.',
    c2x: 'The second generation (TMS32020, C25, C26): Namco System 21 / 22 (as C67 / C71), Taito boards; more auxiliary registers, a deeper stack.',
  },
  registersNote: 'Harvard: program and data memory are separate; both count in 16-bit words.',
  registers: [
    ['ACC', '32', '**accumulator**: `lac` loads it (shifted), `sacl` / `sach` store its halves'],
    ['P', '32', 'product register: `mpy` writes it, `apac` / `pac` add or move it into ACC'],
    ['T', '16', 'temporary: the multiplicand (`lt`, `ltd`)'],
    [{ c1x: 'AR0 AR1', c2x: 'AR0–AR7' }, '16', '**auxiliary registers**: the pointers of indirect addressing (`*+`, `*-`, `*br0-`)'],
    ['ARP', { c1x: '1', c2x: '3' }, 'which AR the next indirect address uses; an operand can set the next one (`add *+,4,ar1`)'],
    ['DP', { c1x: '1', c2x: '9' }, '**data page**: a direct address is DP × 128 + 7 bits'],
    ['PC', { c1x: '12', c2x: '16' }, 'program counter'],
    ['stack', { c1x: '4 × 12', c2x: '8 × 16' }, 'a hardware stack of return addresses (`call`, `ret`, `push` / `pop`)'],
    ['ST', { c1x: '16', c2x: '2 × 16' }, { c1x: 'status: OV, OVM (saturate), INTM, ARP, DP', c2x: 'ST0 / ST1: OV, OVM, INTM, ARP, DP, C, SXM (sign extension), TC (test bit)…' }],
  ],
  short: [
    ['Data', '16-bit words, 32-bit accumulator; 16 × 16 multiply in one cycle'],
    ['Addresses', { c1x: 'program 4 K words, data 144 or 256 words on the chip', c2x: 'program 64 K words, data 64 K words; 544 words on the chip' }],
    ['Byte order', '**big-endian** words; addresses in words (Base = the word address of offset 0)'],
    ['Instructions', 'one word, or two (branches, calls, long immediates)'],
  ],
  memory: [
    ['0x0000', '**reset**'],
    [{ c1x: '0x0002', c2x: '0x0002–0x0006' }, { c1x: 'the interrupt', c2x: 'INT0–INT2; timer at 0x0018, serial at 0x001A / 0x001C, `trap` 0x001E' }],
  ],
  watch: [
    'A direct address is only 7 bits: what it reaches depends on DP, set earlier (`ldpk`).',
    'Indirect operands change the AR (`*+`, `*-`) and may pick the next one: follow ARP through the code.',
    'The shift in `add 0x12,4` shifts the operand left before adding.',
    'Tables in program memory are read with `tblr` (the address in ACC).',
  ],
  habits: {
    title: 'In TMS320 programs',
    items: [
      'The host CPU loads or controls the DSP through a shared port or RAM; many C2x programs are loaded into RAM at run time and are not in the ROMs.',
      'Loops count with an AR: `banz loop,*-`.',
    ],
  },
  syntax: { c1x: ['add 0x12,4 · add *+,4,ar1 · lac *', 'sacl 0x59 · mpyk -0x01 · in 0x21,pa4'], c2x: ['add 0x12,4 · add *+,4,ar1 · lac *br0-', 'lalk 0x1234,2 · banz 0x0200,*+,ar1 · mpyk -0x01'] },
  syntaxNote: 'TI syntax in lower case: the address, then the shift; `*` forms for indirect.',
  source: { c1x: 'TI TMS320C1x User\'s Guide.', c2x: 'TI TMS320C2x User\'s Guide.' },
};
