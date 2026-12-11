// CPU card (D215): Motorola 6809. Facts from the Motorola MC6809 datasheet and the 6809 Assembly Language Programming
// manual (Leventhal's tables of the indexed modes).

export default {
  family: '6809',
  cpus: ['6809'],
  name: 'Motorola 6809',
  bits: '8 / 16-bit',
  intro: '1978. Williams arcade boards (Defender, Robotron, Joust), many Konami, Atari and Data East boards, the Vectrex, the TRS-80 Color Computer and the Dragon 32 / 64.',
  registers: [
    ['A B', '8', 'accumulators; together **D** (A the high byte): 16-bit loads, adds, compares'],
    ['X Y', '16', 'index registers: `lda 5,x`, `ldd ,y++`, `lda a,x`'],
    ['U', '16', 'user stack pointer: a second stack, or a pointer (`pshu`, `pulu`)'],
    ['S', '16', '**stack pointer**: calls, interrupts, `pshs` / `puls`'],
    ['PC', '16', 'program counter; `leax tab,pcr` addresses relative to it'],
    ['DP', '8', '**direct page**: `lda <0x10` reads DP × 256 + 0x10'],
    ['CC', '8', 'flags (below)'],
  ],
  flags: [['E', '7'], ['F', '6'], ['H', '5'], ['I', '4'], ['N', '3'], ['Z', '2'], ['V', '1'], ['C', '0']],
  flagsNote: 'E: the whole state was stacked (IRQ, NMI) rather than PC and CC only (FIRQ). F and I mask the FIRQ and IRQ interrupts.',
  short: [
    ['Data', '8-bit, with 16-bit D, X, Y, U, S'],
    ['Addresses', '16-bit: 64 KB'],
    ['Byte order', '**big-endian**'],
    ['Instructions', '1–5 bytes; prefixes 0x10 and 0x11 for the Y, S and U forms; a postbyte for the indexed modes'],
  ],
  memory: [
    ['0xFFFE', '**reset** vector'],
    ['0xFFFC', 'NMI'],
    ['0xFFFA', '`swi`'],
    ['0xFFF8', '**IRQ**'],
    ['0xFFF6', 'FIRQ (fast: only PC and CC are stacked)'],
    ['0xFFF4 / 0xFFF2', '`swi2` / `swi3`'],
  ],
  memoryNote: 'Here: the vectors at the end of the data (a ROM that ends at 0xFFFF; Identify sets the Base).',
  watch: [
    'The indexed modes hide in a postbyte: `lda a,x`, `ldd ,x++`, `lda [8,y]` (indirect: the address is read from memory).',
    '`pshs a,b,x` / `puls a,b,x,pc`: a list of registers — `puls …,pc` is the return.',
    '`lda <0x10` depends on DP, set somewhere before (`tfr a,dp`).',
    '`tfr` and `exg` copy or swap any two registers of the same size.',
  ],
  habits: {
    title: 'In 6809 programs',
    items: [
      'Jump tables as `ldx #tab` / `asla` / `jmp [a,x]`, tables as `lda a,x` (Tables).',
      'Code written to run anywhere: `leax data,pcr` instead of absolute addresses.',
    ],
  },
  syntax: ['lda a,x · ldy #0x1234 · ldd ,x++', 'pshs a,b,x · jsr [0x8010] · leax 0x0014,pcr'],
  syntaxNote: 'Motorola syntax in lower case, 0x numbers.',
  source: 'Motorola MC6809 datasheet; 6809 Assembly Language Programming (Leventhal).',
};
