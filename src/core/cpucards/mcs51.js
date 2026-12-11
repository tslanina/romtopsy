// CPU card (D215): Intel 8051 (MCS-51). Facts from the Intel MCS-51 Microcontroller Family User's Manual.

export default {
  family: 'mcs51',
  cpus: ['mcs51'],
  name: 'Intel 8051 (MCS-51)',
  bits: '8-bit',
  intro: '1980: 8031 / 8051 / 8751, 8032 / 8052, and the many derivatives (80C51, Atmel AT89, Dallas DS5002FP…). Protection and sound MCUs of arcade boards, fruit machines, embedded firmware of every kind.',
  registersNote: 'Three separate memories: code (`movc`), the internal RAM with the SFRs, and the external data (`movx`).',
  registers: [
    ['A (ACC)', '8', '**accumulator**; also SFR 0xE0'],
    ['B', '8', 'the second operand and result of `mul ab` / `div ab`'],
    ['R0–R7', '8', 'one of four banks at 0x00–0x1F (RS1 / RS0 in PSW); **R0 R1** point (`mov a,@r0`)'],
    ['DPTR', '16', '**data pointer** (DPH:DPL): `movx a,@dptr`, `movc a,@a+dptr`, `jmp @a+dptr`'],
    ['SP', '8', '**stack pointer** in the internal RAM — the stack grows **up**, from 0x07 after reset'],
    ['PC', '16', 'program counter'],
    ['PSW', '8', 'flags (below) and the register bank'],
    ['SFRs', '8', 'at 0x80–0xFF by direct address: ports P0–P3, timers TCON / TMOD / TH0 / TL0…, SCON / SBUF, IE, IP — by name here'],
  ],
  flags: [['CY', '7'], ['AC', '6'], ['F0', '5'], ['RS1', '4'], ['RS0', '3'], ['OV', '2'], ['F1', '1'], ['P', '0']],
  flagsNote: 'P: the parity of A, always up to date. RS1 / RS0: the register bank.',
  short: [
    ['Data', '8-bit; bit instructions on 128 bits of RAM (0x20–0x2F) and on the SFRs at multiples of 8'],
    ['Addresses', 'code 64 KB, external data 64 KB, internal RAM 128 bytes (8052: 256, the upper half only indirect)'],
    ['Byte order', 'big-endian addresses in the instructions (`ljmp 0x1234` = 02 12 34)'],
    ['Instructions', '1–3 bytes'],
  ],
  memory: [
    ['0x0000', '**reset**'],
    ['0x0003', 'external interrupt 0'],
    ['0x000B', 'timer 0'],
    ['0x0013', 'external interrupt 1'],
    ['0x001B', 'timer 1'],
    ['0x0023', 'serial port'],
    ['0x002B', 'timer 2 (8052)'],
  ],
  watch: [
    '`mov 0x30,a` is internal RAM, `mov p1,#0xFF` an SFR: the same direct addressing, below and above 0x80.',
    'On the 8052, 0x80–0xFF holds both the SFRs (direct) and upper RAM (`@r0` indirect).',
    '`ajmp` / `acall` reach only the 2 KB page they are in: here shown as the address they reach.',
    '`setb 0x24.3` is bit 3 of RAM byte 0x24 (bit address 0x23). 0xA5 is not an instruction.',
  ],
  habits: {
    title: 'In 8051 programs',
    items: [
      'Tables right after the code that reads them: `mov dptr,#tab` / `movc a,@a+dptr`, or `movc a,@a+pc`.',
      'Switches: `mov dptr,#tab` / `rl a` / `jmp @a+dptr` over a table of `ajmp`s.',
    ],
  },
  syntax: ['mov a, #0x12 · mov 0x30, a · mov p1, #0xFF', 'clr tr0 · setb 0x24.3 · movx a, @dptr · jmp @a+dptr'],
  syntaxNote: 'Intel ASM51 syntax in lower case; SFRs and their bits by name.',
  source: 'Intel MCS-51 Microcontroller Family User\'s Manual.',
};
