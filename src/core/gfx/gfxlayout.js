// MAME gfx_layout text (stage 13, D67): parser, evaluator, the tile model of the tiles view (D27) and the
// reverse direction ("Copy as gfx_layout"). No DOM.
//
// Accepted: `[static] const gfx_layout name = { w, h, total, planes, { planeoffs }, { xoffs }, { yoffs },
// charinc [, extxoffs, extyoffs] };`, GFXLAYOUT_RAW(name, w, h, linemod, charmod), several of them in one
// text, `#define NAME value` (object-like), named u32 arrays for EXTENDED_XOFFS / EXTENDED_YOFFS layouts,
// C comments and integer expressions (+ - * / % << >> & | ^ ~, parentheses, hex / octal / binary),
// RGN_FRAC(n,d) (+ k), STEPn(start, step) and STEPn_INV, the MAME built-in layouts by name. A text that is
// just a `{ ... }` body is one unnamed layout.
//
// RGN_FRAC is evaluated as MAME does (digfx.cpp) against the region: here the pipeline result.

import { tileLayout } from './tilelayout.js';

export const MAX_LAYOUT_SIZE = 256;     // tile side (the tiles view's MAX_TILE)
export const MAX_LAYOUT_PLANES = 8;     // MAME MAX_GFX_PLANES
export const MAX_LAYOUT_TEXT = 1024 * 1024; // a whole driver file may be pasted
const GFX_RAW = 0x12345678;

export class LayoutError extends Error {
  constructor(message, line = 0) {
    super(line ? `line ${line}: ${message}` : message);
    this.line = line;
    this.plain = message;
  }
}

// ---- MAME built-in layouts (emu/video/generic.cpp) ----

const L = (name, body) => [name, `const gfx_layout ${name} =\n{\n${body}\n};`];
export const MAME_LAYOUTS = Object.freeze(Object.fromEntries([
  L('gfx_8x8x1', '\t8,8,\n\tRGN_FRAC(1,1),\n\t1,\n\t{ RGN_FRAC(0,1) },\n\t{ STEP8(0,1) },\n\t{ STEP8(0,8) },\n\t8*8'),
  L('gfx_8x8x2_planar', '\t8,8,\n\tRGN_FRAC(1,2),\n\t2,\n\t{ RGN_FRAC(1,2), RGN_FRAC(0,2) },\n\t{ STEP8(0,1) },\n\t{ STEP8(0,8) },\n\t8*8'),
  L('gfx_8x8x3_planar', '\t8,8,\n\tRGN_FRAC(1,3),\n\t3,\n\t{ RGN_FRAC(2,3), RGN_FRAC(1,3), RGN_FRAC(0,3) },\n\t{ STEP8(0,1) },\n\t{ STEP8(0,8) },\n\t8*8'),
  L('gfx_8x8x4_planar', '\t8,8,\n\tRGN_FRAC(1,4),\n\t4,\n\t{ RGN_FRAC(3,4), RGN_FRAC(2,4), RGN_FRAC(1,4), RGN_FRAC(0,4) },\n\t{ STEP8(0,1) },\n\t{ STEP8(0,8) },\n\t8*8'),
  L('gfx_8x8x5_planar', '\t8,8,\n\tRGN_FRAC(1,5),\n\t5,\n\t{ RGN_FRAC(4,5), RGN_FRAC(3,5), RGN_FRAC(2,5), RGN_FRAC(1,5), RGN_FRAC(0,5) },\n\t{ STEP8(0,1) },\n\t{ STEP8(0,8) },\n\t8*8'),
  L('gfx_8x8x6_planar', '\t8,8,\n\tRGN_FRAC(1,6),\n\t6,\n\t{ RGN_FRAC(5,6), RGN_FRAC(4,6), RGN_FRAC(3,6), RGN_FRAC(2,6), RGN_FRAC(1,6), RGN_FRAC(0,6) },\n\t{ STEP8(0,1) },\n\t{ STEP8(0,8) },\n\t8*8'),
  L('gfx_16x16x4_planar', '\t16,16,\n\tRGN_FRAC(1,4),\n\t4,\n\t{ RGN_FRAC(3,4), RGN_FRAC(2,4), RGN_FRAC(1,4), RGN_FRAC(0,4) },\n\t{ STEP16(0,1) },\n\t{ STEP16(0,16) },\n\t16*16'),
  L('gfx_8x8x4_packed_msb', '\t8,8,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ STEP8(0,4) },\n\t{ STEP8(0,4*8) },\n\t8*8*4'),
  L('gfx_8x8x4_packed_lsb', '\t8,8,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ 1*4, 0*4, 3*4, 2*4, 5*4, 4*4, 7*4, 6*4 },\n\t{ STEP8(0,4*8) },\n\t8*8*4'),
  ['gfx_8x8x8_raw', 'GFXLAYOUT_RAW(gfx_8x8x8_raw, 8, 8, 8*8, 8*8*8);'],
  L('gfx_16x16x4_packed_msb', '\t16,16,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ STEP16(0,4) },\n\t{ STEP16(0,4*16) },\n\t16*16*4'),
  L('gfx_16x16x4_packed_lsb', '\t16,16,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ 1*4, 0*4, 3*4, 2*4, 5*4, 4*4, 7*4, 6*4, 9*4, 8*4, 11*4, 10*4, 13*4, 12*4, 15*4, 14*4 },\n\t{ STEP16(0,4*16) },\n\t16*16*4'),
  ['gfx_16x16x8_raw', 'GFXLAYOUT_RAW(gfx_16x16x8_raw, 16, 16, 16*8, 16*16*8);'],
  L('gfx_8x8x4_row_2x2_group_packed_msb', '\t16,16,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ STEP8(0,4), STEP8(4*8*8,4) },\n\t{ STEP8(0,4*8), STEP8(4*8*8*2,4*8) },\n\t16*16*4'),
  L('gfx_8x8x4_row_2x2_group_packed_lsb', '\t16,16,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ 1*4, 0*4, 3*4, 2*4, 5*4, 4*4, 7*4, 6*4,\n\t  4*8*8+1*4, 4*8*8+0*4, 4*8*8+3*4, 4*8*8+2*4, 4*8*8+5*4, 4*8*8+4*4, 4*8*8+7*4, 4*8*8+6*4 },\n\t{ STEP8(0,4*8), STEP8(4*8*8*2,4*8) },\n\t16*16*4'),
  L('gfx_8x8x4_col_2x2_group_packed_msb', '\t16,16,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ STEP8(0,4), STEP8(4*8*16,4) },\n\t{ STEP16(0,4*8) },\n\t16*16*4'),
  L('gfx_8x8x4_col_2x2_group_packed_lsb', '\t16,16,\n\tRGN_FRAC(1,1),\n\t4,\n\t{ STEP4(0,1) },\n\t{ 1*4, 0*4, 3*4, 2*4, 5*4, 4*4, 7*4, 6*4,\n\t  4*8*16+1*4, 4*8*16+0*4, 4*8*16+3*4, 4*8*16+2*4, 4*8*16+5*4, 4*8*16+4*4, 4*8*16+7*4, 4*8*16+6*4 },\n\t{ STEP16(0,4*8) },\n\t16*16*4'),
]));
export const MAME_LAYOUT_NAMES = Object.freeze(Object.keys(MAME_LAYOUTS));

// ---- tokens ----

/** Comments become spaces (newlines kept, so line numbers stay right). */
function stripComments(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      i += 2;
    } else if (c === '"' || c === "'") {
      // strings (and char literals) as they are; digit separators are handled by the number rule
      const q = c;
      out += c;
      i++;
      while (i < n && text[i] !== q && text[i] !== '\n') {
        if (text[i] === '\\') {
          out += text[i++];
        }
        out += text[i++] ?? '';
      }
      if (i < n && text[i] === q) out += text[i++];
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const OPS = ['<<', '>>', '+', '-', '*', '/', '%', '&', '|', '^', '~', '(', ')', '{', '}', '[', ']', ',', ';', '=', '<', '>', '!', '?', ':', '.', '#'];

function tokenize(text, line0 = 1) {
  const toks = [];
  let line = line0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < n && /[0-9a-zA-Z_'.]/.test(text[j])) j++;
      const s = text.slice(i, j);
      const v = parseNumber(s);
      // the rest of a driver has tokens like 5C_1C (DEF_STR): an error only if a layout uses them
      toks.push(v === null ? { t: 'bad', v: s, line } : { t: 'num', v, line });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(text[j])) j++;
      toks.push({ t: 'id', v: text.slice(i, j), line });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      toks.push({ t: 'str', v: text.slice(i, j + 1), line });
      i = j + 1;
      continue;
    }
    const op = OPS.find((o) => text.startsWith(o, i));
    toks.push(op ? { t: 'op', v: op, line } : { t: 'bad', v: c, line });
    i += op ? op.length : 1;
  }
  return toks;
}

/** C integer literal, or null. */
function parseNumber(s) {
  const raw = s.replace(/'/g, '').replace(/[uUlL]+$/, '');
  if (/^0[xX][0-9a-fA-F]+$/.test(raw)) return Number.parseInt(raw.slice(2), 16);
  if (/^0[bB][01]+$/.test(raw)) return Number.parseInt(raw.slice(2), 2);
  if (/^0[0-7]+$/.test(raw)) return Number.parseInt(raw.slice(1), 8);
  if (/^(0|[1-9][0-9]*)$/.test(raw)) return Number(raw);
  return null;
}

// ---- preprocessing: #define, macro expansion ----

const BUILTIN_DEFINES = {
  GFX_RAW: [{ t: 'num', v: GFX_RAW }],
  EXTENDED_XOFFS: [{ t: 'op', v: '{' }, { t: 'num', v: 0 }, { t: 'op', v: '}' }],
  EXTENDED_YOFFS: [{ t: 'op', v: '{' }, { t: 'num', v: 0 }, { t: 'op', v: '}' }],
  nullptr: [{ t: 'num', v: 0 }],
  NULL: [{ t: 'num', v: 0 }],
};

/** Splits off `#` lines: object-like #defines are collected, the rest is dropped. */
function preprocess(text) {
  const defines = new Map();
  const fnDefines = new Set();
  const lines = text.split('\n');
  const kept = [];
  for (let k = 0; k < lines.length; k++) {
    let s = lines[k];
    if (/^\s*#/.test(s)) {
      const start = k;
      // line continuations
      while (/\\\s*$/.test(s) && k + 1 < lines.length) {
        s = s.replace(/\\\s*$/, ' ') + lines[++k];
        kept.push('');
      }
      kept.push('');
      const m = /^\s*#\s*define\s+([A-Za-z_]\w*)(\()?(.*)$/.exec(s);
      if (m) {
        if (m[2]) fnDefines.add(m[1]);
        else defines.set(m[1], tokenize(m[3], start + 1));
      }
      continue;
    }
    kept.push(s);
  }
  return { body: kept.join('\n'), defines, fnDefines };
}

/** Replaces object-like macros by their tokens (with the line of the use), recursively. */
function expand(toks, defines, fnDefines, depth = 0) {
  if (depth > 32) throw new LayoutError('#define nesting too deep');
  const out = [];
  for (const tk of toks) {
    if (tk.t === 'id') {
      const d = defines.get(tk.v) ?? BUILTIN_DEFINES[tk.v];
      if (d) {
        out.push(...expand(d.map((x) => ({ ...x, line: tk.line })), defines, fnDefines, depth + 1));
        continue;
      }
      if (fnDefines.has(tk.v)) throw new LayoutError(`macro ${tk.v}(…) with arguments is not supported`, tk.line);
    }
    out.push(tk);
  }
  return out;
}

// ---- structure ----

function matchClose(toks, i, open, close) {
  let depth = 0;
  for (let k = i; k < toks.length; k++) {
    if (toks[k].t === 'op' && toks[k].v === open) depth++;
    else if (toks[k].t === 'op' && toks[k].v === close && --depth === 0) return k;
  }
  throw new LayoutError(`missing "${close}"`, toks[i].line);
}

/** Top-level comma split of toks[a..b). */
function splitCommas(toks, a, b) {
  const parts = [];
  let depth = 0;
  let start = a;
  for (let k = a; k < b; k++) {
    const tk = toks[k];
    if (tk.t === 'op' && (tk.v === '(' || tk.v === '{' || tk.v === '[')) depth++;
    else if (tk.t === 'op' && (tk.v === ')' || tk.v === '}' || tk.v === ']')) depth--;
    else if (depth === 0 && tk.t === 'op' && tk.v === ',') {
      parts.push(toks.slice(start, k));
      start = k + 1;
    }
  }
  const last = toks.slice(start, b);
  if (last.length) parts.push(last);
  return parts;
}

const isOp = (tk, v) => tk && tk.t === 'op' && tk.v === v;

/**
 * Finds the layouts and the named arrays of a text.
 * @returns {{ layouts: { name: string, line: number, fields: object[][]|null, raw: object[][]|null }[],
 *             arrays: Map<string, object[]> }}
 * @throws {LayoutError} syntax errors
 */
function structure(text) {
  if (text.length > MAX_LAYOUT_TEXT) throw new LayoutError(`the text is longer than ${MAX_LAYOUT_TEXT / 1024} KB`);
  const { body, defines, fnDefines } = preprocess(stripComments(text));
  const toks = expand(tokenize(body), defines, fnDefines);
  const layouts = [];
  const arrays = new Map();
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i];
    if (tk.t === 'id' && tk.v === 'gfx_layout' && toks[i + 1]?.t === 'id') {
      const name = toks[i + 1].v;
      let k = i + 2;
      if (isOp(toks[k], '[')) k = matchClose(toks, k, '[', ']') + 1; // gfx_layout x[] = ... is not supported below
      if (!isOp(toks[k], '=') || !isOp(toks[k + 1], '{')) continue; // a declaration (extern) or a use
      const close = matchClose(toks, k + 1, '{', '}');
      layouts.push({ name, line: toks[i + 1].line, fields: splitCommas(toks, k + 2, close), raw: null });
      i = close;
    } else if (tk.t === 'id' && tk.v === 'GFXLAYOUT_RAW' && isOp(toks[i + 1], '(')) {
      const close = matchClose(toks, i + 1, '(', ')');
      const args = splitCommas(toks, i + 2, close);
      if (args.length !== 5 || args[0].length !== 1 || args[0][0].t !== 'id') throw new LayoutError('GFXLAYOUT_RAW needs (name, width, height, linemod, charmod)', tk.line);
      layouts.push({ name: args[0][0].v, line: tk.line, fields: null, raw: args.slice(1) });
      i = close;
    } else if (tk.t === 'id' && isOp(toks[i + 1], '[')) {
      // u32 name[N] = { ... };
      const cb = matchClose(toks, i + 1, '[', ']');
      if (isOp(toks[cb + 1], '=') && isOp(toks[cb + 2], '{')) {
        const close = matchClose(toks, cb + 2, '{', '}');
        arrays.set(tk.v, toks.slice(cb + 2, close + 1));
        i = close;
      }
    }
  }
  if (!layouts.length) {
    // a bare body "{ ... }", or the name of a MAME layout
    const first = toks[0];
    if (isOp(first, '{')) {
      const close = matchClose(toks, 0, '{', '}');
      layouts.push({ name: 'layout', line: first.line, fields: splitCommas(toks, 1, close), raw: null });
    } else if (toks.length === 1 && first.t === 'id' && MAME_LAYOUTS[first.v]) {
      const m = structure(MAME_LAYOUTS[first.v]);
      layouts.push(...m.layouts);
    }
  }
  return { layouts, arrays };
}

// ---- expressions ----
//
// A value is { n, frac } with frac = null or [num, den]: k + RGN_FRAC(num, den) is { n: k, frac: [num, den] }.

const num = (n) => ({ n, frac: null });

function expr(toks, env) {
  let p = 0;
  const peek = () => toks[p];
  const fail = (msg, tk = peek() ?? toks[toks.length - 1]) => { throw new LayoutError(msg, tk?.line ?? 0); };
  const plain = (v, op, tk) => {
    if (v.frac) fail(`RGN_FRAC can only be added to (“${op}”)`, tk);
    return v.n;
  };

  function primary() {
    const tk = toks[p++];
    if (!tk) fail('missing value');
    if (tk.t === 'num') return num(tk.v);
    if (tk.t === 'bad') fail(/^[0-9]/.test(tk.v) ? `bad number ${tk.v}` : `unexpected character ${JSON.stringify(tk.v)}`, tk);
    if (isOp(tk, '(')) {
      const v = binary(0);
      if (!isOp(toks[p], ')')) fail('missing ")"', tk);
      p++;
      return v;
    }
    if (isOp(tk, '-') || isOp(tk, '+') || isOp(tk, '~')) {
      const v = plain(primary(), tk.v, tk);
      return num(tk.v === '-' ? -v : tk.v === '~' ? (~v >>> 0) : v);
    }
    if (tk.t === 'id') {
      if (tk.v === 'RGN_FRAC') {
        const args = callArgs(tk);
        if (args.length !== 2) fail('RGN_FRAC needs two values', tk);
        const [a, b] = args.map((x) => plain(expr(x, env), 'RGN_FRAC', tk));
        if (!(b > 0) || a < 0 || a > 15 || b > 15) fail('RGN_FRAC(num, den) needs 0 ≤ num ≤ 15, 1 ≤ den ≤ 15', tk);
        return { n: 0, frac: [a, b] };
      }
      if (/^STEP\d+(_INV)?$/.test(tk.v)) fail(`${tk.v} gives a list; it can only stand in { … }`, tk);
      if (env.arrays?.has(tk.v)) fail(`${tk.v} is an array, not a value`, tk);
      fail(`unknown identifier ${tk.v}`, tk);
    }
    fail(`unexpected “${tk.v}”`, tk);
    return null;
  }

  function callArgs(tk) {
    if (!isOp(toks[p], '(')) fail(`${tk.v} needs (…)`, tk);
    const close = matchClose(toks, p, '(', ')');
    const args = splitCommas(toks, p + 1, close);
    p = close + 1;
    return args;
  }

  const PREC = { '|': 1, '^': 2, '&': 3, '<<': 4, '>>': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
  function binary(min) {
    let left = primary();
    for (;;) {
      const tk = toks[p];
      if (!tk || tk.t !== 'op' || !(tk.v in PREC) || PREC[tk.v] < min) break;
      const prec = PREC[tk.v];
      p++;
      const right = binary(prec + 1);
      left = apply(tk, left, right);
    }
    return left;
  }

  function apply(tk, a, b) {
    const op = tk.v;
    if (op === '+') {
      if (a.frac && b.frac) fail('two RGN_FRACs cannot be added', tk);
      return { n: a.n + b.n, frac: a.frac ?? b.frac };
    }
    const x = plain(a, op, tk);
    const y = plain(b, op, tk);
    switch (op) {
      case '-': return num(x - y);
      case '*': return num(x * y);
      case '/': if (y === 0) fail('division by zero', tk); return num(Math.trunc(x / y));
      case '%': if (y === 0) fail('division by zero', tk); return num(x % y);
      case '<<': return num(x * 2 ** y);
      case '>>': return num(Math.floor(x / 2 ** y));
      case '&': return num((x & y) >>> 0);
      case '|': return num((x | y) >>> 0);
      case '^': return num((x ^ y) >>> 0);
      default: fail(`unsupported operator ${op}`, tk);
    }
    return null;
  }

  const v = binary(0);
  if (p < toks.length) fail(`unexpected “${toks[p].v}”`, toks[p]);
  return v;
}

/** Values of a `{ ... }` list (tokens with the braces), STEPn expanded. */
function list(toks, env) {
  if (!isOp(toks[0], '{') || !isOp(toks[toks.length - 1], '}')) {
    // an array name
    if (toks.length === 1 && toks[0].t === 'id' && env.arrays.has(toks[0].v)) return list(env.arrays.get(toks[0].v), env);
    throw new LayoutError('a list in { … } is expected', toks[0]?.line ?? 0);
  }
  const out = [];
  for (const item of splitCommas(toks, 1, toks.length - 1)) {
    const m = item[0]?.t === 'id' ? /^STEP(\d+)(_INV)?$/.exec(item[0].v) : null;
    if (m && isOp(item[1], '(')) {
      const close = matchClose(item, 1, '(', ')');
      if (close !== item.length - 1) throw new LayoutError(`unexpected “${item[close + 1].v}” after ${item[0].v}(…)`, item[0].line);
      const args = splitCommas(item, 2, close);
      if (args.length !== 2) throw new LayoutError(`${item[0].v} needs (start, step)`, item[0].line);
      const count = Number(m[1]);
      if (![2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048].includes(count) || (m[2] && count > 4)) throw new LayoutError(`unknown macro ${item[0].v}`, item[0].line);
      const start = expr(args[0], env);
      const step = expr(args[1], env);
      if (step.frac) throw new LayoutError('the step of STEPn cannot be RGN_FRAC', item[0].line);
      const vals = Array.from({ length: count }, (_, k) => ({ n: start.n + k * step.n, frac: start.frac }));
      // STEP2_INV(s,d) = s+d, s; STEP4_INV(s,d) = STEP2_INV(s+2d,d), STEP2_INV(s,d)
      if (m[2]) {
        const inv = count === 2 ? [vals[1], vals[0]] : [vals[3], vals[2], vals[1], vals[0]];
        out.push(...inv);
      } else {
        out.push(...vals);
      }
      continue;
    }
    if (item.length) out.push(expr(item, env));
  }
  return out;
}

// ---- public: parse, evaluate ----

/**
 * Layouts of a text (not evaluated).
 * @returns {{ names: string[], error: LayoutError|null, parsed: object|null }}
 */
export function parseLayouts(text) {
  try {
    const parsed = structure(String(text ?? ''));
    return { names: parsed.layouts.map((l) => l.name), error: parsed.layouts.length ? null : new LayoutError('no gfx_layout in the text'), parsed };
  } catch (err) {
    if (err instanceof LayoutError) return { names: [], error: err, parsed: null };
    throw err;
  }
}

/**
 * Evaluates one layout of a text against a region of `regionBytes` bytes.
 * @param {string} text
 * @param {string} [name] layout name; default the first one; a MAME built-in name also works
 * @returns {{ name: string, width: number, height: number, planes: number, total: number, charinc: number,
 *             planeoffset: number[] (MSB plane first, as in MAME), xoffset: number[], yoffset: number[],
 *             raw: boolean, fracs: { num: number, den: number, bits: number }[] }}
 * @throws {LayoutError}
 */
export function evaluateLayout(text, name, regionBytes) {
  let { parsed, error } = parseLayouts(text);
  if (error && MAME_LAYOUTS[name]) ({ parsed, error } = parseLayouts(MAME_LAYOUTS[name]));
  if (error) throw error;
  let lay = name ? parsed.layouts.find((l) => l.name === name) : parsed.layouts[0];
  if (!lay && MAME_LAYOUTS[name]) {
    parsed = parseLayouts(MAME_LAYOUTS[name]).parsed;
    [lay] = parsed.layouts;
  }
  if (!lay) throw new LayoutError(`no layout named ${name}`);
  const env = { arrays: parsed.arrays };
  const R = regionBytes * 8;
  const fracs = [];
  const resolve = (v) => {
    if (!v.frac) return v.n;
    const [a, b] = v.frac;
    const bits = Math.floor((R * a) / b);
    if (!fracs.some((f) => f.num === a && f.den === b)) fracs.push({ num: a, den: b, bits });
    return v.n + bits;
  };
  const one = (f, what) => {
    if (!f || !f.length) throw new LayoutError(`missing ${what}`, lay.line);
    return expr(f, env);
  };
  const int = (f, what, lo, hi) => {
    const v = one(f, what);
    if (v.frac) throw new LayoutError(`${what} cannot be RGN_FRAC`, f[0].line);
    if (!Number.isInteger(v.n) || v.n < lo || v.n > hi) throw new LayoutError(`${what} ${v.n} is outside ${lo}..${hi}`, f[0].line);
    return v.n;
  };

  let width;
  let height;
  let planes;
  let charinc;
  let totalV;
  let po;
  let xo;
  let yo;
  let raw = false;
  if (lay.raw) {
    width = int(lay.raw[0], 'width', 1, MAX_LAYOUT_SIZE);
    height = int(lay.raw[1], 'height', 1, MAX_LAYOUT_SIZE);
    const linemod = int(lay.raw[2], 'linemod', 0, 2 ** 32);
    charinc = int(lay.raw[3], 'charincrement', 1, 2 ** 32);
    totalV = { n: 0, frac: [1, 1] };
    raw = true;
    planes = 8;
    po = [0, 1, 2, 3, 4, 5, 6, 7];
    xo = Array.from({ length: width }, (_, x) => x * 8);
    yo = Array.from({ length: height }, (_, y) => y * linemod);
  } else {
    const f = lay.fields;
    if (f.length < 8) throw new LayoutError(`a gfx_layout has 8 fields (width, height, total, planes, planes, x, y, increment); found ${f.length}`, lay.line);
    width = int(f[0], 'width', 1, MAX_LAYOUT_SIZE);
    height = int(f[1], 'height', 1, MAX_LAYOUT_SIZE);
    totalV = one(f[2], 'total');
    planes = int(f[3], 'planes', 1, MAX_LAYOUT_PLANES);
    charinc = int(f[7], 'charincrement', 1, 2 ** 32);
    const pl = list(f[4], env);
    if (pl.length === 1 && pl[0].n === GFX_RAW && !pl[0].frac) {
      // GFX_RAW: bytes as they are; yoffset[0] = line modulo
      raw = true;
      const linemod = list(f[6], env)[0]?.n ?? width * 8;
      planes = 8;
      po = [0, 1, 2, 3, 4, 5, 6, 7];
      xo = Array.from({ length: width }, (_, x) => x * 8);
      yo = Array.from({ length: height }, (_, y) => y * linemod);
    } else {
      if (pl.length < planes) throw new LayoutError(`planeoffset has ${pl.length} values for ${planes} planes`, f[4][0].line);
      po = pl.slice(0, planes).map(resolve);
      const extX = f[8] && !(f[8].length === 1 && f[8][0].t === 'num' && f[8][0].v === 0) ? f[8] : null;
      const extY = f[9] && !(f[9].length === 1 && f[9][0].t === 'num' && f[9][0].v === 0) ? f[9] : null;
      const xs = extX ? list(extX, env) : list(f[5], env);
      const ys = extY ? list(extY, env) : list(f[6], env);
      if (xs.length < width) throw new LayoutError(`xoffset has ${xs.length} values for width ${width}`, (extX ?? f[5])[0].line);
      if (ys.length < height) throw new LayoutError(`yoffset has ${ys.length} values for height ${height}`, (extY ?? f[6])[0].line);
      xo = xs.slice(0, width).map(resolve);
      yo = ys.slice(0, height).map(resolve);
    }
  }
  for (const [what, arr] of [['planeoffset', po], ['xoffset', xo], ['yoffset', yo]]) {
    const bad = arr.find((v) => !Number.isInteger(v) || v < 0 || v > 2 ** 32);
    if (bad !== undefined) throw new LayoutError(`${what} ${bad} is negative or too large`, lay.line);
  }
  // total as MAME computes it (digfx.cpp): region_length / charincrement * num / den
  let total;
  if (totalV.frac) total = Math.floor((Math.floor(R / charinc) * totalV.frac[0]) / totalV.frac[1]);
  else total = totalV.n;
  if (!Number.isInteger(total) || total < 0) throw new LayoutError(`total ${total} is negative`, lay.line);
  return { name: lay.name, width, height, planes, total, charinc, planeoffset: po, xoffset: xo, yoffset: yo, raw, fracs };
}

/**
 * Tile model of the tiles view (tilelayout.js) for an evaluated layout: planeoffset in index-bit order
 * (D27; MAME lists the MSB plane first), tileBits = the increment between tiles, count = total.
 */
export function layoutTile(ev) {
  return {
    tileW: ev.width,
    tileH: ev.height,
    subW: ev.width,
    subH: ev.height,
    planeoffset: Int32Array.from(ev.planeoffset).reverse(),
    xoffset: Int32Array.from(ev.xoffset),
    yoffset: Int32Array.from(ev.yoffset),
    tileBits: ev.charinc,
    count: ev.total,
  };
}

// ---- reverse: built-in settings as gfx_layout text ----

/** "STEPn(start,step)" runs where they fit, plain values elsewhere. */
export function compressList(vals) {
  const out = [];
  let i = 0;
  while (i < vals.length) {
    let used = 0;
    if (i + 1 < vals.length) {
      const d = vals[i + 1] - vals[i];
      for (let n = 2048; n >= 4; n /= 2) {
        if (i + n > vals.length) continue;
        let ok = true;
        for (let k = 1; k < n && ok; k++) if (vals[i + k] !== vals[i] + k * d) ok = false;
        if (ok) {
          out.push(`STEP${n}(${vals[i]},${d})`);
          used = n;
          break;
        }
      }
    }
    if (!used) {
      out.push(String(vals[i]));
      used = 1;
    }
    i += used;
  }
  return out.join(', ');
}

/**
 * The built-in tile settings in MAME notation (planeoffset MSB first), or null with a reason when the
 * format has no gfx_layout equivalent (direct color, misaligned packed LSB-first pixels).
 * @returns {{ text: string, planes: number, width: number, height: number } | { error: string }}
 */
export function builtinAsLayout(params, pixel, name = 'layout') {
  if (pixel.kind === 'direct') return { error: 'direct color has no gfx_layout (MAME layouts are indexed)' };
  const tl = tileLayout(params, pixel);
  let planes;
  let po;
  let xo = [...tl.xoffset];
  const yo = [...tl.yoffset];
  if (pixel.kind === 'planar') {
    planes = pixel.planes;
    po = pixel.planeOrder === 'msb' ? [...tl.planeoffset] : [...tl.planeoffset].reverse();
  } else {
    planes = pixel.bpp;
    po = Array.from({ length: planes }, (_, k) => k);
    if (pixel.order === 'lsb' && planes < 8) {
      if (tl.tileBits % 8 || yo.some((v) => v % 8)) return { error: 'LSB-first pixels need byte-aligned rows for a gfx_layout' };
      // value bit k of a pixel at stream position s is MSB-numbered bit (s & ~7) + 7 - (s & 7) - k
      xo = xo.map((s) => (s & ~7) + 8 - planes - (s & 7));
    }
  }
  const W = params.tileW;
  const H = params.tileH;
  const text = `static const gfx_layout ${name} =
{
	${W},${H},
	RGN_FRAC(1,1),
	${planes},
	{ ${compressList(po)} },
	{ ${compressList(xo)} },
	{ ${compressList(yo)} },
	${tl.tileBits % 8 === 0 ? `${tl.tileBits / 8}*8` : tl.tileBits}
};
`;
  return { text, planes, width: W, height: H };
}
