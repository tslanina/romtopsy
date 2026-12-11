// Table files (.tbl, Thingy / Atlas style) as text encodings (D62).
//
//   XX=text      one to four bytes (hex, in data order) -> text; the longest matching key wins
//   /XX[=text]   end of a string (the "Table end codes" break mode breaks after it)
//   *XX[=text]   line break
//   # ; //       comments; other lines (@table ids, $ / ! control codes, ...) are skipped and counted
//
// No DOM here; storage is in ui/encoding.js.

import { NON_PRINTABLE } from './chars.js';

export const MAX_KEY_BYTES = 4;
export const BRK_NONE = 0;
export const BRK_END = 1;
export const BRK_LINE = 2;

const hex2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');

/**
 * @param {string} text
 * @returns {{ maps: Map<number, { text: string, brk: number }>[], maxKey: number, count: number, ignored: number }}
 *          maps[len] keyed by the key bytes as a big-endian integer
 */
export function parseTbl(text) {
  const maps = Array.from({ length: MAX_KEY_BYTES + 1 }, () => new Map());
  let maxKey = 0;
  let count = 0;
  let ignored = 0;
  const lines = String(text).replace(/^﻿/, '').split(/\r\n|\n|\r/);
  for (const line of lines) {
    if (!line.trim() || /^\s*(#|;|\/\/)/.test(line)) continue;
    let brk = BRK_NONE;
    let body = line;
    if (body[0] === '/') {
      brk = BRK_END;
      body = body.slice(1);
    } else if (body[0] === '*') {
      brk = BRK_LINE;
      body = body.slice(1);
    }
    const m = /^([0-9A-Fa-f]+)(?:=(.*))?$/.exec(body);
    if (!m || m[1].length % 2 !== 0 || m[1].length > MAX_KEY_BYTES * 2 || (brk === BRK_NONE && m[2] === undefined)) {
      ignored++;
      continue;
    }
    const len = m[1].length / 2;
    maps[len].set(Number.parseInt(m[1], 16), { text: m[2] ?? '', brk });
    maxKey = Math.max(maxKey, len);
    count++;
  }
  return { maps, maxKey, count, ignored };
}

/** Text of a .tbl file: UTF-8, or Shift-JIS when it is not valid UTF-8 (common for Japanese tables). */
export function decodeTblFile(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis').decode(bytes);
  }
}

/**
 * Encoding (see core/encodings.js for the interface) from the text of a table file.
 * @param {string} name
 * @param {string} text
 */
export function tblEncoding(name, text) {
  const t = parseTbl(text);
  const { maps, maxKey } = t;
  const reverse = new Map(); // text -> Uint8Array[]
  let maxTextLen = 1;
  for (let len = 1; len <= MAX_KEY_BYTES; len++) {
    for (const [key, e] of maps[len]) {
      if (!e.text) continue;
      const bytes = new Uint8Array(len);
      for (let j = len - 1, k = key; j >= 0; j--, k = Math.floor(k / 256)) bytes[j] = k % 256;
      if (!reverse.has(e.text)) reverse.set(e.text, []);
      reverse.get(e.text).push(bytes);
      maxTextLen = Math.max(maxTextLen, [...e.text].length);
    }
  }
  return {
    id: `tbl:${name}`,
    name: `${name} (.tbl)`,
    isTable: true,
    maxLen: Math.max(1, maxKey),
    maxTextLen,
    entries: t.count,
    ignored: t.ignored,
    next(data, i, out) {
      const n = data.length;
      for (let len = Math.min(maxKey, n - i); len >= 1; len--) {
        const m = maps[len];
        if (m.size === 0) continue;
        let k = 0;
        for (let j = 0; j < len; j++) k = k * 256 + data[i + j];
        const e = m.get(k);
        if (e) {
          out.len = len;
          out.text = e.text;
          out.ok = true;
          out.brk = e.brk;
          return out;
        }
      }
      out.len = 1;
      out.text = NON_PRINTABLE;
      out.ok = false;
      out.brk = BRK_NONE;
      return out;
    },
    encode: (s) => reverse.get(s) ?? null,
  };
}

/**
 * Table text from a relative-search hit (D62): A-Z / a-z from the found bases, plus the other characters
 * of the query at the values found in the data (when such a value is not a letter already).
 * @param {{ query: string, offset: number, unit: 'u8'|'u16le'|'u16be', upper: number|null, lower: number|null,
 *           others: { char: string, value: number }[] }} hit
 */
export function tableFromRelative(hit) {
  const key = (v) => (hit.unit === 'u8' ? hex2(v) : hit.unit === 'u16le' ? hex2(v & 255) + hex2(v >> 8) : hex2(v >> 8) + hex2(v & 255));
  const lines = [`# romtopsy: relative search "${hit.query.replace(/[\r\n]/g, ' ')}" at 0x${hit.offset.toString(16).toUpperCase()} (${hit.unit})`];
  const used = new Set();
  for (const [base, first] of [[hit.upper, 0x41], [hit.lower, 0x61]]) {
    if (base === null || base === undefined) continue;
    for (let i = 0; i < 26; i++) {
      lines.push(`${key(base + i)}=${String.fromCharCode(first + i)}`);
      used.add(base + i);
    }
  }
  const chars = new Set();
  for (const { char, value } of hit.others ?? []) {
    if (used.has(value) || chars.has(char)) continue;
    used.add(value);
    chars.add(char);
    lines.push(`${key(value)}=${char}`);
  }
  return `${lines.join('\n')}\n`;
}
