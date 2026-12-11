// Symbolic register values for the analyses (D154, D158): a constant (an address the code loads), an unknown (an
// index) or a constant plus an unknown times a scale, followed back through the straight run of instructions
// before a point (hist, oldest first, each { r: decoded, n: { mn, ops, a: operands } }). Shared by the table
// search (tables.js), the indirect jumps (indirect.js) and the code flow analysis (flow.js: copies of the data
// in RAM). Also: the mirrors of a memory map and the copy loops of the V810. No DOM; does not import flow.js.

import { cpuById, offOf, pcOf } from '../disasm/index.js';

export const HIST = 16;     // instructions of history looked at
export const MIN_ADDR = 0x100; // a base below this is a small displacement, not a table
export const MAX_BOUND = 65536;

// ---- numbers and operands ----

/** "0x1F", "-0x05", "$1F", "#12" (decimal), "1Fh" -> number, NaN otherwise. */
export function numv(s) {
  const t = String(s).trim().replace(/^#/, '');
  let m = /^(-?)0x([0-9a-f]+)$/i.exec(t);
  if (m) return (m[1] ? -1 : 1) * Number.parseInt(m[2], 16);
  m = /^(-?)\$([0-9a-f]+)$/i.exec(t);
  if (m) return (m[1] ? -1 : 1) * Number.parseInt(m[2], 16);
  m = /^([0-9][0-9a-f]*)h$/i.exec(t);
  if (m) return Number.parseInt(m[1], 16);
  if (/^-?\d+$/.test(t)) return Number.parseInt(t, 10);
  return NaN;
}

/** Operands split at the commas outside (), [] (a comment after " ; " or " @ " dropped). */
export function splitOps(s) {
  const text = String(s ?? '').split(/ ; | @ /)[0];
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}

/** A decoded instruction as the rules read it: { mn, ops (without a comment), a: operands }. */
export function normInsn(r) {
  const mn = r.mn ?? '';
  const ops = (r.ops ?? '').split(/ ; | @ /)[0].trim();
  return { mn, ops, a: splitOps(ops) };
}

const pow2 = (n) => n > 1 && (n & (n - 1)) === 0;
export const maskBound = (m) => (Number.isFinite(m) && pow2(m + 1) && m + 1 <= MAX_BOUND ? m + 1 : 0);

export function readInt(data, off, size, be) {
  if (off < 0 || off + size > data.length) return null;
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + data[off + (be ? i : size - 1 - i)];
  return v;
}

// ---- addresses ----

/**
 * The offset of a CPU address in data of n bytes at `base`, also through the mirrors of the memory map (V810:
 * a 27-bit bus — 0xFFF2803C is 0x07F2803C on a Virtual Boy — and the Virtual Boy ROM repeated in
 * 0x07000000–0x07FFFFFF), or -1.
 */
export function offIn(cpu, base, n, addr) {
  const o = offOf(cpu, base, addr >>> 0);
  if (o >= 0 && o < n) return o;
  // the Virtual Boy (a V810 cartridge ROM at 0x07xxxxxx): 27 address lines, the ROM repeated in its area
  if (cpu.id === 'v810' && base >>> 24 === 0x07) {
    const m = (addr & 0x07ffffff) >>> 0;
    if (m >>> 24 !== 0x07) return -1;
    const d = offOf(cpu, base, m);
    if (d >= 0 && d < n) return d;
    if (n > 0 && (n & (n - 1)) === 0 && (base - 0x07000000) % n === 0) return (m - 0x07000000) & (n - 1);
  }
  return -1;
}

/**
 * The offset in the data of a CPU address: directly, through the mirrors of the memory map (offIn), or through a
 * copy the code makes of the data in RAM (copy loops, D158); -1 when none.
 */
export function mapAddress(copies, cpu, base, n, addr) {
  const a = addr >>> 0;
  const o = offOf(cpu, base, a);
  if (o >= 0 && o < n) return o;
  const cp = copies?.length ? copies.find((x) => a >= x.dst && a < x.dst + x.len) : null;
  if (cp) return offIn(cpu, base, n, (cp.src + (a - cp.dst)) >>> 0);
  return offIn(cpu, base, n, a);
}

// ---- symbolic values: { c: constant part or null, idx: an unknown is added, scale: of the unknown, reg, disp,
// dk: a displacement added to an unknown with no base yet (index + 4 before index * 4: a field of a record) } ----

export const K = (c) => ({ c, idx: false, scale: 1 });
export const D = (c) => ({ c, idx: false, scale: 1, disp: true }); // a displacement: never a base on its own
export const U = (reg, scale = 1, dk = 0) => ({ c: null, idx: true, scale, reg, dk });

export function add(a, b) {
  if (a.c === null && b.c === null) {
    // the same unknown twice (x + (x << 2) = x * 5): the scales add up
    if (a.reg && a.reg === b.reg) return U(a.reg, a.scale + b.scale, (a.dk ?? 0) + (b.dk ?? 0));
    return U(a.reg ?? b.reg, a.scale);
  }
  if (a.c === null) return b.disp ? { ...a, dk: (a.dk ?? 0) + b.c } : { c: b.c + (a.dk ?? 0), idx: true, scale: a.scale, reg: a.reg };
  if (b.c === null) return a.disp ? { ...b, dk: (b.dk ?? 0) + a.c } : { c: a.c + (b.dk ?? 0), idx: true, scale: b.scale, reg: b.reg };
  const idx = a.idx || b.idx;
  return { c: a.c + b.c, idx, scale: a.idx ? a.scale : b.scale, reg: a.idx ? a.reg : b.reg, disp: a.disp && b.disp };
}
export function shl(a, k) {
  if (a.c === null) return { ...a, scale: a.scale * 2 ** k, dk: (a.dk ?? 0) * 2 ** k };
  if (!a.idx) return K(a.c * 2 ** k);
  return U(a.reg);
}
export function mulv(a, n) {
  if (a.c === null) return { ...a, scale: a.scale * n, dk: (a.dk ?? 0) * n };
  if (!a.idx) return K(a.c * n);
  return U(a.reg);
}

/** The symbolic value of `reg` just before hist[at]: def(h, reg, valueOf) -> undefined (no write), null (unknown) or a value. */
export function symBefore(hist, at, reg, def, depth = 0) {
  for (let i = at - 1; i >= 0 && at - i <= HIST; i--) {
    const h = hist[i];
    if (h.r.kind === 'call') return U(reg);
    const v = def(h, reg, (r2) => (depth < 6 ? symBefore(hist, i, r2, def, depth + 1) : U(r2)));
    if (v === undefined) continue;
    return v ?? U(reg);
  }
  return U(reg);
}

/**
 * The bound of an index from the instructions before the read: walking back with the set of registers the index
 * came through; step(n, regs, i) -> { bound, from } | { add: reg } | { drop: reg } | undefined.
 */
export function boundBefore(hist, at, startRegs, step) {
  const regs = new Set(startRegs.filter(Boolean));
  for (let i = at - 1; i >= 0 && at - i <= HIST && regs.size; i--) {
    if (hist[i].r.kind === 'call') break;
    const s = step(hist[i].n, regs, i);
    if (!s) continue;
    if (s.bound) return s;
    if (s.add) regs.add(s.add);
    if (s.drop) regs.delete(s.drop);
  }
  return null;
}

// =====================================================================================================
// NEC V810 (D158): addresses from movhi / movea / addi / ori (r0 is 0); an index added (add), shifted (shl) or
// multiplied by a constant (mul: records)
// =====================================================================================================

export const V810_NOWRITE = /^(st\.|out\.|cmp|cmpf|jmp|jr|jal|b|nop|ldsr|trap|reti|halt|ei|di)/;
export const V810_FPU = /^(cmpf\.s|addf\.s|subf\.s|mulf\.s|divf\.s|cvt\.sw|trnc\.sw)$/;

export function v810Def(h, reg, valueOf) {
  const { mn } = h.n;
  const a = h.n.a;
  const vo = (r) => (r === 'r0' ? K(0) : valueOf(r));
  if (reg === 'r0') return K(0);
  if (/^(mul|mulu|div|divu)$/.test(mn) && reg === 'r30') return null; // the high word / the remainder
  const dst = a[a.length - 1];
  if (dst !== reg || V810_NOWRITE.test(mn)) return undefined;
  if (a.length === 3) { // format 5: imm, reg1, reg2
    const imm = numv(a[0]);
    const src = a[1];
    if (mn === 'movhi') return add(vo(src), K(((imm & 0xffff) << 16) >>> 0));
    if (mn === 'movea' || mn === 'addi') return add(vo(src), src === 'r0' ? K(imm) : D(imm));
    if (mn === 'ori') { const s = vo(src); return s.c !== null && !s.idx ? K((s.c | imm) >>> 0) : null; }
    if (mn === 'andi') { const s = vo(src); return s.c !== null && !s.idx ? K(s.c & imm) : { ...s, reg }; } // a mask keeps the index (its bound: boundV810)
    return null;
  }
  if (a.length === 2) {
    const src = a[0];
    const isReg = /^r\d+$/.test(src);
    if (mn === 'mov') return isReg ? vo(src) : K(numv(src));
    if (mn === 'add') {
      if (!isReg) return add(vo(reg), D(numv(src)));
      return src === reg ? shl(vo(reg), 1) : add(vo(reg), vo(src));
    }
    if (mn === 'shl' && !isReg) return shl(vo(reg), numv(src));
    if (mn === 'mul' || mn === 'mulu') {
      if (!isReg) return null;
      const x = vo(src);
      const y = vo(reg);
      if (x.c !== null && !x.idx) return mulv(y, x.c);
      if (y.c !== null && !y.idx) return mulv(x, y.c);
      return null;
    }
  }
  return null;
}

export function boundV810(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set, i) => {
    const { mn } = n;
    const a = n.a;
    if (mn === 'cmp' && a.length === 2) {
      const [x, y] = a;
      const other = set.has(y) ? x : set.has(x) ? y : null;
      if (other === null) return undefined;
      const v = /^r\d+$/.test(other) ? (other === 'r0' ? K(0) : symBefore(hist, i, other, v810Def)) : K(numv(other));
      if (v.c === null || v.idx || v.c <= 0 || v.c > MAX_BOUND) return undefined;
      // "index <= N" (bnh / ble to the table, or their opposite past it): N + 1 elements
      const br = hist[i + 1]?.n.mn ?? '';
      const le = /^(bnh|ble|bh|bgt)$/.test(br);
      return { bound: v.c + (le ? 1 : 0), from: `cmp ${n.ops}${br ? ` / ${br}` : ''}` };
    }
    const dst = a[a.length - 1];
    if (!set.has(dst) || V810_NOWRITE.test(mn)) return undefined;
    if (mn === 'andi') { const b = maskBound(numv(a[0])); return b ? { bound: b, from: `andi ${a[0]}` } : { add: a[1] }; }
    if (mn === 'mov' && /^r\d+$/.test(a[0])) return { add: a[0] };
    if (/^(shl|add|mul|mulu|movhi|movea|addi)$/.test(mn)) return a.length === 3 && a[1] !== 'r0' ? { add: a[1] } : undefined;
    return { drop: dst };
  });
}

/**
 * The address a V810 load reads: { v: symbolic address, width, dst, kind: 'ld' | 'in' } or null — the base register
 * plus the displacement, or the displacement alone as the base with the register as the index (sign-extended:
 * -0x8000.. reaches the top 32 KB, where a ROM at 0xFFF80000 is — the Mayjinsen sub CPU).
 */
export function v810LoadAddress(h, hist, at) {
  const lm = /^(ld|in)\.([bhw])$/.exec(h.n.mn);
  const a = h.n.a;
  if (!lm || a.length !== 2) return null;
  const m = /^(-?0x[0-9A-F]+)\[(r\d+)\]$/i.exec(a[0]);
  if (!m) return null;
  const base = m[2] === 'r0' ? K(0) : symBefore(hist, at, m[2], v810Def);
  const disp = numv(m[1]);
  let v = add(base, base.c === null ? D(disp) : K(disp));
  if (v.c === null && Math.abs(v.dk ?? disp) >= MIN_ADDR) v = { c: (v.dk ?? disp) >>> 0, idx: true, scale: base.scale, reg: base.reg };
  return { v, width: lm[2] === 'b' ? 1 : lm[2] === 'h' ? 2 : 4, dst: a[1], kind: lm[1] };
}

/**
 * A copy loop (D158): ld.w 0x0[rS], rT ... st.w rT, 0x0[rD] with rS / rD constants before the loop, both advanced
 * by the element size after it, and a counter (add -1, rC / bne, rC a constant) or an end (cmp rE, rS, rE a
 * constant) — data copied to RAM at boot. { src, dst, len } or null.
 */
export function copyV810(h, hist, at, aheadFn) {
  const sm = /^st\.([bhw])$/.exec(h.n.mn);
  if (!sm || h.n.a.length !== 2) return null;
  const [rT, mem] = h.n.a;
  const dm = /^0x0\[(r\d+)\]$/.exec(mem);
  if (!dm) return null;
  const rD = dm[1];
  let li = -1;
  let rS = null;
  for (let i = at - 1; i >= 0 && at - i <= 4; i--) {
    const n = hist[i].n;
    const lm = /^(ld|in)\.([bhw])$/.exec(n.mn);
    if (lm && lm[2] === sm[1] && n.a[1] === rT) { const m = /^0x0\[(r\d+)\]$/.exec(n.a[0]); if (m) { li = i; rS = m[1]; } break; }
  }
  if (li < 0 || rS === rD) return null;
  const S = symBefore(hist, li, rS, v810Def);
  const Dv = symBefore(hist, at, rD, v810Def);
  if (S.c === null || S.idx || Dv.c === null || Dv.idx) return null;
  const size = sm[1] === 'b' ? 1 : sm[1] === 'h' ? 2 : 4;
  const ah = aheadFn();
  const adds = new Set();
  let counter = null;
  let endReg = null;
  for (const x of ah) {
    const { mn } = x.n;
    const a = x.n.a;
    if (mn === 'add' && a.length === 2 && numv(a[0]) === size) adds.add(a[1]);
    else if (mn === 'add' && a.length === 2 && numv(a[0]) === -1) counter = a[1];
    else if (mn === 'cmp' && a.length === 2 && (a[1] === rS || a[1] === rD)) endReg = { r: a[0], of: a[1] };
    else if (/^b/.test(mn) && mn !== 'br') break;
  }
  if (!adds.has(rS) || !adds.has(rD)) return null;
  let len = 0;
  if (counter) {
    const C = symBefore(hist, at, counter, v810Def);
    if (C.c !== null && !C.idx) len = C.c * size;
  } else if (endReg && /^r\d+$/.test(endReg.r)) {
    const E = symBefore(hist, at, endReg.r, v810Def);
    if (E.c !== null && !E.idx) len = (E.c >>> 0) - ((endReg.of === rS ? S.c : Dv.c) >>> 0);
  }
  if (len <= 0 || len > 1 << 26) return null;
  return { src: S.c >>> 0, dst: Dv.c >>> 0, len };
}

// =====================================================================================================
// PowerPC (D218): addresses from lis / addi / addis / ori (clang also li lo + addis ha); (rA|0) written 0; an index
// shifted (slwi) and added (add); r13 / r2 the small data bases when the data sets them once (sda: sdaOf)
// =====================================================================================================

const PPC_UPDATE = /^(lbz|lhz|lha|lwz|lfs|lfd|stb|sth|stw|stfs|stfd|psq_l|psq_st)ux?$/;
// the first operand is not a GPR written: stores, compares, traps, branches, mt…, cache and system, FPU, paired singles
export const PPC_NOWRITE = /^(st|cmp|tw|trap|b|mt|dcb|icb|sync|isync|eieio|sc|rfi|rfci|tlbia|tlbie|tlbld|tlbli|tlbwe|tlbsync|cr|mcrf|mcrxr|mcrfs|nop|ecow|psq_st|f|ps_|wrtee|dccci|iccci|icread)/;
export function ppcDef(sda) {
  return (h, reg, valueOf) => {
    const { mn, a } = h.n;
    const vo = (r) => (r === '0' ? K(0) : (r === 'r13' || r === 'r2') && sda?.[r.slice(1)] != null ? K(sda[r.slice(1)]) : valueOf(r));
    if (PPC_UPDATE.test(mn)) { // the base register gets the address
      const m = /\((r\d+)\)$/.exec(a[1] ?? '');
      if (m && m[1] === reg) return null;
      if (/^r\d+$/.test(a[2] ?? '') && a[1] === reg) return null;
    }
    if (PPC_NOWRITE.test(mn) || a[0] !== reg) return undefined;
    const imm = (s) => numv(s);
    const hi = (s) => ((imm(s) & 0xffff) * 65536) >>> 0;
    switch (mn) {
      case 'li': return K(imm(a[1]));
      case 'lis': return K(hi(a[1]));
      case 'addi': return a[1] === 'r1' ? null : add(vo(a[1]), D(imm(a[2])));
      case 'addis': return add(vo(a[1]), K(hi(a[2])));
      case 'ori': case 'oris': {
        const s = vo(a[1]);
        const k = mn === 'ori' ? imm(a[2]) : hi(a[2]);
        return s.c !== null && !s.idx ? K((s.c | k) >>> 0) : null;
      }
      case 'mr': return vo(a[1]);
      case 'add': return add(vo(a[1]), vo(a[2]));
      case 'slwi': return shl(vo(a[1]), imm(a[2]));
      case 'clrlwi': case 'extsb': case 'extsh': case 'andi.': { // a mask keeps the index; its bound is read from here (boundPpc)
        const s = vo(a[1]);
        return s.c !== null && !s.idx ? null : { ...s, reg };
      }
      default: return null;
    }
  };
}

/** The bound of a PowerPC index: cmplwi rI, N (N + 1: the branch to the default comes after), andi. / clrlwi masks. */
export function boundPpc(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    if (n.mn === 'cmplwi' && set.has(a[a.length - 2])) {
      const v = numv(a[a.length - 1]);
      return v >= 0 && v < MAX_BOUND ? { bound: v + 1, from: `cmplwi ${a[a.length - 2]}, ${a[a.length - 1]}` } : undefined;
    }
    if (PPC_NOWRITE.test(n.mn) || !set.has(a[0])) return undefined;
    if (n.mn === 'andi.') { const b = maskBound(numv(a[2])); return b ? { bound: b, from: `andi. ${a[2]}` } : { add: a[1] }; }
    if (n.mn === 'clrlwi') { const k = numv(a[2]); return k >= 16 && k < 32 ? { bound: 2 ** (32 - k), from: `clrlwi ${a[2]}` } : { add: a[1] }; }
    if (/^(mr|slwi|add|addi|extsb|extsh)$/.test(n.mn)) return { add: a[1] };
    return { drop: a[0] };
  });
}

const COPY_RULES = { v810: copyV810 };
const ENDS = (r) => r.kind === 'jump' || r.kind === 'return' || r.kind === 'stop';

/** Whether copy loops are looked for on this CPU. */
export const copiesSupported = (cpuId) => !!COPY_RULES[cpuId];

/**
 * The copy loops of the traced code of a flow (flags: instruction starts in bit 0, modeAt / ctxAt as flow.js
 * keeps them): [{ src, dst, len }], at most 256.
 */
export function findCopies(flow, data) {
  const rule = COPY_RULES[flow.cpu];
  if (!rule) return [];
  const cpu = cpuById(flow.cpu);
  const { flags, base } = flow;
  const n = Math.min(flags.length, data.length);
  const out = [];
  let hist = [];
  let prevEnd = -1;
  const decodeAt = (o) => cpu.decode(data, o, pcOf(cpu, base, o), flow.ctxAt.get(o) ? { ...flow.ctxAt.get(o) } : undefined);
  for (let o = 0; o < n && out.length < 256;) {
    if (!(flags[o] & 1)) { o++; continue; }
    const r = decodeAt(o);
    const len = r.len || cpu.align;
    if (o !== prevEnd) hist = [];
    const h = { r, n: normInsn(r), off: o, pc: pcOf(cpu, base, o), data, base };
    hist.push(h);
    if (hist.length > HIST + 1) hist.shift();
    if (/^st\./.test(h.n.mn)) {
      const ahead = () => {
        const a = [];
        let p = o + len;
        for (let k = 0; k < 6 && p < n && flags[p] & 1; k++) {
          const x = decodeAt(p);
          a.push({ r: x, n: normInsn(x) });
          if (ENDS(x)) break;
          p += x.len || cpu.align;
        }
        return a;
      };
      try {
        const cp = rule(h, hist, hist.length - 1, ahead);
        if (cp && !out.some((x) => x.src === cp.src && x.dst === cp.dst)) out.push(cp);
      } catch { /* an unexpected operand text: no copy here */ }
    }
    prevEnd = ENDS(r) ? -1 : o + len;
    o += len;
  }
  return out;
}
