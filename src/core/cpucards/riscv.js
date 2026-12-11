// CPU card (D215): RISC-V — RV32, RV32 for microcontrollers, RV64. Facts from the RISC-V Instruction Set Manual
// (unprivileged and privileged), the RISC-V ABI and the Zc (code size) extension.

export default {
  family: 'riscv',
  variants: [['rv32', 'RV32', ['riscv32']], ['mcu', 'RV32 MCU', ['riscv32-mcu']], ['rv64', 'RV64', ['riscv64']]],
  name: { rv32: 'RISC-V RV32', mcu: 'RISC-V RV32 (microcontrollers)', rv64: 'RISC-V RV64' },
  bits: { rv64: '64-bit', '*': '32-bit' },
  intro: {
    rv32: 'The open instruction set (2010s), 32-bit, with the usual extensions (IMAFDC, bit manipulation): cores in SoCs, FPGA soft CPUs, controllers.',
    mcu: 'RV32 as microcontrollers have it: no double precision, and in its encodings the push / pop and table jump instructions of Zcmp / Zcmt. ESP32-C / -H / -P, CH32V, GD32VF103.',
    rv64: 'The 64-bit RISC-V: Linux boards (SiFive, StarFive, Allwinner D1, Kendryte K210), application processors.',
  },
  registersNote: 'No flag register: branches compare two registers (`blt a0, a1, …`), `slt` writes 0 or 1.',
  registers: [
    ['zero (x0)', { rv64: '64', '*': '32' }, '**always 0**: `mv` is `addi rd, rs, 0`, `j` is `jal zero, …`'],
    ['ra (x1)', '', '**return address**: `jal` / `call` put it here, `ret` (`jalr zero, 0(ra)`) returns'],
    ['sp (x2)', '', '**stack pointer**, 16-byte aligned, grows down'],
    ['gp (x3)', '', 'global pointer: `lw a0, -0x7F0(gp)` reaches globals in one instruction'],
    ['tp (x4)', '', 'thread pointer'],
    ['t0–t6', '', 'temporaries (x5–x7, x28–x31)'],
    ['s0 / fp (x8)', '', 'saved; the frame pointer when there is one'],
    ['s1–s11', '', 'saved across calls (x9, x18–x27)'],
    ['a0–a7', '', 'arguments (x10–x17); a0 / a1 also the return value'],
    ['pc', '', 'program counter — not a general register; `auipc` reads it'],
    { name: 'f0–f31', size: { rv64: '64', mcu: '32', '*': '64' }, role: { mcu: 'single-precision floats (F), if the chip has them', '*': 'floating point (F / D): fa0–fa7 arguments, fs0–fs11 saved' } },
    ['CSRs', '', 'control and status: `mstatus`, `mtvec` (trap vector), `mepc`, `mcause`, `cycle`… by name; `csrr` / `csrw`'],
  ],
  short: [
    ['Data', { rv64: '64-bit; `…w` instructions work on 32 bits and sign-extend', '*': '32-bit' }],
    ['Addresses', { rv64: '64-bit (48 bits shown here)', '*': '32-bit' }],
    ['Byte order', 'little-endian'],
    ['Instructions', '32 bits, or 16 with C (compressed): the low two bits tell (11 = 32-bit)'],
  ],
  memory: [
    ['reset', 'the chip decides: boot ROM or flash (ESP32-C3: ROM at 0x40000000, the flash mapped at 0x42000000)'],
    ['mtvec', 'traps and interrupts: one handler, or a table of jumps (vectored mode)'],
  ],
  memoryNote: 'Here: Identify reads ESP32 images (segments and their addresses); otherwise set the Base of the flash or ROM.',
  watch: [
    '`auipc a0, 0x1` followed by `addi`, a load, a store or `jalr` on a0 forms an address: shown on the `auipc` line.',
    'Compressed instructions are shown as the instruction they expand to (`c.addi` → `addi`).',
    '`li`, `la`, `call` are pairs in the code; the pseudo-instructions shown are the single-instruction ones.',
    { mcu: '`cm.push {ra, s0-s1}, -16` saves registers and lowers sp in one 16-bit instruction; `cm.popret` restores and returns.' },
  ],
  habits: {
    title: 'In RISC-V programs',
    items: [
      { rv64: 'GCC functions open with `addi sp, sp, -0x20` / `sd ra, 0x18(sp)` and close with `ld ra, 0x18(sp)` / `ret`.', mcu: 'Functions open with `cm.push` or `addi sp, sp, -0x10` / `sw ra, 0xc(sp)`; switches through `cm.jt` table jumps.', '*': 'GCC functions open with `addi sp, sp, -0x10` / `sw ra, 0xc(sp)` and close with `lw ra, 0xc(sp)` / `ret`.' },
      'Tables as `lui` / `addi` (or `auipc`) of the base, `slli` of the index, `add` and a load (Tables).',
    ],
  },
  syntax: { rv64: ['addi sp, sp, -0x10 · ld ra, 0x8(sp) · ret', 'auipc a0, 0x1 · addiw a0, a0, 0x1 · csrr a0, mhartid'], mcu: ['addi sp, sp, -0x10 · cm.push {ra, s0-s1}, -16', 'cm.popret {ra, s0}, 16 · csrr a0, mcause'], '*': ['addi sp, sp, -0x10 · lw ra, 0xc(sp) · ret', 'auipc a0, 0x1 · csrr a0, mcause · beqz a0, 0x80000010'] },
  syntaxNote: 'LLVM syntax with the ABI register names, 0x numbers.',
  source: 'The RISC-V Instruction Set Manual (unprivileged and privileged); RISC-V ABIs; Zc extensions.',
};
