// CPU card (D215): Motorola 68000. Facts from the Motorola M68000 Family Programmer's Reference Manual and the
// MC68000 User's Manual.

export default {
  family: '68000',
  cpus: ['68000'],
  name: 'Motorola 68000',
  bits: '16 / 32-bit',
  intro: '1979. Mega Drive / Genesis, Amiga, Atari ST, the first Macintosh, Neo Geo, Capcom CPS1 / CPS2 and countless arcade boards (often as the main CPU beside a Z80 for sound).',
  registers: [
    ['D0–D7', '32', 'data registers: arithmetic, counters (`dbra d7, …`), indexes (`0(a0,d0.w)`)'],
    ['A0–A6', '32', 'address registers: pointers, `(a0)+`, `-(a1)`, `8(a2)`; a word written to one is sign-extended'],
    ['A7 (SP)', '32', '**stack pointer**: two of them — USP for user mode, SSP for supervisor mode (S in SR picks)'],
    ['PC', '32', 'program counter (24 bits on the bus)'],
    ['SR', '16', 'status: trace T (15), supervisor S (13), interrupt mask (bits 8–10), and the flags (CCR, the low byte)'],
  ],
  flags: [['T', '15'], ['S', '13'], ['I2–I0', '10–8'], ['X', '4'], ['N', '3'], ['Z', '2'], ['V', '1'], ['C', '0']],
  flagsNote: 'X (extend) is the carry for multi-word arithmetic (`addx`, `roxl`); most moves clear V and C.',
  short: [
    ['Data', '32-bit registers, a 16-bit ALU and bus: bytes, words, longs (`.b`, `.w`, `.l`)'],
    ['Addresses', '24-bit: 16 MB'],
    ['Byte order', '**big-endian**'],
    ['Instructions', '2–10 bytes, in whole 16-bit words; code and words at even addresses'],
  ],
  memory: [
    ['0x000000', 'the initial supervisor stack pointer (a long)'],
    ['0x000004', '**reset**: the initial PC (a long)'],
    ['0x000008–0x00003C', 'exceptions: bus error, address error, illegal instruction, divide by zero, `chk`, `trapv`, privilege, trace…'],
    ['0x000064–0x00007C', '**interrupts**, autovectors of levels 1–7 (the Mega Drive: 0x70 horizontal, 0x78 vertical blank)'],
    ['0x000080–0x0000BC', '`trap #0` … `trap #15`'],
  ],
  memoryNote: 'Here: Base 0 for cartridges and most arcade program ROMs (even and odd byte ROMs interleaved first, on the Pipeline page). The Mega Drive header sits at 0x100 ("SEGA…").',
  watch: [
    'A word or long at an odd address is an address error: tables of words are even.',
    '`movea.w` / `adda.w` sign-extend to 32 bits: `move.w #0x8000, a0` gives 0xFFFF8000.',
    '`moveq #-1, d0` sets all 32 bits; `.w` and `.b` operations keep the rest of the register.',
    '`dbra d0, loop` (dbf) counts down to -1: the loop runs d0 + 1 times.',
  ],
  habits: {
    title: 'In 68000 programs',
    items: [
      'Jump tables: `add.w d0, d0` / `move.w tab(pc,d0.w), d0` / `jmp tab(pc,d0.w)` — offsets from the table (Tables → *offsets*).',
      'Handlers save all registers first: `movem.l d0-d7/a0-a6, -(sp)`.',
      'The Mega Drive: the VDP at 0xC00000 (data) and 0xC00004 (control), work RAM at 0xFF0000, the Z80\'s memory at 0xA00000.',
    ],
  },
  syntax: ['move.w 0x000008(pc,d0.w),d0 · movem.l d0-d1/a0-a1,-(sp)', 'lea (0x00FF0000).l,a0 · dbra d7,0x001012 · rts'],
  syntaxNote: 'Motorola syntax in lower case, sizes as `.b` / `.w` / `.l`, source first.',
  source: 'Motorola M68000 Family Programmer\'s Reference Manual; MC68000 User\'s Manual (vectors).',
};
