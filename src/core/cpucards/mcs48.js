// CPU card (D215): Intel 8048 (MCS-48) and UPI-41 / 42. Facts from the Intel MCS-48 Family of Single Chip
// Microcomputers User's Manual and the UPI-41A / 42 user's manual.

export default {
  family: 'mcs48',
  variants: [['mcs48', 'MCS-48', ['mcs48']], ['upi41', 'UPI-41 / 42', ['upi41']]],
  name: { mcs48: 'Intel 8048 (MCS-48)', upi41: 'Intel 8041 / 8042 (UPI-41 / 42)' },
  bits: '8-bit',
  intro: {
    mcs48: '1976: 8035 / 8039 / 8048 / 8049 / 8748… — sound CPUs and MCUs of arcade boards (Konami, Nintendo, Taito), the Odyssey² / Videopac, synthesizers.',
    upi41: 'The MCS-48 as a peripheral of another CPU (8041 / 8042 / 8741 / 8742): a data bus buffer instead of the external bus. Protection MCUs, and the PC keyboard controller.',
  },
  registersNote: 'R0–R7 are RAM: bank 0 at 0x00–0x07, bank 1 at 0x18–0x1F (`sel rb0` / `sel rb1`). Only R0 and R1 can point (`@r0`).',
  registers: [
    ['A', '8', '**accumulator**: all arithmetic, I/O, table reads'],
    ['R0 R1', '8', 'pointers into the internal RAM (`mov a,@r0`) or the external (`movx a,@r0`)'],
    ['R2–R7', '8', 'general; `djnz r2,…` loops'],
    ['PC', '12', 'program counter: 4 KB, bit 11 from the memory bank (`sel mb0` / `sel mb1`) on `jmp` and `call`'],
    ['PSW', '8', 'flags, the register bank, the stack pointer (3 bits)'],
    ['stack', '8 × 2 bytes', 'in RAM 0x08–0x17: the PC and the top of the PSW; `ret` / `retr` (with the PSW)'],
    ['T', '8', 'timer / event counter (`mov t,a`, `strt t`); its overflow interrupts at 0x007'],
    ['F0 F1', '1', 'user flags (`jf0`, `cpl f0`)'],
    { name: 'DBBIN DBBOUT', size: '8', role: 'the data bus buffer the host CPU reads and writes: `in a,dbb`, `out dbb,a`', only: ['upi41'] },
    { name: 'STS', size: '4 + 4', role: 'status the host reads: IBF / OBF (`jnibf`, `jobf`) and 4 bits the program sets (`mov sts,a`)', only: ['upi41'] },
  ],
  flags: [['CY', '7'], ['AC', '6'], ['F0', '5'], ['BS', '4'], ['1', '3', true], ['SP', '2–0']],
  flagsNote: 'BS: the register bank. SP: the stack level, 0–7.',
  short: [
    ['Data', '8-bit'],
    ['Addresses', 'program 4 KB (two banks of 2 KB); internal RAM 64–256 bytes; external RAM 256 bytes through `movx`'],
    ['Instructions', '1 or 2 bytes'],
  ],
  memory: [
    ['0x000', '**reset**'],
    ['0x003', '**external interrupt** (`en i`); the UPI-41: the host wrote the buffer (IBF)'],
    ['0x007', '**timer** interrupt'],
  ],
  watch: [
    'Conditional jumps (`jz`, `jb0`, `djnz`) stay in the 256-byte page of their operand.',
    '`jmp` / `call` take bit 11 from the bank `sel mb0` / `sel mb1` chose — followed from the start of decoding, else the bank of the instruction.',
    '`movp a,@a` reads a table in the current page; `movp3 a,@a` in page 3; `jmpp @a` jumps through a table in the page.',
  ],
  habits: {
    title: { mcs48: 'In MCS-48 programs', upi41: 'In UPI-41 programs' },
    items: [
      'Tables live in the same 256-byte page as the code that reads them with `movp`.',
      { mcs48: 'A sound CPU gets its command through a port (`in a,p1`, `ins a,bus`) and loops on it.', upi41: 'The main loop waits for the host (`jnibf`), reads a command with `in a,dbb` and answers with `out dbb,a`.' },
    ],
  },
  syntax: { mcs48: ['mov a,#0x12 · jmp 0x123 · jb0 0x045', 'djnz r0,0x045 · movx a,@r0 · movp a,@a'], upi41: ['mov a,#0x12 · in a,dbb · out dbb,a', 'mov sts,a · jobf 0x045 · movp a,@a'] },
  syntaxNote: 'Intel syntax in lower case, 0x numbers.',
  source: { mcs48: 'Intel MCS-48 Family of Single Chip Microcomputers User\'s Manual.', upi41: 'Intel UPI-41A / 41AH / 42 / 42AH user\'s manual; MCS-48 User\'s Manual.' },
};
