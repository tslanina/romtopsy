// CPU card (D215): Intel 8080 / 8085. Facts from the Intel 8080 Microcomputer Systems User's Manual and the Intel 8080 /
// 8085 Assembly Language Programming Manual.

export default {
  family: 'i8080',
  variants: [['8080', '8080', ['8080']], ['8085', '8085', ['8085']]],
  name: { 8080: 'Intel 8080', 8085: 'Intel 8085' },
  bits: '8-bit',
  intro: {
    8080: '1974. Space Invaders and the other Midway / Taito 8080 boards, the Altair and IMSAI, CP/M machines. The Z80 runs its code.',
    8085: '1976: the 8080 on one 5 V supply, with more interrupt inputs and `rim` / `sim`. Terminals, the TRS-80 Model 100, controllers.',
  },
  registers: [
    ['A', '8', '**accumulator**: arithmetic, logic, `in` / `out`, `lda` / `sta`'],
    ['B C D E H L', '8', 'pairs B (BC), D (DE), H (HL); **HL** is the pointer: the operand `m` is the byte at HL'],
    ['SP', '16', '**stack pointer**, grows down'],
    ['PC', '16', 'program counter'],
    ['PSW', '16', 'A and the flags together (`push psw`)'],
  ],
  flags: [['S', '7'], ['Z', '6'], ['0', '5', true], ['AC', '4'], ['0', '3', true], ['P', '2'], ['1', '1', true], ['CY', '0']],
  flagsNote: 'P: even parity. AC: carry out of bit 3, for `daa`.',
  short: [
    ['Data', '8-bit, with 16-bit pairs'],
    ['Addresses', '16-bit: 64 KB, plus 256 I/O ports'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–3 bytes'],
  ],
  memory: [
    ['0x0000', '**reset**: PC = 0'],
    ['0x0000–0x0038', '`rst 0` … `rst 7`: calls to n × 8; an interrupting device puts one on the bus'],
    { address: '0x0024', text: 'TRAP (non-maskable)', only: ['8085'] },
    { address: '0x002C / 0x0034 / 0x003C', text: 'RST 5.5 / 6.5 / 7.5 interrupt inputs (masked with `sim`)', only: ['8085'] },
  ],
  watch: [
    'Intel mnemonics: `mov a,m` reads (HL), `lxi h,…` loads a pair, `lda` / `sta` an address, `mvi` an immediate — the same opcodes the Z80 names `ld`.',
    '`pchl` jumps to HL: a jump through a table; `xthl` swaps HL with the top of the stack.',
    '`dad` is the only 16-bit add (HL += pair).',
  ],
  habits: {
    title: 'In 8080 programs',
    items: [
      { 8080: 'Midway 8080 boards (Space Invaders): video RAM 0x2400–0x3FFF, a hardware shift register on ports 2–4, the interrupts as `rst 1` / `rst 2` (mid screen and end of screen).', 8085: 'Interrupts through the RST 5.5–7.5 inputs, masked and read with `sim` / `rim`.' },
      'CP/M programs start at 0x0100 and call the system through `call 5`.',
    ],
  },
  syntax: { 8080: ['lda 0x4000 · mov a,m · lxi h,0x2400', 'out 0x03 · pchl · rst 1'], 8085: ['lda 0x4000 · mov a,m · lxi h,0x2400', 'rim · sim · rst 7'] },
  syntaxNote: 'Intel syntax in lower case, 0x numbers.',
  source: 'Intel 8080 Microcomputer Systems User\'s Manual; Intel 8080 / 8085 Assembly Language Programming Manual.',
};
