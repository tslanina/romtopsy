// Code flow analysis (D107): recursive descent from entry points through the decoders' kinds and targets.
//   branch: both ways; jump: the target only; call: the target and on; return / stop / jump without a known
//   target: the path ends. A delay slot (MIPS, SH, Hyperstone delayed branches: cpu.delayed(r)) is code too.
//   A known target that changes the instruction set (ARM BLX: r.switchTo) is traced with the other decoder;
//   a decoding context (65C816 M / X) travels along each path.
// Result: per byte flags (instruction start, code, referenced as data, path ended in an invalid encoding), the
// CPU of instructions decoded with another one, labels with a kind (entry > sub > loc > data), references
// target <- source. Runs in slices (a job, as the code map) and is cached per data, CPU, base and entries. No DOM.

import { cpuById, readVector, offOf, pcOf, reachOf } from '../disasm/index.js';
import { resolveIndirect, HISTORY } from './indirect.js';
import { mapAddress, findCopies, copiesSupported } from './symbolic.js';

const SEED_MAX_BYTES = 8 << 20; // the call scan (D109) only for data up to this size
const SEED_REFS = 3;            // distinct call sites a seeded function needs at least
const SEED_CAP = 24;            // call sites counted per target

/** Smallest k >= SEED_REFS with targets x P(Poisson(lambda) >= k) < 0.5 (capped at SEED_CAP). */
export function seedThreshold(lambda, targets) {
  let term = Math.exp(-lambda); // P(X = 0)
  let below = 0;                // P(X < k)
  for (let k = 0; k < SEED_CAP; k++) {
    if (k >= SEED_REFS && targets * (1 - below) < 0.5) return k;
    below += term;
    term *= lambda / (k + 1);
  }
  return SEED_CAP;
}

/** 16 equal bytes of 0x00 / 0xFF at o: fill, where a path stops (it decodes as code on some CPUs, D109). */
const fillAt = (data, o) => {
  const b = data[o];
  if ((b !== 0 && b !== 0xff) || o + 16 > data.length) return false;
  for (let k = 1; k < 16; k++) if (data[o + k] !== b) return false;
  return true;
};

import { F_START, F_CODE, F_DATA, F_BAD, F_USER, L_DATA, L_LOC, L_SUB, L_ENTRY } from './flowflags.js';
import { createTablesJob } from './tables.js';
import { callEffect } from './eec-args.js';
import { eecCalibration } from './maps-eec.js';
import { createScorer, hasCodeScore } from '../regularity.js';

export { F_START, F_CODE, F_DATA, F_BAD, F_USER, L_DATA, L_LOC, L_SUB, L_ENTRY };
const PREFIX = { [L_DATA]: 'data_', [L_LOC]: 'loc_', [L_SUB]: 'sub_' };

const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');

/** A label from a vector name: "Reset (0xFFFFFFF0)" -> "reset", "Boot from ROM (0x7FFFFFFE): jump" -> "boot_from_rom". */
export const vectorLabel = (name) => name.replace(/\(.*$/, '').replace(/:.*$/, '').trim().toLowerCase()
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'entry';

/**
 * Entry points: the CPU's vectors (a pointer or a fixed address: its target; a jump instruction: the
 * instruction itself, the jump is traced from there) and the user's offsets. [{ off, name?, weak? }]
 * A fixed address other than reset (Z80 RST n / NMI, Hyperstone traps) is only where code would be if the program
 * used it: weak, traced after everything else and dropped when it falls inside known code (the operand of a jp
 * across 0x0008, D107).
 */
export function flowEntries(cpu, data, base, user = []) {
  const out = [];
  for (const v of cpu.vectors()) {
    if (v.data) continue;
    const value = readVector(cpu, data, base, v);
    if (value === null) continue;
    const off = v.insn ? (v.rel !== undefined ? v.rel : offOf(cpu, base, v.at)) : offOf(cpu, base, value);
    const weak = v.target !== undefined && !/reset/i.test(v.name);
    if (off >= 0 && off < data.length && off % cpu.align === 0) out.push({ off, name: vectorLabel(v.name), ...(weak ? { weak } : {}) });
  }
  // entries the CPU module finds itself (boot code it knows, e.g. TriCore movh.a / lea / ji, ST20 ldc; gcall)
  for (const e of cpu.entries?.(data, base) ?? []) if (e.off >= 0 && e.off < data.length) out.push(e);
  for (const off of user) if (off >= 0 && off < data.length) out.push({ off: off - (off % cpu.align) });
  return out;
}

/**
 * A flow job: step(maxInstructions) traces more and returns true when done.
 * flow: { cpu, base, flags: Uint8Array, labels: Map(off -> { kind, name? }), refs: Map(off -> [{ from, kind }]),
 *         modeAt: Map(off -> cpu id), ctxAt: Map(off -> context), instructions, codeBytes, bad, done }
 */
export function createFlowJob(data, cpuId, base, entries, opts = {}) {
  const cpu = cpuById(cpuId);
  const n = data.length;
  const flags = new Uint8Array(n);
  const labels = new Map();
  const refs = new Map();
  const modeAt = new Map();
  const ctxAt = new Map();
  // resolved: indirect jump / call offset -> { kind, targets: [off] } (D109); items: table entry offset ->
  // { size, to: target offset or -1 } (shown as data rows)
  const resolved = new Map();
  const items = new Map();
  // targets count only up to where the addresses reach (D126: an MSX MegaROM's other banks are not at 0xC000+)
  const reach = reachOf(cpu, data, base);
  // D158: copies of the data the code makes in RAM ({ src, dst, len }, from a first pass): a target in a copy is
  // the code at its source; and the mirrors of the memory map (V810)
  const copies = opts.copies ?? [];
  const flow = { cpu: cpu.id, base, flags, labels, refs, modeAt, ctxAt, resolved, items, reach, copies, instructions: 0, codeBytes: 0, bad: 0, seeded: 0, fromTables: 0, fromConstants: 0, done: false, version: 0 };
  if (opts.eecCalib) flow.eecCalib = opts.eecCalib; // D214
  const toOff = (tc, addr) => {
    if (!Number.isFinite(addr)) return -1; // a table entry with no target
    const o = offOf(tc, base, addr);
    if ((o >= 0 && o < reach) || tc.id !== 'v810') return o;
    const m = mapAddress(copies, tc, base, reach, addr);
    return m >= 0 ? m : o;
  };
  const work = []; // [off, cpu, ctx]
  const weakWork = []; // weak entries [off, name], after everything else
  for (const [a, b] of opts.dataRanges ?? []) flags.fill(F_USER, Math.max(0, a), Math.min(n, b)); // D111
  let seedPos = n <= SEED_MAX_BYTES && opts.seed !== false ? 0 : -1; // the scan for functions called from many places (-1: done / off)
  const seedRefs = new Map(); // target offset -> Set of call contexts
  // the decoders the scan uses: the CPU and its other instruction sets (ARM: Thumb, Thumb: ARM)
  const seedCpus = [cpu, ...Object.values(cpu.modes ?? {}).map((id) => cpuById(id))];
  const seedCalls = seedCpus.map(() => 0); // distinct call sites counted per decoder
  const newCtx = (c) => (c.newContext ? c.newContext() : undefined);
  const label = (off, kind, name) => {
    const l = labels.get(off);
    if (!l || l.kind < kind) labels.set(off, name ? { kind, name } : { kind });
  };
  const ref = (to, from, kind) => {
    let list = refs.get(to);
    if (!list) { list = []; refs.set(to, list); }
    if (list.length < 4096) list.push({ from, kind });
  };
  for (const e of entries) {
    if (e.weak) { weakWork.push([e.off, e.name]); continue; }
    label(e.off, e.name ? L_ENTRY : L_SUB, e.name);
    work.push([e.off, cpu, newCtx(cpu)]);
  }
  weakWork.reverse(); // popped in their order

  /** whether the first instruction at a weak entry is invalid or runs into known code (then it is not used) */
  function weakUnusable(o, c = cpu) {
    if (fillAt(data, o) || flags[o] & F_USER) return true;
    const r = c.decode(data, o, pcOf(c, base, o), newCtx(c));
    const len = r.len || c.align;
    if (r.invalid || o + len > n) return true;
    for (let k = 1; k < len; k++) if (flags[o + k] & F_START) return true;
    return false;
  }

  /**
   * Functions called from SEED_REFS places or more (D109): every aligned offset decoded, its known call targets
   * counted by the surroundings of the call (repeated data — the same bytes around the same call — counts once),
   * only calls from far away (short calls of random bytes meet by chance). When the scan ends, the targets
   * become weak entries. Returns the work done in instruction units.
   */
  function seedScan(budget) {
    const far = Math.min(4096, n >> 4);
    const from = seedPos;
    const end = Math.min(n, seedPos + budget);
    seedCpus.forEach((sc, ci) => {
      for (let i = from + ((sc.align - (from % sc.align)) % sc.align); i < end; i += sc.align) {
        if (flags[i] & (F_DATA | F_USER)) continue;
        const r = sc.decode(data, i, pcOf(sc, base, i), newCtx(sc));
        if (r.kind !== 'call' || r.target === undefined || r.invalid || r.switchTo) continue;
        const to = toOff(sc, r.target);
        if (to < 0 || to >= reach || Math.abs(to - i) < far || to % sc.align) continue;
        const key = to * seedCpus.length + ci;
        let set = seedRefs.get(key);
        if (set && set.size >= SEED_CAP) continue;
        let h = 0x811c9dc5;
        for (let k = -4; k < (r.len || 1) + 4; k++) h = Math.imul(h ^ (data[i + k] ?? 0x100), 16777619);
        if (!set) { set = new Set(); seedRefs.set(key, set); }
        const before = set.size;
        set.add(h);
        if (set.size > before) seedCalls[ci]++;
      }
    });
    seedPos = end;
    if (seedPos >= n) {
      // how many calls a target needs so that chance alone (calls spread evenly over every possible target:
      // the data or the CPU's address space, e.g. 64 KB for a Z80) is expected to give less than one false
      // function
      const need = seedCpus.map((sc, ci) => {
        const space = Math.min(n, sc.addrMask >= 0xffffffff ? n : sc.addrMask + 1);
        const targets = Math.max(1, space / sc.align);
        return seedThreshold(seedCalls[ci] / targets, targets);
      });
      for (const [key, set] of seedRefs) {
        const ci = key % seedCpus.length;
        const to = (key - ci) / seedCpus.length;
        if (set.size >= need[ci] && !(flags[to] & F_CODE)) weakWork.push([to, undefined, seedCpus[ci]]);
      }
      flow.seedNeed = need;
      seedRefs.clear();
      seedPos = -1;
    }
    return Math.ceil((end - from) / 8) + 1;
  }

  /** whether a resolved target can start an instruction: known, or decoding validly without overlapping code */
  function validStart(o, c) {
    if (flags[o] & F_START) return true;
    if (flags[o] & (F_CODE | F_USER)) return false;
    const r = c.decode(data, o, pcOf(c, base, o), newCtx(c));
    const len = r.len || c.align;
    if (r.invalid || o + len > n) return false;
    for (let k = 1; k < len; k++) if (flags[o + k] & F_START) return false;
    return true;
  }

  /** an indirect jump / call with its targets (and a jump table) resolved (D109) */
  function takeResolved(o, c, ctx, res) {
    const kind = res.kind === 'call' ? 'call' : 'jump';
    const offs = res.targets.map((t) => {
      const tc = t.cpu ? cpuById(t.cpu) : c;
      const to = toOff(tc, t.pc);
      return { to, tc, ok: to >= 0 && to < reach && to % tc.align === 0 && validStart(to, tc) };
    });
    const list = [];
    for (const { to, tc, ok } of offs) {
      if (!ok) continue;
      ref(to, o, kind);
      label(to, kind === 'call' ? L_SUB : L_LOC);
      work.push([to, tc, ctx ? { ...ctx } : newCtx(tc)]);
      if (!list.includes(to)) list.push(to);
    }
    if (list.length) resolved.set(o, { kind, targets: list });
    if (res.table) {
      const { off: t0, size, count } = res.table;
      for (let i = 0; i < count; i++) {
        const at = t0 + i * size;
        if (flags[at] & F_CODE) break;
        items.set(at, { size, to: offs[i]?.ok ? offs[i].to : -1 });
        for (let k = 0; k < size; k++) flags[at + k] |= F_DATA;
      }
      ref(t0, o, 'data');
      label(t0, L_DATA);
    }
  }

  /** traces one path from `start`; returns the number of instructions decoded */
  function path(start, c, ctx) {
    let o = start;
    let count = 0;
    let slotLeft = -1; // instructions left after a delayed jump / return (its delay slot)
    const hist = []; // the straight run of instructions before the current one (indirect targets, D109)
    for (;;) {
      if (slotLeft === 0) break;
      if (o < 0 || o >= n) break;
      if (flags[o] & F_START) break; // traced already
      if (flags[o] & F_CODE) { flags[o] |= F_BAD; flow.bad++; break; } // inside another instruction
      if (flags[o] & F_USER || fillAt(data, o)) break;
      const pc = pcOf(c, base, o);
      const r = c.decode(data, o, pc, ctx);
      const len = r.len || c.align;
      if (r.invalid || o + len > n) { flags[o] |= F_BAD; flow.bad++; break; }
      let overlap = false;
      for (let k = 1; k < len; k++) if (flags[o + k] & F_START) overlap = true;
      if (overlap) { flags[o] |= F_BAD; flow.bad++; break; }
      let user = false; // an instruction running into the user's data: the path ends before it
      for (let k = 1; k < len; k++) if (flags[o + k] & F_USER) user = true;
      if (user) break;
      flags[o] |= F_START;
      for (let k = 0; k < len; k++) flags[o + k] |= F_CODE;
      if (c !== cpu) modeAt.set(o, c.id);
      if (ctx) ctxAt.set(o, { ...ctx });
      count++;
      flow.instructions++;
      flow.codeBytes += len;
      const res = r.kind === 'jump' || r.kind === 'call' || r.kind === 'data' ? resolveIndirect(c, r, o, hist, data, base, flow) : null;
      if (res) {
        if (r.kind === 'data' && r.target !== undefined) { // the literal of ldr pc stays a data reference
          const t = toOff(c, r.target);
          if (t >= 0 && t < reach) { ref(t, o, 'data'); flags[t] |= F_DATA; label(t, L_DATA); }
        }
        takeResolved(o, c, ctx, res);
      } else if (r.target !== undefined && r.kind) {
        const tc = r.switchTo && c.modes?.[r.switchTo] ? cpuById(c.modes[r.switchTo]) : c;
        const t = toOff(tc, r.target);
        if (t >= 0 && t < reach) {
          if (r.kind === 'data') {
            ref(t, o, 'data');
            flags[t] |= F_DATA;
            label(t, L_DATA);
          } else {
            ref(t, o, r.kind);
            label(t, r.kind === 'call' ? L_SUB : L_LOC);
            if (t % tc.align === 0) work.push([t, tc, ctx ? { ...ctx } : newCtx(tc)]);
          }
        }
      }
      hist.push({ r, off: o, pc, data, base });
      if (hist.length > HISTORY) hist.shift();
      if (slotLeft > 0) slotLeft--;
      const ends = r.kind === 'jump' || r.kind === 'return' || r.kind === 'stop' || !!res?.ends;
      if (ends) {
        if (c.delayed?.(r)) slotLeft = 1;
        else break;
      }
      // D213: Ford 8061 / 8065 calls followed by inline arguments (or helpers that do not return to the call)
      if (r.kind === 'call' && r.target !== undefined && c.id.startsWith('eec')) {
        const eff = callEffect(c, data, base, (v) => toOff(c, v), (off) => pcOf(c, base, off), o, r);
        if (eff?.noReturn) break;
        if (eff?.skip) {
          const a = o + len;
          let clash = false;
          for (let k = 0; k < eff.skip; k++) if (a + k >= n || flags[a + k] & F_CODE) clash = true;
          if (!clash) {
            for (let k = 0; k < eff.skip; k++) flags[a + k] |= F_DATA;
            items.set(a, { size: eff.skip, args: true });
            o += len + eff.skip;
            continue;
          }
        }
      }
      o += len;
    }
    return count;
  }

  return {
    flow,
    step(maxInstructions = 20000) {
      let done = 0;
      while (done < maxInstructions) {
        if (!work.length && !weakWork.length) {
          if (seedPos < 0) break;
          done += seedScan(maxInstructions * 8); // then the functions called from many places, as weak entries
          continue;
        }
        if (!work.length) {
          // a weak entry: only where no known instruction covers it (at a known start it just gets its name)
          const [o, name, wc = cpu, from, loc, constant] = weakWork.pop();
          if (flags[o] & F_CODE && !(flags[o] & F_START)) continue;
          if (!(flags[o] & F_START) && weakUnusable(o, wc)) continue;
          if (name) label(o, L_ENTRY, name);
          else {
            label(o, loc ? L_LOC : L_SUB); // D166: the cases of a switch are places, not functions
            if (from !== undefined) { ref(o, from, 'data'); if (!(flags[o] & F_START)) { if (constant) flow.fromConstants++; else flow.fromTables++; } } // D166, D170
            else if (!(flags[o] & F_START)) flow.seeded++;
          }
          work.push([o, wc, newCtx(wc)]);
        }
        const [o, c, ctx] = work.pop();
        done += path(o, c, ctx) + 1;
      }
      flow.version++;
      flow.done = work.length === 0 && weakWork.length === 0 && seedPos < 0;
      return flow.done;
    },
    /** D166: more weak entries for a finished flow — [{ off, cpu, from (the table entry that points there) }]. */
    addEntries(list) {
      for (let i = list.length - 1; i >= 0; i--) weakWork.push([list[i].off, undefined, list[i].cpu, list[i].from, list[i].loc, list[i].constant]);
      if (list.length) flow.done = false;
    },
  };
}

// ---- D166: the targets of tables of code addresses as entries ----

const PTR_ROUNDS = 10;  // table searches after the flow (each may find tables and constants in the code the last one added)
const PTR_AHEAD = 8;    // instructions after a read of the table looked at for an indirect jump / call
const PTR_PROBE = 12;   // instructions a target has to decode to (unless a jump or known code comes first)
const SWITCH_SPAN = 0x8000; // the cases of a switch: at most this far from the instruction that reads the table

/**
 * The entries a finished flow gets from its tables of addresses: the targets of a table that holds code
 * addresses — some of its targets are known code already (and none points into an instruction or at data
 * the code reads), or the code that reads it jumps or calls through a register a few instructions on (also
 * through a stub of one indirect jump: GCC's _call_via_r3) — that are not code yet and decode there.
 */
export function pointerEntries(flow, data, tables) {
  const cpu = cpuById(flow.cpu);
  const fam = familyOf(cpu.id);
  const { flags, base } = flow;
  const reach = flow.reach ?? data.length;
  const decodeAt = (o, c = flow.modeAt.has(o) ? cpuById(flow.modeAt.get(o)) : cpu) => c.decode(data, o, pcOf(c, base, o), flow.ctxAt.get(o) ? { ...flow.ctxAt.get(o) } : c.newContext?.());
  const toOff = (c, a) => {
    const o = offOf(c, base, a);
    if (o >= 0 && o < reach) return o;
    const m = flow.copies?.length || c.id === 'v810' ? mapAddress(flow.copies ?? [], c, base, reach, a) : -1;
    return m >= 0 ? m : -1;
  };
  // the instruction set of a target: ARM / Thumb by bit 0 of the address
  const armish = cpu.modes && (cpu.modes.thumb || cpu.modes.arm);
  const thumbCpu = cpu.modes?.thumb ? cpuById(cpu.modes.thumb) : cpu.id.startsWith('thumb') ? cpu : null;
  const indirect = (r) => (r.kind === 'jump' || r.kind === 'call') && r.target === undefined;

  /**
   * an indirect jump ('jump': a switch, the targets are places in a function) or call ('call': the targets are
   * functions) within PTR_AHEAD traced instructions after `from`, else null
   */
  function jumpsAfter(from, tOff) {
    let o = from;
    for (let k = 0; k < PTR_AHEAD && o >= 0 && o < flags.length && flags[o] & F_START; k++) {
      // a read of another table first: the jump is that one's (Wonder Boy reads two tables, then jp (hl))
      if (k && readerOf.has(o) && readerOf.get(o) !== tOff) return null;
      const c = flow.modeAt.has(o) ? cpuById(flow.modeAt.get(o)) : cpu;
      const r = decodeAt(o, c);
      if (k && indirect(r)) return r.kind;
      if (k && r.kind === 'call' && r.target !== undefined) { // a stub: bl _call_via_r3 → bx r3
        const tc = r.switchTo && c.modes?.[r.switchTo] ? cpuById(c.modes[r.switchTo]) : c;
        const t = toOff(tc, r.target);
        if (t >= 0 && flags[t] & F_START && indirect(decodeAt(t))) return 'call';
      }
      if (k && (r.kind === 'jump' || r.kind === 'return' || r.kind === 'stop')) return null;
      o += r.len || c.align;
    }
    return null;
  }

  /**
   * whether code could start at o: straight on, PTR_PROBE instructions (or up to a jump, a return or known code)
   * decode, none inside known code, data the user marked, fill or past the end
   */
  function probe(o, c) {
    if (flags[o] & (F_CODE | F_USER | F_DATA)) return false;
    const ctx = c.newContext?.();
    for (let k = 0; k < PTR_PROBE; k++) {
      if (o >= flags.length) return false;
      if (flags[o] & F_START) return true;
      if (flags[o] & (F_CODE | F_USER) || fillAt(data, o)) return false;
      const r = c.decode(data, o, pcOf(c, base, o), ctx);
      const len = r.len || c.align;
      if (r.invalid || o + len > flags.length) return false;
      for (let j = 1; j < len; j++) if (flags[o + j] & F_START) return false;
      if (r.kind === 'jump' || r.kind === 'return' || r.kind === 'stop') return true;
      o += len;
    }
    return true;
  }

  const out = [];
  const seen = new Set();
  const addrW = cpu.addrMask <= 0xffff || cpu.id.startsWith('g65816') ? 2 : 4;
  // the instruction that reads a table -> the table (its owner, for the other bytes and fields of it)
  const readerOf = new Map();
  for (const t of tables) for (const r of t.refs) if (!readerOf.has(r.from)) readerOf.set(r.from, t.part ? t.owner : t.off);
  for (const t of tables) {
    if (t.part || t.count < 2) continue;
    // the class "addresses" needs half of the values on known code or data; a table of routines nothing reached
    // yet is only words as wide as an address — enough when the code jumps or calls through what it reads
    const how = t.refs.map((rf) => jumpsAfter(rf.from, t.off)).find(Boolean) ?? null;
    const wordsOfAddr = (t.width === addrW || (t.pair && !t.part)) && !t.signed && !t.float && t.kind !== 'text';
    if (t.kind !== 'pointers' && !(wordsOfAddr && how)) continue;
    // an even address: the instruction set of the code that reads the table (a Thumb switch of GCC jumps with
    // mov pc, which keeps it; only bit 0 set says Thumb for sure)
    const reader = t.refs[0] && flow.modeAt.has(t.refs[0].from) ? cpuById(flow.modeAt.get(t.refs[0].from)) : cpu;
    const targets = [];
    for (let i = 0; i < Math.min(t.count, 4096); i++) {
      let v;
      const at = t.off + i * t.stride;
      if (t.pair) v = (data[t.pair.lo + i] | (data[t.pair.hi + i] << 8)) + (t.pair.rts ? 1 : 0);
      else {
        if (at + t.width > data.length) break;
        v = 0;
        for (let k = 0; k < t.width; k++) v = v * 256 + data[at + (t.be ? k : t.width - 1 - k)];
        if (t.width <= 2 && cpu.addrMask > 0xffff) v += t.addr - (t.addr & 0xffff); // a bank of the table
      }
      if (!v) continue; // a slot with no routine
      let c = cpu;
      if (armish || thumbCpu) {
        if (v & 1) { if (!thumbCpu) continue; c = thumbCpu; v &= ~1; } else c = reader;
      }
      const o = toOff(c, v >>> 0);
      targets.push({ o, c, from: t.pair ? t.pair.lo + i : at });
    }
    // a table with no bound in the code runs up to what follows it: its entries end at the first that is not a
    // place code could start (data pointers with bit 0 set look like Thumb code)
    const valid = [];
    // the cases of a switch are in the function that jumps: near its reader (a weak count runs on into words of
    // whatever follows, and Thumb decodes most of them — Finding Nemo)
    const near = (o) => how !== 'jump' || t.refs.some((rf) => Math.abs(o - rf.from) <= SWITCH_SPAN);
    for (const x of targets) {
      // D172: a table of functions (not a switch), on a CPU with known prologues: each target a function start
      const fn = how !== 'jump' && fam;
      const ok = x.o >= 0 && x.o % x.c.align === 0 && near(x.o) && (flags[x.o] & F_START
        || (fam === 'eec' ? eecCodeAt(flow, data, x.o, x.c) : fn ? functionStart(flow, data, x.o, x.c, fam) : probe(x.o, x.c)));
      // (any table: a bound in the code can be wider than the switch — and 8 bits, 64 for Choplifter's 12 cases; a
      // stray first value is skipped)
      if (ok) valid.push(x); else if (valid.length) break;
    }
    if (!valid.length) continue;
    const known = valid.filter((x) => flags[x.o] & F_START).length;
    const inside = valid.filter((x) => flags[x.o] & F_CODE && !(flags[x.o] & F_START)).length;
    const asData = valid.filter((x) => flags[x.o] & F_DATA && !(flags[x.o] & F_START)).length;
    // known code: two targets at least and a quarter of them, none into an instruction or at data the code reads
    // (one hit by chance made Wonder Boy's pointers to data structures code)
    const code = (known >= 2 && known >= valid.length / 4 && inside === 0 && asData === 0) || how;
    if (!code) continue;
    for (const x of valid) {
      if (flags[x.o] & (F_CODE | F_USER | F_DATA) || seen.has(x.o)) continue;
      seen.add(x.o);
      out.push({ off: x.o, cpu: x.c, from: x.from, loc: how === 'jump' });
    }
  }
  return out;
}

// ---- D170: code addresses as constants ----

const CONST_PROBE = 24; // straight-line instructions a target may take to show it is a function
const LEAF = 6;         // a function with no prologue: its return within this many instructions, no branch before
const LITERAL_LOAD = /^(ldr(eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le|al)?(\.w)?|mov\.l)$/; // a word from a literal pool
const PROLOGUE = {
  arm: (r) => /^(push|stmdb|stmfd)/.test(r.mn) && /\blr\b/.test(r.ops ?? ''),
  m68k: (r) => /^link/.test(r.mn) || (/^movem/.test(r.mn) && /-\((a7|sp)\)/.test(r.ops ?? '')),
  sh: (r) => /pr,\s*@-r15/.test(r.ops ?? '') || (r.mn === 'mov.l' && /r14,\s*@-r15/.test(r.ops ?? '')),
  // D172: V810 (GCC): the stack pointer r3 lowered, or the link register r31 saved on it
  v810: (r) => ((r.mn === 'add' || r.mn === 'addi') && /^-[^,]+,( r3,)? r3$/.test(r.ops ?? '')) || (r.mn === 'st.w' && /^r31, .*\[r3\]$/.test(r.ops ?? '')),
};
const familyOf = (id) => (/^(arm|thumb)/.test(id) ? 'arm' : id === '68000' ? 'm68k' : /^sh/.test(id) ? 'sh' : id === 'v810' ? 'v810' : /^eec/.test(id) ? 'eec' : null);
// D213: Ford 8061 / 8065 — nearly every byte is an opcode, so a target of a table of code addresses must also look like
// code to the Code score (bits / byte over its first bytes) and decode for a few instructions
// measured on the SAD listing of A9L (held out of the corpus): 88.8 % of its instructions found, 0.8 % of the found
// starts not in it (0.6 / 0.75: 92.6 % and 2 %; 0.8 / 1.0: 87.5 % and 0.6 %)
const EEC_CODE_MIN = 0.75;
const EEC_PROBE_BYTES = 48;
const EEC_RUN = 4;
const EEC_RUN_SHARE = 0.8;
const eecScorers = new Map();
/** D213: an EEC function start: known code, or 8 instructions that decode and the Code score of its first bytes */
function eecCodeAt(flow, data, o, c, scored = true) {
  const { flags, base } = flow;
  if (flags[o] & F_START) return true;
  if (flags[o] & (F_CODE | F_USER | F_DATA) || fillAt(data, o)) return false;
  // a short repeating pattern is a table (00 00 65 AA ... of a calibration function decodes as skip / skip / ad2w)
  for (let per = 1; per <= 8; per++) {
    let same = 0;
    for (let i = o; i + per < Math.min(flags.length, o + 32 + per); i++) if (data[i] === data[i + per]) same++;
    if (same >= 24) return false;
  }
  for (let k = 0, p = o; k < 8; k++) {
    if (p >= flags.length) return false;
    const r = c.decode(data, p, pcOf(c, base, p));
    if (r.invalid || (k === 0 && r.mn === 'skip')) return false;
    for (let j = 1; j < r.len; j++) if (flags[p + j] & F_START) return false;
    if (k >= 2 && (r.kind === 'return' || r.kind === 'jump')) break;
    p += r.len;
  }
  return !scored || eecLooksLikeCode(c, data, o, Math.min(flags.length, o + EEC_PROBE_BYTES), true);
}
/** whether data[a, b) looks like EEC code to its Code score (`dflt` when the CPU has no score) */
function eecLooksLikeCode(c, data, a, b, dflt = false) {
  if (!hasCodeScore(c.id)) return dflt;
  if (!eecScorers.has(c.id)) eecScorers.set(c.id, createScorer(`code:${c.id}`));
  return eecScorers.get(c.id).score(data, [[a, b]]) >= EEC_CODE_MIN;
}

/**
 * Whether a run of words looks like a calibration table rather than a list of routines: ordered (all of it, or every
 * other word, rising or falling: EEC calibration functions are x / y pairs whose x values are sorted; a task list holds
 * its routines in no order), or bytes read as words.
 */
function eecSorted(v) {
  const ordered = (s) => {
    if (s.length < 3) return false;
    let up = 0;
    let down = 0;
    for (let i = 1; i < s.length; i++) { if (s[i] > s[i - 1]) up++; else if (s[i] < s[i - 1]) down++; }
    return Math.max(up, down) >= 0.8 * (s.length - 1);
  };
  if (ordered(v) || ordered(v.filter((_, i) => i % 2 === 0)) || ordered(v.filter((_, i) => i % 2 === 1))) return true;
  // a table of bytes read as words: equal bytes in a word (98 98, 84 84) or the same value twice in a row
  let twin = 0;
  let again = 0;
  for (let i = 0; i < v.length; i++) {
    if ((v[i] & 0xff) === v[i] >> 8) twin++;
    if (i && v[i] === v[i - 1]) again++;
  }
  return twin > v.length / 4 || again > v.length / 10;
}
const imm = (s) => { const m = /^(-)?(?:0x)?([0-9a-f]+)$/i.exec(s.trim()); return m ? (m[1] ? -1 : 1) * Number.parseInt(m[2], /0x/i.test(s) ? 16 : 10) : NaN; };

/**
 * Whether a function starts at o (decoded with c; fam: the PROLOGUE family): known code; else not data the code
 * reads, and a prologue in its first instructions, or a small leaf function — a return (not reti) within LEAF
 * instructions with no branch before it. Dense encodings (Thumb, V810) decode data into long runs of valid
 * branches that end in some return sooner or later (Galactic Pinball's graphics), so more is not taken.
 */
function functionStart(flow, data, o, c, fam) {
  const { flags, base } = flow;
  if (flags[o] & F_START) return true;
  if (flags[o] & (F_CODE | F_USER | F_DATA)) return false;
  if (flow.labels.get(o)?.kind === L_DATA) return false; // a table the code reads (ldr r0, =table): data
  const ctx = c.newContext?.();
  let p = o;
  let branched = false;
  for (let k = 0; k < CONST_PROBE; k++) {
    if (p >= flags.length || fillAt(data, p)) return false;
    if (k && flags[p] & F_START) return !branched && k <= LEAF; // runs into known code
    if (flags[p] & (F_CODE | F_USER)) return false;
    const r = c.decode(data, p, pcOf(c, base, p), ctx);
    const len = r.len || c.align;
    if (r.invalid || p + len > flags.length) return false;
    for (let j = 1; j < len; j++) if (flags[p + j] & F_START) return false;
    if (k < 3 && PROLOGUE[fam]?.(r)) return true;
    if (r.kind === 'return') return !branched && k < LEAF && !/^reti|^rte|^iret/.test(r.mn);
    if (r.kind === 'jump' && r.target === undefined) return !branched && k > 0 && k < LEAF; // bx rN after a little work: a stub
    if (r.kind === 'jump' || r.kind === 'stop') return false; // a straight jump first: more likely data
    if (r.kind === 'branch') branched = true;
    if (k >= LEAF && !branched) return false; // no prologue, no early return: not a function start we can tell
    p += len;
  }
  return false;
}

/**
 * The entries a finished flow gets from constants that hold code addresses (D170): the words the traced code loads
 * from a literal pool (ARM / Thumb ldr, SH mov.l @(disp,pc)), the 32-bit immediates of 68000 / SH instructions,
 * and on ARM runs of three or more words in the data that are all addresses of functions (a table of interrupt
 * handlers the copy in RAM reads: GBA IntrTable). A target counts when it looks like the start of a function:
 * known code, a prologue (push {…, lr}; link; sts.l pr,@-r15) in its first instructions, or a return within
 * CONST_PROBE instructions straight on, with nothing invalid before — and nothing reads it as data.
 */
export function constantEntries(flow, data, tables = [], { runs = false } = {}) {
  const cpu = cpuById(flow.cpu);
  const fam = familyOf(cpu.id);
  if (!fam) return [];
  const { flags, base } = flow;
  const reach = flow.reach ?? data.length;
  const be = cpu.endian === 'be';
  const word = (o) => (o >= 0 && o + 4 <= data.length
    ? (be ? (data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3] : data[o] | (data[o + 1] << 8) | (data[o + 2] << 16) | (data[o + 3] << 24)) >>> 0
    : null);
  const thumbCpu = cpu.modes?.thumb ? cpuById(cpu.modes.thumb) : cpu.id.startsWith('thumb') ? cpu : null;
  const armCpu = cpu.modes?.arm ? cpuById(cpu.modes.arm) : cpu.id.startsWith('arm') ? cpu : null;

  /** the code at an address: { off, c } or null (outside the data, misaligned, no decoder for that mode) */
  function at(v) {
    let c = cpu;
    if (fam === 'arm') {
      if (v & 1) { if (!thumbCpu) return null; c = thumbCpu; v &= ~1; } else { if (!armCpu) return null; c = armCpu; }
    }
    // V810: through the mirrors of the memory map and the copies in RAM too — but only addresses the code would
    // write for the ROM (0x07…, 0xFFF…): through the 27-bit mirrors any number lands somewhere (1.0f = 0x3F800000
    // was offset 0 of Galactic Pinball)
    if (fam === 'v810' && (v >>> 24) !== 0x07 && (v >>> 20) !== 0xfff && !(flow.copies ?? []).some((x) => ((v - x.dst) >>> 0) < x.len)) return null;
    const o = fam === 'v810' ? mapAddress(flow.copies ?? [], c, base, reach, v >>> 0) : offOf(c, base, v >>> 0);
    if (!(o >= 0 && o < reach) || o % c.align) return null;
    return { off: o, c };
  }

  const eecSeen = [new Map(), new Map()]; // the answers of eecCodeAt in this round (targets repeat): unscored, scored
  const eecCode = (o, c, scored = true) => {
    const m = eecSeen[scored ? 1 : 0];
    if (!m.has(o)) m.set(o, eecCodeAt(flow, data, o, c, scored));
    return m.get(o);
  };
  const functionAt = (o, c) => (fam === 'eec' ? eecCode(o, c) : functionStart(flow, data, o, c, fam));
  // EEC addresses are 16-bit, in the 64 KB bank of the table or the instruction that holds them
  const inBank = (v, o) => (fam === 'eec' ? (pcOf(cpu, base, o) & ~0xffff) | (v & 0xffff) : v);

  const out = [];
  const seen = new Set();
  const take = (v, from) => {
    const t = at(v);
    if (!t || seen.has(t.off) || flags[t.off] & F_START) return;
    if (!functionAt(t.off, t.c)) return;
    seen.add(t.off);
    out.push({ off: t.off, cpu: t.c, from, constant: true });
  };
  // constants in the traced code (each instruction once: the rounds after the first look at the new code only)
  const scanned = flow.constScanned ?? (flow.constScanned = new Uint8Array(flags.length));
  for (let o = 0; o < flags.length; o++) {
    if (!(flags[o] & F_START) || scanned[o]) continue;
    scanned[o] = 1;
    const c = flow.modeAt.has(o) ? cpuById(flow.modeAt.get(o)) : cpu;
    const r = c.decode(data, o, pcOf(c, base, o), flow.ctxAt.get(o) ? { ...flow.ctxAt.get(o) } : c.newContext?.());
    if (r.kind === 'data' && r.target !== undefined && LITERAL_LOAD.test(r.mn)) {
      const lo = offOf(c, base, r.target);
      const v = lo >= 0 ? word(lo) : null;
      if (v) take(v, o);
    }
    if (fam === 'm68k' || fam === 'sh') {
      const m = /#\s*(?:\$|0x)([0-9a-f]{5,8})\b/i.exec(r.ops ?? '');
      if (m) take(Number.parseInt(m[1], 16), o);
    }
    // EEC (D213): push 0xNNNN — a return address put on the stack (the next ret goes there)
    if (fam === 'eec' && r.mn === 'push' && /^0x[0-9A-F]{4}$/.test(r.ops ?? '')) take(inBank(Number.parseInt(r.ops.slice(2), 16), o), o);
    if (fam === 'v810' && r.mn === 'movhi') {
      // movhi H, r0, rX and then movea / addi L, rX, rY: the address H << 16 plus L (sign-extended)
      const a = (r.ops ?? '').split(',').map((s) => s.trim());
      if (a.length === 3 && a[1] === 'r0') {
        const hi = imm(a[0]);
        let p = o + (r.len || 4);
        for (let k = 0; k < 3 && p < flags.length && flags[p] & F_START; k++) {
          const q = c.decode(data, p, pcOf(c, base, p));
          const b = (q.ops ?? '').split(',').map((s) => s.trim());
          if ((q.mn === 'movea' || q.mn === 'addi') && b.length === 3 && b[1] === a[2]) {
            const lo = imm(b[0]);
            if (Number.isFinite(hi) && Number.isFinite(lo)) take(((hi << 16) + ((lo << 16) >> 16)) >>> 0, p);
            break;
          }
          if (b.includes(a[2]) || q.kind) break; // the register used or changed otherwise, or the flow goes on
          p += q.len || 2;
        }
      }
    }
  }
  // ARM: runs of function addresses in the data (once: the first round)
  if (fam === 'arm' && !flow.constRunsDone) {
    flow.constRunsDone = true;
    const inTable = new Uint8Array(flags.length);
    // (only tables of addresses: a count of other values may run over a table nothing reads — tf over IntrTable)
    for (const t of tables) if (!t.part && t.kind === 'pointers') inTable.fill(1, t.off, Math.min(flags.length, t.off + t.count * t.stride));
    for (let o = 0; o + 12 <= flags.length; o += 4) {
      if (flags[o] & (F_CODE | F_USER)) continue;
      // a table the code reads is pointerEntries' (it knows the instruction set from the reader: a Thumb switch
      // holds even addresses)
      if (inTable[o]) continue;
      let n = 0;
      const run = [];
      for (let p = o; p + 4 <= flags.length && !(flags[p] & (F_CODE | F_USER)) && !inTable[p]; p += 4) {
        const v = word(p);
        const t = v ? at(v) : null;
        if (!t || !functionAt(t.off, t.c)) break;
        run.push([v, p]);
        n++;
        if (n > 4096) break;
      }
      if (n >= 3) { for (const [v, p] of run) take(v, p); o += (n - 1) * 4; }
    }
  }
  // EEC (D213): runs of 16-bit code addresses in the data (the task lists of the background loop)
  if (fam === 'eec' && runs && !flow.constRunsDone) {
    flow.constRunsDone = true;
    const w16 = (o) => data[o] | (data[o + 1] << 8);
    // D214: not in the calibration the code points at (8BAC: rows of its 13 x 13 tables read as lists into the code) —
    // known on the second pass (withEecCalibration); the first one notes the runs it takes
    const calib = flow.eecCalib ?? new Uint8Array(0);
    const runs = flow.eecRuns ?? (flow.eecRuns = []);
    // word aligned (the code reads words at even addresses; odd starts mix the bytes of two values)
    for (let o = 0; o + 2 * EEC_RUN <= flags.length; o += 2) {
      if (flags[o] & (F_CODE | F_USER) || calib[o]) continue;
      // a run of addresses whose targets decode; most of them (EEC_RUN_SHARE) must look like code to the Code score
      // (a short function of a task list may not: it is not to cut the list)
      const run = [];
      let good = 0;
      for (let p = o; p + 2 <= flags.length && !(flags[p] & (F_CODE | F_USER)) && !(flags[p + 1] & (F_CODE | F_USER)) && !calib[p] && !calib[p + 1]; p += 2) {
        const v = inBank(w16(p), p);
        const t = at(v);
        if (!t || !eecCode(t.off, t.c, false)) break;
        if (eecCode(t.off, t.c)) good++;
        run.push([v, p, t]);
        // most words of a 64 KB bank point somewhere that decodes: stop as soon as too few look like code
        if (run.length >= EEC_RUN && good < EEC_RUN_SHARE * run.length) break;
        if (run.length > 4096) break;
      }
      // (and the run itself is not code the flow has not reached yet: the bytes of sjmp 0x69B0 are the word 0x9220)
      if (run.length >= EEC_RUN && good >= EEC_RUN_SHARE * run.length && !eecSorted(run.map((x) => x[0] & 0xffff))
        && !eecLooksLikeCode(cpu, data, o, o + run.length * 2)) {
        runs.push([o, o + run.length * 2]);
        for (const [v, p, t] of run) {
          if (seen.has(t.off) || flags[t.off] & F_START) continue;
          seen.add(t.off);
          out.push({ off: t.off, cpu: t.c, from: p, constant: true });
        }
        o += (run.length - 1) * 2;
      }
    }
  }
  return out;
}

/**
 * D166: a flow job that, when it is done, searches its tables (analysis/tables.js) and traces from the code
 * addresses in them (pointerEntries), up to PTR_ROUNDS times while that finds more; D170: and from the constants
 * that hold code addresses (constantEntries).
 */
function withPointerTables(job, data) {
  let round = 0;
  let tjob = null;
  return {
    get flow() { return job.flow; },
    step(maxInstructions) {
      if (!job.step(maxInstructions)) return false;
      if (round >= PTR_ROUNDS) return true;
      if (!tjob) tjob = createTablesJob(job.flow, data);
      if (!tjob.step(maxInstructions)) { job.flow.done = false; return false; }
      const list = pointerEntries(job.flow, data, tjob.result.tables);
      const have = new Set(list.map((e) => e.off));
      for (const e of constantEntries(job.flow, data, tjob.result.tables)) if (!have.has(e.off)) { have.add(e.off); list.push(e); }
      // EEC task lists only once nothing else adds code (or in the last round): before that, words of code the flow
      // has not reached yet read as lists (8BAC 0x4940: sb3w R54,Rc4,0x8000 ... holds 0x6CFE, a byte into an
      // instruction, and that path then stopped the real one)
      if (!list.length || round === PTR_ROUNDS - 1) {
        for (const e of constantEntries(job.flow, data, tjob.result.tables, { runs: true })) if (!have.has(e.off)) list.push(e);
      }
      tjob = null;
      round++;
      if (!list.length) { round = PTR_ROUNDS; job.flow.done = true; return true; }
      job.addEntries(list);
      return false;
    },
  };
}

/**
 * D158: a flow job that, when it is done, looks for loops that copy the data to RAM (V810); when it finds some it
 * starts again knowing them, so the code that runs from the copy (calls and jump tables to RAM addresses) is
 * traced too. `flow` is the current pass (a new object after the restart).
 */
function createFlowJobWithCopies(data, cpuId, base, entries, opts = {}) {
  let inner = createFlowJob(data, cpuId, base, entries, opts);
  let checked = !!opts.copies?.length || !copiesSupported(cpuId);
  return {
    get flow() { return inner.flow; },
    step(maxInstructions) {
      const done = inner.step(maxInstructions);
      if (!done || checked) return done;
      checked = true;
      const copies = findCopies(inner.flow, data);
      if (!copies.length) return true;
      inner = createFlowJob(data, cpuId, base, entries, { ...opts, copies });
      return false;
    },
    addEntries(list) { inner.addEntries(list); },
  };
}

/**
 * D214: Ford 8061 / 8065 — when the finished flow took task lists (D213) inside the calibration its code points at,
 * those were rows of tables read as words (8BAC): it starts again with the calibration known, and the search for task
 * lists skips it. (Without the lists little of the code is reached, so the calibration is not known before.)
 */
function withEecCalibration(data, cpuId, makeJob, again = true) {
  let inner = makeJob({});
  let checked = !again || !/^eec/.test(cpuId);
  return {
    get flow() { return inner.flow; },
    step(maxInstructions) {
      const done = inner.step(maxInstructions);
      if (!done || checked) return done;
      checked = true;
      const flow = inner.flow;
      if (!flow.eecRuns?.length) return true;
      const calib = eecCalibration(data, flow);
      if (!flow.eecRuns.some(([a, b]) => calib.subarray(a, b).some(Boolean))) return true;
      inner = makeJob({ eecCalib: calib });
      return false;
    },
  };
}

const cache = new WeakMap(); // data -> Map(key -> job)

/** The (possibly unfinished) job for data, CPU, base and the user's entries, shared by every caller. */
export function flowJob(data, cpuId, base, userEntries = [], dataRanges = []) {
  let per = cache.get(data);
  if (!per) { per = new Map(); cache.set(data, per); }
  const key = `${cpuId}/${base}/${userEntries.join(',')}/${dataRanges.map((r) => r.join('-')).join(',')}`;
  let job = per.get(key);
  if (!job) {
    const cpu = cpuById(cpuId);
    const entries = flowEntries(cpu, data, base, userEntries);
    job = withEecCalibration(data, cpuId, (more) => withPointerTables(createFlowJobWithCopies(data, cpuId, base, entries, { dataRanges, ...more }), data));
    if (per.size > 8) per.delete(per.keys().next().value);
    per.set(key, job);
  }
  return job;
}

/** The whole analysis at once. */
export function analyze(data, cpuId, base, userEntries = [], opts = {}) {
  const cpu = cpuById(cpuId);
  const entries = flowEntries(cpu, data, base, userEntries);
  const job = withEecCalibration(data, cpuId, (more) => {
    const j = createFlowJobWithCopies(data, cpuId, base, entries, { ...opts, ...more });
    return opts.pointerTables !== false ? withPointerTables(j, data) : j;
  }, opts.eecCalibration !== false);
  while (!job.step(1 << 20));
  return job.flow;
}

/** The name of a label at an offset (null: none). */
export function labelName(flow, off) {
  const user = flow.userNames?.get(off); // the user's names (D111), set by the view
  if (user) return user;
  const l = flow.labels.get(off);
  if (!l) return null;
  if (l.name) return l.name;
  const c = cpuById(flow.modeAt.get(off) ?? flow.cpu);
  // a table the code reads with an index (D154; tableNames: set by the Disasm page while it shows the tables)
  if (l.kind === L_DATA && flow.tableNames?.has(off)) return `tab_${hex(pcOf(c, flow.base, off))}`;
  return `${PREFIX[l.kind]}${hex(pcOf(c, flow.base, off))}`;
}

/** Function starts (entries and call targets that are code), sorted by offset. */
export function functionsOf(flow) {
  if (flow.fnCache?.version === flow.version) return flow.fnCache.list;
  const list = [];
  for (const [off, l] of flow.labels) if (l.kind >= L_SUB && flow.flags[off] & F_START) list.push(off);
  list.sort((a, b) => a - b);
  flow.fnCache = { version: flow.version, list };
  return list;
}

/** "sub_1234+0x10" for an offset in code (the nearest function start at or before it), or the address. */
export function placeName(flow, off) {
  const fns = functionsOf(flow);
  let lo = 0;
  let hi = fns.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fns[mid] <= off) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const c = cpuById(flow.modeAt.get(off) ?? flow.cpu);
  if (best < 0) return `0x${pcOf(c, flow.base, off).toString(16).toUpperCase()}`;
  const f = fns[best];
  return off === f ? labelName(flow, f) : `${labelName(flow, f)}+0x${(off - f).toString(16).toUpperCase()}`;
}

/** The traced instruction start at or before `off` whose instruction covers it, or -1. */
export function startCovering(flow, off, maxLen) {
  const { flags } = flow;
  if (!(flags[off] & F_CODE)) return -1;
  for (let o = off; o >= 0 && off - o < maxLen; o--) if (flags[o] & F_START) return o;
  return -1;
}
