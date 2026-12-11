// Ford 8061 / 8065: calls followed by inline arguments (D213). EEC strategies pass constants in the code after a call:
// the callee (or a helper it calls) pops the return address, reads the bytes through it ([R3a++]) and pushes the moved
// address back — even two levels up (A9L GetbytesR1a: the count from its own call, the bytes from its caller's). Some
// helpers drop a return address (pop R0) and so do not return to the call at all.
//
// callEffect() runs the callee abstractly from one call site: a stack of return addresses (the site's own return
// address a number, the levels above it symbols), registers that hold one of those (plus an offset), a number read
// from the ROM (counts of djnz loops) or nothing known. A read through the site's return address moves it; the ret
// that pops it says how many bytes the call skips. Both ways of a conditional branch are followed; a budget of steps
// and states keeps it small, and anything unclear gives null (the call is taken as a normal one).

const STEPS = 3000; // instructions over all paths of one call
const STATES = 48;  // paths alive at once
const DEPTH = 8;    // nested calls
const MAX_SKIP = 64;

const reg = (s) => { const m = /^R([0-9a-f]+)$/.exec(s); return m ? Number.parseInt(m[1], 16) : -1; };
const num = (s) => (/^0x[0-9A-F]+$/.test(s) ? Number.parseInt(s.slice(2), 16) : null);
const ptr = (s) => { const m = /^\[R([0-9a-f]+)(\+\+)?\]$/.exec(s); return m ? { r: Number.parseInt(m[1], 16), inc: !!m[2] } : null; };
// D214: the stack pointer — R10 on the 8061, R20 on the 8065 (R22 its second stack); EEC-V helpers read the return
// address at [R20+0x04] (past a pushp and their own return address), read the bytes after the call through it and
// store it back moved
const spOf = (cpu) => (cpu.id === 'eec8061' ? 0x10 : 0x20);
const spIndex = (s, sp) => {
  const m = /^\[R([0-9a-f]+)\+0x([0-9A-F]+)\]$/.exec(s);
  return m && Number.parseInt(m[1], 16) === sp ? Number.parseInt(m[2], 16) : null;
};

/**
 * A cheap look at the first instructions of a callee (and the calls it makes first): does it pop more than it pushed,
 * or read the stack past what it pushed, i.e. touch its caller's return address? Most functions do not, and need no
 * simulation.
 */
function popsCaller(cpu, data, base, offOf, pcOf, target, depth = 0) {
  let o = offOf(target);
  let level = 0;
  const sp = spOf(cpu);
  for (let k = 0; k < 24 && o >= 0 && o < data.length; k++) {
    const r = cpu.decode(data, o, pcOf(o));
    if (r.invalid) return false;
    const ops = r.ops ? r.ops.split(',') : [];
    if (ops.some((x) => { const i = spIndex(x, sp); return i !== null && i >= 2; })) return true; // (past its return address)
    if (r.mn === 'pop' || r.mn === 'popp') { if (--level < 0) return true; } else if (r.mn === 'push' || r.mn === 'pushp') level++;
    else if ((r.mn === 'call' || r.mn === 'scall') && r.target !== undefined && depth < 2) {
      if (popsCaller(cpu, data, base, offOf, pcOf, r.target, depth + 1)) return true;
    } else if (r.kind === 'return' || r.kind === 'jump') return false;
    o += r.len;
  }
  return false;
}

/**
 * The effect of the call at `site` (offset of the call instruction, decoded as `call`): { skip } bytes of inline
 * arguments after it (0: a normal call), or { noReturn: true } (the callee returns past the caller), or null.
 */
export function callEffect(cpu, data, base, offOf, pcOf, site, call) {
  const ret = pcOf(site + call.len); // the site's return address
  if (!popsCaller(cpu, data, base, offOf, pcOf, call.target)) return { skip: 0 };
  // values: { n } a number; { lvl, add } return address of level lvl (0 = this site) plus add; null unknown
  const start = { pc: call.target, regs: new Map(), stack: [{ lvl: 2, add: 0 }, { lvl: 1, add: 0 }, { lvl: 0, add: 0 }], depth: 0, ctx: cpu.newContext?.() };
  const states = [start];
  const outcomes = new Set();
  let steps = 0;
  const sp = spOf(cpu);
  const romByte = (pcv) => { const o = offOf(pcv); return o >= 0 && o < data.length ? data[o] : null; };
  const clone = (s) => ({ pc: s.pc, regs: new Map(s.regs), stack: s.stack.slice(), depth: s.depth, ctx: s.ctx && { ...s.ctx } });
  // D214: a state met before (the same place, stack, return addresses in registers, byte counts) is a loop going
  // round again: dropped (its ways out were taken as branches). Words that are plain numbers are left out (a pointer
  // stepping through a curve while it searches it would make every round new).
  const seen = new Set();
  const sig = (v) => (!v ? '?' : v.lvl !== undefined ? `L${v.lvl}+${v.add}` : `n${v.n}`);
  const keyOf = (s) => {
    let k = `${s.pc}|${s.stack.map(sig).join(',')}|`;
    for (const [r, e] of s.regs) if (e.val && (e.val.lvl !== undefined || e.w === 1)) k += `${r}=${sig(e.val)};`;
    return k;
  };
  /** the stack slot [SP+k] (a word: k even, within the stack), or -1 */
  const slot = (s, k) => (k % 2 === 0 && k / 2 < s.stack.length ? s.stack.length - 1 - k / 2 : -1);
  // registers: r -> { val, w } (w: 1 a byte at r, 2 a word at r, r + 1)
  const get = (s, r) => { // a word
    if (r === 0) return { n: 0 };
    const e = s.regs.get(r);
    return e && e.w === 2 ? e.val : null;
  };
  const getB = (s, r) => {
    if (r === 0) return { n: 0 };
    const e = s.regs.get(r);
    if (e) return e.w === 1 ? e.val : e.val?.n !== undefined && e.val.lvl === undefined ? { n: e.val.n & 0xff } : null;
    const lo = s.regs.get(r - 1); // the high byte of a word
    return r & 1 && lo?.w === 2 && lo.val?.n !== undefined && lo.val.lvl === undefined ? { n: (lo.val.n >> 8) & 0xff } : null;
  };
  const setW = (s, r, v) => { if (r) { s.regs.delete(r + 1); s.regs.set(r, { val: v, w: 2 }); } };
  const setB = (s, r, v) => {
    if (!r) return;
    const lo = s.regs.get(r - 1);
    if (r & 1 && lo?.w === 2) { // writing the high byte of a word: its low byte stays
      s.regs.set(r - 1, { val: lo.val?.n !== undefined && lo.val.lvl === undefined ? { n: lo.val.n & 0xff } : null, w: 1 });
    }
    s.regs.set(r, { val: v, w: 1 });
  };
  /** the value read through register p (byte or word), moving it when auto-incremented */
  const readVia = (s, p, bytes) => {
    const v = get(s, p.r);
    let out = null;
    if (v && v.n !== undefined && v.lvl === undefined) {
      const lo = romByte(v.n);
      const hi = bytes === 2 ? romByte(v.n + 1) : 0;
      out = lo === null || hi === null ? null : { n: lo | (hi << 8) };
    } else if (v && v.lvl === 0) {
      const lo = romByte(ret + v.add);
      const hi = bytes === 2 ? romByte(ret + v.add + 1) : 0;
      out = lo === null || hi === null ? null : { n: lo | (hi << 8) };
    }
    if (p.inc && v) setW(s, p.r, v.lvl !== undefined ? { lvl: v.lvl, add: v.add + bytes } : { n: v.n + bytes });
    return out;
  };
  while (states.length) {
    const s = states.pop();
    for (;;) {
      if (++steps > STEPS) return null;
      const o = offOf(s.pc);
      if (o < 0 || o >= data.length) return null;
      const key = keyOf(s);
      if (seen.has(key)) break;
      seen.add(key);
      const r = cpu.decode(data, o, s.pc, s.ctx);
      if (r.invalid) return null;
      const next = pcOf(o + r.len);
      const ops = r.ops ? r.ops.split(',') : [];
      const mn = r.mn;
      if (/alt$/.test(mn) || mn === 'rombank') {
        // (the second stack of the 8065; a bank prefix: the context has it)
        if (r.kind === 'return') return null;
      } else if (mn === 'pop' || mn === 'popp') {
        const v = s.stack.length ? s.stack.pop() : null;
        const d = reg(ops[0]);
        if (d >= 0) setW(s, d, v);
      } else if (mn === 'pushp') {
        s.stack.push(null); // the PSW
      } else if (mn === 'push') {
        const d = reg(ops[0]);
        const n = num(ops[0]);
        s.stack.push(d >= 0 ? get(s, d) : n !== null ? { n } : null);
      } else if (mn === 'ret' || mn === 'reti' || mn === 'retei') {
        const v = s.stack.pop();
        if (!v) return null;
        if (v.lvl === 0) { outcomes.add(v.add <= MAX_SKIP ? `skip:${v.add}` : 'bad'); break; }
        if (v.lvl > 0) { outcomes.add('noreturn'); break; }
        if (v.n === undefined) return null;
        s.pc = v.n; // the return of a nested call
        s.depth--;
        continue;
      } else if ((mn === 'call' || mn === 'scall') && r.target !== undefined) {
        if (++s.depth > DEPTH) return null;
        s.stack.push({ n: next });
        s.pc = r.target;
        continue;
      } else if (mn === 'sjmp' || mn === 'jump') {
        s.pc = r.target;
        continue;
      } else if (mn === 'skip') {
        s.pc = r.target;
        continue;
      } else if (mn === 'djnz') {
        const c = reg(ops[0]);
        const v = getB(s, c);
        if (v && v.n !== undefined) {
          const n = (v.n - 1) & 0xff;
          setB(s, c, { n });
          s.pc = n ? r.target : next;
          continue;
        }
        return null; // a loop of unknown length
      } else if (r.kind === 'branch') {
        if (states.length >= STATES) return null;
        const t = clone(s);
        t.pc = r.target;
        states.push(t);
      } else if (r.kind === 'jump' || r.kind === 'return' || r.kind === 'call') {
        return null;
      } else if (ops.length >= 2) {
        // loads through a pointer, and the destination of the rest
        const src = ops[ops.length - 1];
        const p = ptr(src);
        const d = reg(ops[0]);
        const k = spIndex(src, sp); // [SP+k]: a slot of the stack
        if (mn === 'ldb' || mn === 'ldzbw' || mn === 'ldsbw' || mn === 'ldw') {
          const bytes = mn === 'ldw' ? 2 : 1;
          let v = k !== null ? (bytes === 2 && slot(s, k) >= 0 ? s.stack[slot(s, k)] : null)
            : p ? readVia(s, p, bytes) : reg(src) >= 0 ? (bytes === 2 ? get(s, reg(src)) : getB(s, reg(src))) : num(src) !== null ? { n: num(src) } : null;
          if (v && v.n !== undefined && mn === 'ldsbw' && v.n & 0x80) v = { n: v.n | 0xff00 };
          if (mn === 'ldb') setB(s, d, v); else setW(s, d, v);
        } else if (mn === 'stb' || mn === 'stw') {
          if (k !== null) { // a write into the stack: a moved return address goes back
            const i = slot(s, k);
            if (i < 0 || mn === 'stb') return null;
            s.stack[i] = get(s, d);
          }
          if (p && p.inc) readVia(s, p, mn === 'stw' ? 2 : 1); // only the pointer moves
        } else if ((mn === 'ad2w' || mn === 'sb2w') && num(src) !== null) {
          const v = get(s, d);
          const k = mn === 'ad2w' ? num(src) : -num(src);
          setW(s, d, v && v.lvl !== undefined ? { lvl: v.lvl, add: v.add + k } : v && v.n !== undefined ? { n: (v.n + k) & 0xffff } : null);
        } else if (d >= 0) {
          if (p && p.inc) readVia(s, p, 1);
          (/w$/.test(mn) ? setW : setB)(s, d, null);
        }
      } else if (ops.length === 1) {
        const d = reg(ops[0]);
        if (mn === 'incw' || mn === 'decw') {
          const v = get(s, d);
          const k = mn === 'incw' ? 1 : -1;
          setW(s, d, v && v.lvl !== undefined ? { lvl: v.lvl, add: v.add + k } : v && v.n !== undefined ? { n: (v.n + k) & 0xffff } : null);
        } else if (d >= 0) (/w$/.test(mn) ? setW : setB)(s, d, null);
      }
      s.pc = next;
    }
  }
  if (outcomes.size !== 1) return null;
  const [res] = outcomes;
  if (res === 'noreturn') return { noReturn: true };
  if (res === 'bad') return null;
  return { skip: Number(res.slice(5)) };
}
