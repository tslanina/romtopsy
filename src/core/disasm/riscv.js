// RISC-V disassembler (D92): RV32 / RV64 with I, M, A, F, D, C, Zicsr, Zifencei and the privileged instructions.
// Encodings from "The RISC-V Instruction Set Manual" (volume I: unprivileged ISA, the RV32/64G listings and the RVC
// tables; volume II: privileged ISA, the CSR listing). Syntax as the usual disassemblers print it: ABI register
// names, the common pseudo-instructions (li, mv, nop, not, neg, ret, j, beqz, csrr, rdcycle ...), compressed
// instructions shown as the instruction they expand to (c.addi a0, 1 -> addi a0, a0, 0x1), the rounding mode only
// when it is not dyn, numbers in the 0x convention (D59). Branch and jump operands are absolute addresses.
// auipc followed by addi / a load / a store / jalr on the same register shows the address they form.

import { hx, shx, dataBytes } from './format.js';

const X = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7',
  's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6'];
const F = ['ft0', 'ft1', 'ft2', 'ft3', 'ft4', 'ft5', 'ft6', 'ft7', 'fs0', 'fs1', 'fa0', 'fa1', 'fa2', 'fa3', 'fa4', 'fa5',
  'fa6', 'fa7', 'fs2', 'fs3', 'fs4', 'fs5', 'fs6', 'fs7', 'fs8', 'fs9', 'fs10', 'fs11', 'ft8', 'ft9', 'ft10', 'ft11'];
const RM = ['rne', 'rtz', 'rdn', 'rup', 'rmm', null, null, 'dyn'];

// ---- control and status registers (privileged ISA, chapter 2.2) ----------------------------------------------
const CSR = new Map([
  [0x001, 'fflags'], [0x002, 'frm'], [0x003, 'fcsr'],
  // vector (V) and table jump (Zcmt) CSRs: unprivileged ISA 20240411, chapters 31 and 27.14
  [0x008, 'vstart'], [0x009, 'vxsat'], [0x00a, 'vxrm'], [0x00f, 'vcsr'], [0xc20, 'vl'], [0xc21, 'vtype'], [0xc22, 'vlenb'],
  [0x017, 'jvt'],
  [0xc00, 'cycle'], [0xc01, 'time'], [0xc02, 'instret'],
  [0x100, 'sstatus'], [0x104, 'sie'], [0x105, 'stvec'], [0x106, 'scounteren'], [0x10a, 'senvcfg'],
  [0x140, 'sscratch'], [0x141, 'sepc'], [0x142, 'scause'], [0x143, 'stval'], [0x144, 'sip'], [0x180, 'satp'],
  [0x5a8, 'scontext'],
  [0x600, 'hstatus'], [0x602, 'hedeleg'], [0x603, 'hideleg'], [0x604, 'hie'], [0x606, 'hcounteren'], [0x607, 'hgeie'],
  [0x643, 'htval'], [0x644, 'hip'], [0x645, 'hvip'], [0x64a, 'htinst'], [0xe12, 'hgeip'], [0x60a, 'henvcfg'],
  [0x680, 'hgatp'], [0x6a8, 'hcontext'], [0x605, 'htimedelta'],
  [0x200, 'vsstatus'], [0x204, 'vsie'], [0x205, 'vstvec'], [0x240, 'vsscratch'], [0x241, 'vsepc'], [0x242, 'vscause'],
  [0x243, 'vstval'], [0x244, 'vsip'], [0x280, 'vsatp'],
  [0xf11, 'mvendorid'], [0xf12, 'marchid'], [0xf13, 'mimpid'], [0xf14, 'mhartid'], [0xf15, 'mconfigptr'],
  [0x300, 'mstatus'], [0x301, 'misa'], [0x302, 'medeleg'], [0x303, 'mideleg'], [0x304, 'mie'], [0x305, 'mtvec'],
  [0x306, 'mcounteren'], [0x30a, 'menvcfg'], [0x340, 'mscratch'], [0x341, 'mepc'], [0x342, 'mcause'],
  [0x343, 'mtval'], [0x344, 'mip'], [0x34a, 'mtinst'], [0x34b, 'mtval2'], [0x747, 'mseccfg'],
  [0xb00, 'mcycle'], [0xb02, 'minstret'], [0x320, 'mcountinhibit'],
  [0x7a0, 'tselect'], [0x7a1, 'tdata1'], [0x7a2, 'tdata2'], [0x7a3, 'tdata3'], [0x7a8, 'mcontext'],
  [0x7b0, 'dcsr'], [0x7b1, 'dpc'], [0x7b2, 'dscratch0'], [0x7b3, 'dscratch1'],
]);
// RV32 only: the upper halves
const CSR32 = new Map([
  [0xc80, 'cycleh'], [0xc81, 'timeh'], [0xc82, 'instreth'], [0x310, 'mstatush'], [0x31a, 'menvcfgh'],
  [0x757, 'mseccfgh'], [0xb80, 'mcycleh'], [0xb82, 'minstreth'], [0x615, 'htimedeltah'], [0x61a, 'henvcfgh'],
]);
for (let n = 3; n <= 31; n++) {
  CSR.set(0xc00 + n, `hpmcounter${n}`); CSR32.set(0xc80 + n, `hpmcounter${n}h`);
  CSR.set(0xb00 + n, `mhpmcounter${n}`); CSR32.set(0xb80 + n, `mhpmcounter${n}h`);
  CSR.set(0x320 + n, `mhpmevent${n}`);
}
for (let n = 0; n < 16; n++) (n & 1 ? CSR32 : CSR).set(0x3a0 + n, `pmpcfg${n}`);
for (let n = 0; n < 64; n++) CSR.set(0x3b0 + n, `pmpaddr${n}`);

export const csrName = (v, xlen) => CSR.get(v) ?? (xlen === 32 ? CSR32.get(v) : undefined) ?? hx(v, 1);

// ---- helpers ---------------------------------------------------------------------------------------------------
const bits = (w, hi, lo) => (w >>> lo) & ((2 ** (hi - lo + 1)) - 1);
const bit = (w, n) => (w >>> n) & 1;
const sext = (v, n) => (v & (2 ** (n - 1)) ? v - 2 ** n : v);
const imm = (v) => shx(v, 1);
const mem = (off, base) => `${imm(off)}(${X[base]})`;

/**
 * @param {32|64} xlen
 * @param {{ mcu?: boolean }} opts mcu: an embedded profile without D, whose c.fsdsp encoding space carries Zcmp
 *   (cm.push / cm.pop ...) and Zcmt (cm.jt / cm.jalt) instead (the spec: incompatible with Zcd)
 */
function make(xlen, { mcu = false } = {}) {
  const MOD = xlen === 32 ? 2 ** 32 : 2 ** 48;
  const hasD = !mcu;
  const at = (pc, off) => (((pc + off) % MOD) + MOD) % MOD;
  const addr = (t) => hx(t, 8);
  const ins = (len, mn, ops = '', extra = {}) => ({ len, mn, ops, ...extra });

  // ---- formatting shared by the 32-bit and the compressed forms ----
  function opImm(len, f3, rd, rs1, v, w = false) {
    const n = (s) => ins(len, s, `${X[rd]}, ${X[rs1]}, ${imm(v)}`);
    if (w) return f3 === 0 && v === 0 ? ins(len, 'sext.w', `${X[rd]}, ${X[rs1]}`) : n('addiw');
    switch (f3) {
      case 0:
        if (rd === 0 && rs1 === 0 && v === 0) return ins(len, 'nop');
        if (rs1 === 0) return ins(len, 'li', `${X[rd]}, ${imm(v)}`);
        if (v === 0) return ins(len, 'mv', `${X[rd]}, ${X[rs1]}`);
        return n('addi');
      case 2: return n('slti');
      case 3: return v === 1 ? ins(len, 'seqz', `${X[rd]}, ${X[rs1]}`) : n('sltiu');
      case 4: return v === -1 ? ins(len, 'not', `${X[rd]}, ${X[rs1]}`) : n('xori');
      case 6: return n('ori');
      case 7: return v === 255 ? ins(len, 'zext.b', `${X[rd]}, ${X[rs1]}`) : n('andi');
      default: return null;
    }
  }
  const shiftImm = (len, name, rd, rs1, sh) => ins(len, name, `${X[rd]}, ${X[rs1]}, ${hx(sh, 1)}`);

  function opReg(len, name, rd, rs1, rs2) {
    if (rs1 === 0 && name === 'sub') return ins(len, 'neg', `${X[rd]}, ${X[rs2]}`);
    if (rs1 === 0 && name === 'subw') return ins(len, 'negw', `${X[rd]}, ${X[rs2]}`);
    if (rs1 === 0 && name === 'sltu') return ins(len, 'snez', `${X[rd]}, ${X[rs2]}`);
    if (rs2 === 0 && name === 'slt') return ins(len, 'sltz', `${X[rd]}, ${X[rs1]}`);
    if (rs1 === 0 && name === 'slt') return ins(len, 'sgtz', `${X[rd]}, ${X[rs2]}`);
    return ins(len, name, `${X[rd]}, ${X[rs1]}, ${X[rs2]}`);
  }

  const BR = ['beq', 'bne', null, null, 'blt', 'bge', 'bltu', 'bgeu'];
  function branch(len, f3, rs1, rs2, t) {
    const name = BR[f3];
    if (!name) return null;
    const r = { target: t, kind: 'branch' };
    if (rs2 === 0 && f3 <= 1) return ins(len, `${name}z`, `${X[rs1]}, ${addr(t)}`, r);
    // (both registers zero: blt -> bltz, bge -> blez, as llvm-mc prints them)
    if (rs2 === 0 && f3 === 4) return ins(len, 'bltz', `${X[rs1]}, ${addr(t)}`, r);
    if (rs1 === 0 && f3 === 4) return ins(len, 'bgtz', `${X[rs2]}, ${addr(t)}`, r);
    if (rs1 === 0 && f3 === 5) return ins(len, 'blez', `${X[rs2]}, ${addr(t)}`, r);
    if (rs2 === 0 && f3 === 5) return ins(len, 'bgez', `${X[rs1]}, ${addr(t)}`, r);
    return ins(len, name, `${X[rs1]}, ${X[rs2]}, ${addr(t)}`, r);
  }
  function jal(len, rd, t) {
    if (rd === 0) return ins(len, 'j', addr(t), { target: t, kind: 'jump' });
    if (rd === 1) return ins(len, 'jal', addr(t), { target: t, kind: 'call' });
    return ins(len, 'jal', `${X[rd]}, ${addr(t)}`, { target: t, kind: 'call' });
  }
  function jalr(len, rd, rs1, v) {
    if (rd === 0 && rs1 === 1 && v === 0) return ins(len, 'ret', '', { kind: 'return' });
    if (rd === 0 && v === 0) return ins(len, 'jr', X[rs1], { kind: 'jump' });
    if (rd === 1 && v === 0) return ins(len, 'jalr', X[rs1], { kind: 'call' });
    if (rd === 0) return ins(len, 'jr', mem(v, rs1), { kind: 'jump' });
    if (rd === 1) return ins(len, 'jalr', mem(v, rs1), { kind: 'call' });
    return ins(len, 'jalr', `${X[rd]}, ${v ? mem(v, rs1) : X[rs1]}`, { kind: 'call' });
  }

  // ---- 32-bit instructions ----
  const LOADS = ['lb', 'lh', 'lw', 'ld', 'lbu', 'lhu', 'lwu', null];
  const STORES = ['sb', 'sh', 'sw', 'sd'];
  // key: funct7 << 3 | funct3
  const op = (list) => Object.fromEntries(list.map(([f7, f3, n]) => [(f7 << 3) | f3, n]));
  const OP = op([
    [0x00, 0, 'add'], [0x00, 1, 'sll'], [0x00, 2, 'slt'], [0x00, 3, 'sltu'], [0x00, 4, 'xor'], [0x00, 5, 'srl'], [0x00, 6, 'or'], [0x00, 7, 'and'],
    [0x20, 0, 'sub'], [0x20, 5, 'sra'],
    [0x01, 0, 'mul'], [0x01, 1, 'mulh'], [0x01, 2, 'mulhsu'], [0x01, 3, 'mulhu'], [0x01, 4, 'div'], [0x01, 5, 'divu'], [0x01, 6, 'rem'], [0x01, 7, 'remu'],
    [0x10, 2, 'sh1add'], [0x10, 4, 'sh2add'], [0x10, 6, 'sh3add'], // Zba
    [0x20, 7, 'andn'], [0x20, 6, 'orn'], [0x20, 4, 'xnor'], [0x05, 4, 'min'], [0x05, 5, 'minu'], [0x05, 6, 'max'], [0x05, 7, 'maxu'],
    [0x30, 1, 'rol'], [0x30, 5, 'ror'], // Zbb
    [0x24, 1, 'bclr'], [0x24, 5, 'bext'], [0x34, 1, 'binv'], [0x14, 1, 'bset'], // Zbs
  ]);
  const OP32 = op([
    [0x00, 0, 'addw'], [0x00, 1, 'sllw'], [0x00, 5, 'srlw'], [0x20, 0, 'subw'], [0x20, 5, 'sraw'],
    [0x01, 0, 'mulw'], [0x01, 4, 'divw'], [0x01, 5, 'divuw'], [0x01, 6, 'remw'], [0x01, 7, 'remuw'],
    [0x04, 0, 'add.uw'], [0x10, 2, 'sh1add.uw'], [0x10, 4, 'sh2add.uw'], [0x10, 6, 'sh3add.uw'], // Zba
    [0x30, 1, 'rolw'], [0x30, 5, 'rorw'], // Zbb
  ]);
  const AMO = { 0x00: 'amoadd', 0x01: 'amoswap', 0x02: 'lr', 0x03: 'sc', 0x04: 'amoxor', 0x08: 'amoor', 0x0c: 'amoand',
    0x10: 'amomin', 0x14: 'amomax', 0x18: 'amominu', 0x1c: 'amomaxu' };
  const FENCE_SET = (v) => (v === 0 ? '0' : ['i', 'o', 'r', 'w'].filter((c, k) => v & (8 >> k)).join(''));

  function csrOp(len, f3, rd, rs1, csrv) {
    const c = csrName(csrv, xlen);
    const isImm = f3 >= 5;
    const src = isImm ? hx(rs1, 1) : X[rs1];
    const kind = f3 & 3; // 1 rw, 2 rs, 3 rc
    if (kind === 2 && !isImm && rs1 === 0) { // read
      const rdname = { cycle: 'rdcycle', time: 'rdtime', instret: 'rdinstret', cycleh: 'rdcycleh', timeh: 'rdtimeh',
        instreth: 'rdinstreth', fcsr: 'frcsr', frm: 'frrm', fflags: 'frflags' }[c];
      if (rdname) return ins(len, rdname, X[rd]);
      return ins(len, 'csrr', `${X[rd]}, ${c}`);
    }
    if (kind === 1) {
      const fp = { fcsr: 'fscsr', frm: 'fsrm', fflags: 'fsflags' }[c];
      if (fp && !(isImm && c === 'fcsr')) {
        const name = isImm ? `${fp}i` : fp;
        return ins(len, name, rd === 0 ? src : `${X[rd]}, ${src}`);
      }
      if (rd === 0) return ins(len, isImm ? 'csrwi' : 'csrw', `${c}, ${src}`);
    }
    if (rd === 0 && kind === 2) return ins(len, isImm ? 'csrsi' : 'csrs', `${c}, ${src}`);
    if (rd === 0 && kind === 3) return ins(len, isImm ? 'csrci' : 'csrc', `${c}, ${src}`);
    const name = ['', 'csrrw', 'csrrs', 'csrrc'][kind] + (isImm ? 'i' : '');
    return ins(len, name, `${X[rd]}, ${c}, ${src}`);
  }

  const FMT = ['s', 'd', 'h'];
  const rmText = (rm) => (rm === 7 ? '' : `, ${RM[rm]}`);
  // conversions that never round (to double from int32 / uint32 / single): compilers write rne there, so the
  // field is shown only when it is not rne (dyn included)
  const rmExact = (rm) => (rm === 0 ? '' : `, ${RM[rm]}`);

  function opFp(w) {
    const f7 = bits(w, 31, 25);
    const rd = bits(w, 11, 7);
    const rs1 = bits(w, 19, 15);
    const rs2 = bits(w, 24, 20);
    const rm = bits(w, 14, 12);
    const fmt = f7 & 3; // 0 single, 1 double, 2 half (Zfh)
    if (fmt === 3 || (fmt === 1 && !hasD)) return null;
    const sfx = FMT[fmt];
    const op = f7 >> 2;
    const rmOk = RM[rm] !== null;
    switch (op) {
      case 0x00: case 0x01: case 0x02: case 0x03: {
        if (!rmOk) return null;
        const name = ['fadd', 'fsub', 'fmul', 'fdiv'][op];
        return ins(4, `${name}.${sfx}`, `${F[rd]}, ${F[rs1]}, ${F[rs2]}${rmText(rm)}`);
      }
      case 0x0b: // fsqrt
        if (rs2 !== 0 || !rmOk) return null;
        return ins(4, `fsqrt.${sfx}`, `${F[rd]}, ${F[rs1]}${rmText(rm)}`);
      case 0x04: { // sign injection
        if (rm > 2) return null;
        if (rs1 === rs2) return ins(4, `${['fmv', 'fneg', 'fabs'][rm]}.${sfx}`, `${F[rd]}, ${F[rs1]}`);
        return ins(4, `${['fsgnj', 'fsgnjn', 'fsgnjx'][rm]}.${sfx}`, `${F[rd]}, ${F[rs1]}, ${F[rs2]}`);
      }
      case 0x05:
        if (rm > 1) return null;
        return ins(4, `${rm ? 'fmax' : 'fmin'}.${sfx}`, `${F[rd]}, ${F[rs1]}, ${F[rs2]}`);
      case 0x08: { // between formats: fmt = destination, rs2 = source (0 s, 1 d, 2 h)
        if (rs2 > 2 || rs2 === fmt || !rmOk || (rs2 === 1 && !hasD)) return null;
        // widening conversions are exact
        const exact = (fmt === 1) || (fmt === 0 && rs2 === 2);
        return ins(4, `fcvt.${sfx}.${FMT[rs2]}`, `${F[rd]}, ${F[rs1]}${exact ? rmExact(rm) : rmText(rm)}`);
      }
      case 0x14:
        if (rm > 2) return null;
        return ins(4, `${['fle', 'flt', 'feq'][rm]}.${sfx}`, `${X[rd]}, ${F[rs1]}, ${F[rs2]}`);
      case 0x18: { // fcvt.int.fp
        const t = ['w', 'wu', 'l', 'lu'][rs2];
        if (!t || (rs2 > 1 && xlen === 32) || !rmOk) return null;
        return ins(4, `fcvt.${t}.${sfx}`, `${X[rd]}, ${F[rs1]}${rmText(rm)}`);
      }
      case 0x1a: { // fcvt.fp.int
        const t = ['w', 'wu', 'l', 'lu'][rs2];
        if (!t || (rs2 > 1 && xlen === 32) || !rmOk) return null;
        return ins(4, `fcvt.${sfx}.${t}`, `${F[rd]}, ${X[rs1]}${fmt === 1 && rs2 < 2 ? rmExact(rm) : rmText(rm)}`);
      }
      case 0x1c:
        if (rs2 !== 0) return null;
        if (rm === 1) return ins(4, `fclass.${sfx}`, `${X[rd]}, ${F[rs1]}`);
        if (rm === 0 && (fmt !== 1 || xlen === 64)) return ins(4, ['fmv.x.w', 'fmv.x.d', 'fmv.x.h'][fmt], `${X[rd]}, ${F[rs1]}`);
        return null;
      case 0x1e:
        if (rs2 !== 0 || rm !== 0 || (fmt === 1 && xlen === 32)) return null;
        return ins(4, ['fmv.w.x', 'fmv.d.x', 'fmv.h.x'][fmt], `${F[rd]}, ${X[rs1]}`);
      default: return null;
    }
  }

  function decode32(w, pc, data, off) {
    const opc = w & 0x7f;
    const rd = bits(w, 11, 7);
    const f3 = bits(w, 14, 12);
    const rs1 = bits(w, 19, 15);
    const rs2 = bits(w, 24, 20);
    const f7 = bits(w, 31, 25);
    const immI = sext(bits(w, 31, 20), 12);
    const immS = sext((f7 << 5) | rd, 12);
    switch (opc) {
      case 0x37: return ins(4, 'lui', `${X[rd]}, ${hx(bits(w, 31, 12), 1)}`);
      case 0x17: {
        const hi = bits(w, 31, 12);
        const r = ins(4, 'auipc', `${X[rd]}, ${hx(hi, 1)}`);
        // auipc + addi / load / store / jalr on rd: the address they form
        if (rd !== 0 && off + 8 <= data.length) {
          const n = (data[off + 4] | (data[off + 5] << 8) | (data[off + 6] << 16) | (data[off + 7] << 24)) >>> 0;
          const nop = n & 0x7f;
          const nrs1 = bits(n, 19, 15);
          const nf3 = bits(n, 14, 12);
          let lo = null;
          if (nrs1 === rd && ((nop === 0x13 && nf3 === 0) || nop === 0x03 || nop === 0x07 || (nop === 0x67 && nf3 === 0))) lo = sext(bits(n, 31, 20), 12);
          else if (nrs1 === rd && (nop === 0x23 || nop === 0x27)) lo = sext((bits(n, 31, 25) << 5) | bits(n, 11, 7), 12);
          if (lo !== null) {
            const t = at(pc, sext(hi, 20) * 4096 + lo);
            r.ops += ` ; ${addr(t)}`;
            r.target = t;
            r.kind = 'data';
          }
        }
        return r;
      }
      case 0x6f: {
        const v = sext((bit(w, 31) << 20) | (bits(w, 19, 12) << 12) | (bit(w, 20) << 11) | (bits(w, 30, 21) << 1), 21);
        return jal(4, rd, at(pc, v));
      }
      case 0x67: return f3 === 0 ? jalr(4, rd, rs1, immI) : null;
      case 0x63: {
        const v = sext((bit(w, 31) << 12) | (bit(w, 7) << 11) | (bits(w, 30, 25) << 5) | (bits(w, 11, 8) << 1), 13);
        return branch(4, f3, rs1, rs2, at(pc, v));
      }
      case 0x03: {
        const name = LOADS[f3];
        if (!name || (xlen === 32 && (f3 === 3 || f3 === 6))) return null;
        return ins(4, name, `${X[rd]}, ${mem(immI, rs1)}`);
      }
      case 0x23: {
        const name = STORES[f3];
        if (!name || (xlen === 32 && f3 === 3)) return null;
        return ins(4, name, `${X[rs2]}, ${mem(immS, rs1)}`);
      }
      case 0x13: {
        if (f3 === 1 || f3 === 5) {
          const shBits = xlen === 64 ? 6 : 5;
          const sh = bits(w, 19 + shBits, 20);
          const top = bits(w, 31, 20 + shBits) << (shBits - 5); // as a funct7 (RV64: funct6 << 1)
          const imm12 = bits(w, 31, 20);
          const unary = (name) => ins(4, name, `${X[rd]}, ${X[rs1]}`);
          if (f3 === 1) {
            if (top === 0) return shiftImm(4, 'slli', rd, rs1, sh);
            const u = { 0x600: 'clz', 0x601: 'ctz', 0x602: 'cpop', 0x604: 'sext.b', 0x605: 'sext.h' }[imm12]; // Zbb
            if (u) return unary(u);
            const b = { 0x24: 'bclri', 0x34: 'binvi', 0x14: 'bseti' }[top]; // Zbs
            return b ? shiftImm(4, b, rd, rs1, sh) : null;
          }
          if (top === 0) return shiftImm(4, 'srli', rd, rs1, sh);
          if (top === 0x20) return shiftImm(4, 'srai', rd, rs1, sh);
          if (top === 0x30) return shiftImm(4, 'rori', rd, rs1, sh); // Zbb
          if (top === 0x24) return shiftImm(4, 'bexti', rd, rs1, sh); // Zbs
          if (imm12 === 0x287) return unary('orc.b');
          if (imm12 === (xlen === 64 ? 0x6b8 : 0x698)) return unary('rev8');
          return null;
        }
        return opImm(4, f3, rd, rs1, immI);
      }
      case 0x1b: {
        if (xlen === 32) return null;
        if (f3 === 0) return opImm(4, 0, rd, rs1, immI, true);
        const sh = bits(w, 24, 20);
        const imm12 = bits(w, 31, 20);
        if (f3 === 1 && f7 === 0) return shiftImm(4, 'slliw', rd, rs1, sh);
        if (f3 === 1 && bits(w, 31, 26) === 0x02) return shiftImm(4, 'slli.uw', rd, rs1, bits(w, 25, 20)); // Zba
        if (f3 === 1) {
          const u = { 0x600: 'clzw', 0x601: 'ctzw', 0x602: 'cpopw' }[imm12]; // Zbb
          return u ? ins(4, u, `${X[rd]}, ${X[rs1]}`) : null;
        }
        if (f3 === 5 && f7 === 0) return shiftImm(4, 'srliw', rd, rs1, sh);
        if (f3 === 5 && f7 === 0x20) return shiftImm(4, 'sraiw', rd, rs1, sh);
        if (f3 === 5 && f7 === 0x30) return shiftImm(4, 'roriw', rd, rs1, sh); // Zbb
        return null;
      }
      case 0x33: {
        const name = OP[(f7 << 3) | f3];
        if (!name) {
          if (xlen === 32 && f7 === 0x04 && f3 === 4 && rs2 === 0) return ins(4, 'zext.h', `${X[rd]}, ${X[rs1]}`); // Zbb
          return null;
        }
        return opReg(4, name, rd, rs1, rs2);
      }
      case 0x3b: {
        if (xlen === 32) return null;
        if (f7 === 0x04 && f3 === 0 && rs2 === 0) return ins(4, 'zext.w', `${X[rd]}, ${X[rs1]}`); // add.uw rd, rs, zero
        if (f7 === 0x04 && f3 === 4 && rs2 === 0) return ins(4, 'zext.h', `${X[rd]}, ${X[rs1]}`);
        const name = OP32[(f7 << 3) | f3];
        return name ? opReg(4, name, rd, rs1, rs2) : null;
      }
      case 0x0f: {
        if (f3 === 1) return w === 0x0000100f ? ins(4, 'fence.i') : null;
        if (f3 !== 0 || rd !== 0 || rs1 !== 0) return null;
        const fm = bits(w, 31, 28);
        const pred = bits(w, 27, 24);
        const succ = bits(w, 23, 20);
        if (fm === 8 && pred === 3 && succ === 3) return ins(4, 'fence.tso');
        if (fm !== 0) return null;
        if (pred === 15 && succ === 15) return ins(4, 'fence');
        return ins(4, 'fence', `${FENCE_SET(pred)}, ${FENCE_SET(succ)}`);
      }
      case 0x73: {
        if (f3 === 0) {
          switch (w) {
            case 0x00000073: return ins(4, 'ecall', '', { kind: 'call' });
            case 0x00100073: return ins(4, 'ebreak', '', { kind: 'stop' });
            case 0x30200073: return ins(4, 'mret', '', { kind: 'return' });
            case 0x10200073: return ins(4, 'sret', '', { kind: 'return' });
            case 0x10500073: return ins(4, 'wfi');
            default:
              if (f7 === 0x09 && rd === 0) return ins(4, 'sfence.vma', rs2 ? `${X[rs1]}, ${X[rs2]}` : rs1 ? X[rs1] : '');
              return null;
          }
        }
        if (f3 === 4) return null;
        if (w === 0xc0001073) return ins(4, 'unimp', '', { kind: 'stop' });
        return csrOp(4, f3, rd, rs1, bits(w, 31, 20));
      }
      case 0x2f: {
        if (f3 !== 2 && !(f3 === 3 && xlen === 64)) return null;
        const name = AMO[bits(w, 31, 27)];
        if (!name) return null;
        const ord = ['', '.rl', '.aq', '.aqrl'][bits(w, 26, 25)];
        const mn = `${name}.${f3 === 2 ? 'w' : 'd'}${ord}`;
        if (name === 'lr') return rs2 === 0 ? ins(4, mn, `${X[rd]}, (${X[rs1]})`) : null;
        return ins(4, mn, `${X[rd]}, ${X[rs2]}, (${X[rs1]})`);
      }
      case 0x07: case 0x27: {
        const width = { 1: 'h', 2: 'w', 3: 'd' }[f3];
        if (!width || (f3 === 3 && !hasD)) return null;
        const name = (opc === 0x07 ? 'fl' : 'fs') + width;
        return opc === 0x07 ? ins(4, name, `${F[rd]}, ${mem(immI, rs1)}`) : ins(4, name, `${F[rs2]}, ${mem(immS, rs1)}`);
      }
      case 0x43: case 0x47: case 0x4b: case 0x4f: {
        const fmt = bits(w, 26, 25);
        if (fmt === 3 || (fmt === 1 && !hasD) || RM[f3] === null) return null;
        const name = { 0x43: 'fmadd', 0x47: 'fmsub', 0x4b: 'fnmsub', 0x4f: 'fnmadd' }[opc];
        return ins(4, `${name}.${FMT[fmt]}`,`${F[rd]}, ${F[rs1]}, ${F[rs2]}, ${F[bits(w, 31, 27)]}${rmText(f3)}`);
      }
      case 0x53: return opFp(w);
      default: return null;
    }
  }

  // ---- compressed instructions (RVC): expanded to the instruction they stand for ----
  function decode16(h, pc) {
    const op = h & 3;
    const f3 = bits(h, 15, 13);
    const rdp = 8 + bits(h, 4, 2); // rd' / rs2'
    const rs1p = 8 + bits(h, 9, 7);
    const rd = bits(h, 11, 7);
    const rs2 = bits(h, 6, 2);
    const ci = sext((bit(h, 12) << 5) | bits(h, 6, 2), 6);
    const uimmW = (bits(h, 12, 10) << 3) | (bit(h, 6) << 2) | (bit(h, 5) << 6); // c.lw / c.sw
    const uimmD = (bits(h, 12, 10) << 3) | (bits(h, 6, 5) << 6); // c.ld / c.sd / c.fld / c.fsd
    if (op === 0) {
      switch (f3) {
        case 0: {
          const v = (bits(h, 12, 11) << 4) | (bits(h, 10, 7) << 6) | (bit(h, 6) << 2) | (bit(h, 5) << 3);
          if (h === 0) return ins(2, 'unimp', '', { kind: 'stop' });
          return v ? ins(2, 'addi', `${X[rdp]}, sp, ${imm(v)}`) : null;
        }
        case 1: return hasD ? ins(2, 'fld', `${F[rdp]}, ${mem(uimmD, rs1p)}`) : null;
        case 2: return ins(2, 'lw', `${X[rdp]}, ${mem(uimmW, rs1p)}`);
        case 3: return xlen === 32 ? ins(2, 'flw', `${F[rdp]}, ${mem(uimmW, rs1p)}`) : ins(2, 'ld', `${X[rdp]}, ${mem(uimmD, rs1p)}`);
        case 4: { // Zcb loads and stores
          const ub = (bit(h, 6)) | (bit(h, 5) << 1); // uimm[0] = bit 6, uimm[1] = bit 5
          const uh = bit(h, 5) << 1;
          switch (bits(h, 12, 10)) {
            case 0: return ins(2, 'lbu', `${X[rdp]}, ${mem(ub, rs1p)}`);
            case 1: return ins(2, bit(h, 6) ? 'lh' : 'lhu', `${X[rdp]}, ${mem(uh, rs1p)}`);
            case 2: return ins(2, 'sb', `${X[rdp]}, ${mem(ub, rs1p)}`);
            case 3: return bit(h, 6) ? null : ins(2, 'sh', `${X[rdp]}, ${mem(uh, rs1p)}`);
            default: return null;
          }
        }
        case 5: return hasD ? ins(2, 'fsd', `${F[rdp]}, ${mem(uimmD, rs1p)}`) : null;
        case 6: return ins(2, 'sw', `${X[rdp]}, ${mem(uimmW, rs1p)}`);
        case 7: return xlen === 32 ? ins(2, 'fsw', `${F[rdp]}, ${mem(uimmW, rs1p)}`) : ins(2, 'sd', `${X[rdp]}, ${mem(uimmD, rs1p)}`);
        default: return null;
      }
    }
    // HINTs (spec: "RVC HINT instructions"): no expanded form, shown in their compressed form
    const hint = (mn, ops) => ins(2, mn, ops);
    if (op === 1) {
      switch (f3) {
        case 0:
          if (rd === 0 && ci) return hint('c.nop', imm(ci));
          if (rd !== 0 && ci === 0) return hint('c.addi', `${X[rd]}, 0x0`);
          return opImm(2, 0, rd, rd, ci);
        case 1: {
          if (xlen === 32) {
            const v = cjOffset(h);
            return jal(2, 1, at(pc, v));
          }
          return rd ? opImm(2, 0, rd, rd, ci, true) : null;
        }
        case 2: return rd === 0 ? hint('c.li', `zero, ${imm(ci)}`) : opImm(2, 0, rd, 0, ci);
        case 3: {
          if (rd === 2) {
            const v = sext((bit(h, 12) << 9) | (bit(h, 6) << 4) | (bit(h, 5) << 6) | (bits(h, 4, 3) << 7) | (bit(h, 2) << 5), 10);
            return v ? opImm(2, 0, 2, 2, v) : null;
          }
          const v = sext((bit(h, 12) << 5) | bits(h, 6, 2), 6);
          if (!v) return null;
          return ins(2, rd ? 'lui' : 'c.lui', `${X[rd]}, ${hx(v & 0xfffff, 1)}`);
        }
        case 4: {
          const sh = (bit(h, 12) << 5) | bits(h, 6, 2);
          switch (bits(h, 11, 10)) {
            case 0: case 1: {
              if (xlen === 32 && bit(h, 12)) return null;
              const name = bits(h, 11, 10) ? 'srai' : 'srli';
              return sh ? shiftImm(2, name, rs1p, rs1p, sh) : hint(`c.${name}`, `${X[rs1p]}, 0x0`);
            }
            case 2: return ins(2, 'andi', `${X[rs1p]}, ${X[rs1p]}, ${imm(ci)}`);
            default: {
              const k = bits(h, 6, 5);
              if (!bit(h, 12)) return opReg(2, ['sub', 'xor', 'or', 'and'][k], rs1p, rs1p, rdp);
              if (k < 2) return xlen === 64 ? opReg(2, ['subw', 'addw'][k], rs1p, rs1p, rdp) : null;
              if (k === 2) return ins(2, 'mul', `${X[rs1p]}, ${X[rs1p]}, ${X[rdp]}`); // Zcb c.mul
              // Zcb unary: c.zext.b / c.sext.b / c.zext.h / c.sext.h / c.zext.w / c.not
              const u = ['zext.b', 'sext.b', 'zext.h', 'sext.h', xlen === 64 ? 'zext.w' : null, 'not'][bits(h, 4, 2)];
              return u ? ins(2, u, `${X[rs1p]}, ${X[rs1p]}`) : null;
            }
          }
        }
        case 5: return jal(2, 0, at(pc, cjOffset(h)));
        case 6: case 7: {
          const v = sext((bit(h, 12) << 8) | (bits(h, 11, 10) << 3) | (bits(h, 6, 5) << 6) | (bits(h, 4, 3) << 1) | (bit(h, 2) << 5), 9);
          return branch(2, f3 === 6 ? 0 : 1, rs1p, 0, at(pc, v));
        }
        default: return null;
      }
    }
    if (op === 2) {
      const lwsp = (bit(h, 12) << 5) | (bits(h, 6, 4) << 2) | (bits(h, 3, 2) << 6);
      const ldsp = (bit(h, 12) << 5) | (bits(h, 6, 5) << 3) | (bits(h, 4, 2) << 6);
      const swsp = (bits(h, 12, 9) << 2) | (bits(h, 8, 7) << 6);
      const sdsp = (bits(h, 12, 10) << 3) | (bits(h, 9, 7) << 6);
      switch (f3) {
        case 0: {
          const sh = (bit(h, 12) << 5) | bits(h, 6, 2);
          if (xlen === 32 && bit(h, 12)) return null;
          return rd && sh ? shiftImm(2, 'slli', rd, rd, sh) : hint('c.slli', `${X[rd]}, ${hx(sh, 1)}`);
        }
        case 1: return hasD ? ins(2, 'fld', `${F[rd]}, ${mem(ldsp, 2)}`) : null;
        case 2: return rd ? ins(2, 'lw', `${X[rd]}, ${mem(lwsp, 2)}`) : null;
        case 3:
          if (xlen === 32) return ins(2, 'flw', `${F[rd]}, ${mem(lwsp, 2)}`);
          return rd ? ins(2, 'ld', `${X[rd]}, ${mem(ldsp, 2)}`) : null;
        case 4:
          if (!bit(h, 12)) {
            if (rs2 === 0) return rd ? jalr(2, 0, rd, 0) : null;
            return rd ? opImm(2, 0, rd, rs2, 0) : hint('c.mv', `zero, ${X[rs2]}`);
          }
          if (rs2 === 0) return rd === 0 ? ins(2, 'ebreak', '', { kind: 'stop' }) : jalr(2, 1, rd, 0);
          return rd ? opReg(2, 'add', rd, rd, rs2) : hint('c.add', `zero, ${X[rs2]}`);
        case 5: return hasD ? ins(2, 'fsd', `${F[rs2]}, ${mem(sdsp, 2)}`) : zcmp(h);
        case 6: return ins(2, 'sw', `${X[rs2]}, ${mem(swsp, 2)}`);
        case 7: return xlen === 32 ? ins(2, 'fsw', `${F[rs2]}, ${mem(swsp, 2)}`) : ins(2, 'sd', `${X[rs2]}, ${mem(sdsp, 2)}`);
        default: return null;
      }
    }
    return null;
  }

  // Zcmp / Zcmt (unprivileged ISA 20240411, chapters 27.13 and 27.14): the c.fsdsp space without Zcd
  const SREG = [8, 9, 18, 19, 20, 21, 22, 23]; // s0 s1 s2..s7
  const RLIST = ['', '', '', '', 'ra', 'ra, s0', 'ra, s0-s1', 'ra, s0-s2', 'ra, s0-s3', 'ra, s0-s4', 'ra, s0-s5', 'ra, s0-s6',
    'ra, s0-s7', 'ra, s0-s8', 'ra, s0-s9', 'ra, s0-s11'];
  function zcmp(h) {
    const f = bits(h, 12, 8);
    const rlist = bits(h, 7, 4);
    const name = { 0x18: 'cm.push', 0x1a: 'cm.pop', 0x1c: 'cm.popretz', 0x1e: 'cm.popret' }[f];
    if (name) {
      if (rlist < 4) return null; // reserved (cm.push.e ...)
      const regs = rlist === 15 ? 13 : rlist - 3;
      const base = Math.ceil((regs * xlen) / 8 / 16) * 16;
      const adj = base + bits(h, 3, 2) * 16;
      return ins(2, name, `{${RLIST[rlist]}}, ${name === 'cm.push' ? '-' : ''}${adj}`, name.startsWith('cm.popret') ? { kind: 'return' } : {});
    }
    if (bits(h, 12, 10) === 3) { // cm.mvsa01 / cm.mva01s
      const k = bits(h, 6, 5);
      const r1 = SREG[bits(h, 9, 7)];
      const r2 = SREG[bits(h, 4, 2)];
      if (k === 1) return ins(2, 'cm.mvsa01', `${X[r1]}, ${X[r2]}`);
      if (k === 3) return ins(2, 'cm.mva01s', `${X[r1]}, ${X[r2]}`);
      return null;
    }
    if (bits(h, 12, 10) === 0) { // cm.jt / cm.jalt: through the table at jvt
      const index = bits(h, 9, 2);
      return index < 32 ? ins(2, 'cm.jt', hx(index, 1), { kind: 'jump' }) : ins(2, 'cm.jalt', hx(index, 1), { kind: 'call' });
    }
    return null;
  }

  function cjOffset(h) {
    return sext((bit(h, 12) << 11) | (bit(h, 11) << 4) | (bits(h, 10, 9) << 8) | (bit(h, 8) << 10) | (bit(h, 7) << 6)
      | (bit(h, 6) << 7) | (bits(h, 5, 3) << 1) | (bit(h, 2) << 5), 12);
  }

  function decode(data, off, pc) {
    if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
    const h = data[off] | (data[off + 1] << 8);
    if ((h & 3) !== 3) {
      const r = decode16(h, pc);
      return r ?? { ...dataBytes(data, off, 2, '.hword'), ops: hx(h, 4) };
    }
    // 48-bit and longer encodings (bits 4:2 all ones) are not defined by the base ISA
    if ((h & 0x1c) === 0x1c) return { ...dataBytes(data, off, 2, '.hword'), ops: hx(h, 4) };
    if (off + 4 > data.length) return dataBytes(data, off, data.length - off);
    const w = (h | (data[off + 2] << 16) | (data[off + 3] << 24)) >>> 0;
    const r = decode32(w, pc, data, off);
    return r ?? { ...dataBytes(data, off, 4, '.word'), ops: hx(w, 8) };
  }
  return decode;
}

const vectors = () => [{ name: 'Start of the data', rel: 0, insn: true }];

export const RISCV32 = {
  id: 'riscv32', name: 'RISC-V RV32 (IMAFDC + B, Zcb, Zfh)', addrDigits: 8, addrMask: 0xffffffff, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'le',
  decode: make(32), vectors,
};
export const RISCV64 = {
  id: 'riscv64', name: 'RISC-V RV64 (IMAFDC + B, Zcb, Zfh)', addrDigits: 12, addrMask: 2 ** 48 - 1, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'le',
  decode: make(64), vectors,
};
/** Microcontrollers (ESP32-C / -P, CH32V ...): no D, so the c.fsdsp space holds Zcmp push / pop and Zcmt table jumps. */
export const RISCV32MCU = {
  id: 'riscv32-mcu', name: 'RISC-V RV32 MCU (IMAFC + B, Zcb, Zcmp, Zcmt, Zfh)', addrDigits: 8, addrMask: 0xffffffff, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'le',
  decode: make(32, { mcu: true }), vectors,
};
