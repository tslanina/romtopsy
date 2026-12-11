// CPU card (D215): Hyperstone E1-32XS. Facts from the Hyperstone E1-32XS / E1-16XS User's Manual and the operand
// meanings of MAME's disassembler (romtopsy's decoder follows them).

export default {
  family: 'e132xs',
  cpus: ['e132xs'],
  name: 'Hyperstone E1-32XS',
  bits: '32-bit',
  intro: 'A 32-bit RISC with DSP instructions (Hyperstone, late 1990s): many arcade boards of the 1990s–2000s (Vamp x1/2, Semicom, Eolith, F-E1-32).',
  registersNote: 'Two register sets: 32 global registers, and a stack of 64 local ones of which the current frame shows l0–l15 (FP in SR says where the frame starts).',
  registers: [
    ['pc (G0)', '32', 'program counter, a global register'],
    ['sr (G1)', '32', 'status: flags (below), the frame pointer FP and frame length FL (bits 21–31), the interrupt and trap mode'],
    ['fer (G2)', '32', 'floating point exception register'],
    ['g3–g15', '32', 'general global registers'],
    ['sp (G18)', '32', '**stack pointer** of the memory part of the register stack; ub (G19) its upper bound'],
    ['g16–g31', '32', 'special: bcr, tpr, tcr, tr (timer), wcr, isr, fcr, mcr (memory control); reached by `mov` only after `ori sr, 0x20` (H)'],
    ['l0–l15', '32', '**local registers** of the current frame: arguments, variables, the return address of a call'],
  ],
  flags: [['H', '5'], ['M', '4'], ['V', '3'], ['N', '2'], ['Z', '1'], ['C', '0']],
  flagsNote: 'H lasts one instruction: it makes the next `mov` / `movi` reach g16–g31. M: the cache mode.',
  short: [
    ['Data', '32-bit; 64-bit pairs (`ldd`, `std`), multiply-accumulate'],
    ['Addresses', '32-bit: memory areas MEM0–MEM3 by the top bits, I/O apart'],
    ['Byte order', '**big-endian**'],
    ['Instructions', '2, 4 or 6 bytes, in 16-bit halfwords'],
  ],
  memory: [
    ['0xFFFFFFF8', '**reset**: the trap entries are at the end of memory'],
    ['0xFFFFFFC0–0xFFFFFFDC', 'interrupts: INT1–INT4, IO1–IO3, timer'],
    ['0xFFFFFFFC', 'error entry'],
  ],
  memoryNote: 'Here: the program ROM ends at 0xFFFFFFFF (its last bytes are the entries); set the Base so.',
  watch: [
    '`ori sr, 0x20` before `mov g18, l3` makes it a special register: romtopsy takes H as set when the halfword before is that instruction.',
    'Delayed branches (`dbr`, `dbe`…): the instruction after runs before the jump.',
    '`call` keeps the return address and the old SR in the locals of the new frame; `frame` sets the frame up, `ret pc, l…` returns.',
  ],
  habits: {
    title: 'In E1-32 programs',
    items: [
      'The arcade boards are written in C: functions open with `frame` and return with `ret pc, l…`.',
    ],
  },
  syntax: ['movi l3, 0x5 · ldw.d l1, l2, 0x8 · call l5, 0, 0xFFF81234', 'frame l10, l6 · mask g8, l5, 0x36FB · bnv 0x007BEBCA'],
  syntaxNote: 'Hyperstone syntax in lower case, 0x numbers; destination first.',
  source: 'Hyperstone E1-32XS / E1-16XS User\'s Manual; operand meanings of MAME\'s e1dasm.',
};
