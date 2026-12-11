// CPU card (D215): Ford 8061 / 8065. Facts from the Ford EEC-IV Software Manual (ch. 2: architecture and memory
// allocations, ch. 3: address modes and instructions).

const ALL65 = ['eec8065', 'eec8065-4x64', 'eec8065-2x56', 'eec8065-2x56r'];

export default {
  family: 'eec',
  variants: [['8061', '8061', ['eec8061']], ['8065', '8065', ALL65]],
  name: { 8061: 'Ford 8061', 8065: 'Ford 8065' },
  bits: '16-bit',
  intro: {
    8061: 'Ford\'s own engine controller CPU: EEC-IV (from 1983). Related to the Intel 8096, but not the same instruction set. The 8065 (EEC-V) is its banked successor.',
    8065: 'Ford\'s own engine controller CPU: EEC-V and late EEC-IV (1990s–2000s). The 8061 (EEC-IV, 1983) is its smaller original. Related to the Intel 8096, but not the same instruction set.',
  },
  registersNote: 'The registers are memory: `R42` is the byte at 0x42, a word register is an even address and the next one.',
  registers: [
    ['R0', 'word', '**always 0** — `[R0+0x1234]` is an absolute address, `cmpb R0,…` compares with 0'],
    [{ 8061: 'R2–RF', 8065: 'R2–R1F' }, 'bytes', 'special function registers: I/O ports, HSI / HSO timers, A/D, interrupt mask and pending, watchdog'],
    [{ 8061: 'R10', 8065: 'R20' }, 'word', '**stack pointer** (push / pop / call / ret), grows down'],
    { name: 'R22', size: 'word', role: 'second stack pointer: the `…alt` instructions (`pushalt`, `callalt`, `retalt`)', only: ['8065'] },
    [{ 8061: 'R12–RFF', 8065: 'R24–RFF' }, { 8061: '238 bytes', 8065: '220 bytes' }, 'register file: the program\'s variables, pointers, counters — no code runs from it'],
    { name: '0x100–0x3FF', size: '3 × 256', role: 'RAM banks 1–3: `bank0`–`bank3` pick the one direct addresses reach', only: ['8065'] },
    ['PC', { 8061: '16', 8065: '16 + 4' }, { 8061: 'program counter', 8065: 'program counter; the bank of the code is in the PSW' }],
    ['PSW', 'word', { 8061: 'flags and interrupt enable (bit 15) — `pushp` / `popp`', 8065: 'flags, interrupt enable (bit 15), RAM bank (bits 8–9), code bank (4 bits) — `pushp` / `popp`' }],
  ],
  flags: [['Z', 'zero'], ['N', 'neg'], ['V', 'ovf'], ['VT', 'trap'], ['C', 'carry'], ['ST', 'sticky'], ['I', 'bit 15']],
  flagsNote: 'VT stays set after an overflow until tested (`jvt`); ST is set when a right shift drops a 1 (for rounding). I: interrupts on.',
  short: [
    ['Data', '16-bit: bytes, words and double words (multiply and divide 16 × 16 → 32, signed with `sml…` / `sdiv…`)'],
    ['Addresses', { 8061: '16-bit: 64 KB', 8065: '16-bit within a 64 KB bank; 4 bank bits → up to 1 MB (16 banks), usually 256 KB' }],
    ['Bus', 'MBus: 8 bits, address and data multiplexed, to Ford\'s custom memory and I/O chips'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–7 bytes; ALU operations with 2 or 3 operands, any register an accumulator; 4 address modes'],
    ['Clock', '5–18 MHz input, the CPU at one third of it'],
  ],
  memory: [
    [{ 8061: '0x0000–0x00FF', 8065: '0x0000–0x03FF' }, { 8061: 'registers (on chip): SFRs, stack pointer, register file', 8065: 'registers (on chip): SFRs, stack pointers, register file, RAM banks 0–3' }],
    [{ 8061: '0x0100–0x1FFF', 8065: '0x0400–0x1FFF' }, 'external RAM and I/O'],
    [{ 8061: '0x2000', 8065: '0x82000' }, { 8061: '**reset** (`nop` / `di` there by custom)', 8065: '**reset**: bank 8, address 0x2000' }],
    [{ 8061: '0x2010–0x201F', 8065: '0x2010–0x205F' }, { 8061: '**8 interrupt vectors** (words)', 8065: '**40 interrupt vectors** (words), the same place in every bank' }],
    ['0x2000–0xFFFF', { 8061: 'program and calibration (ROM)', 8065: 'program and calibration (ROM / flash), in each bank' }],
  ],
  memoryNote: {
    8061: 'Here: a 56 KB dump starts at 0x2000 (Base 0x2000).',
    8065: 'Here: 112 KB dumps are banks 1 and 8 of 56 KB from 0x2000 (or 8, 1), 256 KB dumps banks 0, 1, 8, 9; addresses show as bank and address: `0x82000`.',
  },
  watch: [
    '`skip` jumps over the next byte: a 2-byte instruction may hide behind it.',
    { 8065: '`rombank 8` is a prefix: the next instruction\'s call or jump goes to bank 8 (`call 0x87C70` from bank 1).' },
    'Constants written after a `call`: the routine reads them through its return address and skips them (*arguments of the call* rows).',
    'Stores write their last operand: `stw R3a,[R20+0x04]` puts R3a in memory.',
    'A short index is signed: `[R74-0x22]`.',
  ],
  habits: {
    title: 'In EEC programs',
    items: [
      'The calibration is reached through base registers, often `Rf0`–`Rfe`: `ad3w R38,Rfc,0x0122` before a lookup call (Tables → *maps*).',
      'Curves ("functions") are x, y pairs with x falling to its smallest value; 2D tables are bare bytes, their columns passed to the lookup routine.',
      { 8065: 'EEC-V passes a map\'s address in the bytes after the call, often a base register (top 3 bits) and an offset.' },
      'A background loop runs lists of routine addresses; interrupts (HSI / HSO) do the time-critical work.',
    ],
  },
  syntax: ['ldw R42,[R74-0x22] · ldw R1a,[R14++] · ad3w R42,Rf0,0x01E2', 'jb B3,R30,0x20D0 · sml2w R30,R34 · djnz R36,0x2010'],
  syntaxNote: 'As in SAD listings, with 0x numbers: destination first, `[R74-0x22]` indexed, `[R14++]` auto-increment.',
  source: 'Ford EEC-IV Software Manual (Ford Electronics Division), chapters 2, 3 and 11.',
};
