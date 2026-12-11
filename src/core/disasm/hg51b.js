// Capcom Cx4 (Hitachi HG51B169) disassembler (D115), SNES Mega Man X2 / X3. 16-bit opcodes, little-endian, read
// from the game ROM in pages of 256 words. Written from fullsnes (nocash), with the gaps it leaves (jv / callv,
// wait, the register numbers, sxb / sxw, clear) filled from the instruction table of ares (ISC licence).
//
// Syntax: a = accumulator, mh / ml = multiply result high / low, mdr = data from the SNES bus, rom = data ROM
// value, ram = data RAM value, mar = SNES bus address, dpr = data RAM pointer, p = page register, r0..r15,
// constants as #0x..., a<<1 / a<<8 / a<<16 = the shifted accumulator input of the ALU (add a<<8,r1: a = (a<<8) + r1;
// subr: a = operand - (a<<s); cmpr: operand - (a<<s)).
//
// Jumps go within the current 256-word page (512 bytes) or, with the "far" bit, to page p: p is tracked through
// ld p,#imm / ld pl,#imm / ld ph,#imm (decoding context), and far targets are computed with the program base of
// both games, 02:8000. Skip opcodes jump over the next word. Addresses: SNES LoROM (Base 0x808000).

import { hx } from './format.js';
import { LOROM } from './g65816.js';

const CONST = [0x000000, 0xffffff, 0x00ff00, 0xff0000, 0x00ffff, 0xffff00, 0x800000, 0x7fffff, 0x008000, 0x007fff, 0xff7fff, 0xffff7f, 0x010000, 0xfeffff, 0x000100, 0x00feff];
const NAMED = { 0x00: 'a', 0x01: 'mh', 0x02: 'ml', 0x03: 'mdr', 0x08: 'rom', 0x0c: 'ram', 0x13: 'mar', 0x1c: 'dpr', 0x20: 'pc', 0x28: 'p', 0x2e: 'rombus', 0x2f: 'rambus' };
const SHIFT = ['a', 'a<<1', 'a<<8', 'a<<16'];
const COND = ['', 'z', 'c', 's', 'v']; // jmp, jz, jc, js, jv (by opcode >> 10 & 7)
const SKIP = ['v', 'c', 'z', 's'];
const PROGRAM_BASE = 0x10000; // ROM offset of 02:8000

/** A register operand (7 bits); constants 0x50-0x5F as values; null when unknown. */
function reg(n) {
  if (NAMED[n]) return NAMED[n];
  if (n >= 0x50 && n <= 0x5f) return `#${hx(CONST[n - 0x50], 6)}`;
  if (n >= 0x60) return `r${n & 15}`;
  return null;
}

const newContext = () => ({ p: -1 });

/** LoROM address of a ROM offset, in the half (0x00 / 0x80 banks) of `pc`. */
const romAddr = (pc, off) => (pc & 0x800000) | (((off >> 15) & 0x7f) << 16) | 0x8000 | (off & 0x7fff);

function decode(data, off, pc, ctx) {
  if (off + 2 > data.length) return { len: data.length - off, mn: 'db', ops: hx(data[off]), invalid: true };
  const w = data[off] | (data[off + 1] << 8);
  const op = w >> 10; // 6 bits
  const sub = (w >> 8) & 3;
  const lo = w & 0xff;
  const bad = () => ({ len: 2, mn: 'dw', ops: hx(w, 4), invalid: true });
  const regOp = (n) => reg(n & 0x7f);
  const res = { len: 2, mn: '', ops: '' };
  const page = (pc & ~0x1ff) >>> 0; // the 512-byte page of this word (pages are aligned in Mega Man X2 / X3)
  const jumpLike = (mn, kind) => {
    const far = (w >> 9) & 1;
    res.mn = mn;
    if (!far) {
      res.target = page + lo * 2; // a page never crosses a 32 KB LoROM bank
      res.ops = hx(res.target, 6);
    } else if (ctx && ctx.p >= 0) {
      res.target = romAddr(pc, PROGRAM_BASE + ctx.p * 0x200 + lo * 2);
      res.ops = hx(res.target, 6);
    } else res.ops = `p:${hx(lo)}`;
    res.kind = kind;
  };
  switch (op) {
    case 0x00: res.mn = 'nop'; break;
    case 0x02: case 0x03: case 0x04: case 0x05: case 0x06: {
      const c = COND[op - 2];
      jumpLike(`j${c || 'mp'}`, c ? 'branch' : 'jump');
      break;
    }
    case 0x07: res.mn = 'wait'; break; // wait for the SNES bus (after ld mdr,rombus)
    case 0x09: {
      if ((w >> 1) & 0x7f) return bad();
      res.mn = `skip${w & 1 ? '' : 'n'}${SKIP[sub]}`; // skip the next word when the flag is set / clear
      res.target = pc + 4;
      res.ops = hx(res.target, 6);
      res.kind = 'branch';
      break;
    }
    case 0x0a: case 0x0b: case 0x0c: case 0x0d: case 0x0e: {
      const c = COND[op - 0x0a];
      jumpLike(`call${c}`, 'call');
      break;
    }
    case 0x0f: res.mn = 'ret'; res.kind = 'return'; break;
    case 0x10: res.mn = 'inc'; res.ops = 'mar'; break;
    case 0x12: case 0x13: case 0x14: case 0x15: { // cmpr / cmp, register / immediate
      const imm = op & 1;
      const o = imm ? `#${hx(lo)}` : regOp(lo);
      if (!o) return bad();
      res.mn = op < 0x14 ? 'cmpr' : 'cmp';
      res.ops = `${SHIFT[sub]},${o}`;
      break;
    }
    case 0x16:
      if (sub === 1) { res.mn = 'sxb'; res.ops = 'a'; } else if (sub === 2) { res.mn = 'sxw'; res.ops = 'a'; } else return bad();
      break;
    case 0x18: { // ld a / mdr / mar / p, register
      const dst = ['a', 'mdr', 'mar', 'p'][sub];
      const o = sub === 3 ? reg(lo & 15) : regOp(lo);
      if (!o) return bad();
      res.mn = 'ld';
      res.ops = `${dst},${o}`;
      if (ctx && sub === 3) ctx.p = -1;
      break;
    }
    case 0x19: { // ld a / mdr / mar / p, #imm
      res.mn = 'ld';
      res.ops = `${['a', 'mdr', 'mar', 'p'][sub]},#${hx(lo)}`;
      if (ctx && sub === 3) ctx.p = lo;
      break;
    }
    case 0x1a: case 0x1b: { // data RAM byte (0-2) to ram, at dpr + a / dpr + #imm
      if (sub === 3) return bad();
      res.mn = 'rdram';
      res.ops = `${sub},${op === 0x1a ? '[dpr+a]' : `[dpr+${hx(lo)}]`}`;
      break;
    }
    case 0x1c: res.mn = 'rdrom'; res.ops = '[a]'; break;
    case 0x1d: res.mn = 'rdrom'; res.ops = `[${hx(w & 0x3ff, 3)}]`; break;
    case 0x1f:
      if (sub === 0) { res.mn = 'ld'; res.ops = `pl,#${hx(lo)}`; if (ctx) ctx.p = ctx.p >= 0 ? (ctx.p & 0x7f00) | lo : -1; } else if (sub === 1) { res.mn = 'ld'; res.ops = `ph,#${hx(lo & 0x7f)}`; if (ctx) ctx.p = ctx.p >= 0 ? (ctx.p & 0xff) | ((lo & 0x7f) << 8) : -1; } else return bad();
      break;
    case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x28: case 0x29: case 0x2a: case 0x2b: case 0x2c: case 0x2d: case 0x2e: case 0x2f: {
      const imm = op & 1;
      const o = imm ? `#${hx(lo)}` : regOp(lo);
      if (!o) return bad();
      res.mn = { 0x20: 'add', 0x22: 'subr', 0x24: 'sub', 0x28: 'xnor', 0x2a: 'xor', 0x2c: 'and', 0x2e: 'or' }[op & ~1];
      res.ops = `${SHIFT[sub]},${o}`;
      break;
    }
    case 0x26: case 0x27: { // mul: mh:ml = a * operand (signed 48-bit); a nop should follow
      const o = op & 1 ? `#${hx(lo)}` : regOp(lo);
      if (!o) return bad();
      res.mn = 'mul';
      res.ops = o;
      break;
    }
    case 0x30: case 0x31: case 0x32: case 0x33: case 0x34: case 0x35: case 0x36: case 0x37: {
      const imm = op & 1;
      const o = imm ? `#${hx(lo & 31)}` : regOp(lo);
      if (!o) return bad();
      res.mn = ['shr', 'asr', 'ror', 'shl'][(op >> 1) & 3];
      res.ops = `a,${o}`;
      break;
    }
    case 0x38: { // st register, a / mdr
      if (sub > 1) return bad();
      const o = regOp(lo);
      if (!o) return bad();
      res.mn = 'st';
      res.ops = `${o},${sub ? 'mdr' : 'a'}`;
      break;
    }
    case 0x3a: case 0x3b: { // ram byte (0-2) to data RAM at dpr + a / dpr + #imm
      if (sub === 3) return bad();
      res.mn = 'wrram';
      res.ops = `${sub},${op === 0x3a ? '[dpr+a]' : `[dpr+${hx(lo)}]`}`;
      break;
    }
    case 0x3c: res.mn = 'swap'; res.ops = `a,r${w & 15}`; break;
    case 0x3e: res.mn = 'clear'; break;
    case 0x3f: res.mn = 'halt'; res.kind = 'stop'; break;
    default: return bad();
  }
  return res;
}

// The Cx4 functions of Mega Man X2 / X3 (the only two Cx4 games; the same code in both), PAGE:PC from fullsnes,
// as entry points for the code flow analysis: 02:8000 + page * 0x200 + pc * 2
const FUNCTIONS = [
  ['build_oam', 0x00, 0x00], ['scale_tiles', 0x01, 0x00], ['hires_sqrt', 0x02, 0x00], ['sqrt', 0x02, 0x03], ['propulsion', 0x02, 0x05],
  ['get_sin', 0x02, 0x07], ['get_cos', 0x02, 0x0a], ['set_vector_length', 0x02, 0x0d], ['triangle1', 0x02, 0x10], ['triangle2', 0x02, 0x13],
  ['pythagorean', 0x02, 0x15], ['arc_tan', 0x02, 0x1f], ['trapezoid', 0x02, 0x22], ['multiply', 0x02, 0x25], ['transform_coordinates', 0x02, 0x2d],
  ['scale_rotate1', 0x03, 0x00], ['transform_lines', 0x05, 0x00], ['scale_rotate2', 0x07, 0x00], ['draw_wireframe', 0x08, 0x00],
  ['draw_wireframe_clear', 0x08, 0x01], ['disintegrate', 0x0b, 0x00], ['wave', 0x0c, 0x00], ['test_set_r0', 0x0e, 0x00],
  ['test_ram_checksum', 0x0e, 0x40], ['test_square', 0x0e, 0x54], ['test_constants', 0x0e, 0x5c], ['test_rom_checksum', 0x0e, 0x89],
];

export const CX4 = {
  id: 'cx4', name: 'Capcom Cx4 (SNES)', addrDigits: 6, addrMask: 0xffffff, maxLen: 2, align: 2, avgLen: 2, word: 2, endian: 'le',
  map: LOROM, decode, newContext, defaultBase: 0x808000,
  vectors: () => FUNCTIONS.map(([name, page, pc]) => ({ name, target: 0x828000 + page * 0x200 + pc * 2 })),
};
