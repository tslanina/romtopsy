// CPU card (D215): Hitachi SuperH — SH-1 / SH-2, SH-3 / SH-4. Facts from the Hitachi SH-1 / SH-2 Programming Manual
// and the Renesas SH-4 Software Manual.

export default {
  family: 'sh',
  variants: [['sh2', 'SH-1 / SH-2', ['sh2']], ['sh4', 'SH-3 / SH-4', ['sh4', 'sh4-be']]],
  name: { sh2: 'Hitachi SH-1 / SH-2', sh4: 'Hitachi SH-3 / SH-4' },
  bits: '32-bit',
  intro: {
    sh2: 'Hitachi\'s 32-bit RISC with 16-bit instructions (1992–94): the Saturn (two SH-2 at 28.6 MHz), the 32X, Sega ST-V, Psikyo and Kaneko boards.',
    sh4: 'The SH-3 and the SH-4 (1998, with a fast FPU): the Dreamcast (200 MHz), Naomi, Atomiswave, Cave\'s CV1000 boards (SH-3).',
  },
  registers: [
    ['R0', '32', 'general, but special: the index of `@(r0,rn)`, the only target of `mov.b @(disp,rm),r0`, `and #imm,r0`, `cmp/eq #imm,r0`'],
    ['R1–R14', '32', { sh4: 'general registers; R0–R7 are banked (a second set for exception handlers, RB in SR)', '*': 'general registers' }],
    ['R15', '32', '**stack pointer** (by convention and for exceptions), grows down'],
    ['PR', '32', '**return address**: `jsr` / `bsr` put it here, `rts` returns; saved with `sts.l pr,@-r15`'],
    ['GBR', '32', 'global base: `mov.l @(disp,gbr),r0` — I/O registers or globals'],
    ['VBR', '32', 'vector base: where the exception vectors are'],
    ['SR', '32', 'status: T (the condition bit), S, interrupt mask (bits 4–7), M and Q (division)'],
    ['MACH MACL', '32', 'multiply-accumulate result (`mul.l`, `dmuls.l`, `mac.w`)'],
    ['PC', '32', 'program counter'],
    { name: 'FR0–FR15, XF0–XF15', size: '32', role: 'FPU registers in two banks (DR / XD pairs for doubles); FPSCR its mode, FPUL the transfer register', only: ['sh4'] },
    { name: 'SSR SPC SGR DBR', size: '32', role: 'saved SR, PC and R15 of an exception; debug base', only: ['sh4'] },
  ],
  flags: [['M', '9'], ['Q', '8'], ['I3–I0', '7–4'], ['S', '1'], ['T', '0']],
  flagsNote: 'One condition bit: compares set T (`cmp/gt`), `bt` / `bf` branch on it, `addc` / `subc` carry through it.',
  short: [
    ['Data', '32-bit registers; byte, word and long loads sign-extend'],
    ['Addresses', { sh2: '32-bit (29 on the bus: the top bits choose cached or not)', sh4: '32-bit: P0–P4 areas (0x80000000 cached, 0xA0000000 uncached views of the same memory)' }],
    ['Byte order', { sh2: '**big-endian**', sh4: 'either (the Dreamcast little-endian, CV1000 big-endian)' }],
    ['Instructions', 'all 16 bits'],
  ],
  memory: [
    { address: '0x00000000', text: 'vectors (VBR = 0 at reset): power-on PC at 0, stack pointer at 4, then the other exceptions and interrupts, 4 bytes each', only: ['sh2'] },
    { address: '0x06000000', text: 'the Saturn: high work RAM (1 MB), where games load; the BIOS at 0', only: ['sh2'] },
    { address: '0xA0000000', text: '**reset** (uncached boot ROM); exceptions at VBR + 0x100, TLB misses at VBR + 0x400, interrupts at VBR + 0x600', only: ['sh4'] },
    { address: '0x8C000000', text: 'the Dreamcast: main RAM (16 MB); programs start at 0x8C010000', only: ['sh4'] },
  ],
  memoryNote: { sh2: 'Here: SH-2 programs start at the power-on PC of the vector table at 0.', sh4: 'Here: Identify sets the Base of Naomi cartridges from their load table.' },
  watch: [
    '**Delay slots**: the instruction after `bra`, `bsr`, `jmp`, `jsr`, `rts` runs before the jump (not marked in the listing).',
    '`mov.l @(0x8,pc),r1` loads a constant from a literal pool after the function: here shown as the address and the value.',
    'Displacements are scaled by the size: `mov.l @(0x10,r4),r0` is 4 × 4 from r4 in the encoding.',
    { sh4: '`fmov` and the FPU operations mean single or double precision by FPSCR at run time: shown as single.' },
  ],
  habits: {
    title: 'In SuperH programs',
    items: [
      'Functions save PR first (`sts.l pr,@-r15`) and restore it before `rts` (`lds.l @r15+,pr`).',
      'Every address and large constant comes from a literal pool (`mov.l @(disp,pc),rn`) followed by `jsr @rn`.',
      { sh2: 'The Saturn\'s second SH-2 (slave) runs code the master gives it through its own vectors.' },
    ],
  },
  syntax: ['mov.l @(0x10,r4),r0 · mov.b r0,@(r0,r5) · add #-0x1,r15', 'sts.l pr,@-r15 · jsr @r1 · rts'],
  syntaxNote: 'Hitachi syntax in lower case: source first, `@` for memory.',
  source: { sh2: 'Hitachi SH-1 / SH-2 Programming Manual.', sh4: 'Renesas SH-4 Software Manual; Hitachi SH-3 Programming Manual.' },
};
