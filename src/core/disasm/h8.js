// Hitachi / Renesas H8 disassembler (D101): H8/300, H8/300H and H8S, big-endian, 2-10 byte instructions.
// Encodings from the instruction code tables of the Renesas manuals, generated into h8-ops.js
// (tools/make-h8.mjs). Variants:
//   h8   H8/300 (H8/3xx): 16-bit registers and addresses — Namco / Konami I/O and sound MCUs, LEGO RCX;
//   h8h  H8/300H in advanced mode (H8/3002, H8/3007, H8/304x): 32-bit registers, 24-bit addresses — Namco System
//        11 / 12 / 22 / 23 sound and I/O (the C352 driver), Seta, Taito;
//   h8s  H8S/2000 and H8S/2600 (MAC, EXR, LDM / STM, TAS ...), advanced mode.
// Hitachi syntax in lower case, 0x numbers (D59): mov.w @(0x10:16,er6),r0 / mov.b r0l,@0xFFFF20:8 /
// bset #0x3,@er1 / jsr @0x001234:24 / bne 0x001240. Absolute addresses are shown as the CPU forms them (@aa:8 =
// 0xFFFF00 + aa, @aa:16 sign-extended in advanced mode) with the size of the field; registers r0h-r7h / r0l-r7l
// (8-bit), r0-r7 / e0-e7 (16-bit), er0-er7 (32-bit).

import { hx, dataBytes } from './format.js';
import { H8_OPS } from './h8-ops.js';

const R8 = (n) => `r${n & 7}${n & 8 ? 'l' : 'h'}`;
const R16 = (n) => (n & 8 ? `e${n & 7}` : `r${n & 7}`);
const sh = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));

/**
 * The H8/300 instruction set (H8/300 Series Programming Manual, section 2): byte operations, the word forms of
 * mov / add / sub / cmp Rs,Rd / push / pop and adds / subs #1 / #2, 16-bit address registers (@Rn ...), 8-bit
 * branches, jmp / jsr @aa:16. No E registers, no 32-bit or 24-bit forms, nothing with the 0x01 prefix but sleep.
 */
function h8300(e) {
  const [bits, mn, ops, size] = e;
  if (/:24|:32|EXR|MAC|#4|\(ERn/.test(ops) && !/^(jmp|jsr) @aa:24$/.test(`${mn} ${ops}`)) return false;
  if (bits.startsWith('00000001') && mn !== 'sleep') return false;
  if (/^(exts|extu|trapa|tas|eepmov\.w)/.test(mn) || (/^(sh|rot)/.test(mn) && /#2,/.test(ops)) || /^b\w+ d:16$|^bsr d:16$/.test(`${mn} ${ops}`)) return false;
  if (/^(adds|subs)$/.test(mn)) return true;
  if (size === 'L') return false;
  if (/ER[sdnm](,|$)/.test(ops.replace(/@\(d:16,ER[sd]\)|@-?ER[sdn]\+?/g, ''))) return false; // a 32-bit data register
  if (size === 'W') return /^(mov\.w|pop\.w|push\.w)$/.test(mn) || (/^(add|sub|cmp)\.w$/.test(mn) && ops === 'Rs,Rd');
  if (/^(mulxu|divxu)\.b$/.test(mn)) return true;
  return true;
}

function compile(level, isH8300) {
  const rows = H8_OPS.filter((e) => e[4] <= level && (!isH8300 || h8300(e))).map((e) => {
    const bits = e[0];
    const len = bits.length / 8;
    const mask = new Uint8Array(len);
    const value = new Uint8Array(len);
    for (let b = 0; b < bits.length; b++) {
      const c = bits[b];
      if (c === '0' || c === '1') { mask[b >> 3] |= 0x80 >> (b & 7); if (c === '1') value[b >> 3] |= 0x80 >> (b & 7); }
    }
    let fixed = 0;
    for (const c of bits) if (c === '0' || c === '1') fixed++;
    return { e, len, mask, value, fixed };
  });
  const byFirst = Array.from({ length: 256 }, () => []);
  for (const r of rows) for (let b = 0; b < 256; b++) if ((b & r.mask[0]) === r.value[0]) byFirst[b].push(r);
  for (const list of byFirst) list.sort((a, b) => b.fixed - a.fixed);
  return byFirst;
}

/** Field values (MSB first) of the pattern's letters. */
function fields(bits, data, off) {
  const f = {};
  for (let b = 0; b < bits.length; b++) {
    const c = bits[b];
    if (c === '0' || c === '1') continue;
    const bit = (data[off + (b >> 3)] >> (7 - (b & 7))) & 1;
    f[c] = (f[c] ?? 0) * 2 + bit;
    f[`${c}#`] = (f[`${c}#`] ?? 0) + 1;
  }
  return f;
}

function make({ level, h8300 = false }) {
  let byFirst = null;
  // operand restrictions of the manuals: register groups of ldm / stm, the registers of tas; on the H8/300 no E
  // registers and jmp / jsr @aa:16 (the byte before the address 0)
  const allowed = (e, f) => {
    const [, mn, ops, size] = e;
    const group = ops.match(/\(ERn-ERn\+(\d)\)/);
    if (group) {
      const k = Number(group[1]);
      const first = f.L !== undefined ? f.L - k : f.N;
      if (first < 0 || (k === 1 ? first & 1 : first & 3)) return false;
    }
    if (mn === 'tas' && ![0, 1, 4, 5].includes(f.D)) return false;
    if (h8300) {
      const wide = size === 'W' || /^(mulxu|divxu)\.b$/.test(mn);
      for (const c of 'sdn') if (f[c] !== undefined && f[`${c}#`] === 4 && wide && f[c] & 8 && !(mn.startsWith('mulxu') && c === 's') && !(mn.startsWith('divxu') && c === 's')) return false;
      if (/@aa:24/.test(ops) && f.a > 0xffff) return false;
    }
    return true;
  };
  const mask = h8300 ? 0xffff : 0xffffff;
  const addrDigits = h8300 ? 4 : 6;
  const er = (n) => (h8300 ? `r${n}` : `er${n}`);
  // advanced mode: 8-bit addresses in the top 256 bytes, 16-bit ones sign-extended
  const abs8 = (a) => (h8300 ? 0xff00 : 0xffff00) | a;
  const abs16 = (a) => (h8300 ? a : (a & 0x8000 ? 0xff0000 | a : a));
  return function decode(data, off, pc) {
    if (off + 2 > data.length) return dataBytes(data, off, Math.max(0, data.length - off));
    byFirst ??= compile(level, h8300);
    let row = null;
    let f = null;
    for (const r of byFirst[data[off]]) {
      if (off + r.len > data.length) continue;
      let ok = true;
      for (let k = 1; k < r.len && ok; k++) if ((data[off + k] & r.mask[k]) !== r.value[k]) ok = false;
      if (!ok) continue;
      const v = fields(r.e[0], data, off);
      if (!allowed(r.e, v)) continue;
      row = r;
      f = v;
      break;
    }
    if (!row) return { ...dataBytes(data, off, 2, '.word'), ops: hx((data[off] << 8) | data[off + 1], 4) };
    const [bits, mn, tpl, size] = row.e;
    const len = row.len;
    const res = { len, mn, ops: '' };
    const wide = /^(mulx|divx)/.test(mn); // .B: Rd is 16-bit, .W: 32-bit
    const reg = (n, which) => {
      if (size === 'W' || (wide && size === 'B' && which === 'd')) return R16(n);
      return R8(n);
    };
    const flow = { bra: 'jump', jmp: 'jump', bsr: 'call', jsr: 'call', rts: 'return', rte: 'return', brn: null }[mn];
    const branch = /^b(hi|ls|cc|cs|ne|eq|vc|vs|pl|mi|ge|lt|gt|le)$/.test(mn);
    res.ops = (tpl.match(/@?\([^)]*\)|[^,]+/g) ?? []).map((t) => {
      let m;
      if ((m = t.match(/^#xx:(\d+)$/))) return `#${hx(f.i, m[1] === '3' ? 1 : Math.max(2, Number(m[1]) / 4))}`;
      if (t === '#x:2') return `#${f.i}`;
      if (/^#[124]$/.test(t)) return t;
      if (t === 'Rs' || t === 'Rd' || t === 'Rn') return reg(f[t[1].toLowerCase()], t[1].toLowerCase());
      if ((m = t.match(/^ER([sdnm])$/))) return er(f[m[1].toUpperCase()]);
      if ((m = t.match(/^@ER([sdnm])(\+?)$/))) return `@${er(f[m[1].toUpperCase()])}${m[2]}`;
      if ((m = t.match(/^@-ER([sdn])$/))) return `@-${er(f[m[1].toUpperCase()])}`;
      if ((m = t.match(/^@\(d:(\d+),ER([sd])\)$/))) {
        const w = Number(m[1]);
        // 32-bit displacements: H8S; the H8/300H has 24 bits (the top byte 0)
        let v = f.p;
        const bitsN = w === 32 && level < 4 ? 24 : w;
        if (w === 32 && level < 4) v &= 0xffffff;
        const s = v >= 2 ** (bitsN - 1) ? v - 2 ** bitsN : v;
        return `@(${sh(s)}:${bitsN},${er(f[m[2].toUpperCase()])})`;
      }
      if ((m = t.match(/^@aa:(\d+)$/))) {
        const w = Number(m[1]);
        const a = w === 8 ? abs8(f.a) : w === 16 ? abs16(f.a) : f.a % 2 ** 24;
        if (!flow) { res.target = a & mask; res.kind = 'data'; }
        else { res.target = a & mask; res.kind = flow; }
        return `@${hx(a & mask, addrDigits)}:${h8300 && w === 24 ? 16 : w === 32 && level < 4 ? 24 : w}`;
      }
      if (t === '@@aa:8') return `@@${hx(f.a)}`;
      if ((m = t.match(/^d:(\d+)$/))) {
        const w = Number(m[1]);
        const d = f.p >= 2 ** (w - 1) ? f.p - 2 ** w : f.p;
        const target = (pc + len + d) & mask;
        if (mn !== 'brn') { res.target = target; res.kind = flow ?? (branch ? 'branch' : undefined); }
        return hx(target, addrDigits);
      }
      if (t === '@SP+') return '@sp+';
      if (t === '@-SP') return '@-sp';
      if ((m = t.match(/^\(ERn-ERn\+(\d)\)$/))) {
        const k = Number(m[1]);
        const n = f.L !== undefined ? f.L - k : f.N; // ldm encodes the last register, stm the first
        return `(${er(n)}-${er(n + k)})`;
      }
      return t.toLowerCase();
    }).join(',');
    if (flow && !res.kind) res.kind = flow; // jmp @ERn, jsr @@aa:8, rts / rte
    if (mn === 'brn') delete res.kind;
    return res;
  };
}

const vectors = (size) => () => [
  { name: `Reset vector (@0x0)`, at: 0, size },
  { name: 'Start of the data', rel: 0, insn: true },
];

const common = { maxLen: 10, align: 2, avgLen: 3, word: 2, endian: 'be' };
export const H8 = { id: 'h8', name: 'Hitachi H8/300', ...common, addrDigits: 4, addrMask: 0xffff, decode: make({ level: 3, h8300: true }), vectors: vectors(2) };
export const H8H = { id: 'h8h', name: 'Hitachi H8/300H (advanced mode)', ...common, addrDigits: 6, addrMask: 0xffffff, decode: make({ level: 3 }), vectors: vectors(4) };
export const H8S = { id: 'h8s', name: 'Hitachi H8S (H8S/2000, H8S/2600)', ...common, addrDigits: 6, addrMask: 0xffffff, decode: make({ level: 4 }), vectors: vectors(4) };
