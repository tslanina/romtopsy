// Targets of indirect jumps and calls for the code flow analysis (D109): a register loaded with a constant just
// before the jump (ARM / Thumb literal or adr, MIPS lui + addiu / ori, RISC-V lui / auipc + addi, AArch64 adrp
// + add, TriCore movh.a + lea, SH mov.l @(disp,pc), 68000 lea / movea.l #, Z80 ld hl,nn, ST20 ldc (+ ldpi)
// before gcall), a pointer in the data (6502 jmp (abs)) and jump tables (68000 X(pc,Dn) word offsets or a list
// of branches, ARM ldr pc,[pc,Rn,lsl #2], Thumb-2 tbb / tbh, 6502 jmp (abs,x)).
//
// The decoders' text is the interface: operands are parsed with the decoders' own syntax. Only the straight
// run of instructions before the jump on the same path (hist, oldest first) is looked at, and any other write
// to the register (or a call, which may clobber it) makes the value unknown.
//
// resolveIndirect(...) -> null (nothing special: the decoder's target, if any, is used) or
//   { kind: 'jump' | 'call', ends?, targets: [{ pc, cpu? }], table?: { off, size, count } }
// which replaces the decoder's target (6502 jmp (abs) and 68000 jmp X(pc,Dn) give the pointer / table there).

import { pcOf } from '../disasm/index.js';
import { normInsn, symBefore, v810Def, boundV810, v810LoadAddress, mapAddress, HIST as SYM_HIST, K, U, add, numv, ppcDef } from './symbolic.js';
import { sdaOf } from '../disasm/ppc.js';

const HIST = 12;
export const HISTORY = Math.max(HIST, SYM_HIST);
const num = (s) => {
  const m = /^(-?)(?:0x|\$)?([0-9a-f]+)$/i.exec(s.trim());
  return m ? (m[1] ? -1 : 1) * Number.parseInt(m[2], 16) : NaN;
};
const u32 = (v) => v >>> 0;

function read(data, off, size, be) {
  if (off < 0 || off + size > data.length) return null;
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + data[off + (be ? i : size - 1 - i)];
  return v;
}

/**
 * The value of `reg` just before hist[at] by walking back: def(h, reg, valueOf) returns a number (the value it
 * sets, possibly from an earlier value via valueOf), undefined (it does not write reg) or null (it writes reg
 * with something unknown).
 */
function valueBefore(hist, at, reg, def, depth = 0) {
  for (let i = at - 1; i >= 0 && at - i <= HIST; i--) {
    const h = hist[i];
    if (h.r.kind === 'call') return null; // a call may clobber it
    const v = def(h, reg, (r2) => (depth < 4 ? valueBefore(hist, i, r2, def, depth + 1) : null));
    if (v === undefined) continue;
    return v;
  }
  return null;
}

/**
 * Entries of a jump table at `off`: entry(i) -> target offset or -1 (stops). Stops at the end of the data, at a
 * known instruction, where the table runs into the code it points to, or after `max` entries.
 */
function scanTable(flow, data, off, size, entry, max = 256, forward = false) {
  const out = [];
  let minTarget = Infinity;
  for (let i = 0; i < max; i++) {
    const pos = off + i * size;
    if (pos + size > data.length) break;
    if (i > 0 && pos >= minTarget) break;
    if (flow.flags[pos] & 1) break; // F_START
    const t = entry(i, pos);
    if (t === -2) { out.push(-1); continue; } // an entry with no target (keeps its place)
    if (t < 0) break;
    if (forward && t < pos + size) break; // offsets past the table: an entry into the table is not one
    out.push(t);
    if (t > off && t < minTarget) minTarget = t;
  }
  return out;
}

/**
 * Entries of a switch table indexed by `reg`: N + 1 after "cmp reg, #N" (with its bhi / bcs to the default)
 * just before, else `fallback`.
 */
function switchBound(hist, reg, fallback) {
  for (let i = hist.length - 1; i >= 0 && hist.length - i <= 6; i--) {
    const { mn, ops = '' } = hist[i].r;
    const m = new RegExp(`^${reg}, #(0x[0-9A-F]+|\\d+)$`).exec(ops);
    if (/^cmp/.test(mn) && m) return Math.min(1024, num(m[1]) + 1);
    if (ops.startsWith(`${reg},`) && !/^(cmp|tst)/.test(mn)) break;
  }
  return fallback;
}

// ---- ARM / Thumb / Thumb-2 ----
const ARM_IDS = new Set(['arm', 'arm-be', 'thumb', 'thumb-be', 'thumb2', 'thumb2-be']);
const ARM_REG = '(?:r\\d+|sb|sl|fp|ip|lr)';
const COND = '(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le|al)?';
const ARM_NOWRITE = /^(str|stm|cmp|cmn|tst|teq|push|vst|vcmp|b|bl|bx|blx|cb|it)/;
function armDef(c) {
  const be = c.endian === 'be';
  return (h, reg, valueOf) => {
    const { mn, ops = '' } = h.r;
    if (new RegExp(`^ldr${COND}(\\.w)?$`).test(mn) && ops.startsWith(`${reg}, [pc`) && h.r.target !== undefined) {
      const v = read(h.data, h.r.target - h.base, 4, be);
      return v === null ? null : v;
    }
    if ((mn === 'adr' || /^add/.test(mn)) && new RegExp(`^${reg}, pc, `).test(ops) && h.r.target !== undefined) return h.r.target;
    if (/^(mov|movw)/.test(mn) && new RegExp(`^${reg}, (${ARM_REG})$`).test(ops)) return valueOf(ops.split(', ')[1]);
    if (/^(pop|ldm)/.test(mn) && new RegExp(`\\b${reg}\\b`).test(ops)) return null;
    if (ops.startsWith(`${reg},`) && !ARM_NOWRITE.test(mn)) return null;
    return undefined;
  };
}
function resolveArm(c, r, off, hist, data, base, flow) {
  const mn = r.mn;
  const ops = r.ops ?? '';
  const thumbCpu = c.modes?.thumb;
  const armCpu = c.modes?.arm;
  const isThumb = !thumbCpu;
  const asTarget = (v, interwork) => {
    if (!interwork) return { pc: u32(v) };
    if (v & 1) return { pc: u32(v & ~1), cpu: isThumb ? undefined : thumbCpu };
    return { pc: u32(v), cpu: isThumb ? armCpu : undefined };
  };
  // ldr pc, [pc, #x]: a jump to the literal
  if (r.kind === 'data' && new RegExp(`^ldr${COND}(\\.w)?$`).test(mn) && ops.startsWith('pc, [pc') && r.target !== undefined) {
    const v = read(data, r.target - base, 4, c.endian === 'be');
    return { kind: 'jump', ends: true, targets: v === null ? [] : [asTarget(v, true)] };
  }
  // ldr pc, [pc, Rn, lsl #2]: a table of addresses after the instruction
  const lt = /^pc, \[pc, (\w+), lsl #(0x)?2\]$/.exec(ops);
  if (new RegExp(`^ldr${COND}(\\.w)?$`).test(mn) && lt) {
    const tableOff = isThumb ? ((off + 4) & ~3) : off + 8; // pc + 8 (ARM) / align4(pc + 4) (Thumb-2)
    const be = c.endian === 'be';
    const t = scanTable(flow, data, tableOff, 4, (i, pos) => {
      const v = read(data, pos, 4, be);
      const o = v === null ? -1 : (v & ~1) - base;
      return o >= 0 && o < data.length ? o : -1;
    }, switchBound(hist, lt[1], 256));
    return { kind: 'jump', ends: true, targets: t.map((o) => ({ pc: u32(o + base) })), table: t.length ? { off: tableOff, size: 4, count: t.length } : undefined };
  }
  // tbb [pc, Rn] / tbh [pc, Rn, lsl #1]: byte / halfword offsets x 2 from the table (= pc + 4)
  const tb = /^\[pc, (\w+)/.exec(ops);
  if ((mn === 'tbb' || mn === 'tbh') && tb) {
    const size = mn === 'tbb' ? 1 : 2;
    const tableOff = off + 4;
    const t = scanTable(flow, data, tableOff, size, (i, pos) => {
      const v = read(data, pos, size, c.endian === 'be');
      return v === null ? -1 : tableOff + 2 * v;
    }, switchBound(hist, tb[1], 256), true);
    return { kind: 'jump', ends: true, targets: t.map((o) => ({ pc: u32(o + base) })), table: t.length ? { off: tableOff, size, count: t.length } : undefined };
  }
  // bx Rn / blx Rn / mov pc, Rn
  let reg = null;
  let interwork = true;
  if (new RegExp(`^(bx|blx)${COND}$`).test(mn) && new RegExp(`^${ARM_REG}$`).test(ops)) reg = ops;
  else if (/^mov/.test(mn) && new RegExp(`^pc, (${ARM_REG})$`).test(ops)) { reg = ops.slice(4); interwork = false; }
  if (!reg || reg === 'lr') return null;
  const v = valueBefore(hist, hist.length, reg, armDef(c));
  return v === null ? null : { kind: r.kind, targets: [asTarget(v, interwork)] };
}

// ---- MIPS ----
const MIPS_STORE = /^(sb|sh|sw|swl|swr|sd|sdl|sdr|sc|scd|swc1|sdc1|swc2|sdc2|cache|pref|s\.s|s\.d)$/;
function mipsDef(h, reg, valueOf) {
  const { mn, ops = '' } = h.r;
  const a = ops.split(' ; ')[0].split(', ');
  if (a[0] !== reg || MIPS_STORE.test(mn) || /^(b|j|t)/.test(mn) || (h.r.kind && h.r.kind !== 'data')) return undefined;
  if (mn === 'lui') return u32(num(a[1]) << 16);
  if (mn === 'li') return u32(num(a[1]));
  if ((mn === 'addiu' || mn === 'daddiu' || mn === 'addi') && a.length === 3) {
    const b = valueOf(a[1]);
    return b === null ? null : u32(b + num(a[2]));
  }
  if (mn === 'ori' && a.length === 3) {
    const b = valueOf(a[1]);
    return b === null ? null : u32(b | num(a[2]));
  }
  if (mn === 'move' && a.length === 2) return valueOf(a[1]);
  return null;
}
function resolveMips(c, r, off, hist) {
  if (r.mn !== 'jr' && r.mn !== 'jalr') return null;
  const reg = (r.ops ?? '').split(', ').pop();
  if (!reg || reg === '$ra') return null;
  const v = valueBefore(hist, hist.length, reg, mipsDef);
  return v === null ? null : { kind: r.kind, targets: [{ pc: v }] };
}

// ---- RISC-V ----
const RV_STORE = /^(c\.)?(sb|sh|sw|sd|fsw|fsd|fsh|fsq|sc\.w|sc\.d)$/;
function rvDef(h, reg, valueOf) {
  const { mn, ops = '' } = h.r;
  const a = ops.split(' ; ')[0].split(', ');
  if (a[0] !== reg || RV_STORE.test(mn) || /^(c\.)?(b|j)/.test(mn) || h.r.kind === 'call') return undefined;
  if (/^(c\.)?lui$/.test(mn)) return u32(num(a[1]) * 4096);
  if (mn === 'auipc') return u32(h.pc + num(a[1]) * 4096);
  if (/^(c\.)?li$/.test(mn)) return u32(num(a[1]));
  if (/^(c\.)?addiw?$/.test(mn)) {
    const src = a.length === 3 ? a[1] : a[0];
    const b = valueOf(src);
    return b === null ? null : u32(b + num(a[a.length - 1]));
  }
  if (/^(c\.)?mv$/.test(mn)) return valueOf(a[1]);
  return null;
}
function resolveRiscv(c, r, off, hist) {
  if (!/^(c\.)?(jalr|jr)$/.test(r.mn)) return null;
  const last = (r.ops ?? '').split(', ').pop();
  const m = /^(-?0x[0-9A-F]+)?\(?([a-z0-9]+)\)?$/i.exec(last ?? '');
  if (!m || m[2] === 'ra' && r.kind !== 'call') return null;
  const v = valueBefore(hist, hist.length, m[2], rvDef);
  return v === null ? null : { kind: r.kind, targets: [{ pc: u32(v + (m[1] ? num(m[1]) : 0)) }] };
}

// ---- AArch64 ----
function a64Def(h, reg, valueOf) {
  const { mn, ops = '' } = h.r;
  const a = ops.split(', ');
  const w = `w${reg.slice(1)}`;
  if ((a[0] !== reg && a[0] !== w) || /^(st|cmp|cmn|tst|b|cb|tb)/.test(mn)) return undefined;
  if (mn === 'adrp' || mn === 'adr') return h.r.target ?? null;
  if (mn === 'add' && a.length === 3 && a[1] === reg && /^#/.test(a[2])) {
    const b = valueOf(reg);
    return b === null ? null : b + num(a[2].slice(1));
  }
  if (mn === 'mov' && a.length === 2 && /^x\d+$/.test(a[1])) return valueOf(a[1]);
  return null;
}
function resolveA64(c, r, off, hist) {
  if (r.mn !== 'br' && r.mn !== 'blr') return null;
  const reg = r.ops ?? '';
  if (!/^x\d+$/.test(reg) || reg === 'x30') return null;
  const v = valueBefore(hist, hist.length, reg, a64Def);
  return v === null ? null : { kind: r.kind, targets: [{ pc: v }] };
}

// ---- TriCore ----
function tcDef(h, reg, valueOf) {
  const { mn, ops = '' } = h.r;
  const a = ops.split(', ');
  if (a[0] !== reg) return undefined;
  if (mn === 'movh.a') return u32(num(a[1].replace('#', '')) << 16);
  const m = /^\[(a\d+)\](-?0x[0-9A-F]+)$/i.exec(a[1] ?? '');
  if (mn === 'lea' && m) {
    const b = valueOf(m[1]);
    return b === null ? null : u32(b + num(m[2]));
  }
  if (mn === 'mov.aa' && /^a\d+$/.test(a[1] ?? '')) return valueOf(a[1]);
  return null;
}
function resolveTricore(c, r, off, hist) {
  if (!/^(ji|calli|jli|fcalli)$/.test(r.mn)) return null;
  const reg = r.ops ?? '';
  if (!/^a\d+$/.test(reg) || (r.mn === 'ji' && reg === 'a11')) return null;
  const v = valueBefore(hist, hist.length, reg, tcDef);
  return v === null ? null : { kind: r.kind, targets: [{ pc: v }] };
}

// ---- SuperH ----
function shDef(c) {
  const be = c.endian === 'be';
  return (h, reg) => {
    const { mn, ops = '' } = h.r;
    const main = ops.split(' ; ')[0];
    if (!main.endsWith(`,${reg}`) || /^(cmp|tst)/.test(mn)) return undefined;
    if (/^mov\.[lw]$/.test(mn) && /^@\(.*,pc\)/.test(main) && h.r.target !== undefined) {
      const size = mn === 'mov.l' ? 4 : 2;
      const v = read(h.data, h.r.target - h.base, size, be);
      if (v === null) return null;
      return size === 2 ? u32((v << 16) >> 16) : v;
    }
    if (mn === 'mova' && h.r.target !== undefined) return h.r.target;
    return null;
  };
}
function resolveSh(c, r, off, hist) {
  const m = /^@?(r\d+)$/.exec(r.ops ?? '');
  if (!m || !/^(jmp|jsr|braf|bsrf)$/.test(r.mn)) return null;
  const v = valueBefore(hist, hist.length, m[1], shDef(c));
  if (v === null) return null;
  return { kind: r.kind, targets: [{ pc: /^b/.test(r.mn) ? u32(r.pc + 4 + v) : v }] };
}

// ---- 68000 ----
function m68Def(h, reg) {
  const { mn, ops = '' } = h.r;
  if (/^movem/.test(mn)) return null;
  if (ops.includes(`(${reg})+`) || ops.includes(`-(${reg})`)) return null;
  if (!ops.endsWith(`,${reg}`) || /^(cmp|tst|btst)/.test(mn)) return undefined;
  if (/^lea/.test(mn) && h.r.target !== undefined) return h.r.target;
  const m = /^#(0x[0-9A-F]+),/.exec(ops);
  if (/^movea?\.l$/.test(mn) && m) return num(m[1]);
  return null;
}
function resolve68k(c, r, off, hist, data, base, flow) {
  const ops = r.ops ?? '';
  if (r.mn !== 'jmp' && r.mn !== 'jsr') return null;
  // X(pc,Dn.w): a table at X
  const t = /^(0x[0-9A-F]+)\(pc,(d\d)\.[wl]\)$/.exec(ops);
  if (t && r.target !== undefined) {
    const tableOff = r.target - base;
    const prev = hist[hist.length - 1]?.r;
    const words = prev && /^move\.w$/.test(prev.mn) && prev.target === r.target && (prev.ops ?? '').endsWith(`,${t[2]}`);
    if (words) { // word offsets from the table
      const list = scanTable(flow, data, tableOff, 2, (i, pos) => {
        const v = read(data, pos, 2, true);
        const o = tableOff + ((v << 16) >> 16);
        return o >= 0 && o < data.length && !(o & 1) && o !== pos ? o : -1;
      });
      return { kind: r.kind, targets: list.map((o) => ({ pc: o + base })), table: list.length ? { off: tableOff, size: 2, count: list.length } : undefined };
    }
    // a list of branches (bra.w / jmp) of one length
    const out = [];
    let len = 0;
    for (let o = tableOff, i = 0; i < 128 && o >= 0 && o < data.length; i++) {
      const e = c.decode(data, o, o + base);
      if (e.invalid || e.kind !== 'jump' || e.target === undefined || (len && e.len !== len)) break;
      len = e.len;
      out.push({ pc: o + base });
      o += e.len;
    }
    return { kind: r.kind, targets: out };
  }
  const m = /^\((a\d)\)$/.exec(ops);
  if (!m) return null;
  const v = valueBefore(hist, hist.length, m[1], m68Def);
  return v === null ? null : { kind: r.kind, targets: [{ pc: v }] };
}

// ---- Z80 ----
function z80Def(h, reg) {
  const { mn, ops = '' } = h.r;
  const parts = reg === 'hl' ? ['hl', 'h', 'l'] : [reg];
  const writes = parts.some((p) => ops.startsWith(`${p},`)) || ((mn === 'inc' || mn === 'dec' || mn === 'pop') && parts.includes(ops))
    || (mn === 'ex' && ops.includes(reg)) || mn === 'exx';
  if (!writes) return undefined;
  const m = new RegExp(`^${reg},(0x[0-9A-F]+)$`).exec(ops);
  return mn === 'ld' && m ? num(m[1]) : null;
}
function resolveZ80(c, r, off, hist) {
  const m = /^\((hl|ix|iy)\)$/.exec(r.ops ?? '');
  if (r.mn !== 'jp' || !m) return null;
  const v = valueBefore(hist, hist.length, m[1], z80Def);
  return v === null ? null : { kind: 'jump', targets: [{ pc: v }] };
}

// ---- 6502 / 65C02 / 65C816 ----
function resolve65(c, r, off, hist, data, base, flow) {
  const m = /^\((0x[0-9A-F]+)(,x)?\)$/.exec(r.ops ?? '');
  if (!/^(jmp|jsr)$/.test(r.mn) || !m) return null;
  const ptr = num(m[1]);
  const bank = r.pc & ~0xffff;
  const pOff = ptr + (c.addrMask > 0xffff ? bank : 0) - base;
  if (!m[2]) { // jmp (abs): the address stored there (when the pointer is in the data)
    const v = read(data, pOff, 2, false);
    return { kind: r.kind, ends: r.kind === 'jump', targets: v === null ? [] : [{ pc: bank | v }] };
  }
  const list = scanTable(flow, data, pOff, 2, (i, pos) => {
    const v = read(data, pos, 2, false);
    const o = v === null ? -1 : (bank | v) - base;
    return o >= 0 && o < data.length ? o : -1;
  }, 64);
  return { kind: r.kind, ends: r.kind === 'jump', targets: list.map((o) => ({ pc: o + base })), table: list.length ? { off: pOff, size: 2, count: list.length } : undefined };
}

// ---- ST20 / transputer ----
function resolveTransputer(c, r, off, hist) {
  if (r.mn !== 'gcall') return null;
  const p = hist[hist.length - 1];
  if (!p) return null;
  if (p.r.mn === 'ldpi') {
    const q = hist[hist.length - 2];
    return q && q.r.mn === 'ldc' && q.r.target !== undefined ? { kind: 'call', targets: [{ pc: q.r.target }] } : null;
  }
  if (p.r.mn === 'ldc' && p.r.target === undefined) {
    const v = num(p.r.ops ?? '');
    return Number.isFinite(v) ? { kind: 'call', targets: [{ pc: u32(v) }] } : null;
  }
  return null;
}

// ---- NEC V810 (D158) ----
/**
 * jmp [rN]: rN a constant (movhi / movea), or a word read from a table with an index (ld.w disp[rB], rN — the
 * GCC switch: shl 0x2, r30 / movhi hi, r30, r1 / ld.w lo[r1], r30 / jmp [r30]). The table is read where the data
 * is (the mirrors of the memory map, a copy in RAM: flow.copies); its entries are as many as the cmp / andi
 * before allows, zero entries (unused cases) skipped. jmp [r31] is a return.
 */
function resolveV810(c, r, off, hist, data, base, flow) {
  if (r.mn !== 'jmp') return null;
  const m = /^\[(r\d+)\]$/.exec(r.ops ?? '');
  if (!m || m[1] === 'r31') return null;
  const reg = m[1];
  const nh = hist.map((h) => ({ ...h, n: normInsn(h.r) }));
  const v = symBefore(nh, nh.length, reg, v810Def);
  if (v.c !== null && !v.idx) return { kind: 'jump', ends: true, targets: [{ pc: v.c >>> 0 }] };
  // the last write of rN: a load from a table
  let i = nh.length - 1;
  for (; i >= 0 && nh.length - i <= HIST; i--) {
    const a = nh[i].n.a;
    if (nh[i].r.kind === 'call') return null;
    if (a[a.length - 1] === reg && !/^(st\.|out\.|cmp|b)/.test(nh[i].n.mn)) break;
  }
  if (i < 0 || nh[i].n.mn !== 'ld.w') return null;
  const la = v810LoadAddress(nh[i], nh, i);
  if (!la || la.v.c === null || !la.v.idx) return null;
  const n = flow.reach ?? data.length;
  const tOff = mapAddress(flow.copies, c, base, n, la.v.c >>> 0);
  if (tOff < 0) return { kind: 'jump', ends: true, targets: [] };
  const b = boundV810(nh, i, [la.v.reg]);
  const max = b ? Math.min(1024, b.bound) : 256;
  const list = scanTable(flow, data, tOff, 4, (k, pos) => {
    const val = read(data, pos, 4, false);
    if (val === null) return -1;
    if (val === 0) return -2; // an unused case
    const o = mapAddress(flow.copies, c, base, n, val);
    return o >= 0 && o % 2 === 0 ? o : -1;
  }, max);
  while (list.length && list[list.length - 1] < 0) list.pop();
  return { kind: 'jump', ends: true, targets: list.map((o) => ({ pc: o < 0 ? NaN : pcOf(c, base, o) })), table: list.length ? { off: tOff, size: 4, count: list.length } : undefined };
}

// ---- PowerPC (D218, step 3) ----
// bctr / bctrl jump through CTR, set by mtctr rX (blrl through LR, set by mtlr rX). rX holds a constant (lis + addi / ori: a function pointer), or an
// entry of a switch table: lwzx rX, rT, rI with rT the table (lis / addi, or li + addis as clang puts them) and rI
// the index times 4 — absolute addresses (Diab, CodeWarrior, GCC without -fpic), or offsets from the table added
// to it (add rX, rX, rT: position-independent code). The number of entries: cmplwi rI, N with bgt / ble (N + 1)
// or bge / blt (N) to the default case.
/** the instruction of hist (before `at`) that last wrote `reg`, or -1 */
function ppcWriter(nh, at, reg, def) {
  for (let i = at - 1; i >= 0 && at - i <= HIST; i--) {
    if (nh[i].r.kind === 'call') return -1;
    if (def(nh[i], reg, () => U(reg)) !== undefined) return i;
  }
  return -1;
}
function resolvePpc(c, r, off, hist, data, base, flow) {
  // through CTR, or through LR: mtlr rX / blrl is how Diab-compiled code (Bosch) calls a function pointer
  if (r.mn !== 'bctr' && r.mn !== 'bctrl' && r.mn !== 'blrl') return null;
  const via = r.mn === 'blrl' ? 'mtlr' : 'mtctr';
  const nh = hist.map((h) => ({ ...h, n: normInsn(h.r) }));
  let m = nh.length - 1;
  for (; m >= 0 && nh.length - m <= HIST; m--) {
    if (nh[m].r.kind === 'call') return null;
    if (nh[m].n.mn === via) break;
  }
  if (m < 0 || nh.length - m > HIST || nh[m].n.mn !== via) return null;
  const def = ppcDef(sdaOf(data));
  const reg = nh[m].n.a[0];
  const v = symBefore(nh, m, reg, def);
  if (v.c !== null && !v.idx) return { kind: r.kind, targets: [{ pc: v.c >>> 0 }] };
  if (r.kind !== 'jump') return null;
  // a switch table: the entry loaded by lwzx (absolute), or added to the table address (relative)
  let w = ppcWriter(nh, m, reg, def);
  if (w < 0) return null;
  let relative = null;
  if (nh[w].n.mn === 'add') {
    const [, x, y] = nh[w].n.a;
    for (const [ld, other] of [[x, y], [y, x]]) {
      const lw = ppcWriter(nh, w, ld, def);
      if (lw >= 0 && nh[lw].n.mn === 'lwzx') {
        const ob = symBefore(nh, w, other, def);
        if (ob.c !== null && !ob.idx) { relative = ob.c >>> 0; w = lw; break; }
      }
    }
    if (relative === null) return null;
  }
  let at;
  if (nh[w].n.mn === 'lwzx') {
    const [, ra, rb] = nh[w].n.a;
    at = add(ra === '0' ? K(0) : symBefore(nh, w, ra, def), symBefore(nh, w, rb, def));
  } else if (nh[w].n.mn === 'lwz' && relative === null) {
    // Diab: slwi r11, rI, 2 / addis r12, r11, ha / lwz r11, lo(r12) — the index added to the high half
    const mm = /^(-?0x[0-9A-F]+)\((r\d+)\)$/i.exec(nh[w].n.a[1] ?? '');
    if (!mm) return null;
    at = add(symBefore(nh, w, mm[2], def), K(numv(mm[1])));
  } else return null;
  if (at.c === null || !at.idx || at.scale !== 4) return null;
  const tAddr = at.c >>> 0;
  if (relative !== null && relative !== tAddr) return null;
  const n = flow.reach ?? data.length;
  const tOff = mapAddress(flow.copies, c, base, n, tAddr);
  if (tOff < 0) return { kind: 'jump', ends: true, targets: [] };
  // the bound: the last cmplwi before the load, with the branch after it
  let max = 256;
  for (let i = w - 1; i >= 0 && w - i <= HIST; i--) {
    if (nh[i].n.mn === 'cmplwi') {
      const k = numv(nh[i].n.a[nh[i].n.a.length - 1]);
      const br = nh[i + 1]?.n.mn ?? '';
      if (Number.isFinite(k) && k >= 0 && k < 1024) max = /^b(ge|lt)/.test(br) ? k : k + 1;
      break;
    }
  }
  const t = scanTable(flow, data, tOff, 4, (i, pos) => {
    const e = read(data, pos, 4, true);
    if (e === null) return -1;
    const o = relative !== null ? tOff + (e | 0) : mapAddress(flow.copies, c, base, n, e);
    return o >= 0 && o < n && o % 4 === 0 ? o : -1;
  }, max, false);
  return { kind: 'jump', ends: true, targets: t.map((o) => ({ pc: pcOf(c, base, o) })), table: t.length ? { off: tOff, size: 4, count: t.length } : undefined };
}

/**
 * The indirect targets of instruction r at `off` (decoded by c) after the instructions `hist` of its path
 * ({ r, off, pc, data, base } each, oldest first), or null.
 */
export function resolveIndirect(c, r, off, hist, data, base, flow) {
  if (r.kind !== 'jump' && r.kind !== 'call' && r.kind !== 'data') return null;
  const id = c.id;
  if (r.kind === 'data') return ARM_IDS.has(id) ? resolveArm(c, r, off, hist, data, base, flow) : null;
  if (ARM_IDS.has(id)) return resolveArm(c, r, off, hist, data, base, flow);
  if (id.startsWith('mips')) return resolveMips(c, r, off, hist);
  if (id.startsWith('riscv')) return resolveRiscv(c, r, off, hist);
  if (id === 'a64') return resolveA64(c, r, off, hist);
  if (id === 'tricore') return resolveTricore(c, r, off, hist);
  if (id.startsWith('sh')) return resolveSh(c, r, off, hist);
  if (id === '68000') return resolve68k(c, r, off, hist, data, base, flow);
  if (id === 'z80') return resolveZ80(c, r, off, hist);
  if (id === '6502' || id === '65c02' || id.startsWith('g65816')) return resolve65(c, r, off, hist, data, base, flow);
  if (id === 'transputer') return resolveTransputer(c, r, off, hist);
  if (id === 'v810') return resolveV810(c, r, off, hist, data, base, flow);
  if (id.startsWith('ppc')) return resolvePpc(c, r, off, hist, data, base, flow);
  return null;
}
