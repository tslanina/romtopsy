// PowerPC disassembler (D218): 32-bit PowerPC, big-endian. The instruction set of "PowerPC Microprocessor Family:
// The Programming Environments for 32-Bit Microprocessors" (Motorola / IBM, MPCFPE32B): user (UISA), virtual
// environment (VEA) and operating environment (OEA) instructions, the FPU, the 603 / 750 extras (tlbld / tlbli,
// eciwx / ecowx, dcba, stfiwx). Three variants, which differ in the special-purpose register names and the paired
// singles:
//   ppc         603 / 604 / 750 (G3) / 7xx / MPC82xx: Sega Model 3, Konami Viper / M2, Apple machines up to the G3;
//               SPR names of the 603e / 604 / 750 user manuals;
//   ppc-mpc5xx  MPC5xx (MPC555 / 561 / 562 / 563 / 565, the RCPU core of the "RCPU Reference Manual"): Bosch EDC16,
//               ME9, MED9 engine controllers; SPR names of the RCPU and the MPC5xx (EIE / EID / NRI, IMMR, debug);
//   ppc-gekko   Gekko / Broadway (GameCube, Wii, Triforce): the 750 plus the paired-single instructions and GQRs
//               (IBM "Gekko RISC Microprocessor User's Manual").
// GNU / LLVM syntax with the simplified mnemonics (li, lis, mr, not, nop, slwi / srwi / clrlwi / clrrwi / rotlwi,
// cmpwi / cmplw, beq cr1, …, bdnz, blr, bctrl, mflr / mtctr, tweq, trap) and 0x numbers (D59): lwz r3, 0x10(r1) /
// stwu r1, -0x20(r1) / bl 0x80012340. SPR numbers without a name in decimal, as the manuals list them. A lis followed
// by addi / ori / a load or store on the same register shows the address they form: lis r3, 0x8001 ; 0x80012340.
// Reserved fields must be zero (else: data); 64-bit, AltiVec, Book E and 4xx instructions are data.

import { hx, dataBytes } from './format.js';

const R = (n) => `r${n}`;
const F = (n) => `f${n}`;
const CRF = (n) => `cr${n}`;
const CRB = ['lt', 'gt', 'eq', 'so'];
/** a condition register bit: lt / gt / eq / so in cr0, 4*crN+xx in the others */
const crb = (n) => (n < 4 ? CRB[n] : `4*cr${n >> 2}+${CRB[n & 3]}`);
const sx16 = (v) => (v & 0x8000 ? v - 0x10000 : v);
const sh = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));
const addr = (v) => hx(v >>> 0, 8);
const ra0 = (a) => (a ? R(a) : '0'); // (rA|0): r0 reads as zero
const mem = (d, a) => `${sh(d)}(${ra0(a)})`;

// ---- special-purpose registers (mfspr / mtspr) ----
const SPR_COMMON = { 1: 'xer', 8: 'lr', 9: 'ctr', 18: 'dsisr', 19: 'dar', 22: 'dec', 26: 'srr0', 27: 'srr1', 268: 'tbl', 269: 'tbu',
  272: 'sprg0', 273: 'sprg1', 274: 'sprg2', 275: 'sprg3', 282: 'ear', 284: 'tbl', 285: 'tbu', 287: 'pvr' };
const bats = () => {
  const o = {};
  for (let i = 0; i < 4; i++) {
    o[528 + 2 * i] = `ibat${i}u`; o[529 + 2 * i] = `ibat${i}l`;
    o[536 + 2 * i] = `dbat${i}u`; o[537 + 2 * i] = `dbat${i}l`;
  }
  return o;
};
// 603e / 604 / 750 user's manuals (the performance monitor of the 604 / 750, the 603e software table walk)
const SPR_6XX = { ...SPR_COMMON, 25: 'sdr1', ...bats(), 936: 'ummcr0', 937: 'upmc1', 938: 'upmc2', 939: 'usia', 940: 'ummcr1', 941: 'upmc3',
  942: 'upmc4', 952: 'mmcr0', 953: 'pmc1', 954: 'pmc2', 955: 'sia', 956: 'mmcr1', 957: 'pmc3', 958: 'pmc4', 976: 'dmiss', 977: 'dcmp',
  978: 'hash1', 979: 'hash2', 980: 'imiss', 981: 'icmp', 982: 'rpa', 1008: 'hid0', 1009: 'hid1', 1010: 'iabr', 1013: 'dabr', 1017: 'l2cr',
  1019: 'ictc', 1020: 'thrm1', 1021: 'thrm2', 1022: 'thrm3', 1023: 'pir' };
// Gekko / Broadway: the GQRs of the paired-single loads and stores, HID2 (paired singles, locked cache, DMA), HID4
const SPR_GEKKO = { ...SPR_6XX, 912: 'gqr0', 913: 'gqr1', 914: 'gqr2', 915: 'gqr3', 916: 'gqr4', 917: 'gqr5', 918: 'gqr6', 919: 'gqr7',
  920: 'hid2', 921: 'wpar', 922: 'dma_u', 923: 'dma_l', 1011: 'hid4' };
// RCPU / MPC5xx: exception control (EIE / EID / NRI write-only "enable / disable interrupts"), the development
// support comparators and counters, the memory protection of the L-bus and U-bus, IMMR (internal memory map), FPECR
const SPR_MPC5XX = { ...SPR_COMMON, 80: 'eie', 81: 'eid', 82: 'nri', 144: 'cmpa', 145: 'cmpb', 146: 'cmpc', 147: 'cmpd', 148: 'ecr', 149: 'der',
  150: 'counta', 151: 'countb', 152: 'cmpe', 153: 'cmpf', 154: 'cmpg', 155: 'cmph', 156: 'lctrl1', 157: 'lctrl2', 158: 'ictrl', 159: 'bar',
  528: 'mi_gra', 536: 'l2u_gra', 560: 'bbcmcr', 568: 'l2u_mcr', 630: 'dpdr', 638: 'immr', 784: 'mi_rba0', 785: 'mi_rba1', 786: 'mi_rba2',
  787: 'mi_rba3', 792: 'l2u_rba0', 793: 'l2u_rba1', 794: 'l2u_rba2', 795: 'l2u_rba3', 816: 'mi_ra0', 817: 'mi_ra1', 818: 'mi_ra2', 819: 'mi_ra3',
  824: 'l2u_ra0', 825: 'l2u_ra1', 826: 'l2u_ra2', 827: 'l2u_ra3', 1022: 'fpecr' };

// IBM PPC403GA / GCX (D222): PPC403GCX User's Manual, Table 12-2 (SPRs; no DEC / SDR1 / DSISR / DAR, the time base in
// TBHI / TBLO, the debug and protection registers, the 4xx exception registers) and Table 12-3 (DCRs: bus, DMA,
// interrupt controller, I/O configuration; mfdcr / mtdcr)
const SPR_403 = { 1: 'xer', 8: 'lr', 9: 'ctr', 26: 'srr0', 27: 'srr1', 272: 'sprg0', 273: 'sprg1', 274: 'sprg2', 275: 'sprg3', 287: 'pvr',
  944: 'zpr', 945: 'pid', 953: 'sgr', 954: 'dcwr', 972: 'tbhu', 973: 'tblu', 979: 'icdbdr', 980: 'esr', 981: 'dear', 982: 'evpr', 983: 'cdbcr',
  984: 'tsr', 986: 'tcr', 987: 'pit', 988: 'tbhi', 989: 'tblo', 990: 'srr2', 991: 'srr3', 1008: 'dbsr', 1010: 'dbcr', 1012: 'iac1',
  1013: 'iac2', 1014: 'dac1', 1015: 'dac2', 1018: 'dccr', 1019: 'iccr', 1020: 'pbl1', 1021: 'pbu1', 1022: 'pbl2', 1023: 'pbu2' };
const DCR_403 = { 64: 'exisr', 66: 'exier', 144: 'bear', 145: 'besr', 160: 'iocr', 224: 'dmasr' };
for (let i = 0; i < 8; i++) { DCR_403[128 + i] = `br${i}`; DCR_403[112 + i] = `brh${i}`; }
for (let i = 0; i < 4; i++) {
  DCR_403[192 + 8 * i] = `dmacr${i}`; DCR_403[193 + 8 * i] = `dmact${i}`; DCR_403[194 + 8 * i] = `dmada${i}`;
  DCR_403[195 + 8 * i] = `dmasa${i}`; DCR_403[196 + 8 * i] = `dmacc${i}`;
}
// opcode 31 of the 403 (Table A-2 of the GCX manual): [mnemonic, form, Rc] as X31; mfdcr / mtdcr / wrteei / tlbre /
// tlbwe are decoded on their own
const X31_403 = { 131: ['wrtee', 's'], 262: ['icbt', 'ab'], 454: ['dccci', 'ab'], 486: ['dcread', 'dab'], 914: ['tlbsx', 'dab', 1],
  966: ['iccci', 'ab'], 998: ['icread', 'ab'] };
// what the 403 does not have: segment registers, tlbie, mftb, the external control instructions, dcba, the 603 TLB
// loads (978 is tlbwe), the FPU (its loads and stores: the X31 forms fab / fAb, and stfiwx)
const NOT_403 = new Set([210, 242, 595, 659, 306, 371, 310, 438, 758, 983, 1010]);

// ---- tables ----
// D-form loads and stores: primary opcode -> [mnemonic, register file, update?]
const DMEM = {
  32: ['lwz', 'r'], 33: ['lwzu', 'r', 1], 34: ['lbz', 'r'], 35: ['lbzu', 'r', 1], 36: ['stw', 'r'], 37: ['stwu', 'r', 1], 38: ['stb', 'r'],
  39: ['stbu', 'r', 1], 40: ['lhz', 'r'], 41: ['lhzu', 'r', 1], 42: ['lha', 'r'], 43: ['lhau', 'r', 1], 44: ['sth', 'r'], 45: ['sthu', 'r', 1],
  46: ['lmw', 'r'], 47: ['stmw', 'r'], 48: ['lfs', 'f'], 49: ['lfsu', 'f', 1], 50: ['lfd', 'f'], 51: ['lfdu', 'f', 1], 52: ['stfs', 'f'],
  53: ['stfsu', 'f', 1], 54: ['stfd', 'f'], 55: ['stfdu', 'f', 1],
};
// opcode 31, XO-form arithmetic (9-bit xo, OE and Rc): xo -> [mnemonic, rB used?, OE allowed?]
const XO31 = { 8: ['subfc', 1, 1], 10: ['addc', 1, 1], 11: ['mulhwu', 1, 0], 40: ['subf', 1, 1], 75: ['mulhw', 1, 0], 104: ['neg', 0, 1],
  136: ['subfe', 1, 1], 138: ['adde', 1, 1], 200: ['subfze', 0, 1], 202: ['addze', 0, 1], 232: ['subfme', 0, 1], 234: ['addme', 0, 1],
  235: ['mullw', 1, 1], 266: ['add', 1, 1], 459: ['divwu', 1, 1], 491: ['divw', 1, 1] };
// opcode 31, X-form (10-bit xo): xo -> [mnemonic, operand form, Rc: 0 none / 1 allowed / 2 required]
//   dab: rD, rA|0, rB (indexed loads / stores)   dAb: rD, rA, rB (update forms)   fab: frD, rA|0, rB   fAb: frD, rA, rB
//   asb: rA, rS, rB (logical: rS in the rD field)  as: rA, rS   ab: rA|0, rB (cache)   b: rB   d: rD   s: rS   -: none
const X31 = {
  20: ['lwarx', 'dab'], 23: ['lwzx', 'dab'], 24: ['slw', 'asb', 1], 26: ['cntlzw', 'as', 1], 28: ['and', 'asb', 1], 54: ['dcbst', 'ab'],
  55: ['lwzux', 'dAb'], 60: ['andc', 'asb', 1], 83: ['mfmsr', 'd'], 86: ['dcbf', 'ab'], 87: ['lbzx', 'dab'], 119: ['lbzux', 'dAb'],
  124: ['nor', 'asb', 1], 146: ['mtmsr', 's'], 150: ['stwcx.', 'dab', 2], 151: ['stwx', 'dab'], 183: ['stwux', 'dAb'], 215: ['stbx', 'dab'],
  242: ['mtsrin', 'db'], 246: ['dcbtst', 'ab'], 247: ['stbux', 'dAb'], 278: ['dcbt', 'ab'], 279: ['lhzx', 'dab'], 284: ['eqv', 'asb', 1],
  306: ['tlbie', 'b'], 310: ['eciwx', 'dab'], 311: ['lhzux', 'dAb'], 316: ['xor', 'asb', 1], 343: ['lhax', 'dab'], 370: ['tlbia', '-'],
  375: ['lhaux', 'dAb'], 407: ['sthx', 'dab'], 412: ['orc', 'asb', 1], 438: ['ecowx', 'dab'], 439: ['sthux', 'dAb'], 444: ['or', 'asb', 1],
  470: ['dcbi', 'ab'], 476: ['nand', 'asb', 1], 533: ['lswx', 'dab'], 534: ['lwbrx', 'dab'], 535: ['lfsx', 'fab'], 536: ['srw', 'asb', 1],
  566: ['tlbsync', '-'], 567: ['lfsux', 'fAb'], 598: ['sync', '-'], 599: ['lfdx', 'fab'], 631: ['lfdux', 'fAb'], 659: ['mfsrin', 'db'],
  661: ['stswx', 'dab'], 662: ['stwbrx', 'dab'], 663: ['stfsx', 'fab'], 695: ['stfsux', 'fAb'], 727: ['stfdx', 'fab'], 758: ['dcba', 'ab'],
  759: ['stfdux', 'fAb'], 790: ['lhbrx', 'dab'], 792: ['sraw', 'asb', 1], 854: ['eieio', '-'], 918: ['sthbrx', 'dab'], 922: ['extsh', 'as', 1],
  954: ['extsb', 'as', 1], 978: ['tlbld', 'b'], 982: ['icbi', 'ab'], 983: ['stfiwx', 'fab'], 1010: ['tlbli', 'b'], 1014: ['dcbz', 'ab'],
};
// opcode 19 (XL-form condition register logic): xo -> mnemonic
const CRLOG = { 33: 'crnor', 129: 'crandc', 193: 'crxor', 225: 'crnand', 257: 'crand', 289: 'creqv', 417: 'crorc', 449: 'cror' };
// FPU A-form (5-bit xo): xo -> [mnemonic, operands: d = frD, a = frA, b = frB, c = frC]; opcode 59 single, 63 double
const FA59 = { 18: ['fdivs', 'dab'], 20: ['fsubs', 'dab'], 21: ['fadds', 'dab'], 22: ['fsqrts', 'db'], 24: ['fres', 'db'], 25: ['fmuls', 'dac'],
  28: ['fmsubs', 'dacb'], 29: ['fmadds', 'dacb'], 30: ['fnmsubs', 'dacb'], 31: ['fnmadds', 'dacb'] };
const FA63 = { 18: ['fdiv', 'dab'], 20: ['fsub', 'dab'], 21: ['fadd', 'dab'], 22: ['fsqrt', 'db'], 23: ['fsel', 'dacb'], 25: ['fmul', 'dac'],
  26: ['frsqrte', 'db'], 28: ['fmsub', 'dacb'], 29: ['fmadd', 'dacb'], 30: ['fnmsub', 'dacb'], 31: ['fnmadd', 'dacb'] };
// opcode 63 X-form with frD, frB: xo -> mnemonic
const FX63 = { 12: 'frsp', 14: 'fctiw', 15: 'fctiwz', 40: 'fneg', 72: 'fmr', 136: 'fnabs', 264: 'fabs' };
// BO values of 32-bit PowerPC with the z bits zero
const CANON_BO = new Set([0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20]);
// trap conditions (TO field) with a simplified mnemonic
const TO = { 16: 'lt', 20: 'le', 4: 'eq', 12: 'ge', 8: 'gt', 24: 'ne', 2: 'llt', 6: 'lle', 5: 'lge', 1: 'lgt' };

// ---- Gekko paired singles (opcode 4, and the quantized loads and stores 56 / 57 / 60 / 61) ----
// A-form (5-bit xo)
const PSA = { 10: ['ps_sum0', 'dacb'], 11: ['ps_sum1', 'dacb'], 12: ['ps_muls0', 'dac'], 13: ['ps_muls1', 'dac'], 14: ['ps_madds0', 'dacb'],
  15: ['ps_madds1', 'dacb'], 18: ['ps_div', 'dab'], 20: ['ps_sub', 'dab'], 21: ['ps_add', 'dab'], 23: ['ps_sel', 'dacb'], 24: ['ps_res', 'db'],
  25: ['ps_mul', 'dac'], 26: ['ps_rsqrte', 'db'], 28: ['ps_msub', 'dacb'], 29: ['ps_madd', 'dacb'], 30: ['ps_nmsub', 'dacb'], 31: ['ps_nmadd', 'dacb'] };
// X-form (10-bit xo): frD, frB / frD, frA, frB / crfD, frA, frB
const PSX = { 40: ['ps_neg', 'db'], 72: ['ps_mr', 'db'], 136: ['ps_nabs', 'db'], 264: ['ps_abs', 'db'], 528: ['ps_merge00', 'dab'],
  560: ['ps_merge01', 'dab'], 592: ['ps_merge10', 'dab'], 624: ['ps_merge11', 'dab'], 0: ['ps_cmpu0', 'cab'], 32: ['ps_cmpo0', 'cab'],
  64: ['ps_cmpu1', 'cab'], 96: ['ps_cmpo1', 'cab'] };
const PSQ = { 56: 'psq_l', 57: 'psq_lu', 60: 'psq_st', 61: 'psq_stu' };
// indexed forms: 6-bit xo (bits 1-6)
const PSQX = { 6: 'psq_lx', 38: 'psq_lux', 7: 'psq_stx', 39: 'psq_stux' };

/** register an instruction word may write (for the lis pairing): a list of GPR numbers, or null = cannot tell */
function written(w) {
  const op = w >>> 26;
  const d = (w >>> 21) & 31;
  const a = (w >>> 16) & 31;
  if (op === 7 || op === 8 || (op >= 12 && op <= 15)) return [d];
  if ((op >= 20 && op <= 29 && op !== 22)) return [a];
  if (DMEM[op]) {
    const [mn, file, upd] = DMEM[op];
    const load = mn[0] === 'l';
    if (mn === 'lmw') return null;
    const out = upd ? [a] : [];
    if (load && file === 'r') out.push(d);
    return out;
  }
  if (op === 31) {
    const xo = (w >>> 1) & 1023;
    if (XO31[xo & 511]) return [d];
    if (xo === 0 || xo === 32 || xo === 4 || xo === 144 || xo === 146 || xo === 210 || xo === 242 || xo === 467 || xo === 725) return [];
    if (xo === 19 || xo === 83 || xo === 339 || xo === 371 || xo === 595 || xo === 659) return [d];
    if (xo === 323 || xo === 486 || xo === 914 || xo === 946) return [d]; // 403: mfdcr, dcread, tlbsx, tlbre
    if (xo === 451 || xo === 131 || xo === 163 || xo === 978 || xo === 454 || xo === 966 || xo === 998 || xo === 262) return [];
    if (xo === 824) return [a];
    if (xo === 533 || xo === 597) return null; // lswx / lswi: several registers
    const e = X31[xo];
    if (!e) return null;
    const [mn, f] = e;
    if (f === 'asb' || f === 'as') return [a];
    const load = mn[0] === 'l' || mn === 'eciwx';
    if (f === 'dAb') return load ? [a, d] : [a];
    if (f === 'fAb') return [a];
    if (f === 'dab') return load ? [d] : [];
    return [];
  }
  return [];
}

const word = (data, o) => ((data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3]) >>> 0;

// ---- the small data areas of the EABI (D218, step 3): r13 = _SDA_BASE_, r2 = _SDA2_BASE_ ----
// The start-up code sets them once (lis r13, hi / addi r13, r13, lo, or ori); the program then reaches its globals
// as -0x7FF0(r13) … 0x7FFF(r13). One scan of the data finds the values; a register counts only when (nearly) all
// the constants written to it are the same (code that uses r13 as a plain register has none, or several).
const SDA = new WeakMap();
const SDA_SHARE = 0.9;
/** { 13: value | null, 2: value | null } of the data (cached per buffer) */
export function sdaOf(data) {
  let s = SDA.get(data);
  if (s) return s;
  const seen = { 13: new Map(), 2: new Map() };
  for (let o = 0; o + 8 <= data.length; o += 4) {
    const w = word(data, o);
    if ((w & 0xfc1f0000) !== 0x3c000000) continue; // lis rD, hi
    const rd = (w >>> 21) & 31;
    if (rd !== 13 && rd !== 2) continue;
    const hi = w & 0xffff;
    for (let k = 1; k <= 3 && o + 4 * k + 4 <= data.length; k++) {
      const n = word(data, o + 4 * k);
      const op = n >>> 26;
      const d = (n >>> 21) & 31;
      const a = (n >>> 16) & 31;
      let v = null;
      if (op === 14 && d === rd && a === rd) v = ((hi << 16) + sx16(n & 0xffff)) >>> 0;
      else if (op === 24 && d === rd && a === rd) v = ((hi << 16) | (n & 0xffff)) >>> 0;
      if (v !== null) { seen[rd].set(v, (seen[rd].get(v) ?? 0) + 1); break; }
      const wr = written(n);
      if (wr === null || wr.includes(rd) || op === 16 || op === 18 || op === 19) break;
    }
  }
  const pick = (m) => {
    let best = null;
    let total = 0;
    for (const [v, c] of m) { total += c; if (!best || c > best[1]) best = [v, c]; }
    return best && best[1] >= SDA_SHARE * total ? best[0] : null;
  };
  s = { 13: pick(seen[13]), 2: pick(seen[2]) };
  SDA.set(data, s);
  return s;
}

function make({ gekko = false, p403 = false, sprs = SPR_6XX } = {}) {
  const sprName = (n) => sprs[n] ?? String(n);
  /** an access through r13 / r2 with its small data base known: the address */
  const sdaRef = (r, data, a, d) => {
    if (a !== 13 && a !== 2) return r;
    const b = sdaOf(data)[a];
    if (b === null) return r;
    const t = (b + d) >>> 0;
    return { ...r, ops: `${r.ops} ; ${addr(t)}`, target: t, kind: 'data' };
  };

  /** lis rD, hi: the address formed with the next instructions (up to 4, not past a branch). */
  function lisPair(data, off, rd, hi) {
    for (let k = 1; k <= 4 && off + 4 * k + 4 <= data.length; k++) {
      const n = word(data, off + 4 * k);
      const op = n >>> 26;
      const a = (n >>> 16) & 31;
      const lo = n & 0xffff;
      // { t: the address, mem: read or written there (a load / store), not only formed (addi / ori) }
      if (a === rd && op === 14) return { t: ((hi << 16) + sx16(lo)) >>> 0, mem: false };
      if (a === rd && DMEM[op]) return { t: ((hi << 16) + sx16(lo)) >>> 0, mem: true };
      if (a === rd && gekko && PSQ[op]) return { t: ((hi << 16) + ((lo & 0x800) ? (lo & 0xfff) - 0x1000 : lo & 0xfff)) >>> 0, mem: true };
      if (((n >>> 21) & 31) === rd && op === 24) return { t: ((hi << 16) | lo) >>> 0, mem: false }; // ori rA, rS, lo: rS is the source
      if (op === 16 || op === 18 || op === 19) return null;
      const wr = written(n);
      if (wr === null || wr.includes(rd)) return null;
    }
    return null;
  }

  // ---- branches ----
  /**
   * Conditional branch name from BO / BI (32-bit PowerPC: BO = 0000y bdnzf, 0001y bdzf, 001zy false, 0100y bdnzt,
   * 0101y bdzt, 011zy true, 1z00y bdnz, 1z01y bdz, 1z1zz always; z bits zero). Returns null for a BO with z bits
   * set (the caller shows it as bc BO, BI). The y bit reverses the static prediction (backward taken, forward and
   * through LR / CTR not taken): '+' = predicted taken, '-' = not taken.
   */
  function bcText(bo, bi, to, lk, back) {
    if (!CANON_BO.has(bo)) return null;
    if ((bo & 0x10) && bi) return null; // BI is not used: a simplified mnemonic only with BI = 0
    if (bo === 20 && !to) return null; // bc 20: always (b is the usual form)
    const y = bo !== 20 && bo & 1;
    const hint = y ? (back ? '-' : '+') : '';
    const l = lk ? 'l' : '';
    const crf = bi >> 2;
    if (bo === 20) return { mn: `b${to}${l}`, ops: [] };
    if ((bo & 0x14) === 0x04) { // test the condition only
      const t = (bo & 8) !== 0;
      const cc = t ? ['lt', 'gt', 'eq', 'so'][bi & 3] : ['ge', 'le', 'ne', 'ns'][bi & 3];
      return { mn: `b${cc}${to}${l}${hint}`, ops: crf ? [CRF(crf)] : [] };
    }
    const z = bo & 2 ? 'z' : 'nz';
    if (bo & 0x10) return { mn: `bd${z}${to}${l}${hint}`, ops: [] };
    return { mn: `bd${z}${bo & 8 ? 't' : 'f'}${to}${l}${hint}`, ops: [crb(bi)] };
  }
  const bKind = (bo, lk) => (lk ? 'call' : (bo & 0x14) === 0x14 ? 'jump' : 'branch');

  function op16(w, pc) {
    const bo = (w >>> 21) & 31;
    const bi = (w >>> 16) & 31;
    const bd = sx16(w & 0xfffc);
    const aa = (w >>> 1) & 1;
    const lk = w & 1;
    const t = (aa ? bd : pc + bd) >>> 0;
    const kind = bKind(bo, lk);
    const tx = bcText(bo, bi, '', lk, bd < 0);
    const a = aa ? 'a' : '';
    if (!tx) return { mn: `bc${lk ? 'l' : ''}${a}`, ops: `${hx(bo, 1)}, ${crb(bi)}, ${addr(t)}`, target: t, kind };
    // the "l" and "a" suffixes: bdnzla / beqla (hint last)
    const mn = tx.mn.replace(/([+-]?)$/, `${a}$1`);
    return { mn, ops: [...tx.ops, addr(t)].join(', '), target: t, kind };
  }

  function op19(w) {
    const d = (w >>> 21) & 31;
    const a = (w >>> 16) & 31;
    const b = (w >>> 11) & 31;
    const xo = (w >>> 1) & 1023;
    const lk = w & 1;
    if (xo === 16 || xo === 528) { // bclr / bcctr
      if (b) return null; // BH: reserved in 32-bit PowerPC
      if (xo === 528 && !(d & 4)) return null; // bcctr cannot decrement CTR
      const to = xo === 16 ? 'lr' : 'ctr';
      const kind = lk ? 'call' : (d & 0x14) === 0x14 ? (xo === 16 ? 'return' : 'jump') : 'branch';
      const tx = bcText(d, a, to, lk, false);
      if (!tx) return { mn: `bc${to}${lk ? 'l' : ''}`, ops: `${hx(d, 1)}, ${crb(a)}`, kind };
      return { mn: tx.mn, ops: tx.ops.join(', '), kind };
    }
    if (lk && xo !== 16 && xo !== 528) return null;
    if (CRLOG[xo]) {
      const mn = CRLOG[xo];
      if (mn === 'crxor' && d === a && a === b) return { mn: 'crclr', ops: crb(d) };
      if (mn === 'creqv' && d === a && a === b) return { mn: 'crset', ops: crb(d) };
      if (mn === 'crnor' && a === b) return { mn: 'crnot', ops: `${crb(d)}, ${crb(a)}` };
      if (mn === 'cror' && a === b) return { mn: 'crmove', ops: `${crb(d)}, ${crb(a)}` };
      return { mn, ops: `${crb(d)}, ${crb(a)}, ${crb(b)}` };
    }
    if (xo === 0) { // mcrf crfD, crfS
      if ((d & 3) || (a & 3) || b) return null;
      return { mn: 'mcrf', ops: `${CRF(d >> 2)}, ${CRF(a >> 2)}` };
    }
    if (xo === 50 || xo === 150 || (xo === 51 && p403)) { // rfi / isync / rfci (403: return from critical interrupt)
      if (d || a || b) return null;
      return xo === 150 ? { mn: 'isync', ops: '' } : { mn: xo === 50 ? 'rfi' : 'rfci', ops: '', kind: 'return' };
    }
    return null;
  }

  function rlw(w, op) {
    const s = (w >>> 21) & 31;
    const a = (w >>> 16) & 31;
    const b = (w >>> 11) & 31;
    const mb = (w >>> 6) & 31;
    const me = (w >>> 1) & 31;
    const dot = w & 1 ? '.' : '';
    if (op === 23) { // rlwnm
      if (mb === 0 && me === 31) return { mn: `rotlw${dot}`, ops: `${R(a)}, ${R(s)}, ${R(b)}` };
      return { mn: `rlwnm${dot}`, ops: `${R(a)}, ${R(s)}, ${R(b)}, ${hx(mb, 1)}, ${hx(me, 1)}` };
    }
    if (op === 20) return { mn: `rlwimi${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(b, 1)}, ${hx(mb, 1)}, ${hx(me, 1)}` };
    const n = b; // rlwinm: SH in the rB field
    if (mb === 0 && me === 31 - n) return { mn: `slwi${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(n, 1)}` };
    if (me === 31 && mb > 0 && n === 32 - mb) return { mn: `srwi${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(mb, 1)}` };
    if (n === 0 && me === 31) return { mn: `clrlwi${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(mb, 1)}` };
    if (mb === 0 && me === 31) return { mn: `rotlwi${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(n, 1)}` };
    if (n === 0 && mb === 0) return { mn: `clrrwi${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(31 - me, 1)}` };
    return { mn: `rlwinm${dot}`, ops: `${R(a)}, ${R(s)}, ${hx(n, 1)}, ${hx(mb, 1)}, ${hx(me, 1)}` };
  }

  function op31(w) {
    const d = (w >>> 21) & 31;
    const a = (w >>> 16) & 31;
    const b = (w >>> 11) & 31;
    const rc = w & 1;
    const xo = (w >>> 1) & 1023;
    const dot = rc ? '.' : '';
    const xo9 = xo & 511;
    if (p403) {
      if (NOT_403.has(xo) || /^f/.test(X31[xo]?.[1] ?? '')) return null;
      switch (xo) {
        case 323: case 451: { // mfdcr rD, DCRN / mtdcr DCRN, rS (the number's halves swapped, as an SPR's)
          if (rc) return null;
          const n = (b << 5) | a;
          const name = DCR_403[n] ?? hx(n, 1);
          return xo === 323 ? { mn: 'mfdcr', ops: `${R(d)}, ${name}` } : { mn: 'mtdcr', ops: `${name}, ${R(d)}` };
        }
        case 163: // wrteei E (bit 16)
          if ((w & 0x03ff7801) !== 0) return null;
          return { mn: 'wrteei', ops: String((w >>> 15) & 1) };
        case 946: case 978: // tlbre rD, rA, WS / tlbwe rS, rA, WS (0: TLBHI, 1: TLBLO)
          if (rc || b > 1) return null;
          return { mn: xo === 946 ? 'tlbre' : 'tlbwe', ops: `${R(d)}, ${R(a)}, ${b}` };
        default: break;
      }
      const e4 = X31_403[xo];
      if (e4) {
        const [mn, form, rcMode = 0] = e4;
        if (rc && !rcMode) return null;
        const name = rcMode && rc ? `${mn}.` : mn;
        if (form === 's') return a || b ? null : { mn: name, ops: R(d) };
        if (form === 'ab') return d ? null : { mn: name, ops: `${ra0(a)}, ${R(b)}` };
        return { mn: name, ops: `${R(d)}, ${ra0(a)}, ${R(b)}` };
      }
    }
    if (XO31[xo9]) {
      const [mn, useB, oe] = XO31[xo9];
      const o = (xo & 512) ? 'o' : '';
      if (o && !oe) return null;
      if (!useB && b) return null;
      return { mn: `${mn}${o}${dot}`, ops: useB ? `${R(d)}, ${R(a)}, ${R(b)}` : `${R(d)}, ${R(a)}` };
    }
    switch (xo) {
      case 0: case 32: { // cmp / cmpl: crfD, L, rA, rB
        if ((d & 3) || rc) return null; // bit 22 reserved, L = 1 is 64-bit
        const crf = d >> 2;
        return { mn: xo ? 'cmplw' : 'cmpw', ops: `${crf ? `${CRF(crf)}, ` : ''}${R(a)}, ${R(b)}` };
      }
      case 4: // tw TO, rA, rB
        if (rc) return null;
        if (d === 31 && !a && !b) return { mn: 'trap', ops: '' };
        return TO[d] ? { mn: `tw${TO[d]}`, ops: `${R(a)}, ${R(b)}` } : { mn: 'tw', ops: `${hx(d, 1)}, ${R(a)}, ${R(b)}` };
      case 19: // mfcr
        if (a || b || rc) return null;
        return { mn: 'mfcr', ops: R(d) };
      case 144: { // mtcrf FXM, rS
        if ((w & 0x00100800) || rc) return null;
        const fxm = (w >>> 12) & 255;
        return fxm === 255 ? { mn: 'mtcr', ops: R(d) } : { mn: 'mtcrf', ops: `${hx(fxm, 2)}, ${R(d)}` };
      }
      case 210: // mtsr SR, rS
        if ((a & 16) || b || rc) return null;
        return { mn: 'mtsr', ops: `${a}, ${R(d)}` };
      case 595: // mfsr rD, SR
        if ((a & 16) || b || rc) return null;
        return { mn: 'mfsr', ops: `${R(d)}, ${a}` };
      case 339: case 467: { // mfspr / mtspr
        if (rc) return null;
        const n = ((b << 5) | a);
        if (n === 1 || n === 8 || n === 9) {
          const nm = { 1: 'xer', 8: 'lr', 9: 'ctr' }[n];
          return xo === 339 ? { mn: `mf${nm}`, ops: R(d) } : { mn: `mt${nm}`, ops: R(d) };
        }
        // the time base: SPR 268 / 269 are read (mfspr), 284 / 285 written (mtspr)
        const name = (xo === 339 && (n === 284 || n === 285)) || (xo === 467 && (n === 268 || n === 269)) ? String(n) : sprName(n);
        return xo === 339 ? { mn: 'mfspr', ops: `${R(d)}, ${name}` } : { mn: 'mtspr', ops: `${name}, ${R(d)}` };
      }
      case 371: { // mftb rD, TBR
        if (rc) return null;
        const n = ((b << 5) | a);
        if (n === 268) return { mn: 'mftb', ops: R(d) };
        if (n === 269) return { mn: 'mftbu', ops: R(d) };
        return null;
      }
      case 512: // mcrxr crfD
        if ((d & 3) || a || b || rc) return null;
        return { mn: 'mcrxr', ops: CRF(d >> 2) };
      case 597: case 725: // lswi / stswi rD, rA|0, NB
        if (rc) return null;
        return { mn: xo === 597 ? 'lswi' : 'stswi', ops: `${R(d)}, ${ra0(a)}, ${hx(b || 32, 1)}` };
      case 824: // srawi rA, rS, SH
        return { mn: `srawi${dot}`, ops: `${R(a)}, ${R(d)}, ${hx(b, 1)}` };
      default: break;
    }
    const e = X31[xo];
    if (!e) return null;
    const [mn, form, rcMode = 0] = e;
    if (rcMode === 0 && rc) return null;
    if (rcMode === 2 && !rc) return null;
    const name = rcMode === 1 ? `${mn}${dot}` : mn;
    switch (form) {
      case 'dab': return { mn: name, ops: `${R(d)}, ${ra0(a)}, ${R(b)}` };
      case 'dAb': return { mn: name, ops: `${R(d)}, ${R(a)}, ${R(b)}` };
      case 'fab': return { mn: name, ops: `${F(d)}, ${ra0(a)}, ${R(b)}` };
      case 'fAb': return { mn: name, ops: `${F(d)}, ${R(a)}, ${R(b)}` };
      case 'asb':
        if (mn === 'or' && d === b) return { mn: `mr${dot}`, ops: `${R(a)}, ${R(d)}` };
        if (mn === 'nor' && d === b) return { mn: `not${dot}`, ops: `${R(a)}, ${R(d)}` };
        return { mn: name, ops: `${R(a)}, ${R(d)}, ${R(b)}` };
      case 'as': return b ? null : { mn: name, ops: `${R(a)}, ${R(d)}` };
      case 'ab': return d ? null : { mn: name, ops: `${ra0(a)}, ${R(b)}` };
      case 'db': return a ? null : { mn: name, ops: `${R(d)}, ${R(b)}` };
      case 'b': return d || a ? null : { mn: name, ops: R(b) };
      case 'd': return a || b ? null : { mn: name, ops: R(d) };
      case 's': return a || b ? null : { mn: name, ops: R(d) };
      case '-': return d || a || b ? null : { mn: name, ops: '' };
      default: return null;
    }
  }

  function fpu(w, op) {
    const d = (w >>> 21) & 31;
    const a = (w >>> 16) & 31;
    const b = (w >>> 11) & 31;
    const c = (w >>> 6) & 31;
    const dot = w & 1 ? '.' : '';
    const xo5 = (w >>> 1) & 31;
    const A = op === 59 ? FA59 : FA63;
    if (A[xo5]) {
      const [mn, form] = A[xo5];
      const used = { d, a, b, c };
      // operand fields an A-form does not use must be zero
      for (const k of 'abc') if (!form.includes(k) && used[k]) return null;
      return { mn: `${mn}${dot}`, ops: [...form].map((k) => F(used[k])).join(', ') };
    }
    if (op === 59) return null;
    const xo = (w >>> 1) & 1023;
    if (FX63[xo]) return a ? null : { mn: `${FX63[xo]}${dot}`, ops: `${F(d)}, ${F(b)}` };
    switch (xo) {
      case 0: case 32: // fcmpu / fcmpo crfD, frA, frB
        if ((d & 3) || w & 1) return null;
        return { mn: xo ? 'fcmpo' : 'fcmpu', ops: `${CRF(d >> 2)}, ${F(a)}, ${F(b)}` };
      case 38: case 70: // mtfsb1 / mtfsb0 crbD
        if (a || b) return null;
        return { mn: `${xo === 38 ? 'mtfsb1' : 'mtfsb0'}${dot}`, ops: String(d) };
      case 64: // mcrfs crfD, crfS
        if ((d & 3) || (a & 3) || b || w & 1) return null;
        return { mn: 'mcrfs', ops: `${CRF(d >> 2)}, ${CRF(a >> 2)}` };
      case 134: // mtfsfi crfD, IMM
        if ((d & 3) || a || (b & 1)) return null;
        return { mn: `mtfsfi${dot}`, ops: `${d >> 2}, ${hx(b >> 1, 1)}` };
      case 583: // mffs frD
        if (a || b) return null;
        return { mn: `mffs${dot}`, ops: F(d) };
      case 711: { // mtfsf FM, frB
        if (w & 0x02010000) return null;
        return { mn: `mtfsf${dot}`, ops: `${hx((w >>> 17) & 255, 2)}, ${F(b)}` };
      }
      default: return null;
    }
  }

  function ps(w) {
    const d = (w >>> 21) & 31;
    const a = (w >>> 16) & 31;
    const b = (w >>> 11) & 31;
    const c = (w >>> 6) & 31;
    const dot = w & 1 ? '.' : '';
    const xo6 = (w >>> 1) & 63;
    if (PSQX[xo6]) { // psq_lx frD, rA|0, rB, W, I
      if (w & 1) return null;
      const upd = xo6 >= 32;
      return { mn: PSQX[xo6], ops: `${F(d)}, ${upd ? R(a) : ra0(a)}, ${R(b)}, ${(w >>> 10) & 1}, ${(w >>> 7) & 7}` };
    }
    const xo5 = (w >>> 1) & 31;
    if (PSA[xo5]) {
      const [mn, form] = PSA[xo5];
      const used = { d, a, b, c };
      for (const k of 'abc') if (!form.includes(k) && used[k]) return null;
      return { mn: `${mn}${dot}`, ops: [...form].map((k) => F(used[k])).join(', ') };
    }
    const xo = (w >>> 1) & 1023;
    if (xo === 1014) { // dcbz_l rA|0, rB
      if (d || w & 1) return null;
      return { mn: 'dcbz_l', ops: `${ra0(a)}, ${R(b)}` };
    }
    const e = PSX[xo];
    if (!e) return null;
    const [mn, form] = e;
    if (form === 'cab') {
      if ((d & 3) || w & 1) return null;
      return { mn, ops: `${CRF(d >> 2)}, ${F(a)}, ${F(b)}` };
    }
    if (form === 'db') return a ? null : { mn: `${mn}${dot}`, ops: `${F(d)}, ${F(b)}` };
    return { mn: `${mn}${dot}`, ops: `${F(d)}, ${F(a)}, ${F(b)}` };
  }

  function decode32(w, pc, data, off) {
    const op = w >>> 26;
    const d = (w >>> 21) & 31;
    const a = (w >>> 16) & 31;
    const imm = w & 0xffff;
    const simm = sx16(imm);
    switch (op) {
      case 3: // twi TO, rA, SIMM
        return TO[d] ? { mn: `tw${TO[d]}i`, ops: `${R(a)}, ${sh(simm)}` } : { mn: 'twi', ops: `${hx(d, 1)}, ${R(a)}, ${sh(simm)}` };
      case 4: return gekko ? ps(w) : null;
      case 7: return { mn: 'mulli', ops: `${R(d)}, ${R(a)}, ${sh(simm)}` };
      case 8: return { mn: 'subfic', ops: `${R(d)}, ${R(a)}, ${sh(simm)}` };
      case 10: case 11: { // cmpli / cmpi crfD, L, rA, IMM
        if (d & 3) return null;
        const crf = d >> 2;
        return { mn: op === 10 ? 'cmplwi' : 'cmpwi', ops: `${crf ? `${CRF(crf)}, ` : ''}${R(a)}, ${op === 10 ? hx(imm, 1) : sh(simm)}` };
      }
      case 12: return { mn: 'addic', ops: `${R(d)}, ${R(a)}, ${sh(simm)}` };
      case 13: return { mn: 'addic.', ops: `${R(d)}, ${R(a)}, ${sh(simm)}` };
      case 14: return a ? sdaRef({ mn: 'addi', ops: `${R(d)}, ${R(a)}, ${sh(simm)}` }, data, a, simm) : { mn: 'li', ops: `${R(d)}, ${sh(simm)}` };
      case 15: {
        if (a) return { mn: 'addis', ops: `${R(d)}, ${R(a)}, ${hx(imm, 1)}` };
        const r = { mn: 'lis', ops: `${R(d)}, ${hx(imm, 1)}` };
        const p = lisPair(data, off, d, imm);
        // formed: an address computed into a register (a pointer: code or data), not a load / store at it (D218)
        if (p !== null) Object.assign(r, { ops: `${r.ops} ; ${addr(p.t)}`, target: p.t, kind: 'data', ...(p.mem ? {} : { formed: true }) });
        return r;
      }
      case 16: return op16(w, pc);
      case 17: // sc
        return w === 0x44000002 ? { mn: 'sc', ops: '' } : null;
      case 18: {
        const li = (w & 0x03fffffc) - (w & 0x02000000 ? 0x04000000 : 0);
        const aa = (w >>> 1) & 1;
        const lk = w & 1;
        const t = (aa ? li : pc + li) >>> 0;
        return { mn: `b${lk ? 'l' : ''}${aa ? 'a' : ''}`, ops: addr(t), target: t, kind: lk ? 'call' : 'jump' };
      }
      case 19: return op19(w);
      case 20: case 21: case 23: return rlw(w, op);
      case 24:
        if (w === 0x60000000) return { mn: 'nop', ops: '' };
        return { mn: 'ori', ops: `${R(a)}, ${R(d)}, ${hx(imm, 1)}` };
      case 25: return { mn: 'oris', ops: `${R(a)}, ${R(d)}, ${hx(imm, 1)}` };
      case 26: return { mn: 'xori', ops: `${R(a)}, ${R(d)}, ${hx(imm, 1)}` };
      case 27: return { mn: 'xoris', ops: `${R(a)}, ${R(d)}, ${hx(imm, 1)}` };
      case 28: return { mn: 'andi.', ops: `${R(a)}, ${R(d)}, ${hx(imm, 1)}` };
      case 29: return { mn: 'andis.', ops: `${R(a)}, ${R(d)}, ${hx(imm, 1)}` };
      case 31: return op31(w);
      case 59: case 63: return p403 ? null : fpu(w, op); // the 403 has no FPU
      case 56: case 57: case 60: case 61: { // psq_l frD, d(rA), W, I (12-bit displacement)
        if (!gekko) return null;
        const dd = (w & 0x800) ? (w & 0xfff) - 0x1000 : w & 0xfff;
        return { mn: PSQ[op], ops: `${F(d)}, ${op & 1 ? `${sh(dd)}(${R(a)})` : mem(dd, a)}, ${(w >>> 15) & 1}, ${(w >>> 12) & 7}` };
      }
      default: break;
    }
    if (DMEM[op]) {
      const [mn, file, upd] = DMEM[op];
      if (p403 && file === 'f') return null;
      const reg = file === 'r' ? R(d) : F(d);
      const r = { mn, ops: `${reg}, ${upd ? `${sh(simm)}(${R(a)})` : mem(simm, a)}` };
      return upd || mn === 'lmw' || mn === 'stmw' ? r : sdaRef(r, data, a, simm);
    }
    return null;
  }

  return function decode(data, off, pc) {
    if (off + 4 > data.length) return dataBytes(data, off, Math.max(0, data.length - off));
    const w = word(data, off);
    const r = decode32(w, pc >>> 0, data, off);
    return r ? { len: 4, ...r } : { ...dataBytes(data, off, 4, '.long'), ops: hx(w, 8) };
  };
}

// Reset: 0x00000100, or 0xFFF00100 when MSR[IP] is set at reset (the 6xx / 7xx boot ROMs; the MPC5xx with its
// reset configuration word). The other exceptions follow at 0x100 steps (0x500 external interrupt, 0x900 decrementer).
const vectorsPpc = () => [
  { name: 'Start of the data', rel: 0, insn: true },
  { name: 'Reset (0x00000100)', target: 0x100 },
  { name: 'Reset, high vectors (0xFFF00100)', target: 0xfff00100 },
  { name: 'External interrupt (0x00000500)', target: 0x500 },
  { name: 'Decrementer (0x00000900)', target: 0x900 },
  { name: 'System call (0x00000C00)', target: 0xc00 },
];
const vectorsGekko = () => [
  { name: 'Start of the data', rel: 0, insn: true },
  { name: 'Reset (0xFFF00100)', target: 0xfff00100 },
  { name: 'DOL entry point (header 0xE0)', rel: 0xe0, size: 4 },
];

/**
 * Function starts by their prologue (D218, step 3), weak entries of the flow analysis: stwu r1, -x(r1) (the EABI
 * frame) with mflr r0 up to two instructions before or after it (GCC, Diab, CodeWarrior), or right after a blr;
 * addi r1, r1, -x followed by mflr r0 (Sega Model 3, D222).
 * Diab often starts with addi r11, r1, 0 (the old stack pointer): the start is there. Bosch engine controllers call
 * most of their functions from the tasks of the operating system, through descriptor tables a trace from the
 * vectors does not read; the prologues reach them (MED9.1: 2,088 of 2,587 functions untraced without them).
 */
const STWU_R1 = 0x9421;
const MFLR_R0 = 0x7c0802a6;
const BLR = 0x4e800020;
const ADDI_R11_R1 = 0x39610000;
function prologues(data) {
  const out = [];
  const n = data.length - (data.length % 4);
  for (let o = 0; o + 4 <= n; o += 4) {
    const at = (k) => (o + 4 * k >= 0 && o + 4 * k + 4 <= n ? word(data, o + 4 * k) : -1);
    // Sega's Model 3 compiler: addi r1, r1, -x / mflr r0 / stw r0, 0x0(r1) (a frame without the back chain)
    if (data[o] === 0x38 && data[o + 1] === 0x21 && data[o + 2] & 0x80) {
      if (at(1) === MFLR_R0 || at(2) === MFLR_R0) out.push({ off: o, weak: true });
      continue;
    }
    if (data[o] !== 0x94 || data[o + 1] !== 0x21 || !(data[o + 2] & 0x80)) continue; // stwu r1, -x(r1)
    const mflr = [-2, -1, 1, 2].find((k) => at(k) === MFLR_R0);
    if (mflr === undefined && at(-1) !== BLR) continue;
    let start = o;
    if (mflr !== undefined && mflr < 0) start = o + 4 * mflr;
    if (at((start - o) / 4 - 1) === ADDI_R11_R1) start -= 4;
    out.push({ off: start, weak: true });
  }
  return out;
}
void STWU_R1;

const common = { addrDigits: 8, addrMask: 0xffffffff, maxLen: 4, align: 4, avgLen: 4, word: 4, endian: 'be', entries: (data) => prologues(data) };
export const PPC = { id: 'ppc', name: 'PowerPC 32-bit (603 / 750 / 7xx)', ...common, decode: make(), vectors: vectorsPpc };
export const PPC_MPC5XX = { id: 'ppc-mpc5xx', name: 'PowerPC MPC5xx (RCPU)', ...common, decode: make({ sprs: SPR_MPC5XX }), vectors: vectorsPpc };
// The 403 starts at 0xFFFFFFFC, the last word of its boot ROM (a branch); its other exceptions are at EVPR + 0x100 …
const vectors403 = () => [
  { name: 'Start of the data', rel: 0, insn: true },
  { name: 'Reset (0xFFFFFFFC)', target: 0xfffffffc },
];
export const PPC_403 = { id: 'ppc-403', name: 'PowerPC 403GA / 403GCX', ...common, decode: make({ p403: true, sprs: SPR_403 }), vectors: vectors403 };
export const PPC_GEKKO ={ id: 'ppc-gekko', name: 'PowerPC Gekko / Broadway (paired singles)', ...common, decode: make({ gekko: true, sprs: SPR_GEKKO }), vectors: vectorsGekko };
export { written as ppcWritten, SPR_6XX, SPR_GEKKO, SPR_MPC5XX, SPR_403, DCR_403 };
