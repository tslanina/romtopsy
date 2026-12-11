// Text tokens and the line index of the text view (D12, D44, D62), copy formats. Encodings: core/encodings.js
// and core/tbl.js.

import { NON_PRINTABLE, textCols } from './chars.js';
import { asciiEncoding } from './encodings.js';
import { BRK_NONE, BRK_END, BRK_LINE } from './tbl.js';

export { NON_PRINTABLE, asciiEncoding };

export const BREAK_MODES = Object.freeze(['none', 'lf', 'nul', 'lfnul', 'table']);
export const TEXT_LAYOUTS = Object.freeze(['grid', 'flow']);
/** Fixed-width rows of a multi-byte encoding start decoding this many bytes earlier to find the token grid. */
export const SYNC_BYTES = 64;

/** Break mode in effect: 'table' (end codes) only with a table encoding. */
export const effectiveBreak = (mode, enc) => (mode === 'table' && !enc?.isTable ? 'none' : mode);

/** (data, i, token) -> true when the token at i breaks the line in this mode; null for 'none'. */
export function breakTest(mode) {
  switch (mode) {
    case 'lf':
      return (data, i, t) => t.len === 1 && data[i] === 0x0a;
    case 'nul':
      return (data, i, t) => t.len === 1 && data[i] === 0x00;
    case 'lfnul':
      return (data, i, t) => t.len === 1 && (data[i] === 0x0a || data[i] === 0x00);
    case 'table':
      return (data, i, t) => t.brk !== BRK_NONE;
    default:
      return null;
  }
}

/**
 * Line starts of the text view.
 *   grid + 'none': fixed width, no index needed (returns null);
 *   otherwise a line ends at a break token (LF / NUL byte, or a table end / line code); a run of consecutive
 *   break tokens is one break and belongs to the line it ends. Lines longer than `width` continue on the
 *   next line: width counts bytes in the grid, display columns in flow (a wide character takes two).
 * @param {object} [enc] encoding (default ASCII)
 * @param {'grid'|'flow'} [layout]
 * @returns {{ starts: Uint32Array, count: number } | null}
 */
export function buildLineIndex(data, mode, width, enc = asciiEncoding(), layout = 'grid') {
  const flow = layout === 'flow';
  mode = effectiveBreak(mode, enc);
  if (!flow && mode === 'none') return null;
  if (!flow && enc.maxLen === 1 && mode !== 'table') return byteLineIndex(data, mode, width);
  const isBreak = breakTest(mode);
  const n = data.length;
  const index = growing(n);
  if (n > 0) index.push(0);
  const t = {};
  let cols = 0;
  let i = 0;
  while (i < n) {
    enc.next(data, i, t);
    if (isBreak && isBreak(data, i, t)) {
      let j = i + t.len;
      while (j < n) {
        enc.next(data, j, t);
        if (!isBreak(data, j, t)) break;
        j += t.len;
      }
      if (j < n) index.push(j);
      cols = 0;
      i = j;
      continue;
    }
    const w = flow ? (t.ok ? Math.max(1, textCols(t.text)) : 1) : t.len;
    if (cols > 0 && cols + w > width) {
      index.push(i);
      cols = 0;
    }
    cols += w;
    i += t.len;
  }
  return index.done();
}

function growing(n) {
  let starts = new Uint32Array(Math.max(1024, Math.ceil(n / 64)));
  let count = 0;
  return {
    push(v) {
      if (count === starts.length) {
        const bigger = new Uint32Array(starts.length * 2);
        bigger.set(starts);
        starts = bigger;
      }
      starts[count++] = v;
    },
    done: () => ({ starts, count }),
  };
}

// Single-byte encodings, byte breaks: the fast path of buildLineIndex (same result).
function byteLineIndex(data, mode, width) {
  const brk = new Uint8Array(256);
  if (mode === 'lf' || mode === 'lfnul') brk[0x0a] = 1;
  if (mode === 'nul' || mode === 'lfnul') brk[0x00] = 1;
  const n = data.length;
  const index = growing(n);
  if (n > 0) index.push(0);
  let lineStart = 0;
  let i = 0;
  while (i < n) {
    if (brk[data[i]]) {
      let j = i + 1;
      while (j < n && brk[data[j]]) j++;
      if (j < n) index.push(j);
      lineStart = j;
      i = j;
    } else {
      if (i - lineStart >= width) {
        index.push(i);
        lineStart = i;
      }
      i++;
    }
  }
  return index.done();
}

/** Index of the line containing byte `offset` (binary search). */
export function lineOf(index, offset) {
  let lo = 0;
  let hi = index.count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (index.starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// ---- copy formats (D43) ----

const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).toUpperCase().padStart(2, '0'));

/** "A9 8D 00 …", 16 bytes per line. */
export function formatHex(bytes) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    lines.push(Array.from(bytes.subarray(i, i + 16), (b) => HEX[b]).join(' '));
  }
  return lines.join('\n');
}

/**
 * Tokens of the bytes [start, end) for one row.
 * @param {boolean} sync the row may start inside a token (fixed-width rows): decoding starts up to
 *        SYNC_BYTES earlier, and `lead` is the number of bytes at `start` that belong to a token
 *        shown on the previous row
 * @returns {{ lead: number, tokens: { o: number, len: number, text: string, ok: boolean, brk: number }[] }}
 *          the last token may run past `end`
 */
export function rowTokens(enc, data, start, end, sync) {
  const t = {};
  let p = start;
  if (sync && enc.maxLen > 1) {
    p = Math.max(0, start - SYNC_BYTES);
    while (p < start) {
      enc.next(data, p, t);
      p += t.len;
    }
  }
  const lead = p - start;
  const tokens = [];
  const stop = Math.min(end, data.length);
  while (p < stop) {
    enc.next(data, p, t);
    tokens.push({ o: p, len: t.len, text: t.text, ok: t.ok, brk: t.brk });
    p += t.len;
  }
  return { lead, tokens };
}

/** What a token shows: its text; table end / line codes without text as ¶ / ↵. */
export function tokenDisplay(t) {
  if (t.text) return t.text;
  return t.brk === BRK_LINE ? '↵' : t.brk === BRK_END ? '¶' : NON_PRINTABLE;
}

/** Text through the encoding; non-text bytes as '.', table end / line codes followed by a new line. */
export function formatText(bytes, encoding) {
  let s = '';
  const t = {};
  for (let i = 0; i < bytes.length; i += t.len) {
    encoding.next(bytes, i, t);
    if (t.brk !== BRK_NONE) s += `${t.text}\n`;
    else s += t.ok ? t.text : '.';
  }
  return s;
}

/** C array, 16 bytes per line. */
export function formatCArray(bytes, name = 'data') {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    lines.push(`    ${Array.from(bytes.subarray(i, i + 16), (b) => `0x${HEX[b]}`).join(', ')}`);
  }
  return `const uint8_t ${name}[${bytes.length}] = {\n${lines.join(',\n')}\n};`;
}

export const MAX_COPY_BYTES = 4 * 1024 * 1024;
