// NEC uPD7810 / 7811 / 78C10 / 78C11 / 78C12 / 78C14 (uCOM-87AD) disassembler (D120). Opcodes from the instruction
// table of NEC's uPD78C10A / 78C11A / 78C12A data sheet (IC-2678C, 1995). NEC mnemonics in lower case: mov a,b /
// mvi a,0x12 / lxi h,0x1234 / ldax h+ / staw 0x80 (V-relative working area) / calt 0x84 / jre 0x1234; numbers in the
// 0x convention (D59).
//
// Prefixes 0x48, 0x4C, 0x4D, 0x60, 0x64, 0x70 and 0x74 select the second-byte tables. A table call (calt ta) jumps
// through the word at 0x80 + 2 * ta and calf to 0x0800-0x0FFF: both are followed. Many instructions skip the next
// one (the comparisons, sk / skn / skit, bit, the "no carry" / "no borrow" arithmetic): code flow treats them as
// conditional. Vectors: reset 0, NMI 4, the interrupt entries 8 / 0x10 / 0x18 / 0x20 / 0x28, softi 0x60.
// Not covered: the uPD7801 / 78C05 / 78C06 (uCOM-87, another map) and the uPD7807 (other special registers).

import { hx } from './format.js';

const R = ['v', 'a', 'b', 'c', 'd', 'e', 'h', 'l'];
const R1 = ['eah', 'eal', 'b', 'c', 'd', 'e', 'h', 'l'];
const R2 = [null, 'a', 'b', 'c'];
const RP = ['sp', 'b', 'd', 'h', 'ea']; // lxi (rp2), inx / dcx (rp)
const RP1 = ['va', 'b', 'd', 'h', 'ea']; // push / pop (the data sheet's V = the pair VA)
const RP3 = [null, 'b', 'd', 'h'];
// rpa2 (ldax / stax): 1-7 and 0xB-0xF; rpa3 (ldeax / steax): 2-5 and 0xB-0xF; "+byte" forms take a byte
const RPA = { 1: 'b', 2: 'd', 3: 'h', 4: 'd+', 5: 'h+', 6: 'd-', 7: 'h-', 0xb: 'd+', 0xc: 'h+a', 0xd: 'h+b', 0xe: 'h+ea', 0xf: 'h+' };
const RPA3 = { 2: 'd', 3: 'h', 4: 'd++', 5: 'h++', 0xb: 'd+', 0xc: 'h+a', 0xd: 'h+b', 0xe: 'h+ea', 0xf: 'h+' };
const SR = { 0x00: 'pa', 0x01: 'pb', 0x02: 'pc', 0x03: 'pd', 0x05: 'pf', 0x06: 'mkh', 0x07: 'mkl', 0x08: 'anm', 0x09: 'smh', 0x0a: 'sml',
  0x0b: 'eom', 0x0c: 'etmm', 0x0d: 'tmm', 0x10: 'mm', 0x11: 'mcc', 0x12: 'ma', 0x13: 'mb', 0x14: 'mc', 0x17: 'mf', 0x18: 'txb', 0x19: 'rxb',
  0x1a: 'tm0', 0x1b: 'tm1', 0x20: 'cr0', 0x21: 'cr1', 0x22: 'cr2', 0x23: 'cr3', 0x28: 'zcm' };
const SR_W = new Set([0x00, 0x01, 0x02, 0x03, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x10, 0x11, 0x12, 0x13, 0x14, 0x17, 0x18, 0x1a, 0x1b, 0x28]); // sr (mov sr,a)
const SR_R = new Set([0x00, 0x01, 0x02, 0x03, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0b, 0x0d, 0x19, 0x20, 0x21, 0x22, 0x23]); // sr1 (mov a,sr1)
const SR2 = new Set([0x00, 0x01, 0x02, 0x03, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0b, 0x0d]); // sr2 (mvi / immediate operations)
const IRF = { 0: 'nmi', 1: 'ft0', 2: 'ft1', 3: 'f1', 4: 'f2', 5: 'fe0', 6: 'fe1', 7: 'fein', 8: 'fad', 9: 'fsr', 0xa: 'fst', 0xb: 'er', 0xc: 'ov',
  0x10: 'an4', 0x11: 'an5', 0x12: 'an6', 0x13: 'an7', 0x14: 'sb' };
const FLAG = { 2: 'cy', 3: 'hc', 4: 'z' };

// ALU operations by the high nibble and bit 3 of their code (register, memory, working area, immediate forms);
// skip: the operation skips the next instruction on its condition
const ALU0 = { 0xc: 'add', 0xd: 'adc', 0xa: 'addnc', 0xe: 'sub', 0xf: 'sbb', 0xb: 'subnb', 0x9: 'xra' };
const ALU1 = { 0x8: 'ana', 0x9: 'ora', 0xa: 'gta', 0xb: 'lta', 0xe: 'nea', 0xf: 'eqa', 0xc: 'ona', 0xd: 'offa' };
// immediate forms: the 5-bit operation code (opcode bits 7-3 of 0x74 xx / bits 6-3 of 0x64 xx) to the name
const IMM = { 0x08: 'ani', 0x10: 'xri', 0x18: 'ori', 0x20: 'adinc', 0x28: 'gti', 0x30: 'suinb', 0x38: 'lti', 0x40: 'adi', 0x48: 'oni', 0x50: 'aci',
  0x58: 'offi', 0x60: 'sui', 0x68: 'nei', 0x70: 'sbi', 0x78: 'eqi' };
const IMM_A = { 0x07: 'ani', 0x16: 'xri', 0x17: 'ori', 0x26: 'adinc', 0x27: 'gti', 0x36: 'suinb', 0x37: 'lti', 0x46: 'adi', 0x47: 'oni', 0x56: 'aci',
  0x57: 'offi', 0x66: 'sui', 0x67: 'nei', 0x76: 'sbi', 0x77: 'eqi' };
const IW = { 0x05: 'aniw', 0x15: 'oriw', 0x25: 'gtiw', 0x35: 'ltiw', 0x45: 'oniw', 0x55: 'offiw', 0x65: 'neiw', 0x75: 'eqiw' };
// the 16-bit EA operations (0x74, B2 = the ALU code with bit 2 set and the register pair in bits 1-0)
const D16 = { add: 'dadd', adc: 'dadc', addnc: 'daddnc', sub: 'dsub', sbb: 'dsbb', subnb: 'dsubnb', xra: 'dxr', ana: 'dan', ora: 'dor',
  gta: 'dgt', lta: 'dlt', nea: 'dne', eqa: 'deq', ona: 'don', offa: 'doff' };
/** instructions that skip the next one on their condition (the comparisons and tests, the no-carry / no-borrow
 * arithmetic, increments on carry, sk / skn / skit / sknit, bit) */
const SKIPS = new Set(['gti', 'lti', 'nei', 'eqi', 'oni', 'offi', 'gta', 'lta', 'nea', 'eqa', 'ona', 'offa', 'gtax', 'ltax', 'neax', 'eqax', 'onax', 'offax',
  'gtaw', 'ltaw', 'neaw', 'eqaw', 'onaw', 'offaw', 'gtiw', 'ltiw', 'neiw', 'eqiw', 'oniw', 'offiw', 'adinc', 'suinb', 'addnc', 'subnb', 'addncx', 'subnbx',
  'addncw', 'subnbw', 'daddnc', 'dsubnb', 'dgt', 'dlt', 'dne', 'deq', 'don', 'doff', 'inr', 'inrw', 'dcr', 'dcrw', 'sk', 'skn', 'skit', 'sknit', 'bit']);

/**
 * @param inner set when decoding the instruction after a skipping one (its length): no further look-ahead
 */
function decode(data, off, pc, ctx, inner) {
  const n = data.length;
  const at = (k) => (off + k < n ? data[off + k] : -1);
  const op = data[off];
  const cut = () => ({ len: n - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true });
  const bad = (len = 1) => ({ len: Math.min(len, n - off), mn: 'db', ops: [...data.subarray(off, off + Math.min(len, n - off))].map((b) => hx(b)).join(','), invalid: true });
  const word = (k) => at(k) | (at(k + 1) << 8);
  const need = (len) => off + len <= n;
  const I = (len, mn, ops = '', extra = {}) => {
    if (!need(len)) return cut();
    const r = { len, mn, ops, ...extra };
    // a skip: a branch over the next instruction (the code flow follows both ways)
    if (!inner && SKIPS.has(mn) && off + len < n) {
      const next = decode(data, off + len, pc + len, undefined, true);
      if (!next.invalid) Object.assign(r, { kind: 'branch', target: (pc + len + next.len) & 0xffff });
    }
    return r;
  };
  const wa = (k) => `(v.${hx(at(k))})`; // the working area: the byte at V * 256 + wa
  const rpa = (code, mn, k) => { // ldax / stax / ldeax / steax with their "+byte" forms
    const names = mn.endsWith('eax') ? RPA3 : RPA;
    const name = names[code];
    if (!name) return bad(k);
    if (code === 0xb || code === 0xf) return I(k + 1, mn, `${name}${hx(at(k))}`);
    return I(k, mn, name);
  };

  // ---- one-byte opcode map ----
  if (op >= 0xc0) { // jr: PC + 1 + 6-bit displacement
    const t = (pc + 1 + (((op & 0x3f) ^ 0x20) - 0x20)) & 0xffff;
    return I(1, 'jr', hx(t, 4), { target: t, kind: 'jump' });
  }
  if (op >= 0x80 && op < 0xa0) { // calt ta: the word at 0x80 + 2 ta
    const entry = 0x80 + 2 * (op & 0x1f);
    const eo = entry - (pc - off);
    const r = I(1, 'calt', `(${hx(entry, 4)})`, { kind: 'call' });
    if (eo >= 0 && eo + 1 < n) r.target = data[eo] | (data[eo + 1] << 8);
    return r;
  }
  if (op >= 0x78 && op < 0x80) { // calf: 0x0800-0x0FFF
    if (!need(2)) return cut();
    const t = 0x800 | ((op & 7) << 8) | at(1);
    return I(2, 'calf', hx(t, 4), { target: t, kind: 'call' });
  }
  if (op >= 0x68 && op < 0x70) return I(2, 'mvi', `${R[op & 7]},${hx(at(1))}`);
  if (op >= 0x58 && op < 0x60) return I(2, 'bit', `${op & 7},${wa(1)}`);
  if (op >= 0x18 && op < 0x20) return I(1, 'mov', `${R1[op & 7]},a`);
  if (op >= 0x08 && op < 0x10) return I(1, 'mov', `a,${R1[op & 7]}`);
  const ax = (op & 7) | ((op >> 4) & 8); // A3 0101 A2A1A0 (ldax) / A3 0111 A2A1A0 (stax); other codes: other opcodes
  if ((op & 0x78) === 0x28 && RPA[ax]) return rpa(ax, 'ldax', 1);
  if ((op & 0x78) === 0x38 && RPA[ax]) return rpa(ax, 'stax', 1);
  if (IMM_A[op]) return I(2, IMM_A[op], `a,${hx(at(1))}`);
  if (IW[op]) return I(3, IW[op], `${wa(1)},${hx(at(2))}`);
  if ((op & 0x8f) === 0x04 && op <= 0x44) return I(3, 'lxi', `${RP[op >> 4]},${hx(word(1), 4)}`); // 0P2P1P0 0100
  if ((op & 0xcf) === 0x02) return I(1, 'inx', RP[op >> 4]);
  if ((op & 0xcf) === 0x03) return I(1, 'dcx', RP[op >> 4]);
  switch (op) {
    case 0x00: return I(1, 'nop');
    case 0x01: return I(2, 'ldaw', wa(1));
    case 0x10: return I(1, 'exa');
    case 0x11: return I(1, 'exx');
    case 0x20: return I(2, 'inrw', wa(1));
    case 0x21: return I(1, 'jb', '', { kind: 'jump' });
    case 0x30: return I(2, 'dcrw', wa(1));
    case 0x31: return I(1, 'block');
    case 0x40: { const t = word(1); return I(3, 'call', hx(t, 4), { target: t, kind: 'call' }); }
    case 0x41: case 0x42: case 0x43: return I(1, 'inr', R2[op & 3]);
    case 0x49: case 0x4a: case 0x4b: return I(2, 'mvix', `${RP3[op & 3]},${hx(at(1))}`);
    case 0x4e: case 0x4f: { // jre: PC + 2 + 9-bit displacement
      if (!need(2)) return cut();
      const t = (pc + 2 + ((op & 1) ? at(1) - 256 : at(1))) & 0xffff;
      return I(2, 'jre', hx(t, 4), { target: t, kind: 'jump' });
    }
    case 0x50: return I(1, 'exh');
    case 0x51: case 0x52: case 0x53: return I(1, 'dcr', R2[op & 3]);
    case 0x54: { const t = word(1); return I(3, 'jmp', hx(t, 4), { target: t, kind: 'jump' }); }
    case 0x61: return I(1, 'daa');
    case 0x62: return I(1, 'reti', '', { kind: 'return' });
    case 0x63: return I(2, 'staw', wa(1));
    case 0x71: return I(3, 'mviw', `${wa(1)},${hx(at(2))}`);
    case 0x72: return I(1, 'softi', '', { kind: 'call', target: 0x60 });
    case 0xa0: case 0xa1: case 0xa2: case 0xa3: case 0xa4: return I(1, 'pop', RP1[op & 7]);
    case 0xa5: case 0xa6: case 0xa7: return I(1, 'dmov', `ea,${RP3[op & 3]}`);
    case 0xa8: return I(1, 'inx', 'ea');
    case 0xa9: return I(1, 'dcx', 'ea');
    case 0xaa: return I(1, 'ei');
    case 0xb0: case 0xb1: case 0xb2: case 0xb3: case 0xb4: return I(1, 'push', RP1[op & 7]);
    case 0xb5: case 0xb6: case 0xb7: return I(1, 'dmov', `${RP3[op & 3]},ea`);
    case 0xb8: return I(1, 'ret', '', { kind: 'return' });
    case 0xb9: return I(1, 'rets', '', { kind: 'return' }); // returns and skips the instruction after the call
    case 0xba: return I(1, 'di');
    case 0x48: case 0x4c: case 0x4d: case 0x60: case 0x64: case 0x70: case 0x74: break;
    default: return bad();
  }

  // ---- two-byte tables ----
  if (!need(2)) return cut();
  const b = at(1);
  const hi = b >> 4;
  const r3 = b & 7;
  switch (op) {
    case 0x4c: // mov a,sr1
      if ((b & 0xc0) !== 0xc0 || !SR_R.has(b & 0x3f)) return bad(2);
      return I(2, 'mov', `a,${SR[b & 0x3f]}`);
    case 0x4d: // mov sr,a
      if ((b & 0xc0) !== 0xc0 || !SR_W.has(b & 0x3f)) return bad(2);
      return I(2, 'mov', `${SR[b & 0x3f]},a`);
    case 0x60: { // ALU on registers: bit 7 = "a, r" (else "r, a")
      const name = (b & 8 ? ALU1 : ALU0)[hi | 8];
      if (!name || ((b & 0x80) === 0 && (name === 'ona' || name === 'offa'))) return bad(2);
      return I(2, name, b & 0x80 ? `a,${R[r3]}` : `${R[r3]},a`);
    }
    case 0x64: { // mvi / immediate operations on sr2: S3 oooo S2S1S0
      const sr = ((b >> 4) & 8) | r3;
      if (!SR2.has(sr)) return bad(2);
      const code = (b >> 3) & 15;
      const mn = code === 0 ? 'mvi' : IMM[code << 3];
      if (!mn) return bad(2);
      return I(3, mn, `${SR[sr]},${hx(at(2))}`);
    }
    case 0x70:
      switch (b) {
        case 0x0e: case 0x1e: case 0x2e: case 0x3e: return I(4, ['sspd', 'sbcd', 'sded', 'shld'][b >> 4], hx(word(2), 4), { target: word(2), kind: 'data' });
        case 0x0f: case 0x1f: case 0x2f: case 0x3f: return I(4, ['lspd', 'lbcd', 'lded', 'lhld'][b >> 4], hx(word(2), 4), { target: word(2), kind: 'data' });
        case 0x41: case 0x42: case 0x43: return I(2, 'eadd', `ea,${R2[b & 3]}`);
        case 0x61: case 0x62: case 0x63: return I(2, 'esub', `ea,${R2[b & 3]}`);
        // register code 0 (V): not among the data sheet's r2 (a, b, c), decoded by MAME: undocumented
        case 0x40: return I(2, 'eadd', 'ea,v', { undoc: true });
        case 0x60: return I(2, 'esub', 'ea,v', { undoc: true });
        default: break;
      }
      if ((b & 0xf8) === 0x68) return I(4, 'mov', `${R[r3]},(${hx(word(2), 4)})`, { target: word(2), kind: 'data' });
      if ((b & 0xf8) === 0x78) return I(4, 'mov', `(${hx(word(2), 4)}),${R[r3]}`, { target: word(2), kind: 'data' });
      if (b & 0x80 && r3 && RPA[r3]) { // ALU with memory (rpa: b, d, h, d+, h+, d-, h-)
        const name = (b & 8 ? ALU1 : ALU0)[hi];
        if (name) return I(2, `${name}x`, RPA[r3]);
      }
      return bad(2);
    case 0x74:
      if (!(b & 0x80)) { // immediate operations on r: ooooo rrr
        const mn = IMM[b & 0x78];
        return mn ? I(3, mn, `${R[r3]},${hx(at(2))}`) : bad(2);
      }
      if (r3 === 0) { // working area: ALU (V-relative address)
        const name = (b & 8 ? ALU1 : ALU0)[hi];
        return name ? I(3, `${name}w`, wa(2)) : bad(2);
      }
      if ((b & 3) && (b & 4)) { // 16-bit: dadd ... (the ALU code, bit 2 set, P1P0)
        const alu = (b & 8 ? ALU1 : ALU0)[hi];
        return alu ? I(2, D16[alu], `ea,${RP3[b & 3]}`) : bad(2);
      }
      return bad(2);
    case 0x48:
      if (b >= 0x40 && b < 0x80) { // skit / sknit irf
        const f = IRF[b & 0x1f];
        return f ? I(2, b & 0x20 ? 'sknit' : 'skit', f) : bad(2);
      }
      if ((b & 0xf8) === 0x08 || (b & 0xf8) === 0x18) {
        // flag 0: not in the data sheet's table; MAME (after NEC's user's manual) names it nv: undocumented
        if (r3 === 0) return I(2, b & 0x10 ? 'skn' : 'sk', 'nv', { undoc: true });
        return FLAG[r3] ? I(2, b & 0x10 ? 'skn' : 'sk', FLAG[r3]) : bad(2);
      }
      if ((b & 0xf0) === 0x80) return rpa(b & 15, 'ldeax', 2);
      if ((b & 0xf0) === 0x90) return rpa(b & 15, 'steax', 2);
      if (b < 0x40 && (b & 3)) { // shifts, rotations, mul / div on r2
        const g = { 0x00: 'slrc', 0x04: 'sllc', 0x20: 'slr', 0x24: 'sll', 0x30: 'rlr', 0x34: 'rll', 0x2c: 'mul', 0x3c: 'div' }[b & 0xfc];
        if (g) return I(2, g, R2[b & 3]);
      }
      switch (b) {
        case 0x28: return I(2, 'jea', '', { kind: 'jump' });
        case 0x29: return I(2, 'calb', '', { kind: 'call' });
        case 0x2a: return I(2, 'clc');
        case 0x2b: return I(2, 'stc');
        case 0x38: return I(2, 'rld');
        case 0x39: return I(2, 'rrd');
        case 0x3a: return I(2, 'nega');
        case 0x3b: return I(2, 'hlt', '', { kind: 'stop' });
        case 0xa0: return I(2, 'dslr', 'ea');
        case 0xa4: return I(2, 'dsll', 'ea');
        case 0xa8: return I(2, 'table');
        case 0xb0: return I(2, 'drlr', 'ea');
        case 0xb4: return I(2, 'drll', 'ea');
        case 0xbb: return I(2, 'stop', '', { kind: 'stop' });
        case 0xc0: case 0xc1: return I(2, 'dmov', `ea,${b & 1 ? 'ecpt' : 'ecnt'}`);
        case 0xd2: case 0xd3: return I(2, 'dmov', `${b & 1 ? 'etm1' : 'etm0'},ea`);
        default: return bad(2);
      }
    default: return bad();
  }
}

const vectors = () => [
  { name: 'Reset', target: 0x0000 }, { name: 'NMI', target: 0x0004 }, { name: 'INTT0 / INTT1', target: 0x0008 }, { name: 'INT1 / INT2', target: 0x0010 },
  { name: 'INTE0 / INTE1', target: 0x0018 }, { name: 'INTEIN / INTAD', target: 0x0020 }, { name: 'INTSR / INTST', target: 0x0028 }, { name: 'softi', target: 0x0060 },
];

export const UPD7810 = {
  id: 'upd7810', name: 'NEC uPD7810 / 78C10', addrDigits: 4, addrMask: 0xffff, maxLen: 4, align: 1, avgLen: 1.8, word: 1, endian: 'le',
  decode, vectors,
};
export { decode as decodeUpd7810 };
