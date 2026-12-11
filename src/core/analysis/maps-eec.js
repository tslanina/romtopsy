// Find maps in data, Ford 8061 / 8065 (D214): the calibration the traced code points at. EEC strategies read a curve
// or a table through a lookup routine and pass its address in a register — the sum of a base register and an offset
// (ad3w R32,Rf0,0x0078 / ad3w R38,Rfc,0x0122) or a constant (ldw R38,0x9BF0) — and, for a 2D table, the number of its
// columns in another one (ldzbw R34,0x0A) just before the call.
//
// The base registers (Rf0-Rfe on A9L, R7c-R8a on 8BAC, Re2-Ee on EEC-V) are loaded at startup in ways that differ
// from strategy to strategy (a list in the header, ldw, copy loops), so their values come from the data instead: the
// value that puts the most of a register's offsets on the starts of curves (findPairCurves finds those on its own)
// and none of them into the middle of one. A routine whose pointers land on curves reads curves; one that also gets a
// small constant from every call reads tables of that many columns. A table runs to the next thing the code points at
// (or the next curve, or code): back to back, as the calibration is laid out.

import { cpuById, offOf, pcOf } from '../disasm/index.js';
import { F_START, F_CODE } from './flowflags.js';
import { gridCostAt, findPairCurves } from './maps.js';

const WINDOW = 5;         // the loads looked at before a call
const VOTES_MIN = 3;      // a base value needs this many offsets on curve starts (less those inside a curve, twice)
const VOTES_LEAD = 1.5;   // ... and this many times the score of the next value
const ON_CURVE = 0.5;     // a curve routine: at least this share of its pointers on curve starts
const COLS_SHARE = 0.8;   // a table routine: a constant 2-32 in the same register at this share of its calls
const SITES_MIN = 2;      // calls a routine needs
const ROUTINE_COST = 1.0; // a table routine: the median cost of its tables at most this
const CAL_MARGIN = 0x200; // curves the code does not point at: this close to the maps it does at most
const MAX_ROWS = 32;
const ARG = 0x1000; // the bytes after a call, as registers ARG + position
const PACK = 0x2000; // ... a word of them read as base register and offset

const reg = (s) => { const m = /^R([0-9a-f]+)$/.exec(s ?? ''); return m ? Number.parseInt(m[1], 16) : -1; };
const imm = (s) => (/^0x[0-9A-F]+$/.test(s ?? '') ? Number.parseInt(s.slice(2), 16) : null);

/** The calls of the traced code with the pointer and constant loads just before each: [{ pc, target, ptrs, consts }]. */
function callSites(cpu, data, flow) {
  const { flags, base } = flow;
  const sites = [];
  let recent = [];
  for (let o = 0; o < data.length; o++) {
    if (!(flags[o] & F_START)) continue;
    const saved = flow.ctxAt.get(o); // (8065: the bank a ROMBANK prefix gives a call)
    const r = cpu.decode(data, o, pcOf(cpu, base, o), saved ? { ...saved } : undefined);
    const len = r.len || 1;
    if (r.kind === 'call' && r.target !== undefined) {
      const ptrs = [];
      const consts = new Map();
      for (const q of recent) {
        if (q.ptr) ptrs.push(q.ptr);
        if (q.k) consts.set(q.k.r, q.k.v);
      }
      // the bytes after the call (D213; EEC-V passes its maps so): each byte a constant, each word a pointer into
      // the bank of the call — or packed, as BBS4's helper unpacks it: the top 3 bits pick a base register Rf0-Rfe,
      // the other 13 the offset from it — as if in registers ARG / PACK + their position
      const args = flow.items.get(o + len);
      if (args?.args) {
        const bank = pcOf(cpu, base, o) & ~0xffff;
        for (let i = 0; i < args.size; i++) {
          const a = o + len + i;
          consts.set(ARG + i, data[a]);
          if (i + 1 >= args.size) continue;
          const w = data[a] | (data[a + 1] << 8);
          ptrs.push({ r: ARG + i, b: 0, imm: w, at: o, bank, arg: true });
          ptrs.push({ r: PACK + i, b: 0xf0 + ((w >> 13) << 1), imm: w & 0x1fff, at: o, arg: true });
        }
      }
      sites.push({ pc: pcOf(cpu, base, o), target: r.target, ptrs, consts });
      recent = [];
    } else if (r.kind === 'jump' || r.kind === 'return') recent = [];
    else if (r.kind !== 'branch' && r.mn !== 'rombank') { // (a conditional branch keeps the loads: the call is on its way on)
      const ops = r.ops ? r.ops.split(',') : [];
      const dst = reg(ops[0]);
      const q = {};
      if (r.mn === 'ad3w' && dst > 0 && reg(ops[1]) > 0 && imm(ops[2]) !== null) q.ptr = { r: dst, b: reg(ops[1]), imm: imm(ops[2]), at: o };
      else if (r.mn === 'ldw' && dst > 0 && imm(ops[1]) !== null) { q.ptr = { r: dst, b: 0, imm: imm(ops[1]), at: o }; q.k = { r: dst, v: imm(ops[1]) }; }
      else if (/^(ldb|ldzbw|ldsbw)$/.test(r.mn) && dst > 0 && imm(ops[1]) !== null) q.k = { r: dst, v: imm(ops[1]) };
      // a later write to a register drops what was loaded into it before
      if (dst >= 0) recent = recent.filter((p) => !((p.ptr && p.ptr.r === dst) || (p.k && p.k.r === dst)));
      recent.push(q);
      if (recent.length > WINDOW) recent.shift();
    }
    o += len - 1;
  }
  return sites;
}

/**
 * The maps the code of an EEC strategy points at. curves: findPairCurves' result for the data. Returns
 * { bases: Map(register -> address), curves: Map(offset of a curve the code reads -> offsets of the instructions that
 * point at it), tables: [{ kind: 'grid', off, cols, rows, signed, cost, routine, refs, sure }], starts: sorted offsets
 * of everything the code points at }. (sure: false — rows by the smoothness of the bytes, nothing after it to end it.)
 */
export function eecCodeMaps(data, flow, curves, { stopAtCode = true } = {}) {
  const cpu = cpuById(flow.cpu);
  const { flags, base } = flow;
  const sites = callSites(cpu, data, flow);
  const toOff = (addr16, bank) => { const o = offOf(cpu, base, bank | (addr16 & 0xffff)); return o >= 0 && o < data.length ? o : -1; };
  const curveAt = new Set(curves.map((c) => c.off));
  const inCurve = new Uint8Array(data.length); // past the first byte of a curve
  for (const c of curves) inCurve.fill(1, c.off + 1, Math.min(data.length, c.off + c.points * 2 * c.size));

  // base registers: the value that puts the most distinct offsets on curve starts — from the instructions first
  // (ad3w R32,Rf0,0x0078), then for the registers left from the packed words after calls (only a guess at what a
  // helper does with them: on an EEC-IV strategy they are counts and bytes, and would only blur the votes)
  const curveAddr = curves.map((c) => pcOf(cpu, base, c.off));
  const bases = new Map();
  for (const packed of [false, true]) {
    const offsets = new Map(); // register -> Set of offsets
    for (const s of sites) {
      for (const p of s.ptrs) {
        if (!p.b || !!p.arg !== packed || bases.has(p.b)) continue;
        if (!offsets.has(p.b)) offsets.set(p.b, new Set());
        offsets.get(p.b).add(p.imm);
      }
    }
    for (const [b, set] of offsets) { const v = baseOf(set); if (v) bases.set(b, v); }
  }
  function baseOf(set) {
    const votes = new Map();
    for (const k of set) for (const a of curveAddr) {
      const key = (a & ~0xffff) | ((a - k) & 0xffff); // the bank of the curve, the 16 bits of the base
      votes.set(key, (votes.get(key) ?? 0) + 1);
    }
    const scored = [];
    for (const [key, hits] of votes) {
      if (hits < VOTES_MIN) continue;
      const bank = key & ~0xffff;
      let mid = 0;
      for (const k of set) { const o = toOff(key + k, bank); if (o >= 0 && inCurve[o]) mid++; }
      scored.push({ B: key & 0xffff, bank, score: hits - 2 * mid });
    }
    scored.sort((x, y) => y.score - x.score);
    const [b0, b1] = scored;
    return b0 && b0.score >= VOTES_MIN && b0.score >= VOTES_LEAD * Math.max(0, b1?.score ?? 0) ? b0 : null;
  }
  // constants (ldw R38,0x9BF0) are in the bank of the bases (the calibration's)
  const bankVotes = new Map();
  for (const v of bases.values()) bankVotes.set(v.bank, (bankVotes.get(v.bank) ?? 0) + 1);
  const dataBank = [...bankVotes].sort((x, y) => y[1] - x[1])[0]?.[0] ?? (pcOf(cpu, base, 0) & ~0xffff);

  // the pointers each routine gets
  const byRoutine = new Map();
  const starts = new Set();
  for (const s of sites) for (const p of s.ptrs) {
    let off = -1;
    if (p.b) { const v = bases.get(p.b); if (v) off = toOff(v.B + p.imm, v.bank); } else off = toOff(p.imm, p.bank ?? dataBank);
    if (off < 0 || flags[off] & F_CODE) continue;
    if (!byRoutine.has(s.target)) byRoutine.set(s.target, []);
    byRoutine.get(s.target).push({ off, r: p.r, consts: s.consts, b: p.b, arg: p.arg, at: p.at });
  }
  const read = new Map(); // curve offset -> offsets of the instructions that point at it
  const tableStarts = new Map(); // off -> { cols, routine, refs }
  const cands = new Map(); // routine -> Map(off -> { cols, routine, refs }): the tables of a routine, if it reads tables
  const note = (m, off, at) => { const l = m.get(off); if (!l) m.set(off, [at]); else if (!l.includes(at)) l.push(at); };
  for (const [routine, list] of byRoutine) {
    // the register its calls point with: the one that lands on curves the most, else the most used (a ldw of some
    // other constant is not the pointer; of the bytes after a call, the first word)
    const regs = new Map(); // r -> [uses, on curves]
    for (const x of list) {
      const e = regs.get(x.r) ?? [0, 0];
      e[0]++;
      if (curveAt.has(x.off)) e[1]++;
      regs.set(x.r, e);
    }
    const pr = [...regs].sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0] || a[0] - b[0])[0][0];
    const xs = list.filter((x) => x.r === pr);
    if (xs.length < SITES_MIN) continue;
    const onCurve = xs.filter((x) => curveAt.has(x.off)).length / xs.length;
    if (onCurve >= ON_CURVE) {
      for (const x of xs) if (curveAt.has(x.off)) { note(read, x.off, x.at); starts.add(x.off); }
      continue;
    }
    const kreg = new Map();
    for (const x of xs) for (const [r, v] of x.consts) if (r !== pr && r !== pr + 1 && v >= 2 && v <= 32) kreg.set(r, (kreg.get(r) ?? 0) + 1);
    const kb = [...kreg].sort((a, b) => b[1] - a[1])[0];
    // (ldw constants alone: no base to trust; the bytes after a call are the routine's own arguments)
    if (!kb || kb[1] < COLS_SHARE * xs.length || xs.every((x) => !x.b && !x.arg)) continue;
    const m = new Map(); // off -> { cols, routine, refs }
    for (const x of xs) {
      const cols = x.consts.get(kb[0]);
      if (cols === undefined || cols < 2 || cols > 32 || curveAt.has(x.off)) continue;
      if (!m.has(x.off)) m.set(x.off, { cols, routine, refs: [] });
      if (m.get(x.off).cols === cols && !m.get(x.off).refs.includes(x.at)) m.get(x.off).refs.push(x.at);
    }
    if (m.size) cands.set(routine, m);
  }
  for (const c of curves) starts.add(c.off);
  // a routine reads tables when its tables are smooth (the median of their costs, maps.js: A9L, 8BAC and EEC-V
  // strategies 0.27-0.78; random bytes about 1.3 — the bytes after the calls of an I/O helper read as a pointer and a
  // count 1.2-1.5, as are the "tables" of a pointer register taken wrongly)
  const nextEnd = (sortedStarts, off) => {
    const i = lowerBound(sortedStarts, off + 1);
    let end = i < sortedStarts.length ? sortedStarts[i] : data.length;
    if (stopAtCode) for (let k = off; k < end; k++) if (flags[k] & F_CODE) { end = k; break; }
    return end;
  };
  const all = [...new Set([...starts, ...[...cands.values()].flatMap((m) => [...m.keys()])])].sort((a, b) => a - b);
  for (const m of cands.values()) {
    const costs = [];
    for (const [off, { cols }] of m) {
      const rows = Math.min(MAX_ROWS, Math.floor((nextEnd(all, off) - off) / cols));
      if (rows >= 2) costs.push(Math.min(gridCostAt(data, off, cols, rows), gridCostAt(data, off, cols, rows, true)));
    }
    costs.sort((a, b) => a - b);
    if (!costs.length || !(costs[costs.length >> 1] <= ROUTINE_COST)) continue;
    for (const [off, t] of m) if (!tableStarts.has(off)) { tableStarts.set(off, t); starts.add(off); }
  }
  const sorted = [...starts].sort((a, b) => a - b);

  // rows: up to the next start (or code); more than MAX_ROWS (the last table before data nothing points at) by
  // the smoothness of the bytes
  const tables = [];
  for (const [off, { cols, routine, refs }] of [...tableStarts].sort((a, b) => a[0] - b[0])) {
    let rows = Math.floor((nextEnd(sorted, off) - off) / cols);
    let sure = rows <= MAX_ROWS;
    if (!sure) {
      let best = Infinity;
      for (let R = 2; R <= MAX_ROWS; R++) { const c = gridCostAt(data, off, cols, R); if (c < best - 0.02) { best = c; rows = R; } }
      if (!Number.isFinite(best)) rows = Math.min(rows, MAX_ROWS);
    }
    if (rows < 2) continue;
    const cu = gridCostAt(data, off, cols, rows, false);
    const cs = gridCostAt(data, off, cols, rows, true);
    tables.push({ kind: 'grid', off, cols, rows, signed: cs < cu, cost: Math.min(cu, cs), routine, refs, sure });
  }
  return { bases: new Map([...bases].map(([r, v]) => [r, v.bank | v.B])), curves: read, tables, starts: sorted };
}

/**
 * The maps of an EEC calibration: every curve of x, y pairs in the data (refs: the instructions that point at it, if
 * the code does) and the 2D tables the code points at. { curves: [{ ...findPairCurves' curve, refs }], tables, bases }
 */
export function eecMaps(data, flow) {
  const curves = findPairCurves(data, { skip: (o) => (flow.flags[o] & F_CODE) !== 0 });
  const m = eecCodeMaps(data, flow, curves);
  // a curve the code does not point at: only among the maps it does (a run of falling bytes in the header or in code
  // the flow did not reach is not one: A9L 0x2009, 0x719D)
  const known = [...m.curves.keys(), ...m.tables.map((t) => t.off)];
  const lo = Math.min(...known) - CAL_MARGIN;
  const hi = Math.max(...known) + CAL_MARGIN;
  const keep = (c) => !known.length || m.curves.has(c.off) || (c.off >= lo && c.off <= hi);
  return { curves: curves.filter(keep).map((c) => ({ ...c, refs: m.curves.get(c.off) ?? [] })), tables: m.tables, bases: m.bases };
}

/**
 * The bytes of the calibration the code points at (1), with its curves: the flow's search for task lists (runs of code
 * addresses, D213) skips them — the bytes of a smooth table read as words into the code area.
 */
export function eecCalibration(data, flow) {
  const curves = findPairCurves(data, { skip: (o) => (flow.flags[o] & F_CODE) !== 0 });
  const mask = new Uint8Array(data.length);
  for (const c of curves) mask.fill(1, c.off, Math.min(data.length, c.off + c.points * 2 * c.size));
  // (to the next thing the code points at, over any code: some of it may be the tables read as lists)
  for (const t of eecCodeMaps(data, flow, curves, { stopAtCode: false }).tables) mask.fill(1, t.off, Math.min(data.length, t.off + t.rows * t.cols));
  return mask;
}

function lowerBound(a, x) {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; }
  return lo;
}
