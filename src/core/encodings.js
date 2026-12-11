// Built-in text encodings (D12, D62). Table files are in core/tbl.js.
//
// Encoding interface:
//   { id, name,
//     maxLen,                      longest byte sequence of one token
//     maxTextLen,                  longest text of one token (in characters), for encoding search text
//     isTable?,                    .tbl encoding (end / line-break codes)
//     single?: { text: string[256], ok: Uint8Array(256) },   single-byte encodings: fast path
//     next(data, i, out) -> out,   token at i: out.len (>= 1, never past the data end), out.text,
//                                  out.ok (false = not text, shown as NON_PRINTABLE), out.brk (tbl codes)
//     encode(s) -> Uint8Array[] | null }   every byte sequence that decodes to exactly s

import { NON_PRINTABLE } from './chars.js';
import { BRK_NONE } from './tbl.js';

export const TABLE_PREFIX = 'tbl:';
export const MAX_TABLE_NAME = 200;

export const BUILTIN_ENCODINGS = Object.freeze([
  { id: 'ascii', name: 'ASCII' },
  { id: 'ascii7', name: 'ASCII, bit 7 ignored' },
  { id: 'latin1', name: 'Latin-1' },
  { id: 'cp437', name: 'CP437 (DOS)' },
  { id: 'petscii', name: 'PETSCII upper/graphics' },
  { id: 'petscii-lower', name: 'PETSCII lower/upper' },
  { id: 'sjis', name: 'Shift-JIS' },
  { id: 'eucjp', name: 'EUC-JP' },
]);
const BUILTIN_IDS = new Set(BUILTIN_ENCODINGS.map((e) => e.id));

/** Valid state.encoding: a built-in id or 'tbl:<name>'. */
export function isEncodingId(id) {
  if (typeof id !== 'string') return false;
  if (BUILTIN_IDS.has(id)) return true;
  return id.startsWith(TABLE_PREFIX) && id.length > TABLE_PREFIX.length && id.length <= TABLE_PREFIX.length + MAX_TABLE_NAME;
}

const printableAscii = (b) => b >= 0x20 && b < 0x7f;

/**
 * @param {(string|null)[]} uni character of each byte, null = not text
 * @param {Record<number, string>} display shown instead of the character (invisible ones)
 * @param {[string, number][]} extra additional char -> byte pairs for encoding only (tab, LF, CR)
 */
function singleByte(id, uni, display = {}, extra = []) {
  const text = new Array(256);
  const ok = new Uint8Array(256);
  const reverse = new Map();
  const add = (c, b) => {
    if (!reverse.has(c)) reverse.set(c, []);
    reverse.get(c).push(Uint8Array.of(b));
  };
  for (let b = 0; b < 256; b++) {
    const c = uni[b];
    if (c === null || c === undefined) {
      text[b] = NON_PRINTABLE;
      continue;
    }
    text[b] = display[b] ?? c;
    ok[b] = 1;
    add(c, b);
  }
  for (const [c, b] of extra) add(c, b);
  return {
    id,
    name: BUILTIN_ENCODINGS.find((e) => e.id === id).name,
    maxLen: 1,
    maxTextLen: 1,
    single: { text, ok },
    next(data, i, out) {
      const b = data[i];
      out.len = 1;
      out.text = text[b];
      out.ok = ok[b] === 1;
      out.brk = BRK_NONE;
      return out;
    },
    encode: (s) => reverse.get(s) ?? null,
  };
}

const CONTROL_EXTRA = [['\t', 9], ['\n', 10], ['\r', 13]];

function ascii() {
  return singleByte('ascii', Array.from({ length: 256 }, (_, b) => (printableAscii(b) ? String.fromCharCode(b) : null)), {}, CONTROL_EXTRA);
}

// Apple II text, ZX Spectrum keyword tables (last character with bit 7 set), ...
function ascii7() {
  return singleByte('ascii7', Array.from({ length: 256 }, (_, b) => (printableAscii(b & 0x7f) ? String.fromCharCode(b & 0x7f) : null)), {},
    [...CONTROL_EXTRA, ...CONTROL_EXTRA.map(([c, b]) => [c, b | 0x80])]);
}

function latin1() {
  const uni = Array.from({ length: 256 }, (_, b) => (printableAscii(b) || b >= 0xa0 ? String.fromCharCode(b) : null));
  return singleByte('latin1', uni, { 0xa0: ' ', 0xad: '-' }, CONTROL_EXTRA); // NBSP / soft hyphen would not show
}

const CP437_LOW = '☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼';
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■';

function cp437() {
  const uni = new Array(256).fill(null);
  for (let b = 1; b < 0x20; b++) uni[b] = CP437_LOW[b - 1];
  for (let b = 0x20; b < 0x7f; b++) uni[b] = String.fromCharCode(b);
  uni[0x7f] = '⌂';
  for (let b = 0x80; b < 0xff; b++) uni[b] = CP437_HIGH[b - 0x80];
  // 0x00 and 0xFF (NBSP) stay non-printable: both are padding in ROMs far more often than text
  return singleByte('cp437', uni);
}

// PETSCII (C64), graphics approximated with Unicode block / box characters; unclear ones stay non-printable.
const PET_60 = '─♠│────││╮╰╯\0╲╱\0\0●─♥│╭╳○♣│♦┼\0│π◥';
const PET_A0 = ' ▌▄▔▁▏▒▕\0◤\0├▗└┐▂┌┴┬┤▎▍\0\0\0▃\0▖▝┘▘▚';

function petscii(lower) {
  const uni = new Array(256).fill(null);
  for (let b = 0x20; b < 0x40; b++) uni[b] = String.fromCharCode(b);
  uni[0x40] = '@';
  for (let b = 0x41; b <= 0x5a; b++) uni[b] = String.fromCharCode(lower ? b + 0x20 : b);
  uni[0x5b] = '[';
  uni[0x5c] = '£';
  uni[0x5d] = ']';
  uni[0x5e] = '↑';
  uni[0x5f] = '←';
  for (let b = 0x60; b < 0x80; b++) uni[b] = PET_60[b - 0x60] === '\0' ? null : PET_60[b - 0x60];
  for (let b = 0xa0; b < 0xc0; b++) uni[b] = PET_A0[b - 0xa0] === '\0' ? null : PET_A0[b - 0xa0];
  if (lower) {
    for (let b = 0x61; b <= 0x7a; b++) uni[b] = String.fromCharCode(b - 0x20);
    uni[0x7e] = '▒';
    uni[0x7f] = null;
  }
  for (let b = 0xc0; b < 0xe0; b++) uni[b] = uni[b - 0x60];  // same as 0x60-0x7F
  for (let b = 0xe0; b < 0xff; b++) uni[b] = uni[b - 0x40];  // same as 0xA0-0xBE
  uni[0xff] = lower ? '▒' : 'π';
  return singleByte(lower ? 'petscii-lower' : 'petscii', uni);
}

/**
 * Double-byte Japanese encodings, tables built lazily from the browser's TextDecoder.
 * @param {(b: number) => boolean} isLead
 * @param {(b: number) => boolean} isTrail
 * @param {(b: number) => string|null} singleChar
 */
function doubleByte(id, label, isLead, isTrail, singleChar) {
  const lead = new Uint8Array(256);
  for (let b = 0; b < 256; b++) lead[b] = isLead(b) ? 1 : 0;
  const singles = Array.from({ length: 256 }, (_, b) => singleChar(b));
  let pairs = null;   // Array(65536): character of a valid pair
  let reverse = null;

  function buildPairs() {
    const dec = new TextDecoder(label);
    pairs = new Array(65536);
    for (let l = 0; l < 256; l++) {
      if (!lead[l]) continue;
      for (let t = 0; t < 256; t++) {
        if (!isTrail(t)) continue;
        const s = dec.decode(Uint8Array.of(l, t));
        const c = s.codePointAt(0);
        if (s.length === 1 && c !== 0xfffd && !(c >= 0xe000 && c <= 0xf8ff) && c >= 0x20) pairs[(l << 8) | t] = s;
      }
    }
  }

  function buildReverse() {
    if (!pairs) buildPairs();
    reverse = new Map();
    const add = (c, bytes) => {
      if (!reverse.has(c)) reverse.set(c, []);
      reverse.get(c).push(bytes);
    };
    for (let b = 0; b < 256; b++) if (singles[b] !== null) add(singles[b], Uint8Array.of(b));
    for (let k = 0; k < 65536; k++) if (pairs[k] !== undefined) add(pairs[k], Uint8Array.of(k >> 8, k & 255));
    for (const [c, b] of CONTROL_EXTRA) add(c, Uint8Array.of(b));
  }

  return {
    id,
    name: BUILTIN_ENCODINGS.find((e) => e.id === id).name,
    maxLen: 2,
    maxTextLen: 1,
    next(data, i, out) {
      const b = data[i];
      out.brk = BRK_NONE;
      if (lead[b] && i + 1 < data.length) {
        if (!pairs) buildPairs();
        const s = pairs[(b << 8) | data[i + 1]];
        if (s !== undefined) {
          out.len = 2;
          out.text = s;
          out.ok = true;
          return out;
        }
      }
      const s = singles[b];
      out.len = 1;
      out.text = s ?? NON_PRINTABLE;
      out.ok = s !== null;
      return out;
    },
    encode(s) {
      if (!reverse) buildReverse();
      return reverse.get(s) ?? null;
    },
  };
}

const halfKana = (b) => (b >= 0xa1 && b <= 0xdf ? String.fromCharCode(0xff61 + b - 0xa1) : null);

function sjis() {
  return doubleByte('sjis', 'shift_jis',
    (b) => (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc),
    (b) => (b >= 0x40 && b <= 0x7e) || (b >= 0x80 && b <= 0xfc),
    (b) => (printableAscii(b) ? String.fromCharCode(b) : halfKana(b)));
}

function eucjp() {
  // 0x8E + 0xA1-0xDF = half-width katakana; 0x8F (JIS X 0212, three bytes) is not decoded
  return doubleByte('eucjp', 'euc-jp',
    (b) => b === 0x8e || (b >= 0xa1 && b <= 0xfe),
    (b) => b >= 0xa1 && b <= 0xfe,
    (b) => (printableAscii(b) ? String.fromCharCode(b) : null));
}

const FACTORIES = {
  ascii,
  ascii7,
  latin1,
  cp437,
  petscii: () => petscii(false),
  'petscii-lower': () => petscii(true),
  sjis,
  eucjp,
};
const cache = new Map();

/** Built-in encoding by id (cached), or null. */
export function builtinEncoding(id) {
  if (!BUILTIN_IDS.has(id)) return null;
  if (!cache.has(id)) cache.set(id, FACTORIES[id]());
  return cache.get(id);
}

export const asciiEncoding = () => builtinEncoding('ascii');
