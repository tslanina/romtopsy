// CPU card (D215): Infineon TriCore. Facts from the Infineon TriCore TC1.6.2 Core Architecture Manual (volumes 1, 2)
// and the AURIX TC2xx User's Manual (memory map, boot mode headers).

export default {
  family: 'tricore',
  cpus: ['tricore'],
  name: 'Infineon TriCore',
  bits: '32-bit',
  intro: 'Infineon\'s 32-bit microcontroller core (from 1999): a RISC with DSP instructions. Engine controllers of the 2000s–2020s: AUDO (TC17xx: Bosch MED17 / EDC17, Continental SIMOS) and AURIX (TC2xx, TC3xx, TC4xx).',
  registersNote: 'Two register files: data and addresses. `call` saves the upper context (D8–D15, A10–A15) by itself, into a linked list of context save areas — there are no pushes of those.',
  registers: [
    ['D0–D15', '32', 'data registers; E0, E2… E14 are pairs (64-bit); **D15** is implied by many 16-bit instructions'],
    ['D2 / E2', '32 / 64', 'return value (calling convention); D4–D7 the arguments'],
    ['A0 A1 A8 A9', '32', '**global address registers**: set at start, never saved — small data (`[a0]0x10`), constants, the system\'s'],
    ['A2 / A4–A7', '32', 'a returned pointer / pointer arguments'],
    ['A10', '32', '**stack pointer** (SP), grows down'],
    ['A11', '32', '**return address** (RA): `call` and `jl` put it there, `ret` / `ji a11` use it'],
    ['A15', '32', 'implied by many 16-bit instructions (`ld.w d15, [a15]0x4`)'],
    ['PC', '32', 'program counter'],
    ['PSW', '32', 'flags (below), call depth counter, protection set, I/O privilege'],
    ['PCXI FCX LCX', '32', 'context links: the saved context of the caller, the free and the last context save areas'],
    ['ICR BIV BTV ISP', '32', 'interrupt control (enable, priority), interrupt and trap vector bases, interrupt stack'],
  ],
  flags: [['C', '31'], ['V', '30'], ['SV', '29'], ['AV', '28'], ['SAV', '27']],
  flagsNote: 'S…: sticky overflow and advance overflow (stay set until cleared). Most instructions set no flags: compares write a register (`lt d2, d4, d5`).',
  short: [
    ['Data', '32-bit; 64-bit pairs; packed 16-bit and 8-bit arithmetic, saturation, multiply-accumulate (DSP)'],
    ['Addresses', '32-bit: 16 segments of 256 MB (the top 4 bits)'],
    ['Byte order', 'little-endian'],
    ['Instructions', '16 or 32 bits (bit 0 of the first byte: 1 = 32-bit)'],
  ],
  memory: [
    ['0x80000000', 'program flash, cached (**segment 8**)'],
    ['0xA0000000', 'the same flash uncached (segment A); **start**: AUDO at 0xA0000000, AURIX from a boot mode header at the start of the flash'],
    ['0xD0000000', 'local data RAM of the core (DSPR): stack, variables'],
    ['0xC0000000', 'local program RAM (PSPR)'],
    ['0xF0000000', 'peripherals (SFRs)'],
    ['BIV / BTV', 'interrupt and trap vectors: entries 32 (or 8) bytes apart from the bases the start code sets'],
  ],
  memoryNote: 'Here: program flash at 0x80000000; a TC2xx boot mode header at the start of a flash dump gives the start address. When nothing in the data gives it, Identify places TriCore code at 0x80000000.',
  watch: [
    'Addresses are built in two steps: `movh.a a15, #0x8000` / `lea a15, [a15]0x1234`.',
    '`[a0]0x10`, `[a1]…`, `[a9]…`: relative to a global register set once at start — find its value there.',
    'No push / pop around calls: `call` saves the upper context, `ret` restores it; `jl` calls without saving.',
    '16-bit forms use D15 / A15 without naming them as the 32-bit ones would.',
  ],
  habits: {
    title: 'In engine controller programs (Bosch MED17 / EDC17)',
    items: [
      'The calibration lies in its own flash area; the A2L of the project lists every map (address, axes, conversion).',
      'Maps are usually stored with their axis counts and axes before the values (Tables → ＋ Table → From header…).',
    ],
  },
  syntax: ['movh.a a15, #0x8000 · lea a15, [a15]0x1234 · ld.w d15, [a15]0x4', 'call 0x80000020 · ld.w d2, [a4+]0x4 · ld.h d3, [p4+c]0x2'],
  syntaxNote: 'Infineon syntax in lower case: `[a4]0x10`, `[a4+]0x4` (post-increment), `[+a4]0x4` (pre), `[p4+c]` (circular).',
  source: 'Infineon TriCore TC1.6.2 Core Architecture Manual; AURIX TC2xx User\'s Manual (memory map, boot mode headers).',
};
