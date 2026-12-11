// CPU card (D215): ARM — A32, Thumb, Thumb-2, AArch64. Facts from the ARM Architecture Reference Manuals (ARMv7-A/R,
// ARMv8-A), the AAPCS / AAPCS64 calling conventions; the GBA from GBATEK.

const A32 = ['a32', 'thumb', 'thumb2'];

export default {
  family: 'arm',
  variants: [['a32', 'A32', ['arm', 'arm-be']], ['thumb', 'Thumb', ['thumb', 'thumb-be']], ['thumb2', 'Thumb-2', ['thumb2', 'thumb2-be']], ['a64', 'AArch64', ['a64']]],
  name: { a32: 'ARM (A32)', thumb: 'ARM Thumb', thumb2: 'ARM Thumb-2 (T32)', a64: 'ARM AArch64 (A64)' },
  bits: { a64: '64-bit', '*': '32-bit' },
  intro: {
    a32: 'The 32-bit ARM instruction set (ARMv7-A here, with VFP and NEON): the Game Boy Advance and Nintendo DS (ARM7 / ARM9), phones, set-top boxes, arcade boards of the 2000s.',
    thumb: 'The 16-bit encoding of the same 32-bit CPU (ARMv5T): denser code with fewer registers at hand. GBA and DS games are mostly Thumb.',
    thumb2: 'Thumb with 32-bit instructions mixed in (ARMv7): nearly all of A32 in a dense encoding. Cortex-M microcontrollers run only this; Cortex-A runs it beside A32.',
    a64: 'The 64-bit ARM (ARMv8-A and later): phones, Android libraries (`.so`), the Switch, Apple silicon, servers. A new register file and encoding, not an extension of A32.',
  },
  registers: [
    { name: 'r0–r3', size: '32', role: 'arguments and the return value (r0, r0:r1); not saved across calls', only: A32 },
    { name: 'r4–r11', size: '32', role: { thumb: 'saved across calls; r0–r7 are the registers most Thumb instructions reach, r8–r12 only `mov` / `add` / `cmp`', '*': 'saved across calls (r9 is platform-specific on some systems)' }, only: A32 },
    { name: 'r12 (ip)', size: '32', role: 'scratch for calls through veneers', only: A32 },
    { name: 'r13 (sp)', size: '32', role: '**stack pointer**, full descending; banked per mode (IRQ, SVC… have their own)', only: A32 },
    { name: 'r14 (lr)', size: '32', role: '**link register**: `bl` puts the return address here; `bx lr` / `pop {…, pc}` return', only: A32 },
    { name: 'r15 (pc)', size: '32', role: { a32: '**program counter**, a register like the others: reads as the instruction + 8; `ldr pc, …` jumps', '*': '**program counter**: reads as the instruction + 4' }, only: A32 },
    { name: 'CPSR', size: '32', role: 'flags NZCV (bits 31–28), Thumb state T (bit 5), interrupt masks I, F, the mode (bits 0–4); SPSR keeps it in an exception', only: A32 },
    { name: 's0–s31, d0–d31, q0–q15', size: '32 / 64 / 128', role: 'VFP / NEON registers, overlapping (q0 = d0:d1 = s0–s3)', only: ['a32', 'thumb2'] },
    { name: 'x0–x7', size: '64', role: 'arguments and the return value (x0); w0–w7 their low 32 bits', only: ['a64'] },
    { name: 'x8', size: '64', role: 'the address of a returned structure', only: ['a64'] },
    { name: 'x9–x15', size: '64', role: 'scratch, not saved', only: ['a64'] },
    { name: 'x16 x17 (ip0 ip1)', size: '64', role: 'scratch of calls through veneers / the PLT', only: ['a64'] },
    { name: 'x18', size: '64', role: 'platform register (reserved on some systems)', only: ['a64'] },
    { name: 'x19–x28', size: '64', role: 'saved across calls', only: ['a64'] },
    { name: 'x29 (fp)', size: '64', role: 'frame pointer', only: ['a64'] },
    { name: 'x30 (lr)', size: '64', role: '**link register**: `bl` puts the return address here, `ret` returns through it', only: ['a64'] },
    { name: 'sp', size: '64', role: '**stack pointer**, 16-byte aligned; register 31 in address forms', only: ['a64'] },
    { name: 'xzr / wzr', size: '64 / 32', role: '**zero register**: register 31 in most other forms (`cmp` is `subs xzr, …`)', only: ['a64'] },
    { name: 'v0–v31', size: '128', role: 'SIMD / floating point: b, h, s, d, q views; v0–v7 arguments, v8–v15 low halves saved', only: ['a64'] },
    { name: 'PC', size: '64', role: 'program counter — not a general register; `adr` / `adrp` read it', only: ['a64'] },
    { name: 'NZCV', size: '4 bits', role: 'the flags (PSTATE), set only by the `…s` forms and compares', only: ['a64'] },
  ],
  flags: [['N', '31'], ['Z', '30'], ['C', '29'], ['V', '28']],
  flagsNote: { a64: 'C after a compare is "no borrow" (`b.hs` = unsigned ≥). Conditions select (`csel`, `cset`) rather than make instructions conditional.', a32: 'Most A32 instructions are conditional (`addeq`, `ldrne`); they set flags only with `s` (`adds`). C after a compare is "no borrow".', thumb: 'Most Thumb ALU instructions set the flags; only branches are conditional.', thumb2: 'Conditional instructions sit in IT blocks (`it eq` / `addeq`); in an IT block they do not set flags.' },
  short: [
    ['Data', { a64: '64-bit registers, 32-bit `w` views; SIMD 128-bit', '*': '32-bit' }],
    ['Addresses', { a64: '64-bit (48 bits used here)', '*': '32-bit: 4 GB' }],
    ['Byte order', 'little-endian, or big-endian (the BE variants)'],
    ['Instructions', { a32: '32 bits, aligned', thumb: '16 bits (`bl` a pair of two)', thumb2: '16 or 32 bits, halfword aligned', a64: '32 bits, aligned' }],
  ],
  memory: [
    { address: '0x00000000', text: 'exception vectors, one instruction each (usually `ldr pc, …` or `b`): reset 0x00, undefined 0x04, `swi` / `svc` 0x08, aborts 0x0C / 0x10, **IRQ 0x18**, FIQ 0x1C (or at 0xFFFF0000)', only: ['a32', 'thumb'] },
    { address: '0x08000000', text: 'the GBA: the cartridge ROM, a branch at its start, the header after it; work RAM at 0x02000000 (256 KB) and 0x03000000 (32 KB, fast), I/O at 0x04000000', only: ['a32', 'thumb'] },
    { address: '0x00000000', text: 'Cortex-M: a table of addresses — the initial stack pointer, then **reset** (odd: Thumb) and the exception handlers', only: ['thumb2'] },
    { address: 'VBAR', text: 'exception vectors: 16 entries of 0x80 bytes (synchronous, IRQ, FIQ, SError × 4 origins)', only: ['a64'] },
  ],
  memoryNote: {
    a64: 'Here: an ELF file is laid out by its segments, its imports named (an Android `.so`).',
    '*': 'Here: GBA ROMs at Base 0x08000000 (Identify sets it); start with A32 — the code switches to Thumb itself with `bx`.',
  },
  watch: [
    { a32: '`bx r0` and `blx` switch to Thumb when bit 0 of the address is set: the same bytes are another program in the other state.', thumb: '`bx r0` switches to A32 when bit 0 is clear; `bl` is two 16-bit halves.', thumb2: '`bx` / `blx` switch state on bit 0 (Cortex-M only runs Thumb: bit 0 is always set).', a64: '`adrp x0, page` / `add x0, x0, #off` (or `ldr x1, [x0, #off]`) build an address from a 4 KB page and an offset.' },
    { a32: '`ldr r0, [pc, #0x18]` reads a literal pool placed between functions: data inside the code.', thumb: '`ldr r0, [pc, #0x10]` reads a literal pool placed after the function.', thumb2: '`ldr r0, [pc, #0x10]` reads a literal pool placed after the function.', a64: '`ret` returns through x30; a leaf function may never save it.' },
    { a32: 'A table switch: `ldrls pc, [pc, r0, lsl #2]` followed by the table of addresses.', thumb: 'GCC switches call a helper (`bl __gnu_thumb1_case_uqi`) with the table inline after the call.', thumb2: '`tbb` / `tbh` switches: a table of byte or halfword offsets right after the instruction.', a64: 'Switches: `adr` of a table of offsets, `ldrb` / `ldrh` an entry, `add` and `br`.' },
  ],
  habits: {
    title: { a64: 'In AArch64 programs', '*': 'In ARM programs' },
    items: [
      { a64: 'Functions open with `stp x29, x30, [sp, #-0x10]!` / `mov x29, sp` and close with `ldp x29, x30, [sp], #0x10` / `ret`.', '*': 'Functions open with `push {r4-r7, lr}` and close with `pop {r4-r7, pc}`.' },
      { a32: 'GBA games run hot code as A32 copied to the fast work RAM at 0x03000000; BIOS calls are `swi 0x060000` (A32) or `swi 6` (Thumb).', thumb: 'GBA BIOS calls: `swi 6` (divide), `swi 0x0B` (copy)…', a64: 'Calls into other libraries go through PLT stubs (`adrp x16, …` / `ldr x17, [x16, …]` / `br x17`); here they carry the imported names.' },
    ],
  },
  syntax: { a32: ['push {lr} · bx lr · ldr r0, [r1, r2, lsl #2]', 'addeq r0, r0, #0x1 · vldr s0, [r1, #0x4]'], thumb: ['push {r4, lr} · ldr r0, [pc, #0x10] @ 0x00000014', 'bl 0x08000120 · bx r0'], thumb2: ['push.w {r4, r5, r6, r7, r8, lr} · it eq', 'tbb [pc, r0] · ldr.w r0, [r1, r2, lsl #2]'], a64: ['stp x29, x30, [sp, #-0x10]! · ret', 'ldr w2, [x1, x0, lsl #2] · csel x0, x1, x2, eq'] },
  syntaxNote: 'UAL syntax in lower case, as LLVM writes it; 0x numbers.',
  source: { a64: 'ARM Architecture Reference Manual for A-profile (ARMv8-A); AAPCS64.', '*': 'ARM Architecture Reference Manual ARMv7-A/R; AAPCS; the GBA: GBATEK (Martin Korth).' },
};
