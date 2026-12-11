// Infineon TriCore disassembler (D90): TC1.3.1 .. TC1.6.2 (AUDO, AURIX TC2xx / TC3xx) and the TC1.8 additions
// (AURIX TC4xx). The encodings come from the Infineon TC1.8 architecture manual, volume 2, through
// tools/make-tricore.mjs (tricore-ops.js); this module formats them.
//
// Syntax of the manual, lowercase: d0-d15, a0-a15, e0-e14 (pairs), p0-p14 (address pairs), q0/q4/q8/q12,
// #immediate, [a4]0x10, [a4+]0x4 (post-increment), [+a4]0x4 (pre-increment), [p4+c]0x4 (circular),
// [p4+r] (bit-reverse), d5ul (multiply operand modifiers). Numbers in the 0x convention (D59).
// 16-bit little-endian halfwords; bit 0 of the first halfword set = 32-bit instruction.

import { OPS } from './tricore-ops.js';
import { hx, shx, dataBytes } from './format.js';

// --- core special function registers (MFCR / MTCR), Infineon TC1.6 / TC1.8 volume 1 ------------------------------
const CSFR = new Map([
  [0xfe00, 'pcxi'], [0xfe04, 'psw'], [0xfe08, 'pc'], [0xfe14, 'syscon'], [0xfe18, 'cpu_id'], [0xfe1c, 'core_id'],
  [0xfe20, 'biv'], [0xfe24, 'btv'], [0xfe28, 'isp'], [0xfe2c, 'icr'], [0xfe38, 'fcx'], [0xfe3c, 'lcx'],
  [0x9400, 'compat'], [0xe400, 'tps_con'], [0xe404, 'tps_timer0'], [0xe408, 'tps_timer1'], [0xe40c, 'tps_timer2'],
  [0x8100, 'pma0'], [0x8104, 'pma1'], [0x8108, 'pma2'],
  [0x9000, 'dcon2'], [0x9008, 'dcon1'], [0x900c, 'smacon'], [0x9010, 'dstr'], [0x9018, 'datr'], [0x901c, 'deadd'],
  [0x9020, 'diear'], [0x9024, 'dietr'], [0x9040, 'dcon0'],
  [0x9200, 'pstr'], [0x9204, 'pcon1'], [0x9208, 'pcon2'], [0x920c, 'pcon0'], [0x9210, 'piear'], [0x9214, 'pietr'],
  [0xfd00, 'dbgsr'], [0xfd08, 'exevt'], [0xfd0c, 'crevt'], [0xfd10, 'swevt'], [0xfd30, 'trig_acc'],
  [0xfd40, 'dms'], [0xfd44, 'dcx'], [0xfd48, 'dbgtcr'], [0xfc00, 'ccnt'], [0xfc04, 'icnt'], [0xfc08, 'm1cnt'],
  [0xfc0c, 'm2cnt'], [0xfc10, 'm3cnt'], [0xfc14, 'cctrl'],
  [0xa000, 'fpu_trap_con'], [0xa004, 'fpu_trap_pc'], [0xa008, 'fpu_trap_opc'], [0xa010, 'fpu_trap_src1'],
  [0xa014, 'fpu_trap_src2'], [0xa018, 'fpu_trap_src3'],
]);
for (let n = 0; n < 16; n++) {
  CSFR.set(0xc000 + 8 * n, `dpr${n}_l`); CSFR.set(0xc004 + 8 * n, `dpr${n}_u`);
  CSFR.set(0xd000 + 8 * n, `cpr${n}_l`); CSFR.set(0xd004 + 8 * n, `cpr${n}_u`);
  CSFR.set(0xff00 + 4 * n, `d${n}`); CSFR.set(0xff80 + 4 * n, `a${n}`);
}
for (let n = 0; n < 4; n++) {
  CSFR.set(0xe000 + 4 * n, `cpxe_${n}`); CSFR.set(0xe010 + 4 * n, `dpre_${n}`); CSFR.set(0xe020 + 4 * n, `dpwe_${n}`);
}
for (let n = 0; n < 8; n++) { CSFR.set(0xf000 + 8 * n, `tr${n}evt`); CSFR.set(0xf004 + 8 * n, `tr${n}adr`); }
export const csfrName = (v) => CSFR.get(v) ?? hx(v, 4);

// --- the table --------------------------------------------------------------------------------------------------
const CALLS = new Set(['call', 'calla', 'calli', 'fcall', 'fcalla', 'fcalli', 'jl', 'jla', 'jli', 'syscall', 'hvcall']);
const JUMPS = new Set(['j', 'ja', 'ji', 'jri', 'loopu']);
const RETURNS = new Set(['ret', 'rfe', 'rfm', 'fret', 'rfh']);

function parseEntry([bits, value, mask, mn, regs, imms, ops]) {
  const reg = {};
  for (const [, l, lo] of regs.matchAll(/([abcd])(\d+)/g)) reg[l] = +lo;
  const imm = {};
  for (const part of imms.split(' ').filter(Boolean)) {
    const [name, spec] = part.split('=');
    imm[name] = spec.split('+').map((s) => s.split('.').map(Number));
  }
  const kind = CALLS.has(mn) ? 'call' : JUMPS.has(mn) ? 'jump' : RETURNS.has(mn) ? 'return'
    : (/^j/.test(mn) || mn === 'loop') ? 'branch' : null;
  return { bits, value, mask, mn, reg, imm, ops: ops ? ops.split(' ') : [], kind };
}

const T16 = Array.from({ length: 256 }, () => []);
const T32 = Array.from({ length: 256 }, () => []);
for (const row of OPS) {
  const e = parseEntry(row);
  const t = e.bits === 32 ? T32 : T16;
  for (let b = 0; b < 256; b++) if ((b & e.mask & 0xff) === (e.value & 0xff)) t[b].push(e);
}
const pop = (m) => { let n = 0; for (; m; m &= m - 1) n++; return n; };
for (const t of [T16, T32]) for (const list of t) list.sort((a, b) => pop(b.mask) - pop(a.mask));

// --- operands ---------------------------------------------------------------------------------------------------
const WIDTH = { const4: 4, const8: 8, const9: 9, const16: 16, off4: 4, off10: 10, off16: 16, off18: 18, disp4: 4, disp8: 8, disp15: 15, disp24: 24 };
const sext = (v, w) => (v & (1 << (w - 1)) ? v - 2 ** w : v);
const u32 = (v) => v >>> 0;

function field(w, parts) {
  let v = 0;
  for (const [hi, lo, at] of parts) v += ((w >>> lo) & ((1 << (hi - lo + 1)) - 1)) * 2 ** at;
  return v;
}

function immOf(e, w, name) {
  const parts = e.imm[name];
  return parts ? field(w, parts) : 0;
}

/** Branch target from the encoded displacement (the operation part of each instruction page). */
function targetOf(kind, e, w, pc) {
  switch (kind) {
    case 'rel24': return u32(pc + 2 * sext(immOf(e, w, 'disp24'), 24));
    case 'abs24': { const d = immOf(e, w, 'disp24'); return u32(((d >>> 20) & 0xf) * 0x10000000 + (d & 0xfffff) * 2); }
    case 'rel15': return u32(pc + 2 * sext(immOf(e, w, 'disp15'), 15));
    case 'rel8': return u32(pc + 2 * sext(immOf(e, w, 'disp8'), 8));
    case 'rel4': return u32(pc + 2 * immOf(e, w, 'disp4'));
    case 'rel4p16': return u32(pc + 2 * (immOf(e, w, 'disp4') + 16));
    case 'loop4': return u32(pc + 2 * immOf(e, w, 'disp4') - 32);
    default: return pc;
  }
}

/** Absolute address of the 18-bit absolute mode: {off18[17:14], 14'b0, off18[13:0]}. */
const abs18 = (v) => u32(((v >>> 14) & 0xf) * 0x10000000 + (v & 0x3fff));

function regName(e, w, spec, out) {
  const kind = spec[0];
  const x = spec.slice(1);
  const n = /^\d+$/.test(x) ? +x : (w >>> e.reg[x]) & 15;
  // register pairs start at an even register, quad registers at 0 / 4 / 8 / 12 ("n must be even")
  if (((kind === 'e' || kind === 'p') && n & 1) || (kind === 'q' && n & 3)) out.bad = true;
  return `${kind}${n}`;
}

function decodeOperands(e, w, pc, out) {
  const parts = [];
  for (const op of e.ops) {
    const f = op.split(':');
    switch (f[0]) {
      case 'r': parts.push(regName(e, w, f[1], out) + (f[2] ?? '')); break;
      case 'x': parts.push(f[1]); break;
      case 'i': {
        const v = immOf(e, w, f[1]);
        const s = f[2] === 's' && WIDTH[f[1]] ? sext(v, WIDTH[f[1]]) : v;
        parts.push(`#${shx(s, 1)}`);
        break;
      }
      case 'c16': parts.push(csfrName(immOf(e, w, 'const16'))); break;
      case 'a18': {
        const t = abs18(immOf(e, w, 'off18'));
        parts.push(hx(t, 8));
        out.target ??= t;
        out.kind ??= 'data';
        break;
      }
      case 't': {
        const t = targetOf(f[1], e, w, pc);
        parts.push(hx(t, 8));
        out.target = t;
        break;
      }
      case 'm': {
        const [, mode, base, off, ext, scale] = f;
        let o = 0;
        if (off) {
          o = immOf(e, w, off);
          if (ext === 's') o = sext(o, WIDTH[off]);
          o *= +scale;
        }
        const r = regName(e, w, base, out);
        const os = off ? (o ? shx(o, 1) : '') : '';
        switch (mode) {
          case 'post': parts.push(`[${r}+]${os}`); break;
          case 'pre': parts.push(`[+${r}]${os}`); break;
          case 'circ': parts.push(`[${r}+c]${os}`); break;
          case 'rev': parts.push(`[${r}+r]`); break;
          default: parts.push(`[${r}]${os}`);
        }
        break;
      }
      default: parts.push('?');
    }
  }
  return parts.join(', ');
}

function decode(data, off, pc) {
  if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
  const h = data[off] | (data[off + 1] << 8);
  const is32 = h & 1;
  if (is32 && off + 4 > data.length) return dataBytes(data, off, data.length - off);
  const w = is32 ? u32(h | (data[off + 2] << 16) | (data[off + 3] << 24)) : h;
  const len = is32 ? 4 : 2;
  const list = (is32 ? T32 : T16)[w & 0xff];
  for (const e of list) {
    if (u32(w & e.mask) !== e.value) continue;
    const out = {};
    const ops = decodeOperands(e, w, pc, out);
    if (out.bad) break; // an odd register pair: not a valid instruction
    const r = { len, mn: e.mn, ops };
    let kind = e.kind;
    // "ji a11" returns from a JL / JLA / JLI call (they do not save the context)
    if (e.mn === 'ji' && ops === 'a11') kind = 'return';
    if (kind) r.kind = kind;
    else if (out.kind) r.kind = out.kind;
    if (out.target !== undefined && r.kind !== 'return') r.target = out.target;
    if (e.mn === 'debug') r.kind = 'stop';
    return r;
  }
  return { ...dataBytes(data, off, len, is32 ? '.word' : '.hword'), ops: hx(w, is32 ? 8 : 4) };
}

// --- entry points -----------------------------------------------------------------------------------------------
/**
 * TC1.3 / TC1.6 devices without a boot header start at the beginning of the flash; an AURIX boot mode header
 * (BMHD: boot mode index, ID 0xB359, start address) at the start of a flash dump holds the start address at +4.
 */
function vectorsTricore() {
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    { name: 'BMHD start address (+0x04)', rel: 4, size: 4 },
  ];
}

/** Whether a flash dump starts with an AURIX boot mode header (BMHD ID 0xB359 at +2). */
export function hasBmhd(data) {
  return data.length >= 8 && data[2] === 0x59 && data[3] === 0xb3;
}

/**
 * A boot loader / flash image starting with a jump to its own code (D105): "movh.a aN, #hi; lea aN, [aN]lo",
 * up to two nop, "ji aN" (the TC1.x start from internal flash at 0x80000000 / 0xA0000000, e.g. the SIMOS18 boot
 * loader). The image is placed at the 256 MB segment of the target (0x8... cached or 0xA... non-cached flash) and
 * the target must lie inside it. Returns { base, entry } or null.
 */
export function tricoreBootJump(d) {
  if (d.length < 64) return null;
  const at = (o) => (o + 1 < d.length ? decode(d, o, 0) : null);
  const m = at(0);
  const mh = m?.mn === 'movh.a' && /^(a\d+), #0x([0-9A-F]+)$/.exec(m.ops);
  if (!mh) return null;
  let o = m.len;
  const l = at(o);
  const le = l?.mn === 'lea' && /^(a\d+), \[(a\d+)\](-?)0x([0-9A-F]+)$/.exec(l.ops);
  if (!le || le[1] !== mh[1] || le[2] !== mh[1]) return null;
  o += l.len;
  let j = at(o);
  for (let k = 0; k < 2 && j?.mn === 'nop'; k++) { o += j.len; j = at(o); }
  if (j?.mn !== 'ji' || j.ops !== mh[1]) return null;
  const entry = ((parseInt(mh[2], 16) << 16) + (le[3] ? -1 : 1) * parseInt(le[4], 16)) >>> 0;
  const seg = entry >>> 28;
  if (seg !== 8 && seg !== 0xa) return null;
  const base = (seg << 28) >>> 0;
  if (entry - base <= o || entry - base >= d.length || entry & 1) return null;
  return { base, entry };
}

export const TRICORE = {
  id: 'tricore', name: 'Infineon TriCore', addrDigits: 8, addrMask: 0xffffffff, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'le',
  decode, vectors: vectorsTricore,
  // code flow analysis (D107): a boot jump at the start (movh.a / lea / ji) and where it goes
  entries(data, base) {
    const b = tricoreBootJump(data);
    return b && b.base === base ? [{ off: 0, name: 'start' }, { off: b.entry - base, name: 'boot' }] : [];
  },
};
export { decode as decodeTricore };
