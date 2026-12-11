// CPU card (D215): Infineon C166 / C16x (Siemens SAB 80C166, C167). Facts from the C166 Family Instruction Set Manual
// and the C167CS User's Manual (Infineon).

export default {
  family: 'c166',
  variants: [['c167', 'C16x (C167)', ['c167']], ['c166', 'SAB 80C166', ['c166']]],
  name: { c167: 'Infineon C16x (C167)', c166: 'Siemens SAB 80C166' },
  bits: '16-bit',
  intro: {
    c167: '16-bit microcontrollers of engine controllers (Bosch ME7, EDC15, Volvo, VW / Audi), industrial and automotive boards (1990s–2000s).',
    c166: 'The first of the family (Siemens, 1990): 256 KB of address space, without the C16x additions (`extr`, `extp`, `exts`, `atomic`).',
  },
  registersNote: 'The 16 general registers are a window into the internal RAM at the context pointer CP: a task switch is a new CP (`scxt cp, …`).',
  registers: [
    ['R0–R15', '16', 'general registers at CP; `[r5+#0x10]` indexes with any of them — **R0 is a register, not zero**'],
    ['RL0 RH0 … RL7 RH7', '8', 'the bytes of R0–R7'],
    ['SP', '16', '**stack pointer**: internal RAM, grows down; STKOV / STKUN set its limits (stack overflow / underflow traps)'],
    ['CP', '16', 'context pointer: where R0–R15 are'],
    ['DPP0–DPP3', { c167: '10', c166: '4' }, '**data page pointers**: a 16-bit data address picks one with its top 2 bits, the DPP gives the 16 KB page'],
    ['CSP', '8', 'code segment (64 KB) of the running code; `calls` / `jmps` set it'],
    ['IP', '16', 'instruction pointer within the code segment'],
    ['MDH MDL', '16', 'result of `mul` / `div` (high, low); MDC its control'],
    ['PSW', '16', 'flags (below), interrupt enable IEN (bit 11), priority ILVL (bits 12–15)'],
    ['ZEROS ONES', '16', 'constant 0x0000 and 0xFFFF registers'],
  ],
  flags: [['ILVL', '15–12'], ['IEN', '11'], ['MULIP', '5'], ['E', '4'], ['Z', '3'], ['V', '2'], ['C', '1'], ['N', '0']],
  flagsNote: 'E: end of table (`cmpi` loops). MULIP: a multiply or divide was interrupted.',
  short: [
    ['Data', '16-bit words and bytes; bit-addressable SFRs and RAM (`bset p2.4`)'],
    ['Addresses', { c167: '24-bit: 16 MB, code in 64 KB segments, data in 16 KB pages', c166: '18-bit: 256 KB, code in 64 KB segments, data in 16 KB pages' }],
    ['Byte order', 'little-endian'],
    ['Instructions', '2 or 4 bytes, one per cycle in the pipeline'],
  ],
  memory: [
    ['0x000000', '**reset**: the vector table from 0 — reset, NMI 0x08, stack traps 0x10 / 0x18, class B traps 0x28, interrupts from 0x40, 4 bytes each (a `jmps`)'],
    [{ c167: '0x00F600–0x00FDFF', c166: '0x00FA00–0x00FDFF' }, { c167: 'internal RAM (2 KB): registers, stack, variables', c166: 'internal RAM (1 KB): registers, stack, variables' }],
    ['0x00FE00–0x00FFFF', 'SFRs (bit-addressable from 0xFF00)'],
    { address: '0x00F000–0x00F1FF', text: 'ESFRs: reached after `extr`', only: ['c167'] },
  ],
  memoryNote: 'Here: SFRs and ESFRs have their names. With a Base of 1 MB or more, addresses below 1 MB fall on the start of the file (ME7.5: the flash at 0x800000, the start code runs from segment 0).',
  watch: [
    '`mov r4, [0x1234]` reads through DPP0 (the top 2 bits): the page set at start decides where — usually fixed for the whole program.',
    { c167: '`extp #0x203, #2` / `exts #0x80, #1`: the next 1–4 instructions use that page or segment instead of the DPPs; after `extr` they reach the ESFRs.' },
    '`jmpr` and `calla` stay in the code segment; `jmps 0x80,0x1234` and `calls` go to another.',
    'Bit addresses (`bset p2.4`, `jb 0xFD10.3`) name a word and a bit.',
  ],
  habits: {
    title: 'In engine controller programs (Bosch ME7)',
    items: [
      'The calibration lies in the flash with its maps in a header form: counts, x axis, y axis, values (Tables → ＋ Table → From header…).',
      'DPP3 stays at page 3 (0xC000–0xFFFF: internal RAM and SFRs); the maps are read through `extp` or a DPP set to their page.',
    ],
  },
  syntax: {
    c167: ['mov r4,[r5+#0x0010] · add r3,#0x05 · movb rl2,#0x03', 'bset p2.4 · jmpr cc_z,0x081006 · jmps 0x80,0x1234 · extp #0x203,#2'],
    c166: ['mov r4,[r5+#0x0010] · add r3,#0x05 · movb rl2,#0x03', 'bset p2.4 · jmpr cc_z,0x081006 · jmps 0x80,0x1234'],
  },
  syntaxNote: 'Keil syntax in lower case: `#` before constants, `cc_…` conditions.',
  source: 'Infineon C166 Family Instruction Set Manual; C167CS User\'s Manual (SFRs, memory map).',
};
