// 6502 family disassemblers (D59): NMOS 6502 with the undocumented opcodes (flagged), and the WDC 65C02
// (new opcodes, RMB/SMB/BBR/BBS, WAI/STP; former undocumented slots are NOPs of fixed length).

import { hx, s8, dataBytes } from './format.js';

// Addressing modes: operand bytes and format.
const MODES = {
  imp: 0, acc: 0, imm: 1, zp: 1, zpx: 1, zpy: 1, izx: 1, izy: 1, izp: 1, rel: 1,
  abs: 2, absx: 2, absy: 2, ind: 2, iax: 2, zpr: 2,
};

// NMOS 6502: 'mn mode', '*' = undocumented.
const NMOS = `
brk imp|ora izx|*jam imp|*slo izx|*nop zp|ora zp|asl zp|*slo zp|php imp|ora imm|asl acc|*anc imm|*nop abs|ora abs|asl abs|*slo abs
bpl rel|ora izy|*jam imp|*slo izy|*nop zpx|ora zpx|asl zpx|*slo zpx|clc imp|ora absy|*nop imp|*slo absy|*nop absx|ora absx|asl absx|*slo absx
jsr abs|and izx|*jam imp|*rla izx|bit zp|and zp|rol zp|*rla zp|plp imp|and imm|rol acc|*anc imm|bit abs|and abs|rol abs|*rla abs
bmi rel|and izy|*jam imp|*rla izy|*nop zpx|and zpx|rol zpx|*rla zpx|sec imp|and absy|*nop imp|*rla absy|*nop absx|and absx|rol absx|*rla absx
rti imp|eor izx|*jam imp|*sre izx|*nop zp|eor zp|lsr zp|*sre zp|pha imp|eor imm|lsr acc|*alr imm|jmp abs|eor abs|lsr abs|*sre abs
bvc rel|eor izy|*jam imp|*sre izy|*nop zpx|eor zpx|lsr zpx|*sre zpx|cli imp|eor absy|*nop imp|*sre absy|*nop absx|eor absx|lsr absx|*sre absx
rts imp|adc izx|*jam imp|*rra izx|*nop zp|adc zp|ror zp|*rra zp|pla imp|adc imm|ror acc|*arr imm|jmp ind|adc abs|ror abs|*rra abs
bvs rel|adc izy|*jam imp|*rra izy|*nop zpx|adc zpx|ror zpx|*rra zpx|sei imp|adc absy|*nop imp|*rra absy|*nop absx|adc absx|ror absx|*rra absx
*nop imm|sta izx|*nop imm|*sax izx|sty zp|sta zp|stx zp|*sax zp|dey imp|*nop imm|txa imp|*ane imm|sty abs|sta abs|stx abs|*sax abs
bcc rel|sta izy|*jam imp|*sha izy|sty zpx|sta zpx|stx zpy|*sax zpy|tya imp|sta absy|txs imp|*tas absy|*shy absx|sta absx|*shx absy|*sha absy
ldy imm|lda izx|ldx imm|*lax izx|ldy zp|lda zp|ldx zp|*lax zp|tay imp|lda imm|tax imp|*lxa imm|ldy abs|lda abs|ldx abs|*lax abs
bcs rel|lda izy|*jam imp|*lax izy|ldy zpx|lda zpx|ldx zpy|*lax zpy|clv imp|lda absy|tsx imp|*las absy|ldy absx|lda absx|ldx absy|*lax absy
cpy imm|cmp izx|*nop imm|*dcp izx|cpy zp|cmp zp|dec zp|*dcp zp|iny imp|cmp imm|dex imp|*sbx imm|cpy abs|cmp abs|dec abs|*dcp abs
bne rel|cmp izy|*jam imp|*dcp izy|*nop zpx|cmp zpx|dec zpx|*dcp zpx|cld imp|cmp absy|*nop imp|*dcp absy|*nop absx|cmp absx|dec absx|*dcp absx
cpx imm|sbc izx|*nop imm|*isc izx|cpx zp|sbc zp|inc zp|*isc zp|inx imp|sbc imm|nop imp|*sbc imm|cpx abs|sbc abs|inc abs|*isc abs
beq rel|sbc izy|*jam imp|*isc izy|*nop zpx|sbc zpx|inc zpx|*isc zpx|sed imp|sbc absy|*nop imp|*isc absy|*nop absx|sbc absx|inc absx|*isc absx`;

function parseTable(text) {
  const t = text.trim().split(/[|\n]/).map((s) => {
    const m = /^(\*?)(\w+) (\w+)$/.exec(s.trim());
    return { mn: m[2], mode: m[3], undoc: m[1] === '*' };
  });
  if (t.length !== 256) throw new Error(`6502 table has ${t.length} entries`);
  return t;
}

const NMOS_TABLE = parseTable(NMOS);

// WDC 65C02: documented NMOS opcodes plus the changes below; every other slot is a NOP.
const CMOS_TABLE = (() => {
  const t = NMOS_TABLE.map((e) => (e.undoc ? null : { ...e }));
  const set = (op, mn, mode) => { t[op] = { mn, mode, undoc: false }; };
  for (const op of [0x12, 0x32, 0x52, 0x72, 0x92, 0xb2, 0xd2, 0xf2]) set(op, NMOS_TABLE[op - 1].mn, 'izp');
  set(0x04, 'tsb', 'zp'); set(0x0c, 'tsb', 'abs'); set(0x14, 'trb', 'zp'); set(0x1c, 'trb', 'abs');
  set(0x1a, 'inc', 'acc'); set(0x3a, 'dec', 'acc');
  set(0x5a, 'phy', 'imp'); set(0x7a, 'ply', 'imp'); set(0xda, 'phx', 'imp'); set(0xfa, 'plx', 'imp');
  set(0x34, 'bit', 'zpx'); set(0x3c, 'bit', 'absx'); set(0x89, 'bit', 'imm');
  set(0x64, 'stz', 'zp'); set(0x74, 'stz', 'zpx'); set(0x9c, 'stz', 'abs'); set(0x9e, 'stz', 'absx');
  set(0x7c, 'jmp', 'iax'); set(0x80, 'bra', 'rel');
  set(0xcb, 'wai', 'imp'); set(0xdb, 'stp', 'imp');
  for (let i = 0; i < 8; i++) {
    set(0x07 + i * 0x10, `rmb${i}`, 'zp');
    set(0x87 + i * 0x10, `smb${i}`, 'zp');
    set(0x0f + i * 0x10, `bbr${i}`, 'zpr');
    set(0x8f + i * 0x10, `bbs${i}`, 'zpr');
  }
  for (let op = 0; op < 256; op++) {
    if (t[op]) continue;
    const lo = op & 0x0f;
    const mode = lo === 0x02 ? 'imm' : op === 0x44 ? 'zp' : lo === 0x04 ? 'zpx' : lo === 0x0c ? 'abs' : 'imp';
    t[op] = { mn: 'nop', mode, undoc: true };
  }
  return t;
})();

const JUMPS = { jmp: 'jump', bra: 'jump', jsr: 'call', rts: 'return', rti: 'return', jam: 'stop', stp: 'stop' };

function makeDecoder(table) {
  return function decode6502(data, off, pc) {
    const e = table[data[off]];
    const size = 1 + MODES[e.mode];
    if (off + size > data.length) return dataBytes(data, off, data.length - off);
    const b1 = data[off + 1];
    const w = b1 | (data[off + 2] << 8);
    const res = { len: size, mn: e.mn, ops: '' };
    if (e.undoc) res.undoc = true;
    const next = (pc + size) & 0xffff;
    switch (e.mode) {
      case 'acc': res.ops = 'a'; break;
      case 'imm': res.ops = `#${hx(b1)}`; break;
      case 'zp': res.ops = hx(b1); res.target = b1; res.kind = 'data'; break;
      case 'zpx': res.ops = `${hx(b1)},x`; break;
      case 'zpy': res.ops = `${hx(b1)},y`; break;
      case 'izx': res.ops = `(${hx(b1)},x)`; break;
      case 'izy': res.ops = `(${hx(b1)}),y`; break;
      case 'izp': res.ops = `(${hx(b1)})`; break;
      case 'abs': res.ops = hx(w, 4); res.target = w; res.kind = 'data'; break;
      case 'absx': res.ops = `${hx(w, 4)},x`; res.target = w; res.kind = 'data'; break;
      case 'absy': res.ops = `${hx(w, 4)},y`; res.target = w; res.kind = 'data'; break;
      case 'ind': res.ops = `(${hx(w, 4)})`; res.target = w; res.kind = 'data'; break;
      case 'iax': res.ops = `(${hx(w, 4)},x)`; res.target = w; res.kind = 'data'; break;
      case 'rel': {
        const t = (next + s8(b1)) & 0xffff;
        res.ops = hx(t, 4);
        res.target = t;
        res.kind = 'branch';
        break;
      }
      case 'zpr': {
        const t = (next + s8(data[off + 2])) & 0xffff;
        res.ops = `${hx(b1)},${hx(t, 4)}`;
        res.target = t;
        res.kind = 'branch';
        break;
      }
      default:
        break;
    }
    const k = JUMPS[e.mn];
    if (k) {
      res.kind = k;
      // indirect jmp: the clickable operand is the pointer (a data address), not the destination
      if (k === 'return' || k === 'stop') delete res.target;
    }
    return res;
  };
}

/** Pointers stored in memory (`at` = CPU address of the little-endian word). */
function vectors6502() {
  return [
    { name: 'NMI', at: 0xfffa },
    { name: 'Reset', at: 0xfffc },
    { name: 'IRQ / BRK', at: 0xfffe },
  ];
}

const common = { addrDigits: 4, addrMask: 0xffff, maxLen: 3, align: 1, avgLen: 2, word: 1, endian: 'le', vectors: vectors6502 };

export const M6502 = { id: '6502', name: '6502 (NMOS)', ...common, decode: makeDecoder(NMOS_TABLE) };
export const M65C02 = { id: '65c02', name: '65C02 (WDC)', ...common, decode: makeDecoder(CMOS_TABLE) };
export { NMOS_TABLE, CMOS_TABLE };
