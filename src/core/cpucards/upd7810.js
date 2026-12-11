// CPU card (D215): NEC uPD7810 / 78C10 (uCOM-87AD). Facts from the NEC uPD7810 / 7811 and uPD78C10 / 78C11 data
// sheets (user's manuals).

export default {
  family: 'upd7810',
  cpus: ['upd7810'],
  name: 'NEC uPD7810 / 78C10',
  bits: '8-bit',
  intro: 'NEC\'s 8-bit microcontrollers (uCOM-87AD, 1980s): sound CPUs of Metro boards, Taito\'s C-Chip, the Epoch Super Cassette Vision, printers and synthesizers.',
  registers: [
    ['A', '8', '**accumulator**'],
    ['V', '8', '**working area page**: `(v.0x80)` is the byte V × 256 + 0x80 — short, fast variables'],
    ['B C D E H L', '8', 'pairs BC (`b`), DE (`d`), HL (`h`): pointers with `ldax h+`, `stax d+0x10`'],
    ['EA', '16', 'extended accumulator: 16-bit arithmetic (`eadd`, `dmov`), the result of `mul` / `div`'],
    ['SP', '16', '**stack pointer**, grows down'],
    ['PC', '16', 'program counter'],
    ['PSW', '8', 'flags (below)'],
  ],
  flags: [['Z', '6'], ['SK', '5'], ['HC', '4'], ['L1', '3'], ['L0', '2'], ['CY', '0']],
  flagsNote: 'SK: skip the next instruction (set by compares and tests). L1 / L0: a run of `mvi a,…` or `lxi h,…` acts only on its first one (string effect).',
  short: [
    ['Data', '8-bit, with 16-bit pairs and EA'],
    ['Addresses', '16-bit: 64 KB; internal RAM at 0xFF00–0xFFFF, ports and timers as special registers'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–4 bytes; prefixes 0x48, 0x4C, 0x4D, 0x60, 0x64, 0x70, 0x74'],
  ],
  memory: [
    ['0x0000', '**reset**'],
    ['0x0004', 'NMI'],
    ['0x0008–0x0028', 'interrupts, 8 bytes apart: timers, INT1 / INT2, event counter, A/D, serial'],
    ['0x0060', '`softi`'],
    ['0x0080–0x00BF', '`calt` table: 32 addresses called with one byte'],
    ['0x0800–0x0FFF', '`calf`: two-byte calls into this area'],
  ],
  watch: [
    'Compares, tests and the "no carry" arithmetic **skip** the next instruction when they hold: two ways on, both followed.',
    '`calt` jumps through the word at 0x80 + 2·n: the target is read from the table.',
    '`add a,b` and `add b,a` are different: the destination first.',
    'Consecutive `mvi a` / `lxi h` after the first are skipped (L0 / L1): tables of entry points written that way.',
  ],
  habits: {
    title: 'In uPD7810 programs',
    items: [
      'Common routines are reached through `calt` (one byte) and `calf` (two bytes) to save space.',
      'Variables live in the working area: `mov a,(v.0x80)` after V is set once.',
    ],
  },
  syntax: ['mvi a,0x12 · lxi h,0x8000 · ldax h+', 'stax d+0x10 · add a,b · mov a,(0xFF00)'],
  syntaxNote: 'NEC mnemonics in lower case after the data sheet, 0x numbers.',
  source: 'NEC uPD7810 / 7811 and uPD78C10 / 78C11 / 78C14 data sheets.',
};
