// CPU cards (D215): a short card of each CPU — its registers and their roles, the size of its words and addresses,
// where it starts, what trips a reader of its code, the habits of the programs written for it, the syntax romtopsy
// shows and the manual the facts come from. Opened with the ⓘ button beside the CPU picker of the Disasm page.
//
// One card per family of the picker's catalog (core/disasm/catalog.js), in a module of its own. A card:
//   variants   [[key, label, [cpu ids]], …] — the switch at its top (none: one variant); the card opens on the
//              variant of the CPU in use
//   name, bits, intro
//   registers  [{ name, size, role, only? }] or [name, size, role]; registersNote
//   flags      [[name, under]] — the bits of the flag register, left to right; flagsNote
//   short      [[term, text]]                    ("In short")
//   memory     [[address, text]]; memoryNote     ("Memory and start")
//   watch      [text]                            ("Watch out")
//   habits     { title, items: [text] }          (the programs, not the chip: "In EEC programs")
//   syntax     [line]; syntaxNote
//   source     text
// Any text (or a whole row) may differ by variant: { key: value, …, '*': the others } — the card shows the value of
// the chosen variant and marks it, the others in its tooltip. `only: [keys]` keeps a row to some variants. Texts
// take `code`, **bold** and *italic*.

import eec from './eec.js';
import z80 from './z80.js';
import sm83 from './sm83.js';
import x86 from './x86.js';
import c166 from './c166.js';
import tlcs900h from './tlcs900h.js';
import v810 from './v810.js';
import tricore from './tricore.js';
import m6502 from './m6502.js';
import g65816 from './g65816.js';
import m68000 from './m68000.js';
import m6809 from './m6809.js';
import i8080 from './i8080.js';
import arm from './arm.js';
import sh from './sh.js';
import mips from './mips.js';
import riscv from './riscv.js';
import mcs48 from './mcs48.js';
import mcs51 from './mcs51.js';
import upd7810 from './upd7810.js';
import tms9900 from './tms9900.js';
import tms320 from './tms320.js';
import h8 from './h8.js';
import sm8500 from './sm8500.js';
import e132xs from './e132xs.js';
import transputer from './transputer.js';
import gsu from './gsu.js';
import cx4 from './cx4.js';
import upd77c25 from './upd77c25.js';
import ppc from './ppc.js';

export const CARDS = Object.freeze([eec, z80, sm83, x86, c166, tlcs900h, v810, tricore, m6502, g65816, m68000, m6809, i8080, arm, sh, mips, ppc, riscv,
  mcs48, mcs51, upd7810, tms9900, tms320, h8, sm8500, e132xs, transputer, gsu, cx4, upd77c25]);

/** The variant keys of a card ('*' for a card without variants). */
export const keysOf = (card) => (card.variants?.length ? card.variants.map(([k]) => k) : ['*']);

const BY_CPU = new Map();
for (const card of CARDS) {
  for (const [key, , cpus] of card.variants ?? [['*', '', card.cpus ?? []]]) for (const id of cpus) BY_CPU.set(id, { card, key });
}

/** { card, key } of a CPU id (the card of its family and the variant it is), or null when it has no card yet. */
export const cardFor = (cpuId) => BY_CPU.get(cpuId) ?? null;

/** A value for variant `key`: a plain value, or { key: …, '*': … } (undefined: not for this variant). */
export function pick(v, key) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.prototype.hasOwnProperty.call(v, key) ? v[key] : v['*'];
}

/** Whether v differs by variant (an object of values per key). */
export const varies = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
