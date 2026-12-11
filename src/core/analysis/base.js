// Base address detection (D110): which CPU address the data starts at. Relative calls and the code after a
// return do not depend on the base; absolute addresses do. So:
//   1. in the code blocks (code map), every aligned offset is decoded at two addresses: a call whose target
//      moves with the address is relative (its target offset is a function start), one whose target stays is
//      absolute (an address); the offset after a return is a likely function start too;
//   2. 32-bit CPUs: aligned words of the data that repeat are likely addresses too (literal pools, tables);
//   3. each of the most used absolute addresses votes for base = address - function start, for every start;
//   4. the best voted bases are scored on every absolute address: how many land on a function start.
// No DOM.

import { cpuById } from '../disasm/index.js';
import { computeCodeMap, CODE_YES, CODE_WEAK } from './codemap.js';
import { hasCodeScore } from '../regularity.js';

const TOP_ADDRESSES = 2000; // absolute addresses that vote (the most used; calls into a BIOS outside the data
                            // vote for nothing in particular, calls inside it all for the right base)
const MAX_STARTS = 5000;    // function starts that take part in the vote (evenly sampled)
const RESCORE = 64;         // best voted bases scored on every address
const CANDIDATES = 8;

/**
 * A typical function prologue (it saves the return address or makes a frame): a function start whatever
 * calls it — through pointers too, where "after a return" fails (code after a literal pool). By the decoders'
 * text: ARM / Thumb push {…, lr}, 68000 link / movem.l …,-(sp), MIPS / RISC-V stack frame, SH sts.l pr,@-r15,
 * AArch64 stp x29, x30, [sp, #-…]!, PowerPC stwu r1, -…(r1).
 */
function prologue(id, r) {
  const { mn, ops = '' } = r;
  if (/^(arm|thumb)/.test(id)) return (/^push/.test(mn) || /^stm(db|fd)/.test(mn)) && /\blr\b/.test(ops);
  if (id === '68000') return mn === 'link' || (/^movem\.l$/.test(mn) && ops.endsWith(',-(sp)'));
  if (id.startsWith('mips')) return /^(addiu|daddiu)$/.test(mn) && ops.startsWith('$sp, $sp, -');
  if (id.startsWith('riscv')) return /^(c\.)?addi(16sp)?$/.test(mn) && /^sp, (sp, )?-/.test(ops);
  if (id.startsWith('sh')) return mn === 'sts.l' && ops === 'pr,@-r15';
  if (id === 'a64') return mn === 'stp' && /^x29, x30, \[sp, #-/.test(ops);
  // the EABI stack frame (D218); Sega's Model 3 code makes it with addi (D222)
  if (id.startsWith('ppc')) return (mn === 'stwu' && /^r1, -0x[0-9A-F]+\(r1\)$/.test(ops)) || (mn === 'addi' && /^r1, r1, -0x/.test(ops));
  return false;
}

/**
 * Candidate bases, best first: [{ base, hits, total, inside }]: of `total` distinct absolute addresses (calls,
 * and repeated words on 32-bit CPUs), `hits` land on a function start and `inside` inside the data at that base.
 * `opts.map`: a code map of this data and CPU (computed when missing and the CPU has a Code score).
 */
export function detectBase(whole, cpuId, opts = {}) {
  const cpu = cpuById(cpuId);
  if (cpu.map || whole.length < 64) return []; // a fixed memory map (SNES LoROM / HiROM)
  const space = cpu.addrMask >= 0xffffffff ? 2 ** 32 : cpu.addrMask + 1;
  // more data than the CPU sees at once (a banked cartridge): the start of it, as the CPU sees it at boot
  const data = whole.length > space ? whole.subarray(0, space) : whole;
  const n = data.length;
  // two decoding addresses inside the CPU's space
  const pcA = Math.min(0x1000, Math.max(0, space - n - 0x2000));
  const pcB = pcA + 0x1000 + (space > 0x10000 ? 0x10000 : 0);
  const starts = new Set();            // offsets: after a return, relative call targets
  const abs = new Map();               // absolute address -> uses
  const literals = new Set();          // 32-bit CPUs: words read by PC-relative loads (D110)
  const formed = cpuId.startsWith('ppc') ? new Set() : null; // PowerPC: addresses lis + addi / ori form (D218)
  const wide = cpu.addrDigits >= 8;
  const be = cpu.endian === 'be';
  const arm = !!(cpu.modes?.thumb || cpu.modes?.arm);
  // the CPU and its other instruction sets (ARM <-> Thumb), each in the blocks its own code map calls code
  for (const sc of [cpu, ...Object.values(cpu.modes ?? {}).map((id) => cpuById(id))]) {
    const map = sc === cpu && opts.map && data === whole ? opts.map : hasCodeScore(sc.id) ? computeCodeMap(data, sc.id) : null;
    const inCode = (o) => {
      if (!map) return true;
      const k = map.cls[Math.floor(o / map.blockBytes)];
      return k === CODE_YES || k === CODE_WEAK;
    };
    const ctx = () => (sc.newContext ? sc.newContext() : undefined);
    for (let i = 0; i < n; i += sc.align) {
      if (!inCode(i)) continue;
      const a = sc.decode(data, i, pcA + i, ctx());
      if (a.invalid) continue;
      if (prologue(sc.id, a)) starts.add(i);
      if (a.kind === 'return') {
        const next = i + (a.len || sc.align);
        if (next < n && data[next] !== data[next - 1]) starts.add(next);
        continue;
      }
      if (a.kind === 'data' && a.target !== undefined && wide) {
        // a PC-relative literal (ldr rX,[pc,#], mov.l @(disp,pc)): the word there is likely an address
        const b = sc.decode(data, i, pcB + i, ctx());
        // an absolute address formed in the code (PowerPC lis + addi / ori, D218): function pointers among them
        if (b.target === a.target) {
          if (formed && a.formed && a.target % cpu.align === 0 && a.target >= 0x100) formed.add(a.target);
          continue;
        }
        const at = a.target - pcA;
        if (b.target - a.target !== pcB - pcA || at < 0 || at + 4 > n || at % 4) continue;
        const v = be ? ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0
          : (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;
        if (v < 0x100 || v === 0xffffffff) continue;
        if (arm) { if (v & 1) literals.add(v - 1); } // Thumb code addresses (odd); even ones are mostly data
        else if (v % cpu.align === 0) literals.add(v);
        continue;
      }
      if (a.kind !== 'call' || a.target === undefined || a.switchTo) continue;
      const b = sc.decode(data, i, pcB + i, ctx());
      if (b.target === undefined) continue;
      if (b.target - a.target === pcB - pcA) { // relative: a function start at that offset
        const t = a.target - pcA;
        if (t >= 0 && t < n) starts.add(t);
      } else if (b.target === a.target) {
        abs.set(a.target, (abs.get(a.target) ?? 0) + 1);
      }
    }
  }
  // 32-bit CPUs: aligned words that could be code addresses (literal pools, pointer tables). Addresses of
  // the data cluster in one window of its size; the densest window of distinct values is taken (graphics and
  // numbers spread over the whole range). ARM / Thumb: odd words only (Thumb code addresses).
  // the calls' addresses, most used first, are the first voting group; the literals the second
  const groups = [[...abs].sort((x, y) => y[1] - x[1]).map(([a]) => a)];
  if (literals.size) {
    groups.push([...literals]);
    for (const a of literals) abs.set(a, (abs.get(a) ?? 0) + 1);
  }
  if (formed?.size) {
    groups.push([...formed]);
    for (const a of formed) abs.set(a, (abs.get(a) ?? 0) + 1);
  }
  if (!abs.size || !starts.size) return [];
  let startList = [...starts];
  if (startList.length > MAX_STARTS) {
    const step = startList.length / MAX_STARTS;
    startList = Array.from({ length: MAX_STARTS }, (_, k) => startList[Math.floor(k * step)]);
  }
  // each group of addresses (the calls, each window of words) votes on its own and brings its best bases: a
  // dense window of numbers must not drown the few real pointers of another window. A 32-bit image starts at a
  // multiple of 16 at least: only (address, start) pairs that give such a base vote (starts bucketed by s % 16)
  const g = cpu.addrDigits >= 8 ? 16 : 1;
  const buckets = Array.from({ length: g }, () => []);
  for (const s of startList) buckets[s % g].push(s);
  const candidates = new Set();
  for (const group of groups) {
    const votes = new Map();
    for (const a of group.slice(0, TOP_ADDRESSES)) {
      for (const s of buckets[a % g]) {
        const base = a - s;
        if (base < 0 || base + n > space) continue;
        votes.set(base, (votes.get(base) ?? 0) + 1);
      }
    }
    for (const [base] of [...votes].sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, RESCORE / 4)) candidates.add(base);
  }
  const total = abs.size;
  const out = [...candidates].filter((base) => base % g === 0).map((base) => {
    let hits = 0;
    let inside = 0;
    for (const [a] of abs) {
      const o = a - base;
      if (o < 0 || o >= n) continue;
      inside++;
      if (starts.has(o)) hits++;
    }
    // hits above chance: an address inside the data lands on a start with probability starts / n
    const expect = (inside * starts.size) / n;
    const score = (hits - expect) / Math.sqrt(expect + 1);
    return { base, hits, total, inside, score };
  });
  out.sort((x, y) => y.score - x.score || x.base - y.base);
  return out.slice(0, CANDIDATES);
}
