// CPU card (D215): Inmos transputer / ST20. Facts from the Inmos Transputer Instruction Set (a compiler writer's guide),
// the IMS T805 data sheet and the ST20-C2 / C4 core instruction set manual.

export default {
  family: 'transputer',
  cpus: ['transputer'],
  name: 'Inmos transputer / ST20',
  bits: '32-bit',
  intro: 'Inmos\'s parallel computers on a chip (1985): T414 / T425 / T400, T800 / T805 with an FPU; SGS-Thomson\'s ST20-C2 / C4 (1990s–2000s) in set-top box chips. A stack machine with one-byte instructions.',
  registersNote: 'No general registers: three form an evaluation stack, and the local variables are words of the workspace in memory.',
  registers: [
    ['A B C', '32', '**evaluation stack** (Areg, Breg, Creg): a load pushes, an operation takes A and B; the stack is lost on a call'],
    ['Wptr', '32', '**workspace pointer**: locals at `ldl n` = Wptr + 4n; `ajw` moves it (the stack frame)'],
    ['Iptr', '32', 'instruction pointer'],
    ['Oreg', '32', 'operand register: `pfix` / `nfix` prefixes build long operands four bits at a time'],
    ['FA FB FC', '64', 'the floating point stack (T800 / T805, ST20-C4: no)'],
    ['queues, timers', '32', 'process scheduler: front / back pointers of the two priority queues, two timers'],
  ],
  flags: [['Error', ''], ['HaltOnError', '']],
  flagsNote: 'No condition flags: compares leave 1 or 0 in A (`gt`), `cj` jumps when A is 0.',
  short: [
    ['Data', '32-bit words (T4, T8, ST20)'],
    ['Addresses', '32-bit, signed: memory starts at 0x80000000 (MostNeg), the on-chip RAM first'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1 byte: 4 bits of function, 4 of data; prefixes before it; `opr` for the rest (shown as one instruction)'],
  ],
  memory: [
    ['0x80000000', 'on-chip RAM (MostNeg); the reserved words of the links and events first'],
    ['0x7FFFFFFE', '**boot from ROM**: the last two bytes, a jump back into the ROM'],
  ],
  memoryNote: 'Here: a ROM booting from 0x7FFFFFFE ends at 0x7FFFFFFF (Base = 0x80000000 − size); an ST20 update file carries its boot code (`ldc` address; `gcall`) at the end, the image at the 64 KB boundary below.',
  watch: [
    'A prefix chain is shown as one instruction: `ldc 0x987` for `29 28 47`.',
    'Before `ldpi` or `lend` the `ldc` line shows the address they form (`ldc 0x10 ; 0x7FFFFF18`).',
    '`cj` jumps when A is **zero** (false); `j` always jumps — and is also a scheduling point.',
    'Every byte decodes (fill 0xFF is `outword`): data inside code looks like code.',
  ],
  habits: {
    title: 'In ST20 firmware',
    items: [
      'Compiled C: `ajw -n` opens a function, `ajw n` / `ret` close it; arguments are the words above the return address in the workspace.',
      'Addresses of tables and strings as `ldc offset` / `ldpi` (relative to the instruction).',
    ],
  },
  syntax: ['ldc 0x987 · ldlp 0x6 · stl 0x8 · eqc 0x40', 'ldc 0x10 ; 0x7FFFFF18 · call 0x00001002 · fpuabs'],
  syntaxNote: 'Inmos mnemonics in lower case, 0x numbers.',
  source: 'Inmos Transputer Instruction Set (a compiler writer\'s guide); IMS T805 data sheet; ST20-C2 / C4 Core Instruction Set Reference Manual.',
};
