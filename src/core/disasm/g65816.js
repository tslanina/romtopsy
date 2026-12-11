// WDC 65C816 disassembler (D95): SNES (Super Famicom), Apple IIgs and others. Opcodes from the WDC W65C816S
// data sheet; syntax of the 6502 module (lda #0x12 / sta 0x1234,x / lda [0x12],y / jsl 0x808000), numbers in the
// 0x convention (D59). mvn / mvp in assembler order (source bank, destination bank).
//
// Immediate operands are 8 or 16 bits by the M (accumulator) and X (index) flags. They are tracked automatically
// (the decoding context of the walk, D95): from an anchor both are 8-bit (as after reset), REP / SEP change them.
//
// Three variants: linear addresses (Base = address of offset 0), SNES LoROM (32 KB of ROM per bank at 0x8000;
// Base = the address of offset 0, e.g. 0x808000) and SNES HiROM (64 KB per bank, Base e.g. 0xC00000; the banks
// 0x00-0x3F / 0x80-0xBF mirror the ROM at 0x8000-0xFFFF).

import { hx, dataBytes } from './format.js';

const TABLE = `
brk sig|ora dpix|cop imm8|ora sr|tsb dp|ora dp|asl dp|ora dpil|php imp|ora immm|asl acc|phd imp|tsb abs|ora abs|asl abs|ora long
bpl rel|ora dpiy|ora dpi|ora sriy|trb dp|ora dpx|asl dpx|ora dpily|clc imp|ora absy|inc acc|tcs imp|trb abs|ora absx|asl absx|ora longx
jsr abs|and dpix|jsl long|and sr|bit dp|and dp|rol dp|and dpil|plp imp|and immm|rol acc|pld imp|bit abs|and abs|rol abs|and long
bmi rel|and dpiy|and dpi|and sriy|bit dpx|and dpx|rol dpx|and dpily|sec imp|and absy|dec acc|tsc imp|bit absx|and absx|rol absx|and longx
rti imp|eor dpix|wdm imm8|eor sr|mvp mv|eor dp|lsr dp|eor dpil|pha imp|eor immm|lsr acc|phk imp|jmp abs|eor abs|lsr abs|eor long
bvc rel|eor dpiy|eor dpi|eor sriy|mvn mv|eor dpx|lsr dpx|eor dpily|cli imp|eor absy|phy imp|tcd imp|jml long|eor absx|lsr absx|eor longx
rts imp|adc dpix|per rell|adc sr|stz dp|adc dp|ror dp|adc dpil|pla imp|adc immm|ror acc|rtl imp|jmp ind|adc abs|ror abs|adc long
bvs rel|adc dpiy|adc dpi|adc sriy|stz dpx|adc dpx|ror dpx|adc dpily|sei imp|adc absy|ply imp|tdc imp|jmp iax|adc absx|ror absx|adc longx
bra rel|sta dpix|brl rell|sta sr|sty dp|sta dp|stx dp|sta dpil|dey imp|bit immm|txa imp|phb imp|sty abs|sta abs|stx abs|sta long
bcc rel|sta dpiy|sta dpi|sta sriy|sty dpx|sta dpx|stx dpy|sta dpily|tya imp|sta absy|txs imp|txy imp|stz abs|sta absx|stz absx|sta longx
ldy immx|lda dpix|ldx immx|lda sr|ldy dp|lda dp|ldx dp|lda dpil|tay imp|lda immm|tax imp|plb imp|ldy abs|lda abs|ldx abs|lda long
bcs rel|lda dpiy|lda dpi|lda sriy|ldy dpx|lda dpx|ldx dpy|lda dpily|clv imp|lda absy|tsx imp|tyx imp|ldy absx|lda absx|ldx absy|lda longx
cpy immx|cmp dpix|rep imm8|cmp sr|cpy dp|cmp dp|dec dp|cmp dpil|iny imp|cmp immm|dex imp|wai imp|cpy abs|cmp abs|dec abs|cmp long
bne rel|cmp dpiy|cmp dpi|cmp sriy|pei dpi|cmp dpx|dec dpx|cmp dpily|cld imp|cmp absy|phx imp|stp imp|jml indl|cmp absx|dec absx|cmp longx
cpx immx|sbc dpix|sep imm8|sbc sr|cpx dp|sbc dp|inc dp|sbc dpil|inx imp|sbc immm|nop imp|xba imp|cpx abs|sbc abs|inc abs|sbc long
beq rel|sbc dpiy|sbc dpi|sbc sriy|pea abs|sbc dpx|inc dpx|sbc dpily|sed imp|sbc absy|plx imp|xce imp|jsr iax|sbc absx|inc absx|sbc longx`;

export const OPCODES = TABLE.trim().split(/[|\n]/).map((s) => {
  const [mn, mode] = s.trim().split(' ');
  return { mn, mode };
});
if (OPCODES.length !== 256) throw new Error(`65C816 table has ${OPCODES.length} entries`);

const SIZE = { imp: 0, acc: 0, sig: 1, imm8: 1, dp: 1, dpx: 1, dpy: 1, dpi: 1, dpix: 1, dpiy: 1, dpil: 1, dpily: 1, sr: 1, sriy: 1, rel: 1,
  abs: 2, absx: 2, absy: 2, ind: 2, iax: 2, indl: 2, rell: 2, mv: 2, long: 3, longx: 3 };
const KIND = { jmp: 'jump', jml: 'jump', bra: 'jump', brl: 'jump', jsr: 'call', jsl: 'call', rts: 'return', rtl: 'return', rti: 'return', stp: 'stop', cop: 'call', brk: 'call' };

/** Operand bytes of an opcode under the flags (m, x: 1 = 8-bit). */
export function operandBytes(op, m = 1, x = 1) {
  const mode = OPCODES[op].mode;
  if (mode === 'immm') return m ? 1 : 2;
  if (mode === 'immx') return x ? 1 : 2;
  return SIZE[mode];
}

function decode(data, off, pc, ctx) {
  const op = data[off];
  const e = OPCODES[op];
  const m = ctx ? ctx.m : 1;
  const xf = ctx ? ctx.x : 1;
  const len = 1 + operandBytes(op, m, xf);
  if (off + len > data.length) return dataBytes(data, off, data.length - off);
  const b1 = data[off + 1];
  const w = b1 | (data[off + 2] << 8);
  const l = w | (data[off + 3] << 16);
  const bank = pc - (pc & 0xffff); // program bank
  const res = { len, mn: e.mn, ops: '' };
  const near = (a) => bank + (a & 0xffff);
  switch (e.mode) {
    case 'acc': res.ops = 'a'; break;
    case 'sig': case 'imm8': res.ops = `#${hx(b1)}`; break;
    case 'immm': case 'immx': res.ops = len === 3 ? `#${hx(w, 4)}` : `#${hx(b1)}`; break;
    case 'dp': res.ops = hx(b1); break;
    case 'dpx': res.ops = `${hx(b1)},x`; break;
    case 'dpy': res.ops = `${hx(b1)},y`; break;
    case 'dpi': res.ops = `(${hx(b1)})`; break;
    case 'dpix': res.ops = `(${hx(b1)},x)`; break;
    case 'dpiy': res.ops = `(${hx(b1)}),y`; break;
    case 'dpil': res.ops = `[${hx(b1)}]`; break;
    case 'dpily': res.ops = `[${hx(b1)}],y`; break;
    case 'sr': res.ops = `${hx(b1)},s`; break;
    case 'sriy': res.ops = `(${hx(b1)},s),y`; break;
    case 'abs': case 'absx': case 'absy': {
      res.ops = hx(w, 4) + (e.mode === 'absx' ? ',x' : e.mode === 'absy' ? ',y' : '');
      if (e.mn === 'pea') break; // a 16-bit value pushed, not an address
      // jmp / jsr stay in the program bank; data uses the data bank, unknown here: shown in the program bank
      res.target = near(w);
      res.kind = 'data';
      break;
    }
    case 'ind': res.ops = `(${hx(w, 4)})`; break;
    case 'iax': res.ops = `(${hx(w, 4)},x)`; break;
    case 'indl': res.ops = `[${hx(w, 4)}]`; break;
    case 'long': case 'longx':
      res.ops = hx(l, 6) + (e.mode === 'longx' ? ',x' : '');
      res.target = l;
      res.kind = 'data';
      break;
    case 'mv': res.ops = `${hx(data[off + 2])}, ${hx(b1)}`; break; // source bank, destination bank
    case 'rel': case 'rell': {
      const d = e.mode === 'rel' ? (b1 ^ 0x80) - 0x80 : (w ^ 0x8000) - 0x8000;
      const t = near(pc + len + d);
      res.ops = hx(t, 6);
      res.target = t;
      res.kind = e.mn === 'per' ? 'data' : 'branch';
      break;
    }
    default: break;
  }
  const k = KIND[e.mn];
  if (k) {
    res.kind = k;
    if (k === 'return' || k === 'stop' || e.mn === 'cop' || e.mn === 'brk') delete res.target;
  }
  if (ctx && (e.mn === 'rep' || e.mn === 'sep')) {
    const v = e.mn === 'sep' ? 1 : 0;
    if (b1 & 0x20) ctx.m = v;
    if (b1 & 0x10) ctx.x = v;
  }
  return res;
}

const newContext = () => ({ m: 1, x: 1 });

/** Native and emulation vectors in bank 0 (16-bit pointers). */
function vectorsSnes() {
  return [
    { name: 'Reset (emulation)', at: 0xfffc },
    { name: 'NMI (native)', at: 0xffea },
    { name: 'IRQ (native)', at: 0xffee },
    { name: 'BRK (native)', at: 0xffe6 },
    { name: 'COP (native)', at: 0xffe4 },
  ];
}

// SNES memory maps (D95). Base = the CPU address of offset 0 of the data; a copier header shifts it back by
// 0x200 (LoROM 0x807E00 = ROM offset 0 at 0x808000; HiROM 0xBFFE00 = ROM offset 0 at 0xC00000).
export const LOROM = {
  pc: (base, off) => {
    const r = off + (base & 0xffff) - 0x8000; // ROM offset
    return ((((base >>> 16) + Math.floor(r / 0x8000)) & 0xff) * 0x10000) + (0x8000 | (r & 0x7fff));
  },
  off: (base, addr) => {
    if ((addr & 0xffff) < 0x8000) return -1;
    const d = ((addr >>> 16) & 0x7f) - ((base >>> 16) & 0x7f);
    return d < 0 ? -1 : d * 0x8000 + (addr & 0x7fff) - ((base & 0xffff) - 0x8000);
  },
};
const HIROM = {
  pc: (base, off) => (((base + off) % 0x1000000) + 0x1000000) % 0x1000000,
  off: (base, addr) => {
    const bank = (addr >>> 16) & 0xff;
    let rom; // offset of the address in a full HiROM image
    if (bank >= 0xc0 || (bank >= 0x40 && bank < 0x7e)) rom = addr & 0x3fffff;
    else if ((addr & 0xffff) >= 0x8000) rom = (bank & 0x3f) * 0x10000 + (addr & 0xffff);
    else return -1;
    return rom - (base - 0xc00000);
  },
};

const common = { addrDigits: 6, addrMask: 0xffffff, maxLen: 4, align: 1, avgLen: 2.3, word: 1, endian: 'le', decode, newContext, vectors: vectorsSnes };
export const G65816 = { id: 'g65816', name: 'WDC 65C816', ...common };
export const G65816_LOROM = { id: 'g65816-lorom', name: 'WDC 65C816 (SNES LoROM)', ...common, map: LOROM };
export const G65816_HIROM = { id: 'g65816-hirom', name: 'WDC 65C816 (SNES HiROM)', ...common, map: HIROM };
export { decode as decode65816 };
