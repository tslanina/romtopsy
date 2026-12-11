// Sharp SM83 (LR35902) disassembler (D94): the CPU of the Game Boy and Game Boy Color. Opcodes from the Game Boy
// CPU documentation (Pan Docs, "CPU Instruction Set" and the opcode tables); syntax of the RGBDS assembler, the
// usual one for the Game Boy, in lower case: ld a, [hl+] / ldh [0xFF40], a / ldh a, [c] / ld hl, sp + 0x5 /
// jp hl / rst 0x38; numbers in the 0x convention (D59). STOP is two bytes (its second byte is normally 0x00).

import { hx, dataBytes } from './format.js';
import { gbReach } from '../identify/gb.js';

const R = ['b', 'c', 'd', 'e', 'h', 'l', '[hl]', 'a'];
const RP = ['bc', 'de', 'hl', 'sp'];
const RP2 = ['bc', 'de', 'hl', 'af'];
const CC = ['nz', 'z', 'nc', 'c'];
// add / adc / sbc name the accumulator, the others do not (the form of the Game Boy disassembly projects)
const ALU = [['add', 'a, '], ['adc', 'a, '], ['sub', ''], ['sbc', 'a, '], ['and', ''], ['xor', ''], ['or', ''], ['cp', '']];
const ROT = ['rlc', 'rrc', 'rl', 'rr', 'sla', 'sra', 'swap', 'srl'];
const INVALID = new Set([0xd3, 0xdb, 0xdd, 0xe3, 0xe4, 0xeb, 0xec, 0xed, 0xf4, 0xfc, 0xfd]);

const a16 = (v) => hx(v, 4);
const s8 = (v) => (v & 0x80 ? v - 0x100 : v);
const sh = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));

function decode(data, off, pc) {
  const at = (k) => (off + k < data.length ? data[off + k] : null);
  const op = at(0);
  if (op === null) return dataBytes(data, off, 0);
  if (INVALID.has(op)) return dataBytes(data, off, 1);
  const need = (n) => off + n <= data.length;
  const I = (len, mn, ops = '', extra = {}) => (need(len) ? { len, mn, ops, ...extra } : dataBytes(data, off, data.length - off));
  const b = () => at(1);
  const w = () => (at(1) | (at(2) << 8));
  const x = op >> 6;
  const y = (op >> 3) & 7;
  const z = op & 7;
  const p = y >> 1;
  const q = y & 1;

  if (op === 0xcb) {
    if (!need(2)) return dataBytes(data, off, 1);
    const o = at(1);
    const r = R[o & 7];
    const n = (o >> 3) & 7;
    switch (o >> 6) {
      case 0: return I(2, ROT[n], r);
      case 1: return I(2, 'bit', `${n}, ${r}`);
      case 2: return I(2, 'res', `${n}, ${r}`);
      default: return I(2, 'set', `${n}, ${r}`);
    }
  }

  if (x === 0) {
    switch (z) {
      case 0: {
        if (y === 0) return I(1, 'nop');
        if (y === 1) { const t = w(); return I(3, 'ld', `[${a16(t)}], sp`, { target: t, kind: 'data' }); }
        // D187: the program goes on after stop — on the GBC it is the speed switch (after KEY1 = 1), on the GB it
        // waits for a button — so the trace does too (it ended the main program of every double speed game)
        if (y === 2) return I(2, 'stop');
        const t = (pc + 2 + s8(b() ?? 0)) & 0xffff;
        if (y === 3) return I(2, 'jr', a16(t), { target: t, kind: 'jump' });
        return I(2, 'jr', `${CC[y - 4]}, ${a16(t)}`, { target: t, kind: 'branch' });
      }
      case 1:
        return q ? I(1, 'add', `hl, ${RP[p]}`) : I(3, 'ld', `${RP[p]}, ${a16(w())}`);
      case 2: {
        const m = ['[bc]', '[de]', '[hl+]', '[hl-]'][p];
        return q ? I(1, 'ld', `a, ${m}`) : I(1, 'ld', `${m}, a`);
      }
      case 3: return I(1, q ? 'dec' : 'inc', RP[p]);
      case 4: return I(1, 'inc', R[y]);
      case 5: return I(1, 'dec', R[y]);
      case 6: return I(2, 'ld', `${R[y]}, ${hx(b() ?? 0)}`);
      default: return I(1, ['rlca', 'rrca', 'rla', 'rra', 'daa', 'cpl', 'scf', 'ccf'][y]);
    }
  }
  if (x === 1) return op === 0x76 ? I(1, 'halt') : I(1, 'ld', `${R[y]}, ${R[z]}`);
  if (x === 2) return I(1, ALU[y][0], ALU[y][1] + R[z]);
  switch (z) {
    case 0:
      if (y < 4) return I(1, 'ret', CC[y], { kind: 'branch' });
      if (y === 4) { const n = b() ?? 0; return I(2, 'ldh', `[${a16(0xff00 + n)}], a`, { target: 0xff00 + n, kind: 'data' }); }
      if (y === 6) { const n = b() ?? 0; return I(2, 'ldh', `a, [${a16(0xff00 + n)}]`, { target: 0xff00 + n, kind: 'data' }); }
      if (y === 5) return I(2, 'add', `sp, ${sh(s8(b() ?? 0))}`);
      { const v = s8(b() ?? 0); return I(2, 'ld', `hl, sp ${v < 0 ? '-' : '+'} ${hx(Math.abs(v), 1)}`); }
    case 1:
      if (q === 0) return I(1, 'pop', RP2[p]);
      if (p === 0) return I(1, 'ret', '', { kind: 'return' });
      if (p === 1) return I(1, 'reti', '', { kind: 'return' });
      if (p === 2) return I(1, 'jp', 'hl', { kind: 'jump' });
      return I(1, 'ld', 'sp, hl');
    case 2: {
      if (y < 4) { const t = w(); return I(3, 'jp', `${CC[y]}, ${a16(t)}`, { target: t, kind: 'branch' }); }
      if (y === 4) return I(1, 'ldh', '[c], a');
      if (y === 6) return I(1, 'ldh', 'a, [c]');
      const t = w();
      return I(3, 'ld', y === 5 ? `[${a16(t)}], a` : `a, [${a16(t)}]`, { target: t, kind: 'data' });
    }
    case 3:
      if (y === 0) { const t = w(); return I(3, 'jp', a16(t), { target: t, kind: 'jump' }); }
      return I(1, y === 6 ? 'di' : 'ei');
    case 4: { const t = w(); return I(3, 'call', `${CC[y]}, ${a16(t)}`, { target: t, kind: 'call' }); }
    case 5:
      if (q === 0) return I(1, 'push', RP2[p]);
      { const t = w(); return I(3, 'call', a16(t), { target: t, kind: 'call' }); }
    case 6: return I(2, ALU[y][0], ALU[y][1] + hx(b() ?? 0));
    default: return I(1, 'rst', hx(y * 8), { target: y * 8, kind: 'call' });
  }
}

/** The cartridge header's entry point at 0x100, the RST and interrupt vectors in bank 0. */
function vectorsSm83() {
  return [
    { name: 'Entry (0x0100)', target: 0x100 },
    { name: 'VBlank (0x0040)', target: 0x40 },
    { name: 'LCD STAT (0x0048)', target: 0x48 },
    { name: 'Timer (0x0050)', target: 0x50 },
    { name: 'Serial (0x0058)', target: 0x58 },
    { name: 'Joypad (0x0060)', target: 0x60 },
  ];
}

export const SM83 = {
  id: 'sm83', name: 'Sharp SM83 (Game Boy)', addrDigits: 4, addrMask: 0xffff, maxLen: 3, align: 1, avgLen: 1.6, word: 1, endian: 'le',
  decode, vectors: vectorsSm83,
  window: (data, base) => gbReach(data, base), // D134: a cartridge at 0 reaches 0x7FFF; above it RAM and I/O
};
export { decode as decodeSm83 };
