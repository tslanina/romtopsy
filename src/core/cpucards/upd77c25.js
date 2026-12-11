// CPU card (D215): NEC uPD7725 / uPD96050 (the SNES DSP-1…4, ST010 / ST011). Facts from the NEC uPD7725 data sheet and
// fullsnes (Martin Korth).

export default {
  family: 'upd77c25',
  variants: [['upd7725', 'uPD7725 DSP-n', ['upd7725']], ['upd96050', 'uPD96050 ST01x', ['upd96050']]],
  name: { upd7725: 'NEC uPD7725 (DSP-1…4)', upd96050: 'NEC uPD96050 (ST010 / ST011)' },
  bits: '16-bit DSP',
  intro: {
    upd7725: 'NEC\'s fixed-point DSP as the SNES DSP-1 to DSP-4 (Pilotwings, Super Mario Kart, Top Gear 3000…): 3D math for the 65C816. Its program is a mask ROM inside the chip.',
    upd96050: 'The bigger uPD96050 as Seta\'s ST010 / ST011 (F1 ROC II, Hayazashi Nidan Morita Shougi): more program, data ROM and RAM.',
  },
  registersNote: 'Harvard: program ROM (24-bit words), data ROM (16-bit) and data RAM apart. One instruction does an ALU operation, a move and pointer updates at once.',
  registers: [
    ['acca accb', '16', '**accumulators**, each with its flags (S1 S0 C Z OV1 OV0)'],
    ['k l', '16', 'multiplier inputs: every cycle m:n = k × l'],
    ['m n', '16', 'the product (high, low)'],
    ['tr trb', '16', 'temporaries'],
    ['dp', { upd7725: '8', upd96050: '11' }, '**data RAM pointer** (`dpinc`, `dpdec`, `dpclr` in the same instruction)'],
    ['rp', { upd7725: '10', upd96050: '11' }, 'data ROM pointer (`rpdec`)'],
    ['dr', '16', '**data register**: the port the SNES reads and writes'],
    ['sr', '16', 'status: RQM (the SNES may access dr), DRC (8 / 16-bit transfers), the user flags'],
    ['pc', { upd7725: '11', upd96050: '14' }, 'program counter (instruction words)'],
    ['stack', { upd7725: '4', upd96050: '8' }, 'return addresses'],
    ['si so', '16', 'serial in / out'],
  ],
  short: [
    ['Data', '16-bit, multiply 16 × 16 → 31 every cycle'],
    ['Addresses', { upd7725: 'program 2 K words, data ROM 1 K words, RAM 256 words', upd96050: 'program 16 K words, data ROM 2 K words, RAM 2 K words' }],
    ['Byte order', 'little-endian 24-bit instruction words (Base in words; three bytes a word here)'],
    ['Instructions', 'all one 24-bit word: OP / RT (ALU and moves; RT also returns), JP (jumps), LD (load an immediate)'],
  ],
  memory: [
    ['0x000', '**reset**: the program starts at 0'],
  ],
  memoryNote: 'Here: the program ROM of a dump (bsnes / higan files: program then data ROM); word addresses.',
  watch: [
    'One line does several things: `inc b | mov @sr,sil | dpdec mF | ret` is one instruction word — an ALU operation, a move, a pointer update, a return.',
    '`mov @dst,src` moves into the register after the @.',
    'The SNES side waits for RQM in `sr` before it reads or writes `dr`.',
  ],
  habits: {
    title: 'In the DSP programs',
    items: [
      'A command loop: wait for a command byte in `dr`, jump through a table to its routine, return the results through `dr` word by word.',
    ],
  },
  syntax: ['inc b | mov @sr,sil | dpdec mF | ret', 'not b | mov @sr,sim | dpclr · ld @a,#0x4C17'],
  syntaxNote: 'Lower case: the parts of one instruction separated by `|`.',
  source: 'NEC uPD7725 data sheet; fullsnes (Martin Korth).',
};
