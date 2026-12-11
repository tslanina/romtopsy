// CPU card (D215): MOS 6502 / WDC 65C02. Facts from the MOS MCS6500 Microcomputer Family Programming Manual and the
// WDC W65C02S datasheet.

export default {
  family: '65xx',
  variants: [['6502', 'NMOS 6502', ['6502']], ['65c02', '65C02', ['65c02']]],
  name: { 6502: 'MOS 6502', '65c02': 'WDC 65C02' },
  bits: '8-bit',
  intro: {
    6502: '1975. The NES (the 2A03, without decimal mode), Atari 2600 (6507), Commodore 64 (6510), Apple II, BBC Micro, Atari 8-bit computers and many arcade boards.',
    '65c02': 'The CMOS 6502 (WDC, Rockwell, 1983): more instructions (`bra`, `phx`, `stz`, `trb`, `(zp)` without an index), the NMOS bugs fixed. Apple IIc / IIe enhanced, the Lynx (65SC02); the PC Engine\'s HuC6280 is built on it.',
  },
  registersNote: 'Few registers: the zero page (0x00–0xFF) serves as 256 more — fast, short to address, and the only place for pointers.',
  registers: [
    ['A', '8', '**accumulator**: all arithmetic and logic'],
    ['X', '8', 'index: `lda tab,x`, `(zp,x)`; counters'],
    ['Y', '8', 'index: `lda tab,y`, and the only one for `(zp),y` (a pointer in the zero page plus Y)'],
    ['S', '8', '**stack pointer**: the stack is page 1 (0x0100–0x01FF), grows down'],
    ['PC', '16', 'program counter'],
    ['P', '8', 'flags (below)'],
  ],
  flags: [['N', '7'], ['V', '6'], ['1', '5', true], ['B', '4'], ['D', '3'], ['I', '2'], ['Z', '1'], ['C', '0']],
  flagsNote: 'B exists only in the copy `brk` / `php` push. D: decimal arithmetic (not on the NES). C after a compare or `sbc` is "no borrow": `sec` before a subtraction.',
  short: [
    ['Data', '8-bit'],
    ['Addresses', '16-bit: 64 KB (the 6507: 8 KB)'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–3 bytes: opcode, then a zero-page address, an immediate or a 16-bit address'],
  ],
  memory: [
    ['0x0000–0x00FF', 'zero page: variables, pointers'],
    ['0x0100–0x01FF', 'stack'],
    ['0xFFFA', '**NMI** vector (the NES: every frame)'],
    ['0xFFFC', '**reset** vector'],
    ['0xFFFE', '**IRQ** and `brk` vector'],
  ],
  memoryNote: 'Here: the vectors are read from the end of the data (a ROM that ends at 0xFFFF); set the Base so it does.',
  watch: [
    { 6502: '`jmp (0x10FF)` reads the high byte from 0x1000, not 0x1100 (fixed on the 65C02).' },
    '`jsr` pushes its return address minus one: `rts` adds one. Pushing an address minus one and `rts` is a jump (jump tables of lo / hi bytes).',
    '`lda 0x10` (zero page, 2 bytes) and `lda 0x0010` (absolute, 3 bytes) read the same byte.',
    'An `,x` index wraps within the zero page for zero-page addresses: `lda 0xF0,x` with X = 0x20 reads 0x10.',
  ],
  habits: {
    title: 'In 6502 programs',
    items: [
      'Tables of addresses split into two tables of low and high bytes, read with the same index (`lda lo,x` / `sta ptr` / `lda hi,x` / `sta ptr+1`): the Tables page pairs them.',
      'The NES: the PPU at 0x2000–0x2007 and the APU at 0x4000–0x4017; banks switched by writes into the ROM area (the mapper).',
    ],
  },
  syntax: { 6502: ['lda 0x4000,x · lda (0x10),y · jmp (0xFFFC)', 'sta 0x2006 · inx · bne 0xC012'], '65c02': ['lda 0x4000,x · lda (0x10),y · bra 0x0012', 'stz 0x2000 · phx · trb 0x10'] },
  syntaxNote: 'MOS syntax in lower case, 0x numbers; `#` before an immediate.',
  source: { 6502: 'MOS MCS6500 Microcomputer Family Programming Manual.', '65c02': 'WDC W65C02S datasheet; MOS MCS6500 Programming Manual.' },
};
