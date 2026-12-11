// CPU card (D215): NEC V810. Facts from the NEC V810 Family 32-bit Microprocessor Architecture manual; the Virtual
// Boy memory map from Planet Virtual Boy's Sacred Tech Scroll.

export default {
  family: 'v810',
  cpus: ['v810'],
  name: 'NEC V810',
  bits: '32-bit',
  intro: 'NEC\'s 32-bit RISC (1990s): the Virtual Boy (20 MHz), the PC-FX, and Seta boards as a sub CPU (Mayjinsen: its program at 0xFFF80000).',
  registers: [
    ['r0', '32', '**always 0**: `movhi 0xFFF3, r0, r1` loads a constant, `add r5, r0`…'],
    ['r1–r29', '32', 'general registers; floats live in them too (`addf.s r6, r7`)'],
    ['r3', '32', '**stack pointer** by convention (GCC, the Virtual Boy SDK); r4 the global pointer'],
    ['r30', '32', 'the high word of `mul` / `mulu`, the remainder of `div`; with r26–r29 the operands of the bit-string instructions'],
    ['r31', '32', '**link pointer**: `jal` puts the return address here, `jmp [r31]` returns'],
    ['PC', '32', 'program counter'],
    ['PSW', '32', 'flags (below), interrupt level I (bits 16–19), NP / EP (in an NMI / exception), ID (interrupts off)'],
    ['EIPC EIPSW', '32', 'PC and PSW saved by an interrupt or exception; `reti` restores them'],
    ['FEPC FEPSW', '32', 'saved by a fatal (duplexed) exception or NMI'],
    ['ECR', '32', 'the cause of the last exception'],
    ['CHCW TKCW PIR ADTRE', '32', 'cache control, task control word, processor id, address trap'],
  ],
  flags: [['FRO', '9'], ['FIV', '8'], ['FZD', '7'], ['FOV', '6'], ['FUD', '5'], ['FPR', '4'], ['CY', '3'], ['OV', '2'], ['S', '1'], ['Z', '0']],
  flagsNote: 'F…: the sticky floating point exceptions (reserved operand, invalid, divide by zero, overflow, underflow, precision).',
  short: [
    ['Data', '32-bit; bytes and halfwords loaded with sign extension; IEEE single floats in the general registers'],
    ['Addresses', '32-bit (the Virtual Boy decodes 27 bits: mirrors everywhere)'],
    ['Byte order', 'little-endian'],
    ['Instructions', '16 or 32 bits: register forms short, immediate and memory forms long'],
  ],
  memory: [
    ['0xFFFFFFF0', '**reset**'],
    ['0xFFFFFE00–0xFFFFFE4F', 'interrupts, 16 bytes a level (Virtual Boy: keys, timer, cartridge, link, video)'],
    ['0xFFFFFF60–0xFFFFFFD0', 'exceptions: floating point, divide by zero, illegal opcode, `trap`, address trap, duplexed'],
    ['0x05000000', 'Virtual Boy: work RAM (64 KB)'],
    ['0x07000000', 'Virtual Boy: the cartridge ROM, repeated to 0x07FFFFFF (so 0xFFFFFFF0 is its end)'],
    ['0x00000000', 'Virtual Boy: the video chip (VIP) and its memory; 0x01000000 sound, 0x02000000 the other hardware'],
  ],
  memoryNote: 'Here: a Virtual Boy ROM ends at 0x07FFFFFF (Identify); addresses go through the mirrors, and a program copied to RAM at boot is followed there (D158).',
  watch: [
    'Addresses are built in two steps: `movhi 0xFFF3, r0, r1` / `movea -0x7FC4, r1, r1` — the low half is signed, so the high one is one more.',
    '`ld.w -0x7FC4[r1], r30`: displacement and base, the destination last.',
    '`ld.b` and `ld.h` sign-extend; `in.b` / `in.h` do not.',
    '`jal` to call, `jmp [r31]` to return: a `jmp [rN]` through another register is a jump table or a function pointer.',
  ],
  habits: {
    title: 'In V810 programs',
    items: [
      'GCC code: `addi -0x18, r3, r3` / `st.w r31, 0x14[r3]` open a function, `ld.w 0x14[r3], r31` / `jmp [r31]` close it.',
      'Tables as `shl 0x2, r30` / `movhi 0xFFF3, r30, r1` / `ld.w -0x7FC4[r1], r30` (Tables).',
    ],
  },
  syntax: ['movhi 0xFFF3, r0, r1 · movea -0x7FC4, r1, r1', 'ld.w -0x7FC4[r30], r2 · jal 0x07001234 · jmp [r31]'],
  syntaxNote: 'NEC syntax in lower case: sources first, the destination last.',
  source: 'NEC V810 Family 32-bit Microprocessor Architecture (user\'s manual); Virtual Boy: Planet Virtual Boy\'s Sacred Tech Scroll.',
};
