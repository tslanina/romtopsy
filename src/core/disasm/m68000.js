// MC68000 disassembler (D59): the full 68000 instruction set (no 68010+ opcodes), Motorola syntax with C-style
// hex. Effective addresses are checked against the classes the instruction allows; anything else is dc.w.
// PC-relative operands show the target address: 0x001234(pc).

import { hx, shx, s8, s16, dataBytes } from './format.js';

const SIZE = ['b', 'w', 'l'];
const CC = ['t', 'f', 'hi', 'ls', 'cc', 'cs', 'ne', 'eq', 'vc', 'vs', 'pl', 'mi', 'ge', 'lt', 'gt', 'le'];
const SHIFT = ['as', 'ls', 'rox', 'ro'];
const BITOP = ['btst', 'bchg', 'bclr', 'bset'];

// EA classes over the index m = mode (0..6) or 7 + reg (abs.w 7, abs.l 8, d16(pc) 9, d8(pc,xn) 10, #imm 11).
const ALL = 0xfff;
const EA = {
  all: ALL,
  data: ALL & ~0b10,
  alt: 0x1ff,
  dataAlt: 0x1ff & ~0b10,
  memAlt: 0x1ff & ~0b11,
  ctrl: (1 << 2) | (1 << 5) | (1 << 6) | (1 << 7) | (1 << 8) | (1 << 9) | (1 << 10),
  ctrlAlt: (1 << 2) | (1 << 5) | (1 << 6) | (1 << 7) | (1 << 8),
  dataNoImm: ALL & ~0b10 & ~(1 << 11),
};

const INVALID = Symbol('invalid');
const an = (r) => (r === 7 ? 'sp' : `a${r}`);
const a24 = (v) => hx(v & 0xffffff, 6);

/** Register list of MOVEM; bit i = d0..d7, a0..a7 (already un-reversed for -(An)). */
function regList(mask) {
  const parts = [];
  for (const [base, name] of [[0, (r) => `d${r}`], [8, an]]) {
    let r = 0;
    while (r < 8) {
      if (!(mask & (1 << (base + r)))) {
        r++;
        continue;
      }
      let e = r;
      while (e + 1 < 8 && mask & (1 << (base + e + 1))) e++;
      parts.push(e === r ? name(r) : `${name(r)}-${name(e)}`);
      r = e + 1;
    }
  }
  return parts.join('/') || '0';
}

const reverse16 = (m) => {
  let r = 0;
  for (let i = 0; i < 16; i++) if (m & (1 << i)) r |= 1 << (15 - i);
  return r;
};

export function decode68000(data, off, pc) {
  const n = data.length;
  if (off + 2 > n) return dataBytes(data, off, n - off);
  let p = off;
  let short = false;
  let target;
  let kind;

  const word = () => {
    if (p + 2 > n) {
      short = true;
      p += 2;
      return 0;
    }
    const v = (data[p] << 8) | data[p + 1];
    p += 2;
    return v;
  };
  const long = () => {
    const hi = word();
    return ((hi << 16) | word()) >>> 0;
  };
  const here = () => pc + (p - off); // address of the next extension word
  const setTarget = (t) => {
    if (target === undefined) target = t & 0xffffff;
  };

  const imm = (size) => {
    if (size === 'b') return `#${hx(word() & 0xff, 2)}`;
    if (size === 'w') return `#${hx(word(), 4)}`;
    return `#${hx(long(), 8)}`;
  };

  function index() {
    const ext = word();
    if (ext & 0x0100) throw INVALID; // full extension format: 68020+ (the 68000 ignores the scale bits)
    const xr = (ext >> 12) & 7;
    const x = `${ext & 0x8000 ? an(xr) : `d${xr}`}.${ext & 0x0800 ? 'l' : 'w'}`;
    return { d: s8(ext & 0xff), x };
  }

  /** Effective address text; throws INVALID when the mode is not in the class or not allowed for the size. */
  function ea(mode, reg, size, cls) {
    const m = mode < 7 ? mode : reg <= 4 ? 7 + reg : 12;
    if (m > 11 || !((EA[cls] >> m) & 1)) throw INVALID;
    if (m === 1 && size === 'b') throw INVALID;
    switch (m) {
      case 0: return `d${reg}`;
      case 1: return an(reg);
      case 2: return `(${an(reg)})`;
      case 3: return `(${an(reg)})+`;
      case 4: return `-(${an(reg)})`;
      case 5: return `${shx(s16(word()), 4)}(${an(reg)})`;
      case 6: {
        const { d, x } = index();
        return `${shx(d, 2)}(${an(reg)},${x})`;
      }
      case 7: {
        const w = word();
        setTarget(s16(w));
        return `(${hx(w, 4)}).w`;
      }
      case 8: {
        const l = long();
        setTarget(l);
        return `(${hx(l, 8)}).l`;
      }
      case 9: {
        const at = here();
        const t = (at + s16(word())) & 0xffffff;
        setTarget(t);
        return `${a24(t)}(pc)`;
      }
      case 10: {
        const at = here();
        const { d, x } = index();
        const t = (at + d) & 0xffffff;
        setTarget(t);
        return `${a24(t)}(pc,${x})`;
      }
      default:
        if (!size) throw INVALID;
        return imm(size);
    }
  }
  const eaOp = (op, size, cls) => ea((op >> 3) & 7, op & 7, size, cls);

  const I = (mn, ops = '', k) => {
    if (k) kind = k;
    return { mn, ops };
  };

  function group0(op) {
    const reg = (op >> 9) & 7;
    if ((op & 0x0138) === 0x0108) {
      // movep
      const opm = (op >> 6) & 7;
      const sz = opm & 1 ? 'l' : 'w';
      const m = `${shx(s16(word()), 4)}(${an(op & 7)})`;
      return opm < 6 ? I(`movep.${sz}`, `${m},d${reg}`) : I(`movep.${sz}`, `d${reg},${m}`);
    }
    if (op & 0x0100) {
      const t = (op >> 6) & 3;
      return I(BITOP[t], `d${reg},${t === 0 ? eaOp(op, 'b', 'data') : eaOp(op, null, 'dataAlt')}`);
    }
    if (reg === 4) {
      const t = (op >> 6) & 3;
      const bit = word();
      if (bit & 0xff00) throw INVALID;
      return I(BITOP[t], `#${bit},${eaOp(op, null, t === 0 ? 'dataNoImm' : 'dataAlt')}`);
    }
    const name = ['ori', 'andi', 'subi', 'addi', null, 'eori', 'cmpi', null][reg];
    if (!name) throw INVALID;
    const low = op & 0xff;
    if (low === 0x3c || low === 0x7c) {
      if (reg !== 0 && reg !== 1 && reg !== 5) throw INVALID;
      return low === 0x3c ? I(name, `${imm('b')},ccr`) : I(name, `${imm('w')},sr`);
    }
    const s = (op >> 6) & 3;
    if (s === 3) throw INVALID;
    const sz = SIZE[s];
    const src = imm(sz);
    return I(`${name}.${sz}`, `${src},${eaOp(op, sz, 'dataAlt')}`);
  }

  function move(op) {
    const sz = { 1: 'b', 3: 'w', 2: 'l' }[op >> 12];
    const src = eaOp(op, sz, 'all');
    const dmode = (op >> 6) & 7;
    const dreg = (op >> 9) & 7;
    if (dmode === 1) {
      if (sz === 'b') throw INVALID;
      return I(`movea.${sz}`, `${src},${an(dreg)}`);
    }
    return I(`move.${sz}`, `${src},${ea(dmode, dreg, sz, 'dataAlt')}`);
  }

  function group4(op) {
    const reg = (op >> 9) & 7;
    if ((op & 0x01c0) === 0x01c0) return I('lea', `${eaOp(op, null, 'ctrl')},${an(reg)}`);
    if ((op & 0x01c0) === 0x0180) return I('chk.w', `${eaOp(op, 'w', 'data')},d${reg}`);
    const s = (op >> 6) & 3;
    switch (op & 0x0f00) {
      case 0x0000:
        return s === 3 ? I('move', `sr,${eaOp(op, 'w', 'dataAlt')}`) : I(`negx.${SIZE[s]}`, eaOp(op, SIZE[s], 'dataAlt'));
      case 0x0200:
        if (s === 3) throw INVALID;
        return I(`clr.${SIZE[s]}`, eaOp(op, SIZE[s], 'dataAlt'));
      case 0x0400:
        return s === 3 ? I('move', `${eaOp(op, 'w', 'data')},ccr`) : I(`neg.${SIZE[s]}`, eaOp(op, SIZE[s], 'dataAlt'));
      case 0x0600:
        return s === 3 ? I('move', `${eaOp(op, 'w', 'data')},sr`) : I(`not.${SIZE[s]}`, eaOp(op, SIZE[s], 'dataAlt'));
      case 0x0800: {
        if (s === 0) return I('nbcd', eaOp(op, 'b', 'dataAlt'));
        if (s === 1) return (op & 0x38) === 0 ? I('swap', `d${op & 7}`) : I('pea', eaOp(op, null, 'ctrl'));
        if ((op & 0x38) === 0) return I(s === 2 ? 'ext.w' : 'ext.l', `d${op & 7}`);
        const mask = word();
        const predec = (op & 0x38) === 0x20;
        const list = regList(predec ? reverse16(mask) : mask);
        return I(`movem.${s === 2 ? 'w' : 'l'}`, `${list},${predec ? `-(${an(op & 7)})` : eaOp(op, null, 'ctrlAlt')}`);
      }
      case 0x0a00:
        if (op === 0x4afc) return I('illegal', '', 'stop');
        return s === 3 ? I('tas', eaOp(op, 'b', 'dataAlt')) : I(`tst.${SIZE[s]}`, eaOp(op, SIZE[s], 'dataAlt'));
      case 0x0c00: {
        if (s < 2) throw INVALID;
        const mask = word();
        const src = (op & 0x38) === 0x18 ? `(${an(op & 7)})+` : eaOp(op, null, 'ctrl');
        return I(`movem.${s === 2 ? 'w' : 'l'}`, `${src},${regList(mask)}`);
      }
      case 0x0e00: {
        if ((op & 0xfff0) === 0x4e40) return I('trap', `#${op & 15}`);
        if ((op & 0xfff8) === 0x4e50) return I('link', `${an(op & 7)},#${shx(s16(word()), 4)}`);
        if ((op & 0xfff8) === 0x4e58) return I('unlk', an(op & 7));
        if ((op & 0xfff8) === 0x4e60) return I('move', `${an(op & 7)},usp`);
        if ((op & 0xfff8) === 0x4e68) return I('move', `usp,${an(op & 7)}`);
        switch (op) {
          case 0x4e70: return I('reset');
          case 0x4e71: return I('nop');
          case 0x4e72: return I('stop', `#${hx(word(), 4)}`, 'stop');
          case 0x4e73: return I('rte', '', 'return');
          case 0x4e75: return I('rts', '', 'return');
          case 0x4e76: return I('trapv');
          case 0x4e77: return I('rtr', '', 'return');
          default: break;
        }
        if ((op & 0xffc0) === 0x4e80) return I('jsr', eaOp(op, null, 'ctrl'), 'call');
        if ((op & 0xffc0) === 0x4ec0) return I('jmp', eaOp(op, null, 'ctrl'), 'jump');
        throw INVALID;
      }
      default:
        throw INVALID;
    }
  }

  function group5(op) {
    if ((op & 0xc0) === 0xc0) {
      const c = (op >> 8) & 15;
      if ((op & 0x38) === 0x08) {
        const at = here();
        const t = (at + s16(word())) & 0xffffff;
        setTarget(t);
        return I(c === 1 ? 'dbra' : `db${CC[c]}`, `d${op & 7},${a24(t)}`, 'branch');
      }
      return I(`s${CC[c]}`, eaOp(op, 'b', 'dataAlt'));
    }
    const sz = SIZE[(op >> 6) & 3];
    const q = (op >> 9) & 7 || 8;
    return I(`${op & 0x100 ? 'subq' : 'addq'}.${sz}`, `#${q},${eaOp(op, sz, 'alt')}`);
  }

  function group6(op) {
    const c = (op >> 8) & 15;
    const at = here();
    let d = s8(op & 0xff);
    let suffix = '.s';
    if ((op & 0xff) === 0) {
      d = s16(word());
      suffix = '.w';
    }
    const t = (at + d) & 0xffffff;
    setTarget(t);
    if (c === 0) return I(`bra${suffix}`, a24(t), 'jump');
    if (c === 1) return I(`bsr${suffix}`, a24(t), 'call');
    return I(`b${CC[c]}${suffix}`, a24(t), 'branch');
  }

  // or / sub / cmp, eor / and / add share this layout: opmode 0-2 ea,Dn; 4-6 Dn,ea
  function arith(op, name) {
    const reg = (op >> 9) & 7;
    const opm = (op >> 6) & 7;
    const yr = op & 7;
    const mode = (op >> 3) & 7;
    const sz = SIZE[opm & 3];
    const ext = { or: 'sbcd', sub: 'subx', and: 'abcd', add: 'addx' }[name];
    if (opm === 3 || opm === 7) {
      const s = opm === 3 ? 'w' : 'l';
      switch (name) {
        case 'or': return I(opm === 3 ? 'divu.w' : 'divs.w', `${eaOp(op, 'w', 'data')},d${reg}`);
        case 'and': return I(opm === 3 ? 'mulu.w' : 'muls.w', `${eaOp(op, 'w', 'data')},d${reg}`);
        default: return I(`${name}a.${s}`, `${eaOp(op, s, 'all')},${an(reg)}`);
      }
    }
    if (opm < 3) {
      const cls = name === 'or' || name === 'and' ? 'data' : 'all';
      return I(`${name}.${sz}`, `${eaOp(op, sz, cls)},d${reg}`);
    }
    // opm 4..6
    if (name === 'cmp') {
      if (mode === 1) return I(`cmpm.${sz}`, `(${an(yr)})+,(${an(reg)})+`);
      return I(`eor.${sz}`, `d${reg},${eaOp(op, sz, 'dataAlt')}`);
    }
    if (name === 'and' && opm === 5 && mode === 0) return I('exg', `d${reg},d${yr}`);
    if (name === 'and' && opm === 5 && mode === 1) return I('exg', `${an(reg)},${an(yr)}`);
    if (name === 'and' && opm === 6 && mode === 1) return I('exg', `d${reg},${an(yr)}`);
    if (mode <= 1) {
      if ((name === 'or' || name === 'and') && opm !== 4) throw INVALID;
      const s = name === 'or' || name === 'and' ? '' : `.${sz}`;
      return mode === 0 ? I(`${ext}${s}`, `d${yr},d${reg}`) : I(`${ext}${s}`, `-(${an(yr)}),-(${an(reg)})`);
    }
    return I(`${name}.${sz}`, `d${reg},${eaOp(op, sz, 'memAlt')}`);
  }

  function groupE(op) {
    if ((op & 0xc0) === 0xc0) {
      if (op & 0x0800) throw INVALID; // bit field ops: 68020+
      const t = (op >> 9) & 3;
      return I(`${SHIFT[t]}${op & 0x100 ? 'l' : 'r'}.w`, eaOp(op, 'w', 'memAlt'));
    }
    const cnt = (op >> 9) & 7;
    const sz = SIZE[(op >> 6) & 3];
    const t = (op >> 3) & 3;
    const src = op & 0x20 ? `d${cnt}` : `#${cnt || 8}`;
    return I(`${SHIFT[t]}${op & 0x100 ? 'l' : 'r'}.${sz}`, `${src},d${op & 7}`);
  }

  const op = word();
  let res;
  try {
    switch (op >> 12) {
      case 0x0: res = group0(op); break;
      case 0x1: case 0x2: case 0x3: res = move(op); break;
      case 0x4: res = group4(op); break;
      case 0x5: res = group5(op); break;
      case 0x6: res = group6(op); break;
      case 0x7:
        if (op & 0x100) throw INVALID;
        res = I('moveq', `#${shx(s8(op & 0xff), 2)},d${(op >> 9) & 7}`);
        break;
      case 0x8: res = arith(op, 'or'); break;
      case 0x9: res = arith(op, 'sub'); break;
      case 0xb: res = arith(op, 'cmp'); break;
      case 0xc: res = arith(op, 'and'); break;
      case 0xd: res = arith(op, 'add'); break;
      case 0xe: res = groupE(op); break;
      default: throw INVALID; // line A / line F
    }
  } catch (e) {
    if (e !== INVALID) throw e;
    res = null;
  }
  if (!res) return { len: 2, mn: 'dc.w', ops: hx(op, 4), invalid: true };
  if (short) return dataBytes(data, off, n - off);
  const out = { len: p - off, mn: res.mn, ops: res.ops };
  if (target !== undefined && kind !== 'return' && kind !== 'stop') out.target = target;
  if (kind) out.kind = kind;
  else if (target !== undefined) out.kind = 'data';
  return out;
}

const VECTORS = [
  ['Reset SSP', 0], ['Reset PC', 4], ['Bus error', 8], ['Address error', 0x0c], ['Illegal instruction', 0x10],
  ['Zero divide', 0x14], ['CHK', 0x18], ['TRAPV', 0x1c], ['Privilege violation', 0x20], ['Trace', 0x24],
  ['Line A', 0x28], ['Line F', 0x2c], ['Spurious interrupt', 0x60],
  ...Array.from({ length: 7 }, (_, i) => [`IRQ level ${i + 1}`, 0x64 + i * 4]),
  ...Array.from({ length: 16 }, (_, i) => [`TRAP #${i}`, 0x80 + i * 4]),
];

export const M68000 = {
  id: '68000',
  name: '68000',
  addrDigits: 6,
  addrMask: 0xffffff,
  maxLen: 10,
  align: 2,
  avgLen: 4,
  word: 2,
  endian: 'be',
  decode: decode68000,
  /** Exception vectors: 32-bit big-endian pointers at fixed addresses (Reset SSP is a stack address). */
  vectors() {
    return VECTORS.map(([name, at]) => ({ name, at, size: 4, data: at === 0 }));
  },
};
