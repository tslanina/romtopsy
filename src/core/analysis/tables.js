// Tables read by the code (D154): data the traced code reads at a constant base plus an index, e.g.
//   6502   lda tab,x · lda (ptr),y with ptr set from constants · lda lo,x / lda hi,x pairs
//   Z80    ld hl,tab / add hl,de / ld a,(hl) · ld de,tab / add hl,de · (ix+d) after add ix,rr · ldir blocks ·
//          page tables: ld h,0x60 / ld l,a · ld a,0x48 / add a,d / ld d,a · set 6,h on an index (D187)
//   68000  lea tab(pc),a0 / move.b 0(a0,d0.w),d1 · move.w tab(pc,d0.w),d1 · adda.w d0,a0 / move.w (a0),d1
//   ARM    ldr r1,=tab / ldrsh r0,[r1,r2] · add r1,r1,r2,lsl #2 / ldr r0,[r1] · vldr
//   6809   ldx #tab / lda a,x · abx · 0x1234,x
//   x86    mov bx,tab / xlatb · mov al,[si+tab] · [bx+si] with bx = tab
//   SH     mova / mov.l @(d,pc) / mov.b @(r0,rN),rD · fmov.s
// A separate pass over the result of the code flow analysis (flow.js): every traced instruction in address order,
// the straight run before it (reset where a path ends) is its history. Register values are symbolic: a constant
// (an address the code loads), an unknown (an index) or a constant plus an unknown times a scale. A read whose
// address is a constant plus an index is a table access. The element size, signedness and float come from the
// instruction; the number of elements from a mask (and #0x3F: 64), a compare (cmp #N: N), a loop (cpx #N, ldx #N /
// dex / bpl, ld bc,N / ldir), an 8-bit index (at most 256), else up to the next label, table or code.
// The decoders' text is the interface, as in indirect.js. No DOM; runs in slices as a job, cached per flow.

import { cpuById, offOf, pcOf } from '../disasm/index.js';
import { F_START, F_CODE, F_DATA, L_DATA } from './flowflags.js';
import {
  HIST, MIN_ADDR, MAX_BOUND, numv, splitOps, maskBound, readInt, offIn, mapAddress, K, D, U, add, shl, symBefore, boundBefore,
  V810_NOWRITE, V810_FPU, v810Def, boundV810, copyV810, v810LoadAddress,
} from './symbolic.js';

import { familyWave2, ACCESS_WAVE2 } from './tables-wave2.js';
import { eecMaps } from './maps-eec.js';

export { numv, splitOps, offIn, mapAddress };

const AHEAD = 6;      // instructions after a read looked at (loop compares, word reads, sign extension)
const MAX_NEXT = 1024; // elements of a table bounded only by what follows it
const FIELD_SPAN = 8;   // the other fields of a record: at most this many bytes after its first one
const NEAR_CODE = 32;   // ... read by code at most this many bytes from a read of the first one


// =====================================================================================================
// 6502 / 65C02 / 65C816
// =====================================================================================================

const R65 = /^(lda|ldx|ldy|adc|sbc|and|ora|eor|cmp|cpx|cpy|bit)$/;
const WA65 = /^(lda|pla|txa|tya|adc|sbc|and|ora|eor|xba|tdc|tsc)$/;
const WX65 = /^(ldx|tax|tsx|inx|dex|plx)$/;
const WY65 = /^(ldy|tay|iny|dey|ply)$/;
const writes65 = (mn, ops, reg) => (reg === 'a' ? WA65.test(mn) || (/^(asl|lsr|rol|ror|inc|dec)$/.test(mn) && (ops === 'a' || ops === ''))
  : reg === 'x' ? WX65.test(mn) : WY65.test(mn));

/** The constant a zero page byte holds just before hist[at] (sta zp after lda #n), or null. */
function zpConst(hist, at, z) {
  for (let i = at - 1; i >= 0 && at - i <= HIST; i--) {
    const { mn, ops } = hist[i].n;
    if (hist[i].r.kind === 'call') return null;
    const m = /^st([axyz])$/.exec(mn);
    if (m && numv(ops) === z) {
      if (m[1] === 'z') return 0;
      for (let j = i - 1; j >= 0 && i - j <= HIST; j--) {
        const p = hist[j].n;
        if (hist[j].r.kind === 'call') return null;
        if (writes65(p.mn, p.ops, m[1])) return p.mn === `ld${m[1]}` && p.ops.startsWith('#') ? numv(p.ops) & 0xff : null;
      }
      return null;
    }
    if (/^(inc|dec|asl|lsr|rol|ror|trb|tsb)$/.test(mn) && numv(ops) === z) return null;
  }
  return null;
}

/** The bound of the index, in values of the index before an asl a (pre: true) or of the register itself. */
function bound65(hist, at, reg) {
  let pre = false;
  const b = boundBefore(hist, at, [reg], (n, regs) => {
    const { mn, ops } = n;
    if ((mn === 'tax' && regs.has('x')) || (mn === 'tay' && regs.has('y'))) return { add: 'a' };
    if (mn === 'asl' && (ops === 'a' || ops === '') && regs.has('a')) { pre = true; return undefined; }
    if (mn === 'and' && regs.has('a') && ops.startsWith('#')) { const b = maskBound(numv(ops)); return b ? { bound: b, from: `and ${ops}` } : { drop: 'a' }; }
    const cm = /^(cmp|cpx|cpy)$/.exec(mn);
    if (cm && ops.startsWith('#')) {
      const r = mn === 'cmp' ? 'a' : mn[2];
      if (regs.has(r)) { const v = numv(ops); return v > 0 ? { bound: v, from: `${mn} ${ops}` } : undefined; }
    }
    for (const r of ['a', 'x', 'y']) if (regs.has(r) && writes65(mn, ops, r)) return { drop: r };
    return undefined;
  });
  return b ? { ...b, pre } : null;
}

/** The index register doubled before tax / tay (asl a): the elements are words. */
function scale65(hist, at, reg) {
  const t = hist[at - 1]?.n;
  if (!t || t.mn !== (reg === 'x' ? 'tax' : 'tay')) return 1;
  let s = 1;
  for (let i = at - 2; i >= 0 && at - i < 5 && hist[i].n.mn === 'asl' && (hist[i].n.ops === 'a' || hist[i].n.ops === ''); i--) s *= 2;
  return s;
}

function access65(c, h, hist, at, aheadFn) {
  const { mn, ops } = h.n;
  if (!R65.test(mn)) return null;
  const is816 = c.id.startsWith('g65816');
  let addr;
  let reg;
  let m = /^(0x[0-9A-F]+),([xy])$/.exec(ops);
  if (m && h.r.target !== undefined) {
    reg = m[2];
    addr = numv(m[1]);
    if (is816 && m[1].length <= 6) addr += h.pc & ~0xffff; // abs: the bank of the code (DBR = PBR assumed)
  } else if (!is816 && (m = /^\((0x[0-9A-F]+)\),y$/.exec(ops))) {
    const z = numv(m[1]);
    const lo = zpConst(hist, at, z);
    const hi = lo === null ? null : zpConst(hist, at, (z + 1) & 0xff);
    if (hi === null) return null;
    reg = 'y';
    addr = hi * 256 + lo;
  } else return null;
  const ahead = aheadFn();
  const ctx = h.ctx;
  const wide = is816 && ctx && (/^(ldx|ldy|cpx|cpy)$/.test(mn) ? ctx.x === 0 : ctx.m === 0);
  const scale = scale65(hist, at, reg);
  let b = bound65(hist, at, reg);
  // a loop after the read: inx / cpx #N, or dex / bpl after ldx #N (both count the register itself)
  for (let k = 0; k < ahead.length && !b; k++) {
    const n = ahead[k].n;
    if (n.mn === `cp${reg}` && n.ops.startsWith('#')) { const v = numv(n.ops); if (v > 0) b = { bound: v, from: `${n.mn} ${n.ops}` }; }
    if (n.mn === `de${reg}` && /^(bpl|bne)$/.test(ahead[k + 1]?.n.mn ?? '')) {
      for (let i = at - 1; i >= 0 && at - i <= HIST; i--) {
        const p = hist[i].n;
        if (writes65(p.mn, p.ops, reg)) {
          if (p.mn === `ld${reg}` && p.ops.startsWith('#')) b = { bound: (numv(p.ops) & 0xffff) + 1, from: `${p.mn} ${p.ops} / de${reg}` };
          break;
        }
      }
      break;
    }
  }
  if (!b) b = { bound: 256, weak: true, from: '8-bit index' };
  const width = wide ? 2 : scale >= 2 ? Math.min(scale, 4) : 1;
  const elems = b.pre ? b.bound : Math.ceil(b.bound / scale); // before asl a: elements; else bytes of the index
  // where the value goes (sta zp / pha), for lo / hi pairs
  const nx = ahead[0]?.n;
  const dest = nx && /^st[axy]$/.test(nx.mn) && Number.isFinite(numv(nx.ops)) ? numv(nx.ops) : nx?.mn === 'pha' ? 'pha' : null;
  return { addr, width, signed: false, stride: Math.max(width, scale), reg, bound: elems, boundFrom: b.from, weak: !!b.weak, dest,
    rts: ahead.slice(1, 3).some((a) => a.n.mn === 'rts') };
}

// =====================================================================================================
// Z80 / SM83 / 8080 (in Z80 syntax)
// =====================================================================================================

const RP80 = { b: 'bc', d: 'de', h: 'hl', sp: 'sp', psw: 'af' };
const R80 = (r) => (r === 'm' ? '(hl)' : r);
function norm8080(mn, ops) {
  const a = ops ? ops.split(',') : [];
  switch (mn) {
    case 'lxi': return { mn: 'ld', ops: `${RP80[a[0]]},${a[1]}` };
    case 'dad': return { mn: 'add', ops: `hl,${RP80[a[0]]}` };
    case 'mov': return { mn: 'ld', ops: `${R80(a[0])},${R80(a[1])}` };
    case 'mvi': return { mn: 'ld', ops: `${R80(a[0])},${a[1]}` };
    case 'xchg': return { mn: 'ex', ops: 'de,hl' };
    case 'inx': return { mn: 'inc', ops: RP80[a[0]] };
    case 'dcx': return { mn: 'dec', ops: RP80[a[0]] };
    case 'inr': return { mn: 'inc', ops: R80(a[0]) };
    case 'dcr': return { mn: 'dec', ops: R80(a[0]) };
    case 'ldax': return { mn: 'ld', ops: `a,(${RP80[a[0]]})` };
    case 'lhld': return { mn: 'ld', ops: `hl,(${a[0]})` };
    case 'ani': return { mn: 'and', ops: a[0] };
    case 'cpi': return { mn: 'cp', ops: a[0] };
    case 'ana': return { mn: 'and', ops: R80(a[0]) };
    case 'cmp': return { mn: 'cp', ops: R80(a[0]) };
    case 'add': case 'adc': case 'sub': case 'sbb': case 'ora': case 'xra':
      return { mn: { add: 'add', adc: 'adc', sub: 'sub', sbb: 'sbc', ora: 'or', xra: 'xor' }[mn], ops: `${mn === 'add' || mn === 'adc' || mn === 'sbb' ? 'a,' : ''}${R80(a[0])}` };
    case 'pop': case 'push': return { mn, ops: RP80[a[0]] };
    default: return { mn, ops };
  }
}

const HALVES = { hl: ['h', 'l'], de: ['d', 'e'], bc: ['b', 'c'], ix: ['ixh', 'ixl'], iy: ['iyh', 'iyl'] };
const PAIR_OF = { h: 'hl', l: 'hl', d: 'de', e: 'de', b: 'bc', c: 'bc', ixh: 'ix', ixl: 'ix', iyh: 'iy', iyl: 'iy' };
const ONE_OP_W80 = /^(inc|dec|rlc|rrc|rl|rr|sla|sra|sll|srl|swap|res|set|pop)$/;

// D187: the page bases the rules below found while one read was resolved (accessZ80 snaps the address to them)
let pageBases = [];
const pageBase = (c, reg, scale = 1) => { pageBases.push(c); return { c, idx: true, scale, reg }; };

function z80Def(h, reg, valueOf) {
  const { mn, ops } = h.n;
  const a = ops.split(',');
  const halves = HALVES[reg] ?? [];
  // D187: SM83 ld a,[hl+] / [hl-] (ldi / ldd): hl moves after the read
  if (h.n.post) {
    if (reg === 'hl') return add(valueOf('hl'), D(h.n.post));
    if (reg === 'h' || reg === 'l') return null;
  }
  // D187: inc h right after jr c / jr nc is the carry of the index into the page (ld h,0x60 / cp 0x80 / jr c / inc h
  // / add a,a / ld l,a), not a move of the base
  if (/^[bdh]$/.test(reg) && mn === 'inc' && ops === reg && /^(jr|jp)$/.test(h.prev?.n.mn ?? '') && /^n?c,/.test(h.prev.n.ops)) return undefined;
  if (mn === 'ld' && a[0] === reg) {
    if (/^\(/.test(a[1])) return null; // ld hl,(nn): a variable
    const v = numv(a[1]);
    if (Number.isFinite(v)) return K(v);
    if (HALVES[a[1]] || a[1] === 'sp') return valueOf(a[1]);
    return null;
  }
  if (mn === 'add' && a[0] === reg && a.length === 2) return a[1] === reg ? shl(valueOf(reg), 1) : add(valueOf(reg), valueOf(a[1]));
  if ((mn === 'adc' || mn === 'sbc' || mn === 'sub') && a[0] === reg) return null;
  if (mn === 'ex' && (ops === 'de,hl' || ops === 'hl,de')) { if (reg === 'hl') return valueOf('de'); if (reg === 'de') return valueOf('hl'); return undefined; }
  if (mn === 'ex' && ops.includes(reg)) return null;
  if (mn === 'exx') return null;
  if ((mn === 'inc' || mn === 'dec') && ops === reg) return add(valueOf(reg), D(mn === 'inc' ? 1 : -1));
  if (mn === 'pop' && ops === reg) return null;
  if (/^(ldi|ldd|ldir|lddr|cpi|cpd|cpir|cpdr|ini|ind|inir|indr|outi|outd|otir|otdr)$/.test(mn) && /^(hl|de|bc)$/.test(reg)) return null;
  // an 8-bit add into the pair: add a,l / ld l,a (or ld a,l / add a,e / ld l,a) and the carry into the high half
  // (ld a,0 / adc a,h / ld h,a; adc a,0 / ld h,a; jr nc / inc h)
  if (halves.length) {
    const [hi, lo] = halves;
    const p = h.prev?.n;
    if (mn === 'ld' && a[0] === hi && a[1] === 'a' && p?.mn === 'adc') return undefined;
    if (mn === 'inc' && ops === hi && /^(jr|jp)$/.test(p?.mn ?? '') && /^nc,/.test(p.ops)) return undefined;
    if (mn === 'ld' && a[0] === lo && a[1] === 'a' && p?.mn === 'add' && /^a,/.test(p.ops)) {
      const r = p.ops.slice(2);
      if (r === lo) return add(valueOf(reg), U('a', scaleA(h.prev)));
      const pp = h.prev.prev?.n;
      if (pp?.mn === 'ld' && pp.ops === `a,${lo}`) return add(valueOf(reg), PAIR_OF[r] ? valueOf(PAIR_OF[r]) : U(r));
    }
    // D187: tables on a page boundary, the index in the low byte (and in the high one: rows of 256 or less)
    if (!/^i[xy]$/.test(reg)) {
      // ld h,0x40 / ld l,a: the page in the high half, the index in the low one. (Not ld h,0x40 last: with l set
      // long before, or never — the bytes after rst 0x28 read as code — it found tables that are none, and ld d,0
      // after a constant e lost the index of a loop.)
      if (mn === 'ld' && a[0] === lo && !Number.isFinite(numv(a[1])) && !/^\(/.test(a[1])) {
        const hv = valueOf(hi);
        if (hv.c !== null && !hv.idx && hv.c >= 0 && hv.c < 256) return pageBase(hv.c * 256, a[1], a[1] === 'a' ? scaleA(h) : 1);
      }
      // ld a,0x48 / add a,d / ld d,a (or ld a,d / add a,0x48, or with or): the page plus an index in the high half
      if (mn === 'ld' && a[0] === hi && a[1] === 'a' && p && (p.mn === 'add' || p.mn === 'or')) {
        const x = p.mn === 'add' ? (p.ops.startsWith('a,') ? p.ops.slice(2) : null) : p.ops.replace(/^a,/, '');
        const pp = h.prev.prev?.n;
        const y = pp?.mn === 'ld' && pp.ops.startsWith('a,') ? pp.ops.slice(2) : null;
        if (x !== null && y !== null) {
          const [kx, ky] = [numv(x), numv(y)];
          const r = Number.isFinite(kx) ? y : x;
          if (Number.isFinite(kx) !== Number.isFinite(ky) && /^[abcdehl]$/.test(r)) return pageBase(((Number.isFinite(kx) ? kx : ky) & 0xff) * 256, r);
        }
      }
      // ld h,b / srl h / set 6,l / set 6,h: an address made of bits — set n,h on an index sets the page
      if (mn === 'set' && a[1] === hi) {
        const bit = 256 << (Number(a[0]) & 7);
        const pv = valueOf(reg);
        if (pv.c === null) return pageBase(bit, pv.reg ?? reg);
        if (pv.idx && !(pv.c & bit)) return pageBase(pv.c + bit, pv.reg);
        return null;
      }
    }
  }
  // a write to one half
  if (mn === 'ld' && halves.includes(a[0])) return null;
  if (ONE_OP_W80.test(mn) && halves.includes(a[a.length - 1])) return null;
  if (/^(add|adc|sub|sbc|and|or|xor)$/.test(mn) && a.length === 2 && halves.includes(a[0])) return null;
  return undefined;
}

/** The index in a doubled before h (add a,a / sla a / rlca right before it): its scale. */
function scaleA(h) {
  let s = 1;
  for (let p = h.prev; p && s < 16; p = p.prev) {
    const { mn, ops } = p.n;
    if ((mn === 'add' && ops === 'a,a') || (mn === 'sla' && ops === 'a') || mn === 'rlca' || mn === 'rla') s *= 2;
    else break;
  }
  return s;
}

function boundZ80(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const { mn, ops } = n;
    const a = ops.split(',');
    const inSet = (r) => set.has(r) || set.has(PAIR_OF[r]);
    if (mn === 'ld' && a.length === 2 && inSet(a[0])) {
      if (/^[abcdehl]$|^(bc|de|hl|ix|iy|ixh|ixl|iyh|iyl)$/.test(a[1])) return { add: a[1] };
      if (Number.isFinite(numv(a[1])) && PAIR_OF[a[0]] && set.has(PAIR_OF[a[0]])) return undefined; // ld h,0: the high half of the index
      return { drop: a[0] };
    }
    if (set.has('a')) {
      const v = numv(a[a.length - 1]);
      if (mn === 'and' && Number.isFinite(v)) { const b = maskBound(v); return b ? { bound: b, from: `and ${ops}` } : { drop: 'a' }; }
      if (mn === 'cp' && Number.isFinite(v) && v > 0) return { bound: v, from: `cp ${ops}` };
    }
    if (mn === 'add' && a.length === 2 && set.has(a[0]) && HALVES[a[1]]) return { add: a[1] };
    return undefined;
  });
}

function accessZ80(c, h, hist, at, aheadFn) {
  const { mn, ops } = h.n;
  const a = ops.split(',');
  // ldir / lddr: a block of bc bytes from hl
  if (mn === 'ldir' || mn === 'lddr') {
    const src = symBefore(hist, at, 'hl', z80Def);
    const n = symBefore(hist, at, 'bc', z80Def);
    if (src.c === null || src.idx || n.c === null || n.idx || n.c <= 0 || n.c > MAX_BOUND) return null;
    return { addr: mn === 'ldir' ? src.c : src.c - n.c + 1, width: 1, signed: false, stride: 1, bound: n.c, boundFrom: `ld bc,${n.c} / ${mn}`, block: true };
  }
  const READ = /^(ld|add|adc|sub|sbc|and|or|xor|cp|bit)$/;
  if (!READ.test(mn)) return null;
  const src = a[a.length - 1];
  if (mn === 'ld' && (a.length !== 2 || /^\(/.test(a[0]))) return null;
  const m = /^\((hl|de|bc|ix|iy)([+-]0x[0-9A-F]+)?\)$/i.exec(src);
  if (!m) return null;
  pageBases = [];
  let v = symBefore(hist, at, m[1], z80Def);
  if (m[2]) v = add(v, D(numv(m[2].replace('+', ''))));
  if (v.c === null || !v.idx) return null;
  // D187: a page base and a step from it (inc hl, [hl-], add hl,bc with bc = 0x40: the next row) read one table
  const pb = pageBases.find((b) => v.c !== b && v.c - b > -256 && v.c - b < 256);
  if (pb !== undefined) v = { ...v, c: pb };
  // ld e,(hl) / inc hl / ld d,(hl): a word
  let width = 1;
  const ahead = aheadFn();
  if (m[1] === 'hl' && mn === 'ld' && ahead[0]?.n.mn === 'inc' && ahead[0].n.ops === 'hl' && ahead[1]?.n.mn === 'ld' && /,\(hl\)$/.test(ahead[1].n.ops)) width = 2;
  else if (v.scale >= 2) width = Math.min(v.scale, 4);
  const b = boundZ80(hist, at, [v.reg]);
  return { addr: v.c, width, signed: false, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

function normZ80(c, r) {
  let mn = r.mn ?? '';
  let ops = (r.ops ?? '').replace(/\s+/g, '');
  let post = 0; // D187: hl after ld a,[hl+] / [hl-]
  if (c.id === 'sm83') {
    ops = ops.replace(/\[/g, '(').replace(/\]/g, ')');
    const pm = /\(hl([+-])\)/.exec(ops);
    if (pm) { post = pm[1] === '+' ? 1 : -1; ops = ops.replace(/\(hl[+-]\)/, '(hl)'); }
    if (/^(ldi|ldd)$/.test(mn) && ops.includes('(hl)')) { post = mn === 'ldi' ? 1 : -1; mn = 'ld'; }
  } else if (c.id === '8080' || c.id === '8085') ({ mn, ops } = norm8080(mn, ops));
  return post ? { mn, ops, post } : { mn, ops };
}

// =====================================================================================================
// 68000
// =====================================================================================================

const AREG = /^(a[0-7]|sp)$/;
const DREG = /^d[0-7]$/;
const sizeOf68 = (mn) => (/\.b$/.test(mn) ? 1 : /\.w$/.test(mn) ? 2 : /\.l$/.test(mn) ? 4 : 0);

function m68Def(h, reg, valueOf) {
  const { mn } = h.n;
  const a = h.n.a;
  const dst = a[a.length - 1];
  if (/^movem/.test(mn)) return a.some((x) => x.includes(reg)) && !/^\(|^-\(/.test(dst) ? null : undefined;
  if (a.some((x) => x === `(${reg})+` || x === `-(${reg})`)) return null;
  if (a.length === 1) {
    if (a[0] !== reg) return undefined;
    if (/^ext/.test(mn)) return valueOf(reg);
    if (/^(tst|pea|jmp|jsr)/.test(mn)) return undefined;
    if (/^dbra|^db/.test(mn)) return undefined;
    return null;
  }
  if (dst !== reg || /^(cmp|tst|btst|chk)/.test(mn)) {
    if (/^(exg)/.test(mn) && a.includes(reg)) return null;
    if (/^db/.test(mn) && a[0] === reg) return null; // dbra d0: counts down
    return undefined;
  }
  const s = a[0];
  if (/^lea/.test(mn)) {
    if (h.r.target !== undefined) return K(h.r.target);
    let m = /^(-?0x[0-9A-F]+)?\((a[0-7]|sp)\)$/i.exec(s);
    if (m) return add(valueOf(m[2]), D(m[1] ? numv(m[1]) : 0));
    m = /^(-?0x[0-9A-F]+)?\((a[0-7]|sp),([ad][0-7]|sp)\.([wl])(\*\d)?\)$/i.exec(s);
    if (m) return add(add(valueOf(m[2]), D(m[1] ? numv(m[1]) : 0)), valueOf(m[3]));
    return null;
  }
  if (/^(movea?|moveq)\.?[wl]?$/.test(mn) || /^move(a)?\.[wl]$/.test(mn) || mn === 'moveq') {
    if (s.startsWith('#')) return mn.endsWith('.l') || AREG.test(reg) ? K(numv(s)) : K(numv(s));
    if (AREG.test(s) || DREG.test(s)) return valueOf(s);
    return null;
  }
  if (/^(adda|add|addq|addi)(\.[wl])?$/.test(mn)) {
    if (s === reg) return shl(valueOf(reg), 1);
    if (s.startsWith('#')) return add(valueOf(reg), D(numv(s)));
    if (AREG.test(s) || DREG.test(s)) return add(valueOf(reg), valueOf(s));
    return null;
  }
  if (/^(lsl|asl)(\.[wl])?$/.test(mn) && s.startsWith('#')) return shl(valueOf(reg), numv(s));
  if (/^(andi|and)(\.[bwl])?$/.test(mn) && s.startsWith('#')) return valueOf(reg); // a mask keeps the index (its bound: below)
  if (/^ext/.test(mn)) return valueOf(reg);
  return null;
}

function boundM68(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const { mn } = n;
    const a = n.a;
    const dst = a[a.length - 1];
    if (!set.has(dst)) return undefined;
    const s = a[0];
    if (/^(andi|and)(\.[bwl])?$/.test(mn) && s.startsWith('#')) { const b = maskBound(numv(s)); return b ? { bound: b, from: `${mn} ${s}` } : undefined; }
    if (/^(cmpi|cmp)(\.[bwl])?$/.test(mn) && s.startsWith('#')) { const v = numv(s); return v > 0 ? { bound: v, from: `${mn} ${s}` } : undefined; }
    if (/^move(\.[bwl])?$/.test(mn) && DREG.test(s)) return { add: s };
    if (/^(add|lsl|asl|ext)/.test(mn)) return undefined;
    return { drop: dst };
  });
}

function accessM68(c, h, hist, at, aheadFn) {
  const { mn } = h.n;
  const a = h.n.a;
  if (a.length < 1 || /^(lea|pea|movem|jmp|jsr|move16)/.test(mn)) return null;
  if (a.length === 1 && !/^(tst|chk)/.test(mn)) return null; // one operand: a write (clr, neg, ...) or a test
  const s = a[0];
  let v = null;
  let m = /^(-?0x[0-9A-F]+)\(pc,([ad][0-7]|sp)\.([wl])\)$/i.exec(s);
  if (m && h.r.target !== undefined) v = add(K(h.r.target), symBefore(hist, at, m[2], m68Def));
  else if ((m = /^(-?0x[0-9A-F]+)?\((a[0-7]|sp),([ad][0-7]|sp)\.([wl])\)$/i.exec(s))) {
    v = add(add(symBefore(hist, at, m[2], m68Def), D(m[1] ? numv(m[1]) : 0)), symBefore(hist, at, m[3], m68Def));
  } else if ((m = /^(-?0x[0-9A-F]+)?\((a[0-7]|sp)\)\+?$/i.exec(s))) {
    v = add(symBefore(hist, at, m[2], m68Def), D(m[1] ? numv(m[1]) : 0));
  }
  if (!v || v.c === null || !v.idx) return null;
  const size = sizeOf68(mn) || 1;
  const dst = a[a.length - 1];
  const signed = aheadFn().slice(0, 2).some((x) => /^ext/.test(x.n.mn) && x.n.a[0] === dst);
  const b = boundM68(hist, at, [v.reg]);
  return { addr: v.c, width: size, signed, stride: Math.max(size, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

// =====================================================================================================
// ARM / Thumb / Thumb-2
// =====================================================================================================

const ARM_IDS = new Set(['arm', 'arm-be', 'thumb', 'thumb-be', 'thumb2', 'thumb2-be']);
const COND = '(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le|al)?';
const LDR_RE = new RegExp(`^ldr(s?)(b|h|d)?${COND}(\\.w)?$`);
const ARM_NOWRITE = /^(str|stm|cmp|cmn|tst|teq|push|vst|vcmp|b|bl|bx|blx|cb|it|vldr|vmov)/;
const AREGNAME = /^(r\d+|sb|sl|fp|ip|lr|sp)$/;
const opRe = new Map();
/** Whether an ARM / Thumb mnemonic is `name` (with an optional s, condition and .w). */
const isOp = (mn, name) => {
  let re = opRe.get(name);
  if (!re) { re = new RegExp(`^(?:${name})s?${COND}(\\.w)?$`); opRe.set(name, re); }
  return re.test(mn);
};

function armDef(c) {
  const be = c.endian === 'be';
  return (h, reg, valueOf) => {
    const { mn } = h.r;
    const a = h.n.a;
    if (/^(pop|ldm)/.test(mn)) return new RegExp(`\\b${reg}\\b`).test(h.n.ops) ? null : undefined;
    if (a[0] !== reg || ARM_NOWRITE.test(mn)) return undefined;
    if (LDR_RE.test(mn) && a[1]?.startsWith('[pc') && h.r.target !== undefined) {
      const v = readInt(h.data, offOf(c, h.base, h.r.target), 4, be);
      return v === null ? null : K(v);
    }
    if (isOp(mn, 'adr')) return h.r.target !== undefined ? K(h.r.target) : null;
    if (isOp(mn, 'add|addw') && a[1] === 'pc' && h.r.target !== undefined) return K(h.r.target);
    if (isOp(mn, 'add')) {
      if (a.length === 2) return AREGNAME.test(a[1]) ? add(valueOf(reg), valueOf(a[1])) : add(valueOf(reg), D(numv(a[1])));
      const x = valueOf(a[1]);
      if (a[2]?.startsWith('#')) return add(x, D(numv(a[2])));
      if (AREGNAME.test(a[2] ?? '')) {
        const sh = /^lsl #(\S+)$/.exec(a[3] ?? '');
        if (a[3] && !sh) return null;
        return add(x, shl(valueOf(a[2]), sh ? numv(sh[1]) : 0));
      }
      return null;
    }
    if (isOp(mn, 'lsl') && a.length === 3 && a[2].startsWith('#')) return shl(valueOf(a[1]), numv(a[2]));
    if (isOp(mn, 'mov|movw')) {
      if (a[1]?.startsWith('#')) return K(numv(a[1]) >>> 0);
      if (AREGNAME.test(a[1] ?? '')) {
        const sh = /^lsl #(\S+)$/.exec(a[2] ?? '');
        if (a[2] && !sh) return null;
        return shl(valueOf(a[1]), sh ? numv(sh[1]) : 0);
      }
      return null;
    }
    if (isOp(mn, 'movt') && a[1]?.startsWith('#')) {
      const lo = valueOf(reg);
      return lo.c !== null && !lo.idx ? K(((lo.c & 0xffff) | (numv(a[1]) << 16)) >>> 0) : null;
    }
    // a mask or an extension keeps the index, named after this register (its bound: boundArm)
    if (isOp(mn, 'and')) {
      // and rd, rn, #imm · and rd, rn, rm · Thumb ands rd, rm (rd &= rm): one side a constant (the mask)
      const [x, y] = a.length === 2 ? [valueOf(reg), valueOf(a[1])] : a[2]?.startsWith('#') ? [valueOf(a[1]), K(numv(a[2]))] : [valueOf(a[1]), AREGNAME.test(a[2] ?? '') ? valueOf(a[2]) : U(reg)];
      const kx = x.c !== null && !x.idx;
      const ky = y.c !== null && !y.idx;
      if (kx && ky) return K((x.c & y.c) >>> 0);
      if (ky) return { ...x, reg };
      if (kx) return { ...y, reg };
      return null;
    }
    if (isOp(mn, 'bic|uxtb|uxth|sxtb|sxth')) return AREGNAME.test(a[1] ?? '') ? { ...valueOf(a[1]), reg } : null;
    return null;
  };
}

function boundArm(c, hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set, i) => {
    const a = n.a;
    if (!set.has(a[0])) return undefined;
    const mn = n.mn;
    if (isOp(mn, 'and')) {
      // the mask: an immediate, or a register holding a constant (Thumb: movs r3, #0x1F / ands r3, r0)
      const imm = a.find((x) => x.startsWith('#'));
      let m = imm ? numv(imm) : NaN;
      if (!imm) {
        for (const r of a.length === 2 ? [a[0], a[1]] : [a[1], a[2]]) {
          if (!AREGNAME.test(r ?? '')) continue;
          const v = symBefore(hist, i, r, armDef(c));
          if (v.c !== null && !v.idx) { m = v.c; break; }
        }
      }
      const b = maskBound(m);
      return b ? { bound: b, from: `and ${Number.isFinite(m) ? `0x${m.toString(16).toUpperCase()}` : ''}` } : (AREGNAME.test(a[1] ?? '') ? { add: a[1] } : undefined);
    }
    if (isOp(mn, 'cmp') && a[1]?.startsWith('#')) { const v = numv(a[1]); return v > 0 ? { bound: v, from: `cmp ${a[1]}` } : undefined; }
    if (/^(cmp|cmn|tst|teq|str|push|b|bl|bx|cb|it)/.test(mn)) return undefined;
    if (isOp(mn, 'mov|lsl|uxtb|uxth|sxtb|sxth|add') && AREGNAME.test(a[1] ?? '')) return { add: a[1] };
    return { drop: a[0] };
  });
}

function accessArm(c, h, hist, at) {
  const { mn } = h.r;
  const a = h.n.a;
  let width;
  let signed = false;
  let float = false;
  const lm = LDR_RE.exec(mn);
  if (lm) {
    width = lm[2] === 'b' ? 1 : lm[2] === 'h' ? 2 : lm[2] === 'd' ? 8 : 4;
    signed = lm[1] === 's';
  } else if (/^vldr/.test(mn)) {
    width = /^d/.test(a[0]) ? 8 : 4;
    float = true;
  } else return null;
  const memOp = a.slice(1).join(', ');
  const m = /^\[(\w+)(?:, (#?-?\w+)(?:, lsl #(\w+))?)?\]!?$/.exec(memOp);
  if (!m || m[1] === 'pc') return null;
  const def = armDef(c);
  let v = symBefore(hist, at, m[1], def);
  if (m[2]) {
    if (m[2].startsWith('#')) v = add(v, D(numv(m[2])));
    else if (AREGNAME.test(m[2])) v = add(v, shl(symBefore(hist, at, m[2], def), m[3] ? numv(m[3]) : 0));
    else return null;
  }
  if (v.c === null || !v.idx) return null;
  const b = boundArm(c, hist, at, [v.reg]);
  return { addr: v.c >>> 0, width, signed, float, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

// =====================================================================================================
// 6809
// =====================================================================================================

const R6809 = /^(ld[abdxyus]|add[abd]|sub[abd]|cmp[abdxyus]|and[ab]|or[ab]|eor[ab]|adc[ab]|sbc[ab]|bit[ab])$/;
function m6809Def(h, reg, valueOf) {
  const { mn, ops } = h.n;
  if (mn === `ld${reg}`) return ops.startsWith('#') ? K(numv(ops)) : null;
  if (mn === `lea${reg}`) {
    const m = /^(-?0x[0-9A-F]+|[abd])?,([xyus])$/i.exec(ops);
    if (!m) return null;
    const off = !m[1] ? D(0) : /^[abd]$/.test(m[1]) ? U(m[1]) : D(numv(m[1]));
    return add(valueOf(m[2]), off);
  }
  if (mn === 'abx' && reg === 'x') return add(valueOf('x'), U('b'));
  if ((mn === 'tfr') && ops.split(',')[1] === reg) return valueOf(ops.split(',')[0]);
  if (mn === 'exg' && ops.split(',').includes(reg)) return null;
  if (/^(pul|pop)/.test(mn) && ops.split(',').includes(reg)) return null;
  return undefined;
}
function bound6809(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const m = /^(and|cmp|ld)([ab])$/.exec(n.mn);
    if (!m || !set.has(m[2]) && !(set.has('d'))) return undefined;
    if (!n.ops.startsWith('#')) return m[1] === 'ld' ? { drop: m[2] } : undefined;
    const v = numv(n.ops);
    if (m[1] === 'and') { const b = maskBound(v); return b ? { bound: b, from: `${n.mn} ${n.ops}` } : undefined; }
    if (m[1] === 'cmp') return v > 0 ? { bound: v, from: `${n.mn} ${n.ops}` } : undefined;
    return undefined;
  });
}
function access6809(c, h, hist, at) {
  const { mn, ops } = h.n;
  if (!R6809.test(mn)) return null;
  let v;
  let m = /^([abd]),([xyus])$/.exec(ops);
  if (m) v = add(symBefore(hist, at, m[2], m6809Def), U(m[1]));
  else if ((m = /^,([xyus])\+?\+?$/.exec(ops))) v = symBefore(hist, at, m[1], m6809Def);
  else if ((m = /^(0x[0-9A-F]+),([xyu])$/i.exec(ops))) {
    const r = symBefore(hist, at, m[2], m6809Def);
    const d = numv(m[1]);
    v = r.c === null ? (d >= MIN_ADDR ? { c: d, idx: true, scale: 1, reg: m[2] } : null) : add(r, D(d));
  }
  if (!v || v.c === null || !v.idx) return null;
  const width = /[dxyus]$/.test(mn) && !/^(and|or|eor|adc|sbc|bit)/.test(mn) ? 2 : 1;
  const b = bound6809(hist, at, [v.reg]);
  return { addr: v.c, width, signed: false, stride: width, bound: b ? b.bound : (/^[ab]$/.test(v.reg) ? 256 : 0), boundFrom: b?.from ?? (/^[ab]$/.test(v.reg) ? '8-bit index' : undefined), weak: !b, reg: v.reg };
}

// =====================================================================================================
// x86 (16-bit)
// =====================================================================================================

const X86_REG16 = /^(ax|bx|cx|dx|si|di|bp|sp)$/;
const X86_HALF = { al: 'ax', ah: 'ax', bl: 'bx', bh: 'bx', cl: 'cx', ch: 'cx', dl: 'dx', dh: 'dx' };
function x86Def(h, reg, valueOf) {
  const { mn } = h.n;
  const a = h.n.a;
  if (a.length === 0) return /^(popa|pusha)$/.test(mn) && mn === 'popa' ? null : undefined;
  const d = a[0];
  const hits = d === reg || X86_HALF[d] === reg;
  if (!hits) return mn === 'xchg' && a.includes(reg) ? null : undefined;
  if (/^(cmp|test|push)$/.test(mn)) return undefined;
  if (X86_HALF[d]) return null;
  if (mn === 'mov') {
    const v = numv(a[1]);
    if (Number.isFinite(v)) return K(v);
    if (X86_REG16.test(a[1])) return valueOf(a[1]);
    return null;
  }
  if (mn === 'add') {
    const v = numv(a[1]);
    if (Number.isFinite(v)) return add(valueOf(reg), D(v));
    if (X86_REG16.test(a[1])) return a[1] === reg ? shl(valueOf(reg), 1) : add(valueOf(reg), valueOf(a[1]));
    return null;
  }
  if ((mn === 'shl' || mn === 'sal') && Number.isFinite(numv(a[1]))) return shl(valueOf(reg), numv(a[1]));
  if (mn === 'and') return valueOf(reg);
  if (mn === 'inc' || mn === 'dec') return add(valueOf(reg), D(mn === 'inc' ? 1 : -1));
  return null;
}
function boundX86(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    if (!a.length) return undefined;
    const d = a[0];
    if (!set.has(d) && !set.has(X86_HALF[d])) return undefined;
    const v = numv(a[1]);
    if (n.mn === 'and' && Number.isFinite(v)) { const b = maskBound(v); return b ? { bound: b, from: `and ${a[1]}` } : undefined; }
    if (n.mn === 'cmp' && Number.isFinite(v)) return v > 0 ? { bound: v, from: `cmp ${a[1]}` } : undefined;
    if (n.mn === 'mov' && /^(a|b|c|d)[lhx]$|^(si|di|bp)$/.test(a[1] ?? '')) return { add: a[1] };
    if (/^(shl|sal|add|inc|dec)$/.test(n.mn)) return undefined;
    return { drop: d };
  });
}
function accessX86(c, h, hist, at) {
  const { mn } = h.n;
  const a = h.n.a;
  const xl = /(^|\s)xlatb?$/.exec(mn);
  let v;
  let width = 1;
  let seg = '';
  let regsUsed = [];
  if (xl) {
    v = add(symBefore(hist, at, 'bx', x86Def), U('al'));
    seg = /^(\w\w) /.exec(mn)?.[1] ?? '';
    regsUsed = ['al'];
  } else {
    if (a.length !== 2 || /^(lea|les|lds)$/.test(mn)) return null;
    const m = /^(byte|word|dword) ptr (?:(\w\w):)?\[([^\]]+)\]$/.exec(a[1]);
    if (!m) return null;
    width = m[1] === 'byte' ? 1 : m[1] === 'word' ? 2 : 4;
    seg = m[2] ?? '';
    const terms = m[3].split(/\s*\+\s*/);
    let disp = 0;
    const regs = [];
    for (const t of terms) {
      if (/^(bx|bp|si|di)$/.test(t)) regs.push(t);
      else if (Number.isFinite(numv(t))) disp += numv(t);
      else return null;
    }
    if (!regs.length) return null;
    const vals = regs.map((r) => symBefore(hist, at, r, x86Def));
    const known = vals.filter((x) => x.c !== null);
    const unknown = vals.filter((x) => x.c === null);
    if (known.length === 1) v = add(unknown.reduce((s, x) => add(s, x), add(known[0], D(disp))), D(0)); // mov si,tab / add si,ax / [si]
    else if (!known.length && disp >= MIN_ADDR) v = { c: disp, idx: true, scale: unknown[0].scale, reg: unknown[0].reg };
    else return null;
    regsUsed = [v.reg];
  }
  if (!v || v.c === null || !v.idx || (v.c & 0xffff) < MIN_ADDR) return null;
  // the segment: DS (or the prefix) loaded with a constant before, else the 64 KB of the code
  const sreg = seg || (/\bbp\b/.test(a[1] ?? '') ? 'ss' : 'ds');
  const segVal = sreg === 'cs' ? null : segmentBefore(hist, at, sreg);
  const addr = segVal !== null ? segVal * 16 + (v.c & 0xffff) : (h.pc & ~0xffff) + (v.c & 0xffff);
  const b = boundX86(hist, at, regsUsed);
  return { addr, width, signed: false, stride: Math.max(width, v.scale), bound: b ? b.bound : xl ? 256 : 0, boundFrom: b?.from ?? (xl ? '8-bit index' : undefined), weak: !b && xl, reg: v.reg,
    note: segVal !== null ? `${sreg} = 0x${segVal.toString(16).toUpperCase()}` : 'the segment of the code assumed' };
}

/** The constant a segment register is loaded with before hist[at] (mov ds, bx after mov bx, 0x8000), or null. */
function segmentBefore(hist, at, sreg) {
  for (let i = at - 1; i >= 0 && at - i <= HIST; i--) {
    const { mn } = hist[i].n;
    const a = hist[i].n.a;
    if (hist[i].r.kind === 'call') return null;
    if (mn === 'pop' && a[0] === sreg) return null;
    if (mn === 'mov' && a[0] === sreg) {
      const v = symBefore(hist, i, a[1], x86Def);
      return v.c !== null && !v.idx ? v.c & 0xffff : null;
    }
  }
  return null;
}

// =====================================================================================================
// SuperH
// =====================================================================================================

function shDef(c) {
  const be = c.endian === 'be';
  return (h, reg, valueOf) => {
    const { mn } = h.n;
    const a = h.n.a;
    const dst = a[a.length - 1];
    if (dst !== reg || /^(cmp|tst|mov\.[bwl]$)/.test(mn) && /^@/.test(dst)) return undefined;
    if (/^(cmp|tst)/.test(mn)) return undefined;
    const s = a[0];
    if (/^mov\.[lw]$/.test(mn) && /^@\(.*,pc\)$/.test(s) && h.r.target !== undefined) {
      const size = mn === 'mov.l' ? 4 : 2;
      const v = readInt(h.data, offOf(c, h.base, h.r.target), size, be);
      if (v === null) return null;
      return K(size === 2 ? ((v << 16) >> 16) >>> 0 : v);
    }
    if (mn === 'mova') return h.r.target !== undefined ? K(h.r.target) : null;
    if (mn === 'mov' && a.length === 2) {
      if (s.startsWith('#')) return K(numv(s));
      if (/^r\d+$/.test(s)) return valueOf(s);
      return null;
    }
    if (mn === 'add' && a.length === 2) {
      if (s.startsWith('#')) return add(valueOf(reg), D(numv(s)));
      if (/^r\d+$/.test(s)) return s === reg ? shl(valueOf(reg), 1) : add(valueOf(reg), valueOf(s));
      return null;
    }
    const sh = /^shll(2|8|16)?$/.exec(mn);
    if (sh && a.length === 1) return shl(valueOf(reg), sh[1] ? Number(sh[1]) : 1);
    if (/^(extu|exts)\.[bw]$/.test(mn) && /^r\d+$/.test(s)) return valueOf(s);
    if (mn === 'and' && s.startsWith('#')) return valueOf(reg);
    return null;
  };
}
function boundSh(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    const dst = a[a.length - 1];
    if (!set.has(dst)) return undefined;
    if (n.mn === 'and' && a[0].startsWith('#')) { const b = maskBound(numv(a[0])); return b ? { bound: b, from: `and ${a[0]}` } : undefined; }
    if ((n.mn === 'mov' || /^(extu|exts)\.[bw]$/.test(n.mn)) && /^r\d+$/.test(a[0])) return { add: a[0] };
    if (/^(shll|add)/.test(n.mn)) return undefined;
    return { drop: dst };
  });
}
function accessSh(c, h, hist, at, aheadFn) {
  const { mn } = h.n;
  const a = h.n.a;
  const mm = /^(mov\.([bwl])|fmov\.s|fmov)$/.exec(mn);
  if (!mm || a.length !== 2 || !a[0].startsWith('@')) return null;
  const def = shDef(c);
  let v;
  let m = /^@\((r0),(r\d+)\)$/.exec(a[0]);
  if (m) v = add(symBefore(hist, at, 'r0', def), symBefore(hist, at, m[2], def));
  else if ((m = /^@\((-?0x[0-9A-F]+|\d+),(r\d+)\)$/i.exec(a[0]))) v = add(symBefore(hist, at, m[2], def), D(numv(m[1])));
  else if ((m = /^@(r\d+)\+?$/.exec(a[0]))) v = symBefore(hist, at, m[1], def);
  if (!v || v.c === null || !v.idx) return null;
  const float = mn.startsWith('fmov');
  const width = float ? (/^dr/.test(a[1]) ? 8 : 4) : mm[2] === 'b' ? 1 : mm[2] === 'w' ? 2 : 4;
  const dst = a[1];
  const unsignedAfter = aheadFn().slice(0, 2).some((x) => /^extu\./.test(x.n.mn) && x.n.a[0] === dst);
  const b = boundSh(hist, at, [v.reg]);
  return { addr: v.c >>> 0, width, signed: !float && width < 4 && !unsignedAfter, float, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

// =====================================================================================================
// NEC V810 (D158): addresses from movhi / movea / addi / ori (r0 is 0); an index added (add), shifted (shl) or
// multiplied by a constant (mul: records); loads ld.b / ld.h / ld.w sign-extend, in.b / in.h / in.w do not (the
// Virtual Boy and PC-FX read memory with them); a value that goes to the FPU right after is a float.
// =====================================================================================================

function accessV810(c, h, hist, at, aheadFn) {
  const la = v810LoadAddress(h, hist, at);
  if (!la) return null;
  const { v, width, dst } = la;
  if (v.c === null || !v.idx) return null;
  let signed = la.kind === 'ld' && width < 4;
  let float = false;
  for (const x of aheadFn()) {
    const xa = x.n.a;
    if (signed && x.n.mn === 'andi' && xa[1] === dst && (numv(xa[0]) === 0xff || numv(xa[0]) === 0xffff)) signed = false;
    if (width === 4 && V810_FPU.test(x.n.mn) && xa.includes(dst)) { float = true; break; }
    if (xa[xa.length - 1] === dst && !V810_NOWRITE.test(x.n.mn)) break; // written again
  }
  const b = boundV810(hist, at, [v.reg]);
  return { addr: v.c >>> 0, width, signed, float, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}


// =====================================================================================================
// families
// =====================================================================================================

function familyOf(id) {
  if (id === '6502' || id === '65c02' || id.startsWith('g65816')) return 'm65';
  if (id === 'z80' || id === 'sm83' || id === '8080' || id === '8085') return 'z80';
  if (id === '68000') return 'm68k';
  if (ARM_IDS.has(id)) return 'arm';
  if (id === '6809') return 'm6809';
  if (/^(8086|80186|v30|v30mz)$/.test(id)) return 'x86';
  if (/^sh/.test(id)) return 'sh';
  if (id === 'v810') return 'v810';
  if (/^eec/.test(id)) return 'eec'; // D214: the calibration maps (maps-eec.js), no indexed reads yet
  return familyWave2(id); // D173: MIPS, RISC-V, AArch64, H8, TLCS-900/H
}

/** Whether the table search knows the instructions of this CPU (D154). */
export const tablesSupported = (cpuId) => familyOf(cpuId) !== null;

function normalize(fam, c, r) {
  if (fam === 'z80') return normZ80(c, r);
  const mn = r.mn ?? '';
  const ops = (r.ops ?? '').split(/ ; | @ /)[0].trim();
  return { mn, ops, a: splitOps(ops) };
}

const COPIES = { v810: copyV810 };
const ACCESS = { m65: access65, z80: accessZ80, m68k: accessM68, arm: accessArm, m6809: access6809, x86: accessX86, sh: accessSh, v810: accessV810, eec: () => null, ...ACCESS_WAVE2 };

const ENDS = (r) => r.kind === 'jump' || r.kind === 'return' || r.kind === 'stop';

// =====================================================================================================
// the job
// =====================================================================================================

/**
 * A table search job over a finished (or growing) flow: step(maxInstructions) -> done. result (when done):
 * { tables: [{ off, addr, width, signed, float, be, count, countFrom, weak, kind, refs: [{ from, width, signed,
 * float, stride, bound, boundFrom }], pair?: { lo, hi, rts }, part? }], byOff: Map(off -> table), hidden: Set }
 */
export function createTablesJob(flow, data) {
  const cpu = cpuById(flow.cpu);
  const { flags, base } = flow;
  const n = Math.min(flags.length, data.length);
  const reach = flow.reach ?? n;
  const raw = new Map(); // off -> { addr, refs: [] }
  const pairs = [];      // 6502 lo / hi pairs: { lo, hi, rts }
  const words = [];      // [off, off + 1] read as one word
  const unmapped = [];   // reads outside the data: [cpu, from, access]
  const copies = [...(flow.copies ?? [])]; // copy loops: { src, dst, len } (D158; the flow's own, and more found here)
  let pos = 0;
  let hist = [];
  let prevEnd = -1;
  let run65 = [];        // 6502 reads of the current run: { addr, reg, dest, histLen }
  const job = { result: null, done: false, flowVersion: flow.version };

  const decodeAt = (o) => {
    const c = flow.modeAt.has(o) ? cpuById(flow.modeAt.get(o)) : cpu;
    const saved = flow.ctxAt.get(o);
    const pc = pcOf(c, base, o);
    const r = c.decode(data, o, pc, saved ? { ...saved } : undefined);
    return { c, r, pc, ctx: saved };
  };

  function aheadOf(o, len) {
    const out = [];
    let p = o + len;
    for (let k = 0; k < AHEAD && p < n && flags[p] & F_START; k++) {
      const { c, r } = decodeAt(p);
      const fam = familyOf(c.id);
      if (!fam) break;
      out.push({ r, n: normalize(fam, c, r) });
      if (ENDS(r)) break;
      p += r.len || c.align;
    }
    return out;
  }

  function record(c, o, acc, copied = null) {
    if ((acc.addr >>> 0) < MIN_ADDR && !copied) return null;
    const off = offIn(c, base, reach, acc.addr);
    if (off < 0) {
      // outside the data: perhaps a copy of it in RAM (a copy loop found later), tried in finish()
      if (!copied && unmapped.length < 50000) unmapped.push([c, o, acc]);
      return null;
    }
    if (copied) acc = { ...acc, note: `read at 0x${(copied >>> 0).toString(16).toUpperCase()} in RAM, where the code copies it` };
    if (flags[off] & F_CODE) return null;
    let t = raw.get(off);
    if (!t) { t = { addr: pcOf(c, base, off), refs: [] }; raw.set(off, t); } // the address in the data's own range (not a mirror)
    if (t.refs.length < 256) t.refs.push({ from: o, width: acc.width, signed: !!acc.signed, float: !!acc.float, stride: acc.stride ?? acc.width,
      bound: acc.bound || 0, boundFrom: acc.boundFrom, weak: !!acc.weak, block: !!acc.block, note: acc.note });
    return off;
  }

  function pair65(c, o, acc, off) {
    // another read with the same index in this run, the index not written in between
    for (let i = run65.length - 1; i >= 0; i--) {
      const p = run65[i];
      if (p.reg !== acc.reg) continue;
      let clean = true;
      for (let k = p.histLen; k < hist.length - 1; k++) if (writes65(hist[k].n.mn, hist[k].n.ops, acc.reg)) clean = false;
      if (!clean) break;
      if (off === p.off + 1) { words.push([p.off, off]); return; }
      if (typeof p.dest === 'number' && acc.dest === p.dest + 1) { pairs.push({ lo: p.off, hi: off }); return; }
      if (typeof acc.dest === 'number' && p.dest === acc.dest + 1) { pairs.push({ lo: off, hi: p.off }); return; }
      if (p.dest === 'pha' && acc.dest === 'pha' && acc.rts) { pairs.push({ lo: off, hi: p.off, rts: true }); return; }
      break;
    }
  }

  job.step = (maxInstructions = 20000) => {
    if (job.done) return true;
    let count = 0;
    while (pos < n && count < maxInstructions) {
      const o = pos;
      if (!(flags[o] & F_START)) { pos++; continue; }
      const { c, r, pc, ctx } = decodeAt(o);
      const len = r.len || c.align;
      const fam = familyOf(c.id);
      if (o !== prevEnd || !fam) { hist = []; run65 = []; }
      count++;
      if (fam) {
        const h = { r, n: normalize(fam, c, r), off: o, pc, data, base, ctx, prev: hist[hist.length - 1] ?? null };
        hist.push(h);
        if (hist.length > 1) hist[0].prev = null; // the run before the history is not looked at
        if (hist.length > HIST + 1) { hist.shift(); for (const p of run65) p.histLen--; run65 = run65.filter((p) => p.histLen >= 0); }
        const at = hist.length - 1;
        let acc = null;
        try {
          let ah = null;
          const aheadFn = () => (ah ??= aheadOf(o, len));
          acc = ACCESS[fam](c, h, hist, at, aheadFn);
          const cp = !acc && COPIES[fam] ? COPIES[fam](h, hist, at, aheadFn) : null;
          if (cp && copies.length < 256 && !copies.some((x) => x.src === cp.src && x.dst === cp.dst)) copies.push(cp);
        } catch { acc = null; } // an unexpected operand text: no table here
        if (acc) {
          const off = record(c, o, acc);
          if (off !== null && fam === 'm65') {
            pair65(c, o, acc, off);
            run65.push({ off, reg: acc.reg, dest: acc.dest, histLen: hist.length });
          }
        }
      }
      prevEnd = ENDS(r) ? -1 : o + len;
      pos = o + len;
    }
    if (pos >= n) finish();
    return job.done;
  };

  function finish() {
    // reads of RAM the code filled from the data (copy loops): the table is where its bytes come from
    if (copies.length) {
      for (const [c, o, acc] of unmapped) {
        const a = acc.addr >>> 0;
        const cp = copies.find((x) => a >= x.dst && a < x.dst + x.len);
        if (cp) record(c, o, { ...acc, addr: (cp.src + (a - cp.dst)) >>> 0 }, a);
      }
    }
    const offs = [...raw.keys()].sort((a, b) => a - b);
    const partOf = new Map(); // off -> 'hi' (the hi half of a lo / hi pair) | 'word' (the second byte of word reads)
    const pairOf = new Map();
    for (const p of pairs) {
      if (!raw.has(p.lo) || !raw.has(p.hi) || p.lo === p.hi) continue;
      if (pairOf.has(p.lo) || pairOf.has(p.hi)) continue;
      pairOf.set(p.lo, p);
      pairOf.set(p.hi, p);
      partOf.set(p.hi, 'hi');
    }
    const wordAt = new Set();
    for (const [a, b] of words) {
      if (raw.has(a) && raw.has(b) && !pairOf.has(a) && !pairOf.has(b)) { wordAt.add(a); partOf.set(b, 'word'); raw.get(b).owner = a; }
    }
    for (const p of pairOf.values()) raw.get(p.hi).owner = p.lo;
    // the other bytes of an element or a record: a table a few bytes after another one, every read of it in the
    // same code as a read of that one (ld e,(hl) / inc hl / ld d,(hl); ld a,(ix+0) / ld l,(ix+1) ...)
    const fieldsOf = new Map(); // off -> [displacements of the other reads]
    for (const off of offs) {
      if (partOf.has(off) || pairOf.has(off)) continue;
      const t = raw.get(off);
      for (let k = 1; k <= FIELD_SPAN; k++) {
        let owner = off - k;
        if (partOf.has(owner)) owner = raw.get(owner)?.owner ?? -1;
        const a = raw.get(owner);
        if (!a || pairOf.has(owner) || partOf.has(owner)) continue;
        const near = t.refs.every((r) => a.refs.some((q) => r.from > q.from - NEAR_CODE && r.from < q.from + NEAR_CODE));
        if (!near) continue;
        const d = off - owner;
        const aw = Math.max(...a.refs.map((q) => q.width));
        t.owner = owner;
        if (d < aw) { partOf.set(off, 'word'); break; } // inside the element the code reads there
        partOf.set(off, 'field');
        const f = fieldsOf.get(owner) ?? [];
        f.push(d);
        fieldsOf.set(owner, f);
        break;
      }
    }
    // two bytes read together: a word; more fields (or one further away): a record
    const recordOf = new Map(); // off -> sorted displacements of its fields (0 included)
    for (const [owner, f] of fieldsOf) {
      const aw = Math.max(...raw.get(owner).refs.map((q) => q.width));
      if (f.length === 1 && f[0] === aw && aw <= 2 && raw.get(owner).refs.every((q) => q.width === 1)) {
        wordAt.add(owner);
        partOf.set(owner + f[0], 'word');
      } else recordOf.set(owner, [0, ...f].sort((x, y) => x - y));
    }
    // the limits a table may run to: the next label, table or traced code
    // (the other bytes of an element and the other fields of a record do not end it)
    const inner = (x) => partOf.get(x) === 'word' || partOf.get(x) === 'field';
    const labelOffs = [...flow.labels.keys()].filter((x) => x >= 0 && x < n && !inner(x)).sort((a, b) => a - b);
    const nextAfter = (list, x) => {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] <= x) lo = mid + 1; else hi = mid; }
      return lo < list.length ? list[lo] : Infinity;
    };
    const visible = offs.filter((o) => !inner(o));
    const tables = [];
    for (const off of offs) {
      const t = raw.get(off);
      // the element: the most frequent width among the reads (ties: the larger one)
      const votes = new Map();
      for (const r of t.refs) votes.set(r.width, (votes.get(r.width) ?? 0) + 1);
      let width = 1;
      let best = -1;
      for (const [w, v] of votes) if (v > best || (v === best && w > width)) { width = w; best = v; }
      if (wordAt.has(off)) width = Math.max(width, 2);
      const sameW = t.refs.filter((r) => r.width === width);
      const signed = sameW.some((r) => r.signed);
      const float = sameW.some((r) => r.float);
      const stride = Math.max(width, ...sameW.map((r) => r.stride));
      // the number of elements: the largest strong bound, else the largest weak one, else up to what follows
      const strong = t.refs.filter((r) => r.bound && !r.weak);
      const weak = t.refs.filter((r) => r.bound && r.weak);
      const limitEnd = Math.min(n, reach, nextAfter(labelOffs, off), nextAfter(visible, off), firstCode(off));
      const maxCount = Math.max(1, Math.floor((limitEnd - off) / stride));
      let count;
      let countFrom;
      let weakCount = false;
      let rel = false;
      const pick = (list) => list.reduce((m, r) => ((r.bound * r.stride) / stride > (m.bound * m.stride) / stride ? r : m));
      if (strong.length) {
        const r = pick(strong);
        count = Math.max(1, Math.round((r.bound * r.stride) / stride));
        countFrom = r.boundFrom ?? 'the code';
        const codeAt = firstCode(off); // traced code is certain: a table never runs into it
        if (off + count * stride > codeAt) { count = Math.max(1, Math.floor((codeAt - off) / stride)); countFrom += ', cut at code'; }
        if (off + count * stride > n) count = Math.max(1, Math.floor((n - off) / stride));
      } else {
        weakCount = true;
        const cap = weak.length ? Math.max(...weak.map((r) => Math.round((r.bound * r.stride) / stride))) : MAX_NEXT;
        count = Math.max(1, Math.min(maxCount, cap));
        countFrom = count === cap && weak.length ? weak[0].boundFrom : 'up to the next label, table or code';
        // addresses: up to the first one that is not in the data or points into the table itself or before it
        // addresses of the CPU: 16-bit on 8 / 16-bit CPUs (and the 65C816 in its bank), 32-bit on the others
        const addrW = cpu.addrMask <= 0xffff || cpu.id.startsWith('g65816') ? 2 : 4;
        const ptrs = width === addrW && !signed && !float && !recordOf.has(off) ? pointerRun(off, width, stride, count) : 0;
        const rels = width === 2 && !float && !recordOf.has(off) ? relativeRun(off, stride, count) : 0;
        if (rels >= 3 && rels >= ptrs) { count = rels; countFrom = 'offsets from the table: up to the first that is not one'; rel = true; }
        else if (ptrs >= 3 && ptrs < count) { count = ptrs; countFrom = 'addresses: up to the first that is not one'; }
      }
      const p = pairOf.get(off);
      tables.push({
        off, addr: t.addr, width, signed, float, be: cpu.endian === 'be', stride, count, countFrom, weak: weakCount,
        block: t.refs.some((r) => r.block), note: t.refs.find((r) => r.note)?.note,
        refs: t.refs, ...(p ? { pair: p } : {}), ...(partOf.has(off) ? { part: partOf.get(off), owner: t.owner } : {}),
        ...(recordOf.has(off) ? { fields: recordOf.get(off) } : {}), ...(rel ? { rel } : {}),
      });
    }
    if (familyOf(cpu.id) === 'eec') tables.push(...eecMapTables(data, flow, cpu, new Set(tables.map((t) => t.off))));
    const byOff = new Map(tables.map((t) => [t.off, t]));
    // a pair: the lo table's count bounds the hi one and the other way round
    for (const t of tables) {
      if (!t.pair || t.part) continue;
      const hi = byOff.get(t.pair.hi);
      if (!hi) continue;
      const cnt = Math.min(t.weak ? Infinity : t.count, hi.weak ? Infinity : hi.count);
      if (Number.isFinite(cnt)) {
        if (t.weak || hi.count < t.count) t.countFrom = hi.countFrom;
        t.count = hi.count = cnt;
        t.weak = hi.weak = false;
      }
      else { t.count = hi.count = Math.min(t.count, hi.count); }
    }
    // D160: fields of one array of records read by separate code: the same stride (larger than the elements), the
    // same count from the code, less than a stride apart (Space Twins: types[t*8 + 2], types[t*8 + 4], …)
    // D167: also with no bound in the code — a table read at another field by other code puts a label there, which
    // ends the count of the first one (more traced code, D166, split dtable into 0x63B8 × 1 and 0x63BE × 7, and
    // tabspecial into 0x76C4 × 1 and 0x76C6 × 255): the count then runs to the end of the further one; and an array
    // read one element on (stride = width: tab[i + 1]) is the same array, a field of the record when the code reads
    // it as one
    const sorted = tables.filter((t) => !t.part && !t.pair).sort((a, b) => a.off - b.off);
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      if (a.part) continue;
      const span = a.stride > a.width ? a.stride - 1 : a.width; // within a record, or the next element
      for (let j = i + 1; j < sorted.length && sorted[j].off - a.off <= span; j++) {
        const t = sorted[j];
        if (t.part || t.stride !== a.stride || t.width !== a.width && a.stride <= a.width) continue;
        if (!a.weak && !t.weak && t.count !== a.count) continue;
        if (a.stride <= a.width && !(a.weak || t.weak)) continue; // plain arrays: only when a label cut one
        const d = t.off - a.off;
        if (a.weak || t.weak) {
          const end = Math.max(a.off + a.count * a.stride, t.off + t.count * t.stride);
          let count = Math.max(1, Math.round((end - a.off) / a.stride));
          if (!a.weak) count = a.count;
          else if (!t.weak) { count = t.count; a.countFrom = t.countFrom; }
          a.count = count;
          a.weak = a.weak && t.weak;
        }
        a.fields = [...new Set([...(a.fields ?? [0]), d, ...(t.fields ?? []).map((x) => x + d)])].sort((x, y) => x - y);
        t.part = 'field';
        t.owner = a.off;
      }
    }
    for (const t of tables) if (!t.kind) t.kind = classify(t, data, flow, cpu, byOff, copies);
    // the tables become data labels of the analysis, their readers its references (the Disasm page lists them)
    for (const t of tables) {
      if (t.part === 'word' || t.part === 'field') continue;
      if (!flow.labels.has(t.off)) flow.labels.set(t.off, { kind: L_DATA });
      let list = flow.refs.get(t.off);
      if (!list) { list = []; flow.refs.set(t.off, list); }
      for (const r of t.refs) if (list.length < 4096 && !list.some((x) => x.from === r.from)) list.push({ from: r.from, kind: 'indexed' });
    }
    job.result = { tables, byOff, copies };
    job.done = true;
  }

  /**
   * The number of elements from `off` that are addresses of the data past the table (a pointer table ends where
   * the first data it points to starts); 0 when the first ones are not.
   */
  function pointerRun(off, width, stride, max) {
    let minTarget = Infinity;
    const be = cpu.endian === 'be';
    const bank = width === 2 && cpu.addrMask > 0xffff ? pcOf(cpu, base, off) & ~0xffff : 0;
    for (let i = 0; i < max; i++) {
      const at = off + i * stride;
      if (at + width > n || at >= minTarget) return i;
      const v = readInt(data, at, width, be);
      if (v < MIN_ADDR) return i;
      const o = mapAddress(copies, cpu, base, reach, bank + v);
      if (!(o >= 0 && o < reach) || o < at + width && o >= off) return i;
      if (o > off) minTarget = Math.min(minTarget, o);
    }
    return max;
  }

  /**
   * The same for 16-bit offsets from the start of the table (68000 dc.w label-table), aligned when the CPU is:
   * only when the table ends exactly where the first data it points to starts (else 0).
   */
  function relativeRun(off, stride, max) {
    let minTarget = Infinity;
    const be = cpu.endian === 'be';
    let i = 0;
    for (; i < max; i++) {
      const at = off + i * stride;
      if (at + 2 > n || at >= minTarget) break;
      const o = off + readInt(data, at, 2, be);
      if (o < at + 2 || o >= reach || o % cpu.align) break;
      minTarget = Math.min(minTarget, o);
    }
    return minTarget === off + i * stride ? i : 0;
  }

  function firstCode(off) {
    const end = Math.min(n, off + MAX_NEXT * 8);
    for (let i = off; i < end; i++) if (flags[i] & F_CODE) return i;
    return end;
  }

  return job;
}

// ---- classes of the values ----

/** The raw element values of a table in its own width / signedness (lo / hi pairs: 16-bit words). */
export function rawValues(t, data, byOff, max = 4096) {
  const out = [];
  const cnt = Math.min(t.count, max);
  const hi = t.pair && !t.part ? byOff?.get(t.pair.hi) : null;
  for (let i = 0; i < cnt; i++) {
    if (hi) {
      const lo = data[t.off + i];
      const h = data[hi.off + i];
      if (lo === undefined || h === undefined) break;
      out.push(lo | (h << 8));
      continue;
    }
    const v = readInt(data, t.off + i * t.stride, Math.min(t.width, 4), t.be);
    if (v === null) break;
    out.push(t.signed && t.width < 4 ? (v << (32 - 8 * t.width)) >> (32 - 8 * t.width) : t.signed ? v | 0 : v);
  }
  return out;
}


/** pointers | text | constant | ascending | descending | periodic | values */
export function classify(t, data, flow, cpu, byOff, copies = []) {
  if (t.float) return 'values';
  if (t.rel) return 'offsets';
  const v = rawValues(t, data, byOff, 1024);
  if (v.length < 2) return 'values';
  const step = v[1] - v[0]; // a constant step (0, 0x200, 0x400, ...): a ramp, not addresses
  if (step !== 0 && v.every((x, i) => i === 0 || x - v[i - 1] === step)) return step > 0 ? 'ascending' : 'descending';
  // addresses: words as wide as the CPU's (16-bit on 8 / 16-bit CPUs and the 65C816 in its bank, 32-bit on the others)
  const addrW = cpu.addrMask <= 0xffff || cpu.id.startsWith('g65816') ? 2 : 4;
  if ((t.width === addrW || (t.pair && !t.part)) && !t.signed) {
    let hits = 0;
    for (const x of v) {
      const pc = t.pair?.rts ? x + 1 : x;
      const o = mapAddress(copies, cpu, flow.base, flow.flags.length, t.width === 4 ? pc : (t.addr & ~0xffff) + pc);
      if (o >= 0 && (flow.flags[o] & (F_START | F_DATA) || flow.labels.has(o))) hits++;
    }
    if (hits >= Math.max(2, v.length * 0.5)) return 'pointers';
    // 32-bit values in the data's range: on a 32-bit CPU chance alone almost never gives that (size / 4 GB)
    if (t.width === 4) {
      const nz = v.filter((x) => x !== 0);
      const inData = nz.filter((x) => mapAddress(copies, cpu, flow.base, flow.flags.length, x >>> 0) >= 0).length;
      if (nz.length >= 2 && inData >= nz.length * 0.8 && flow.flags.length < 0x10000000) return 'pointers';
    }
  }
  if (t.width === 1 && v.length >= 4 && v.filter((x) => (x >= 0x20 && x < 0x7f) || x === 0).length >= v.length * 0.9 && v.some((x) => x >= 0x41)) return 'text';
  if (v.every((x) => x === v[0])) return 'constant';
  const body = v[0] === 0 && v.length > 3 ? v.slice(1) : v; // a 0 first: often "none" (no note, no step)
  let up = true;
  let down = true;
  for (let i = 1; i < body.length; i++) { if (body[i] < body[i - 1]) up = false; if (body[i] > body[i - 1]) down = false; }
  if (up && body[body.length - 1] !== body[0]) return 'ascending';
  if (down && body[body.length - 1] !== body[0]) return 'descending';
  if (v.length >= 16 && periodic(v)) return 'periodic';
  return 'values';
}

function periodic(v) {
  const n = v.length;
  const mean = v.reduce((s, x) => s + x, 0) / n;
  const d = v.map((x) => x - mean);
  const e = d.reduce((s, x) => s + x * x, 0);
  if (e === 0) return false;
  // a smooth wave: few sign changes of the slope relative to the length, and an autocorrelation peak
  let best = 0;
  for (let lag = 4; lag <= n / 2; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += d[i] * d[i + lag];
    best = Math.max(best, (s / e) * (n / (n - lag)));
  }
  return best > 0.8;
}

const jobs = new WeakMap(); // flow -> job

/** The (possibly unfinished) table search of a flow; a new one when the flow has grown since. */
export function tablesJob(flow, data) {
  let job = jobs.get(flow);
  if (!job || job.flowVersion !== flow.version || job.data !== data) {
    job = createTablesJob(flow, data);
    job.data = data;
    jobs.set(flow, job);
  }
  return job;
}

/**
 * D214: the maps of a Ford EEC calibration (maps-eec.js) as tables of the class 'maps', each with its spec: a curve of
 * x, y pairs — the y values every 2 × size bytes, the x values the axis between them; a 2D table — bytes, its columns
 * from the code. (skip: offsets with a table already)
 */
function eecMapTables(data, flow, cpu, skip) {
  const out = [];
  const { curves, tables } = eecMaps(data, flow);
  for (const cv of curves) {
    if (skip.has(cv.off)) continue;
    const type = `${cv.signed ? 's' : 'u'}${cv.size * 8}`;
    const step = 2 * cv.size;
    out.push({
      off: cv.off, addr: pcOf(cpu, flow.base, cv.off), width: cv.size, signed: cv.signed, float: false, be: false, stride: step,
      count: cv.points, countFrom: 'x, y pairs: x falls to its smallest value', weak: false, kind: 'maps', map: 'curve',
      refs: cv.refs.map((from) => ({ from, width: cv.size, signed: cv.signed, float: false, stride: step, bound: cv.points })),
      spec: { type, endian: 'le', step, at: cv.size, x: { off: cv.off, type, endian: 'le', step } },
    });
  }
  for (const t of tables) {
    if (skip.has(t.off)) continue;
    out.push({
      off: t.off, addr: pcOf(cpu, flow.base, t.off), width: 1, signed: t.signed, float: false, be: false, stride: 1,
      count: t.rows * t.cols, weak: !t.sure, kind: 'maps', map: 'grid',
      countFrom: t.sure ? `${t.cols} columns from the code, rows up to the next map it points at` : `${t.cols} columns from the code, rows by how smooth the values are (nothing after it to end it)`,
      refs: t.refs.map((from) => ({ from, width: 1, signed: t.signed, float: false, stride: 1, bound: t.rows * t.cols })),
      spec: { type: t.signed ? 's8' : 'u8', endian: 'le', cols: t.cols },
    });
  }
  return out;
}

/** The whole search at once (tests, tools). */
export function findTables(flow, data) {
  const job = createTablesJob(flow, data);
  while (!job.step(1 << 20));
  return job.result;
}
