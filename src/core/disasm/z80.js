// Z80 disassembler (D59): documented and undocumented opcodes (IXH/IXL, SLL, DDCB with a register copy,
// ED duplicates). Decoding by the x/y/z/p/q fields of the opcode byte.

import { hx, disp, s8, dataBytes } from './format.js';
import { msxEntries, msxReach } from '../identify/msx.js';

const R = ['b', 'c', 'd', 'e', 'h', 'l', '(hl)', 'a'];
const RP = ['bc', 'de', 'hl', 'sp'];
const RP2 = ['bc', 'de', 'hl', 'af'];
const CC = ['nz', 'z', 'nc', 'c', 'po', 'pe', 'p', 'm'];
const ALU = [['add', 'a,'], ['adc', 'a,'], ['sub', ''], ['sbc', 'a,'], ['and', ''], ['xor', ''], ['or', ''], ['cp', '']];
const ROT = ['rlc', 'rrc', 'rl', 'rr', 'sla', 'sra', 'sll', 'srl'];
const BLI = [
  ['ldi', 'cpi', 'ini', 'outi'],
  ['ldd', 'cpd', 'ind', 'outd'],
  ['ldir', 'cpir', 'inir', 'otir'],
  ['lddr', 'cpdr', 'indr', 'otdr'],
];

const a16 = (v) => hx(v & 0xffff, 4);

/**
 * @param {Uint8Array} data
 * @param {number} off  byte offset of the instruction
 * @param {number} pc   CPU address of that byte
 * @returns {{ len: number, mn: string, ops: string, target?: number, kind?: string, undoc?: boolean, invalid?: boolean }}
 */
export function decodeZ80(data, off, pc) {
  const n = data.length;
  let p = off;
  let short = false;
  const b = () => {
    if (p >= n) {
      short = true;
      p++;
      return 0;
    }
    return data[p++];
  };
  const w = () => {
    const lo = b();
    return lo | (b() << 8);
  };

  let op = b();
  let idx = null;
  if (op === 0xdd || op === 0xfd) {
    const next = p < n ? data[p] : -1;
    // a prefix followed by another prefix or ED only costs time: shown as a data byte
    if (next < 0 || next === 0xdd || next === 0xfd || next === 0xed) return { ...dataBytes(data, off, 1), invalid: false, undoc: true };
    idx = op === 0xdd ? 'ix' : 'iy';
    op = b();
  }
  let usedIdx = false;
  let undoc = false;

  const r = (i) => {
    if (idx && i === 6) {
      usedIdx = true;
      return `(${idx}${disp(s8(b()))})`;
    }
    if (idx && (i === 4 || i === 5)) {
      usedIdx = true;
      undoc = true;
      return idx + (i === 4 ? 'h' : 'l');
    }
    return R[i];
  };
  const hl = () => {
    if (!idx) return 'hl';
    usedIdx = true;
    return idx;
  };
  const rp = (i) => (i === 2 ? hl() : RP[i]);
  const rp2 = (i) => (i === 2 ? hl() : RP2[i]);
  const rel = () => {
    const e = s8(b());
    return (pc + (p - off) + e) & 0xffff;
  };
  const I = (mn, ops = '', extra = {}) => ({ mn, ops, ...extra });

  function main() {
    const x = op >> 6;
    const y = (op >> 3) & 7;
    const z = op & 7;
    const pp = y >> 1;
    const q = y & 1;

    if (op === 0xcb) return cb();
    if (op === 0xed) return ed();

    if (x === 0) {
      switch (z) {
        case 0:
          if (y === 0) return I('nop');
          if (y === 1) return I('ex', "af,af'");
          {
            const t = rel();
            if (y === 2) return I('djnz', a16(t), { target: t, kind: 'branch' });
            if (y === 3) return I('jr', a16(t), { target: t, kind: 'jump' });
            return I('jr', `${CC[y - 4]},${a16(t)}`, { target: t, kind: 'branch' });
          }
        case 1:
          if (q === 0) {
            const reg = rp(pp);
            return I('ld', `${reg},${a16(w())}`);
          }
          return I('add', `${hl()},${rp(pp)}`);
        case 2: {
          if (pp < 2) return q ? I('ld', `a,(${RP[pp]})`) : I('ld', `(${RP[pp]}),a`);
          const nn = w();
          const m = `(${a16(nn)})`;
          if (pp === 2) {
            const reg = hl();
            return I('ld', q ? `${reg},${m}` : `${m},${reg}`, { target: nn, kind: 'data' });
          }
          return I('ld', q ? `a,${m}` : `${m},a`, { target: nn, kind: 'data' });
        }
        case 3:
          return I(q ? 'dec' : 'inc', rp(pp));
        case 4:
          return I('inc', r(y));
        case 5:
          return I('dec', r(y));
        case 6: {
          const dst = r(y);
          return I('ld', `${dst},${hx(b())}`);
        }
        default:
          return I(['rlca', 'rrca', 'rla', 'rra', 'daa', 'cpl', 'scf', 'ccf'][y]);
      }
    }
    if (x === 1) {
      if (y === 6 && z === 6) return I('halt');
      // with (ix+d) the other register stays h/l
      if (idx && (y === 6 || z === 6)) return I('ld', `${y === 6 ? r(6) : R[y]},${z === 6 ? r(6) : R[z]}`);
      const dst = r(y);
      return I('ld', `${dst},${r(z)}`);
    }
    if (x === 2) {
      const [mn, pre] = ALU[y];
      return I(mn, pre + r(z));
    }
    switch (z) {
      case 0:
        return I('ret', CC[y], { kind: 'branch' });
      case 1:
        if (q === 0) return I('pop', rp2(pp));
        if (pp === 0) return I('ret', '', { kind: 'return' });
        if (pp === 1) return I('exx');
        if (pp === 2) return I('jp', `(${hl()})`, { kind: 'jump' });
        return I('ld', `sp,${hl()}`);
      case 2: {
        const t = w();
        return I('jp', `${CC[y]},${a16(t)}`, { target: t, kind: 'branch' });
      }
      case 3:
        switch (y) {
          case 0: {
            const t = w();
            return I('jp', a16(t), { target: t, kind: 'jump' });
          }
          case 2:
            return I('out', `(${hx(b())}),a`);
          case 3:
            return I('in', `a,(${hx(b())})`);
          case 4:
            return I('ex', `(sp),${hl()}`);
          case 5:
            return I('ex', 'de,hl');
          case 6:
            return I('di');
          default:
            return I('ei');
        }
      case 4: {
        const t = w();
        return I('call', `${CC[y]},${a16(t)}`, { target: t, kind: 'call' });
      }
      case 5: {
        if (q === 0) return I('push', rp2(pp));
        const t = w(); // pp === 0 (CD); DD/ED/FD handled before
        return I('call', a16(t), { target: t, kind: 'call' });
      }
      case 6: {
        const [mn, pre] = ALU[y];
        return I(mn, pre + hx(b()));
      }
      default:
        return I('rst', hx(y * 8), { target: y * 8, kind: 'call' });
    }
  }

  function cb() {
    let m = null;
    if (idx) {
      usedIdx = true;
      m = `(${idx}${disp(s8(b()))})`;
    }
    const op2 = b();
    const x = op2 >> 6;
    const y = (op2 >> 3) & 7;
    const z = op2 & 7;
    if (y === 6 && x === 0) undoc = true; // sll
    if (m) {
      // DDCB: z != 6 also copies the result into a register (undocumented); bit has no copy
      const copy = z !== 6 && x !== 1 ? `,${R[z]}` : '';
      if (copy || (x === 1 && z !== 6)) undoc = true;
      if (x === 0) return I(ROT[y], m + copy);
      if (x === 1) return I('bit', `${y},${m}`);
      return I(x === 2 ? 'res' : 'set', `${y},${m}${copy}`);
    }
    const t = R[z];
    if (x === 0) return I(ROT[y], t);
    return I(['', 'bit', 'res', 'set'][x], `${y},${t}`);
  }

  function ed() {
    const op2 = b();
    const x = op2 >> 6;
    const y = (op2 >> 3) & 7;
    const z = op2 & 7;
    const pp = y >> 1;
    const q = y & 1;
    if (x === 1) {
      switch (z) {
        case 0:
          if (y === 6) return I('in', '(c)', { undoc: true });
          return I('in', `${R[y]},(c)`);
        case 1:
          if (y === 6) return I('out', '(c),0', { undoc: true });
          return I('out', `(c),${R[y]}`);
        case 2:
          return I(q ? 'adc' : 'sbc', `hl,${RP[pp]}`);
        case 3: {
          const nn = w();
          const m = `(${a16(nn)})`;
          return I('ld', q ? `${RP[pp]},${m}` : `${m},${RP[pp]}`, { target: nn, kind: 'data', undoc: pp === 2 });
        }
        case 4:
          return I('neg', '', { undoc: y !== 0 });
        case 5:
          return I(y === 1 ? 'reti' : 'retn', '', { kind: 'return', undoc: y > 1 });
        case 6:
          return I('im', ['0', '0', '1', '2', '0', '0', '1', '2'][y], { undoc: y === 1 || y >= 4 });
        default:
          if (y >= 6) return I('nop', '', { undoc: true });
          return I(...[['ld', 'i,a'], ['ld', 'r,a'], ['ld', 'a,i'], ['ld', 'a,r'], ['rrd'], ['rld']][y]);
      }
    }
    if (x === 2 && z <= 3 && y >= 4) return I(BLI[y - 4][z]);
    return { ...dataBytes(data, off, 2), mn: 'db' };
  }

  const res = main();
  if (short) return dataBytes(data, off, n - off);
  if (idx && !usedIdx) undoc = true; // prefix without effect
  return { len: p - off, ...res, ...(undoc || res.undoc ? { undoc: true } : {}) };
}

export const Z80 = {
  id: 'z80',
  name: 'Z80',
  addrDigits: 4,
  addrMask: 0xffff,
  maxLen: 4,
  align: 1,
  avgLen: 2,
  word: 1,
  endian: 'le',
  decode: decodeZ80,
  /** Fixed entry points: RST n and NMI. */
  vectors() {
    const v = [0, 8, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38].map((a) => ({ name: a === 0 ? 'Reset / RST 0x00' : `RST ${hx(a)}`, target: a }));
    v.push({ name: 'NMI', target: 0x66 });
    return v;
  },
  // an MSX cartridge: INIT / STATEMENT / DEVICE of its header (D125)
  entries: (data, base) => msxEntries(data, base),
  // the offsets the addresses reach (D126): an MSX cartridge ends at 0xBFFF, RAM above
  window: (data, base) => msxReach(data, base),
};
