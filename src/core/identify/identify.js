// Identify data (D82): console ROM headers, the format of the whole data, CPU vector tables, a ranking of the
// Code score of every CPU model and a summary of the content. Rules: rules.json (hand-editable); the named
// functions are in consoles.js / formats.js. Runs on demand, on the data the pages show. No DOM.

import { offsetOf, isRelative, parsePattern, matchAt, textAt, hexN } from './bytes.js';
import { CHECKSUMS, CHECKS, SIZES, FIELD_TYPES, CPUS_BY, disasmBase, disasmCpu, disasmEntry } from './consoles.js';
import { EXTENTS } from './formats.js';
import { TARGETS, createScorer, sampleRanges, FILL_SCORE } from '../regularity.js';
import { CODE_AT } from '../analysis/codemap.js';
import { cpuById } from '../disasm/index.js';
import { dataMap, BLOCK_FILL, BLOCK_TEXT } from '../analysis/datamap.js';
import { findSoundRegions } from '../analysis/sound.js';
import { espFindings } from './esp.js';
import { analyze } from '../analysis/flow.js';
import { zxSnapshot, zxScreenOffset, zxEntries } from '../compress/zx.js';
import { unpackAt } from '../compress/index.js';
import { fdsImage, fdsCodeRanges, fdsVectors, FDS_SIDE } from './fds.js';
import { okiTables, OKI_RATE } from '../audio/samples.js';

// decoders that share one Code score in the ranking (same byte order; regularity.js SAME_SCORE)
const SCORE_OF = { 'g65816-lorom': 'g65816', 'g65816-hirom': 'g65816', 'mips-psx': 'mips', h8s: 'h8h', 'riscv32-mcu': 'riscv32', 'ppc-mpc5xx': 'ppc', 'ppc-gekko': 'ppc', 'ppc-403': 'ppc' };
const tableOf = (id) => SCORE_OF[id] ?? id;

const pct = (x) => `${Math.round(x * 100)} %`;

// Where a CPU's program usually is when nothing in the data says (D105): TriCore program flash (ECU dumps start
// with a supplier header, not with code)
const DEFAULT_BASE = { tricore: 0x80000000 };

function resolve(d, at, base) {
  return isRelative(at) ? base + offsetOf(at) : offsetOf(at, d.length);
}

function check(d, c, base) {
  if (c.anyOf) return c.anyOf.some((x) => check(d, x, base));
  if (c.minSize !== undefined) return d.length >= c.minSize;
  if (c.check) return !!CHECKS[c.check]?.(d, base);
  const at = resolve(d, c.at ?? 0, base);
  if (c.bytes) return matchAt(d, at, parsePattern(c.bytes));
  if (c.text) return textAt(d, at, c.text);
  return false;
}

function consoleFindings(d, rules) {
  const out = [];
  for (const r of rules.consoles ?? []) {
    const bases = r.header === undefined ? [0] : [offsetOf(r.header), ...(r.copier && d.length % 1024 === r.copier ? [offsetOf(r.header) + r.copier] : [])];
    for (const base of bases) {
      if (!(r.checks ?? []).every((c) => check(d, c, base))) continue;
      const details = [];
      for (const f of r.fields ?? []) {
        const fn = FIELD_TYPES[f.type];
        const v = fn ? fn(d, resolve(d, f.at ?? 0, base), f) : null;
        if (v) details.push([f.name, v]);
      }
      // a header with a matching checksum: high; weak rules (no header magic): medium, or high with a checksum
      let confidence = r.confidence ?? (r.weak ? 'medium' : 'high');
      if (r.checksum) {
        const cs = CHECKSUMS[r.checksum]?.(d, base);
        if (cs?.text) details.push(['Checksum', cs.text]);
        if (cs && !cs.ok) confidence = r.weak ? 'low' : 'medium';
        if (cs?.ok && r.weak) confidence = 'high';
      }
      if (r.size && SIZES[r.size]) details.push(['Size', SIZES[r.size](d)]);
      if (base !== offsetOf(r.header ?? 0) && r.copier) details.push(['Copier header', `${r.copier} bytes`]);
      if (r.notes) details.push(['Note', r.notes]);
      const actions = {};
      if (r.disasm) {
        let b = disasmBase(d, r.disasm.base);
        if (b !== null && base !== offsetOf(r.header ?? 0) && r.copier) b -= r.copier; // a copier header before the ROM
        const cpu = disasmCpu(d, r.disasm.cpu);
        if (cpu && b !== null && Number.isFinite(b)) actions.disasm = { cpu, base: b };
        // where to open it (D125: the INIT routine of an MSX cartridge)
        const at = r.disasm.entry && actions.disasm ? disasmEntry(d, r.disasm.entry, b) : null;
        if (at !== null) actions.disasm.at = at;
      }
      if (r.tiles) actions.tiles = r.tiles;
      // the CPUs the platform has (D112): its main one, and the others its programs run on (rules: "cpus")
      // (rules "cpusBy": the coprocessor a header names, e.g. the Super FX of a SNES cartridge, D116)
      const cpus = [...new Set([...(actions.disasm ? [actions.disasm.cpu] : []), ...(r.cpus ?? []), ...(CPUS_BY[r.cpusBy]?.(d, base) ?? [])])];
      // cpuCertain (D149): a header no data matches by chance, of a platform with one CPU — its CPU always wins
      out.push({ kind: 'console', id: r.id, title: r.name, confidence, details, actions, offset: base, cpus, ...(r.cpuCertain ? { certain: true } : {}) });
    }
  }
  return out;
}

/**
 * Checksums of the console headers found in the data, for the dump check (D124): { level, text } each. A bad
 * checksum over the ROM data is the only sign of single wrong bytes. Only rules with a header magic (not weak).
 */
export function checksumFindings(d, rules) {
  const out = [];
  for (const r of rules.consoles ?? []) {
    if (!r.checksum || r.weak) continue;
    const bases = r.header === undefined ? [0] : [offsetOf(r.header), ...(r.copier && d.length % 1024 === r.copier ? [offsetOf(r.header) + r.copier] : [])];
    for (const base of bases) {
      if (!(r.checks ?? []).every((c) => check(d, c, base))) continue;
      const cs = CHECKSUMS[r.checksum]?.(d, base);
      // a header without a checksum over the data that does not add up: probably not this console or mapping
      // (a SNES checksum / complement pair of the other mapping); Identify says more
      if (!cs?.text || (cs.data === undefined && !cs.ok)) continue;
      const bad = cs.data === false || !cs.ok;
      out.push({ level: bad ? (CHECKSUM_SOFT.has(r.checksum) ? 'note' : 'suspect') : 'info',
        text: `${r.name}: ${cs.text}${bad ? ' — some bytes are wrong, or the game never set it' : ''}` });
    }
  }
  return out;
}
// checksums that good dumps often fail (D124 calibration)
const CHECKSUM_SOFT = new Set(['sms']);

/** a known format at offset 0 (or the data starts with one) */
function formatFindings(d, rules) {
  const out = [];
  for (const f of rules.formats ?? []) {
    const s = 0;
    if (!matchAt(d, s + (f.magicAt ?? 0), parsePattern(f.magic))) continue;
    const r = EXTENTS[f.extent]?.(d, s);
    if (!r) continue;
    const whole = !r.unknown && !r.truncated && r.size === d.length;
    const details = [];
    if (r.info) details.push(['Info', r.info]);
    details.push(['Size', r.unknown ? 'not stored in the format' : `${r.size} bytes${r.truncated ? ' (cut: the data ends first)' : ''}${whole ? '' : ` of ${d.length}`}`]);
    details.push(...(r.details ?? []));
    // a sample ROM fills its chip, not always the whole file: the unused rest is fill (D191)
    const filled = !whole && !r.unknown && !r.truncated && f.kind === 'sound' && r.actions?.audio && d.subarray(r.size).every((v) => v === d[d.length - 1]);
    // D197: an executable with data after its sections (an overlay) is still the whole file
    const withOverlay = !!r.exe?.overlay && r.exe.overlay.off + r.exe.overlay.size === d.length;
    const finding = {
      kind: 'format', id: f.id, title: whole || r.unknown || filled || withOverlay ? `${f.name}` : `Starts with a ${f.name}`,
      confidence: whole || filled || withOverlay ? 'high' : 'medium', details, actions: { offset: 0, ...(r.actions ?? {}) }, offset: 0,
    };
    if (r.exe) Object.assign(finding, exeFinding(d, r.exe, details, finding.actions));
    out.push(finding);
  }
  return out;
}

/** D197: what Identify shows of a PE or ELF file: details, the sections with their entropy, names, imports. */
function exeFinding(d, x, details, actions) {
  const hexA = (v) => `0x${v.toString(16).toUpperCase()}`;
  const size = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
  details.length = 0;
  details.push(['Machine', `${x.machineName}${x.cpu ? ` — Disasm: ${cpuById(x.cpu).name}` : ' — no disassembler in romtopsy (IDA and the like do this)'}`]);
  if (x.kind === 'pe') {
    details.push(['Kind', `${x.dll ? 'DLL' : 'program'}, ${x.wide ? 'PE32+' : 'PE32'}, subsystem ${x.subsystem}`], ['Image base', hexA(x.imageBase)]);
  } else details.push(['Kind', `${x.type}, ${x.wide ? 64 : 32}-bit, ${x.le ? 'little' : 'big'}-endian`]);
  details.push(['Entry', x.kind === 'elf' && !x.entry ? 'none (a library: its exported functions are the ways in)' : `${hexA(x.entry)}${x.entryOff >= 0 ? ` (file ${hexA(x.entryOff)})` : ''}`]);
  if (x.kind === 'pe') {
    const funcs = x.imports.reduce((t, i) => t + i.names.length, 0);
    details.push(['Imports', x.imports.length ? `${x.imports.length} DLLs, ${funcs} functions · imphash ${x.imphash}` : 'none (packed? loaded at run time?)']);
    if (x.exports.length) details.push(['Exports', `${x.exports.length}`]);
    if (x.resources.length) details.push(['Resources', `${x.resources.length}: ${[...new Set(x.resources.map((r) => r.type))].join(', ')} — in the Ripper`]);
  } else {
    const objs = x.symbols.filter((s) => s.type === 'object' && s.size > 0 && s.off >= 0).length;
    details.push(['Symbols', x.symbols.length ? `${x.symbols.filter((s) => s.type === 'func').length} functions, ${objs} data objects with a size in the file` : 'none (stripped)']);
    if (x.needed.length || x.imported.length) details.push(['Imports', `${x.needed.length} libraries${x.needed.length ? ` (${x.needed.slice(0, 12).join(', ')}${x.needed.length > 12 ? ', …' : ''})` : ''}, ${x.imported.length} symbols`]);
  }
  if (x.overlay) details.push(['Overlay', `${size(x.overlay.size)} at ${hexA(x.overlay.off)} after the last section${x.overlay.signature ? ' — the Authenticode signature' : ''}`]);
  // the sections: their entropy says what they hold (code, data, packed); a section of the entry is the Disasm base
  const H = (a, b) => {
    const h = new Uint32Array(256);
    for (let i = a; i < b; i++) h[d[i]]++;
    let e = 0;
    for (const c of h) if (c) e -= (c / (b - a)) * Math.log2(c / (b - a));
    return b > a ? e : 0;
  };
  const vaBase = x.kind === 'pe' ? x.imageBase : 0; // PE sections have addresses relative to the image base
  const sections = x.sections.filter((s) => s.name || s.size).slice(0, 64).map((s) => {
    const end = Math.min(d.length, s.off + s.size);
    const va = vaBase + s.va;
    return { name: s.name || '(no name)', va, off: s.off, size: s.size, memsize: s.memsize ?? s.vsize, flags: s.flags, code: s.code, nobits: s.nobits || !s.size,
      // a relocatable file (.o) has its sections at 0: no base puts them there, the addresses are then the file offsets
      entropy: s.size && s.off < d.length ? H(s.off, end) : null, disasm: x.cpu && s.code && s.size ? { cpu: x.cpu, base: Math.max(0, va - s.off), at: s.off } : null };
  });
  const entrySec = sections.find((s) => s.disasm && x.entryOff >= s.off && x.entryOff < s.off + s.size);
  if (x.cpu && x.entryOff >= 0 && entrySec) Object.assign(actions, { disasm: { cpu: x.cpu, base: entrySec.disasm.base, at: x.entryOff } });
  else if (x.cpu) { // no entry (a library, D201): the largest code section from its start
    const main = sections.filter((s) => s.disasm).sort((a, b) => b.size - a.size)[0];
    if (main) Object.assign(actions, { disasm: main.disasm });
  }
  // names: exports / symbols at file offsets (the Disasm page's names); data objects: tables of their size
  const names = (x.kind === 'pe' ? x.exports : x.symbols).filter((s) => s.off >= 0).map((s) => [s.off, s.name]);
  const objects = x.kind === 'elf' ? x.symbols.filter((s) => s.type === 'object' && s.size > 0 && s.off >= 0).map((s) => ({ off: s.off, size: s.size, name: s.name })) : [];
  // ELF imports: the needed libraries and the undefined symbols (ELF does not say which library has which)
  const imports = x.kind === 'pe' ? x.imports
    : x.needed.length || x.imported.length ? [{ dll: x.needed.join(', ') || '(no library named)', names: x.imported }] : [];
  return { exe: { kind: x.kind, sections, names, objects, imports } };
}

function cpuFindings(d, rules) {
  const out = [];
  for (const r of rules.cpus ?? []) {
    if (!CHECKS[r.check]?.(d, 0)) continue;
    const base = disasmBase(d, r.disasm.base);
    out.push({
      kind: 'cpu', id: r.id, title: r.name, confidence: 'medium',
      details: [['Disassembler', `${cpuById(r.disasm.cpu).name}, base ${hexN(base, 8)}`]],
      actions: { disasm: { cpu: r.disasm.cpu, base } },
    });
  }
  return out;
}

const RANK_BLOCK = 256;

/**
 * per CPU model, over the sampled non-fill blocks: the mean Code score (the ranking) and the share of blocks
 * that look like code
 */
export function codeRanking(d, only = null) {
  // only: where the code can be (a disk image's program files, D149); otherwise samples over the whole data
  const ranges = only?.length ? only : sampleRanges(d.length);
  const blocks = [];
  for (const [a, b] of ranges) for (let o = a; o + RANK_BLOCK <= b; o += RANK_BLOCK) blocks.push(o);
  const out = [];
  for (const t of TARGETS.filter((x) => x.id.startsWith('code:'))) {
    const sc = createScorer(t.id);
    let code = 0;
    let used = 0;
    let sum = 0;
    for (const o of blocks) {
      const s = sc.score(d, [[o, o + RANK_BLOCK]]);
      if (s <= FILL_SCORE) continue;
      used++;
      sum += s;
      if (s >= CODE_AT) code++;
    }
    out.push({ cpu: t.id.slice(5), name: cpuById(t.id.slice(5)).name, share: used ? code / used : 0, score: used ? sum / used : -Infinity, blocks: used });
  }
  out.sort((x, y) => y.score - x.score);
  return out;
}

/** mean score that makes a CPU a candidate, and the lead over the next one that makes it stand out */
const RANK_MIN = 0;
const RANK_LEAD = 0.3;

/** a header CPU that scores lower still wins when its code traces cleanly and it is at most this far behind */
const TRACE_LEAD = 0.8;
const TRACE_MAX_BYTES = 4 << 20;
// close relatives whose Code score also fits the code of a CPU (supersets, the same opcode heritage)
const ALIKE = { 6502: ['65c02', 'g65816'], '65c02': ['6502', 'g65816'], g65816: ['6502', '65c02'], sm83: ['z80', '8080'], z80: ['sm83', '8080'], 8080: ['z80', 'sm83'], v30mz: ['8086'], 8086: ['v30mz'] };
const RANK_ROWS = 8;

/**
 * Whether the code traces cleanly from a CPU's vectors at a base (D112): at least 100 instructions with at most
 * 8 % of the paths ending in invalid code (real Mega Drive ROMs: all of 61; GBA ROMs faking a Mega Drive header:
 * 2 of 30). No seeding, the first 4 MB: a few ms.
 */
function traceCheck(d, cpu, base) {
  const fl = analyze(d.length > TRACE_MAX_BYTES ? d.subarray(0, TRACE_MAX_BYTES) : d, cpu, base, [], { seed: false });
  return { insns: fl.instructions, bad: fl.bad, ok: fl.instructions >= 100 && fl.bad <= 0.08 * fl.instructions };
}

/**
 * The code ranking (D82) with the platform as evidence (D112): the CPUs of a recognized console header (its
 * main CPU and the others the platform has, rules "cpus") win when they score close to the best, or when their
 * code traces cleanly from the header's vectors and they are not far behind; a header CPU far behind with code
 * that does not trace gives a conflict finding (a false header, or a ROM of another system). Every finding
 * carries the ranking rows (rank) for the page to list, each with the base to disassemble at.
 */
function codeFinding(d, found, only = null) {
  const actionsFrom = found.map((f) => f.actions);
  const rank = codeRanking(d, only);
  const top = rank[0];
  if (!top || !top.blocks) return [];
  // header CPUs by score family (the 65C816 LoROM / HiROM decoders share the 65C816 score, Thumb BE the Thumb one)
  const headers = new Map(); // family -> { title, cpu, base, main }
  for (const f of found) {
    if ((f.kind !== 'console' && f.kind !== 'firmware') || !f.cpus?.length) continue;
    f.cpus.forEach((c, i) => {
      const fam = tableOf(c);
      if (!headers.has(fam)) headers.set(fam, { title: f.title, cpu: c, base: f.actions.disasm?.base ?? 0, main: i === 0 && !!f.actions.disasm, certain: i === 0 && !!f.certain });
    });
  }
  const headerOf = (r) => headers.get(tableOf(r.cpu));
  // the header's main CPU: the one it disassembles with; a header that names its CPU without a base (a Famicom Disk
  // System image: every file loads elsewhere) still decides, but without the trace check (D148)
  const main = [...headers.values()].find((h) => h.certain) ?? [...headers.values()].find((h) => h.main) ?? [...headers.values()][0];
  // the header's main CPU in the ranking; a close relative scoring for it (6502 code scores as 65C816 too)
  const mainRow = main && rank.find((r) => tableOf(r.cpu) === tableOf(main.cpu));
  const alike = (r) => main && (ALIKE[tableOf(main.cpu)] ?? []).includes(tableOf(r.cpu));
  let chosen = top;
  let note = null;
  let trace = null;
  let conflict = null;
  if (main && mainRow) {
    trace = main.main ? traceCheck(d, main.cpu, main.base) : { insns: 0, bad: 0, ok: false, none: true };
    const traceText = trace.none ? '' : `${trace.insns.toLocaleString('en-US')} instructions from its vectors${trace.insns ? `, ${trace.bad} paths into invalid code` : ''}${trace.ok ? '' : trace.insns ? ' — does not trace cleanly' : ''}`;
    const gap = top.score - mainRow.score;
    const strongTrace = trace.ok && trace.insns >= 1000 && trace.bad <= 0.01 * trace.insns;
    if (mainRow === top) note = `matches the ${main.title} header`;
    else if (main.certain) { chosen = mainRow; note = `a ${main.title} runs on the ${mainRow.name} (${top.name} scores ${gap.toFixed(2)} higher: data in the program files)`; }
    else if (headerOf(top) && !headerOf(top).main) note = `${top.name} is a CPU of the ${main.title} too`;
    else if (alike(top)) { chosen = mainRow; note = `the ${main.title} header says ${mainRow.name}; ${top.name} scores it as well (a close relative)`; }
    else if (gap <= RANK_LEAD) { chosen = mainRow; note = `the ${main.title} header decides (${top.name} scores ${gap.toFixed(2)} higher)`; }
    else if (trace.ok && (gap <= TRACE_LEAD || strongTrace)) { chosen = mainRow; note = `its code traces cleanly from the ${main.title} header's vectors (${top.name} scores ${gap.toFixed(2)} higher)`; }
    else if (trace.insns > 0 && !trace.ok && top.score >= 0.5) {
      // the header's code does not hold together and another CPU clearly fits better: say so
      conflict = {
        kind: 'code', id: 'code-conflict',
        title: `The ${main.title} header says ${mainRow.name}, but the code looks like ${top.name}`,
        confidence: 'medium',
        details: [
          ['Header CPU', `${mainRow.name}: ${mainRow.score.toFixed(2)} bits/byte (#${rank.indexOf(mainRow) + 1})`],
          ['Best CPU', `${top.name}: ${top.score.toFixed(2)} bits/byte`],
          ['Trace', traceText],
          ['Note', 'a header that matched by chance, or the data of another system'],
        ],
        actions: {},
      };
    } else note = `the ${main.title} header says ${mainRow.name}, but ${top.name} scores ${gap.toFixed(2)} higher`;
    if (note && chosen === mainRow && traceText) note += `; ${traceText}`;
  }
  const hdr = chosen === mainRow || headerOf(chosen) ? chosen : null; // a CPU of the header was chosen
  const baseFor = (r) => {
    const h = headerOf(r);
    // the base of a recognized header (its CPUs, or a CPU vector finding of this CPU), or the CPU's usual program
    // memory
    return h?.base ?? actionsFrom.find((a) => a.disasm?.cpu === r.cpu)?.disasm.base ?? DEFAULT_BASE[r.cpu] ?? 0;
  };
  const fromHeader = !!hdr;
  // a header CPU whose code traces cleanly is a candidate even when the statistics are low (mostly data)
  const certain = fromHeader && !!main?.certain && chosen === mainRow;
  const candidate = (chosen.score >= RANK_MIN && chosen.share >= 0.1) || (fromHeader && trace?.ok) || certain;
  const lead = top.score - (rank[1]?.score ?? -Infinity);
  const confidence = !candidate ? 'low' : certain ? 'high' : fromHeader ? (trace?.ok ? 'high' : 'medium') : lead >= RANK_LEAD ? 'high' : 'medium';
  const rows = rank.slice(0, RANK_ROWS);
  // every CPU a header names is listed, however low it scores (D148)
  for (const r of rank) if (headerOf(r) && !rows.includes(r)) rows.push(r);
  const finding = {
    kind: 'code', id: 'code-ranking',
    title: candidate ? `Looks like ${chosen.name} code` : 'No CPU stands out',
    confidence,
    details: [
      ...(note ? [['Why', note]] : []),
      ...rows.slice(0, 6).map((r) => [r.name, `${r.score.toFixed(2)} bits/byte · ${pct(r.share)} code-like`]),
    ],
    rank: rows.map((r) => ({ cpu: r.cpu, name: r.name, score: r.score, share: r.share, place: rank.indexOf(r) + 1, header: !!headerOf(r), chosen: r === chosen && candidate, base: baseFor(r) })),
    actions: candidate ? { disasm: { cpu: chosen.cpu, base: baseFor(chosen) } } : {},
  };
  if (conflict) conflict.actions = { disasm: { cpu: top.cpu, base: baseFor(top) } };
  return conflict ? [finding, conflict] : [finding];
}

/** byte entropy (0..1) of a pseudo-random block of n bytes: what "random" reaches at the data map's block size */
function randomEntropy(n) {
  const h = new Uint32Array(256);
  for (let i = 0; i < n; i++) h[Math.imul(i + 12345, 2654435761) >>> 24]++;
  let e = 0;
  for (const c of h) if (c) e -= (c / n) * Math.log2(c / n);
  return e / 8;
}

function contentFinding(d) {
  const m = dataMap(d);
  const random = randomEntropy(m.blockBytes) - 0.03;
  let fill = 0;
  let text = 0;
  let high = 0;
  for (let b = 0; b < m.count; b++) {
    if (m.cls[b] === BLOCK_FILL) fill++;
    else if (m.cls[b] === BLOCK_TEXT) text++;
    else if (m.entropy[b] >= random) high++;
  }
  const details = [['Fill (00 / FF)', pct(fill / m.count)], ['ASCII text', pct(text / m.count)], ['Near-random bytes', `${pct(high / m.count)}${high / m.count > 0.5 ? ' — compressed or encrypted?' : ''}`]];
  const sound = d.length <= 64 << 20 ? findSoundRegions(d) : [];
  if (sound.length) {
    const bytes = sound.reduce((s, r) => s + r.end - r.start, 0);
    details.push(['Sample-like regions', `${sound.length} (${pct(bytes / d.length)} of the data, first at ${hexN(sound[0].start)})`]);
  }
  return { kind: 'content', id: 'content', title: 'Content', confidence: 'info', details, actions: sound.length ? { offset: sound[0].start, page: 'audio' } : {} };
}

const ORDER = { high: 0, medium: 1, low: 2, info: 3 };
const KIND_ORDER = { console: 0, firmware: 0, format: 1, cpu: 2, code: 3, content: 4 };

/**
 * @returns {Array<{kind, id, title, confidence: 'high'|'medium'|'low'|'info', details: [string, string][],
 *          actions: { disasm?: {cpu, base}, tiles?: string, offset?: number }, offset?: number}>}
 */
/**
 * The CPUs the headers and vectors of the data name (D116), without the code statistics: fast, for the CPU
 * picker's Detected list. [{ cpu, base?, why }] — base when the finding gives one (or the CPU has a usual one).
 */
export function headerCpus(d, rules) {
  if (!d.length) return [];
  const out = [];
  const add = (cpu, base, why) => {
    if (!cpu || out.some((x) => x.cpu === cpu)) return;
    const b = base ?? cpuById(cpu).defaultBase;
    out.push(b === undefined ? { cpu, why } : { cpu, base: b, why });
  };
  for (const f of [...consoleFindings(d, rules), ...espFindings(d), ...cpuFindings(d, rules)]) {
    if (f.actions?.disasm) add(f.actions.disasm.cpu, f.actions.disasm.base, f.title);
    for (const c of f.cpus ?? []) add(c, undefined, f.title);
  }
  return out;
}

/**
 * A ZX Spectrum snapshot (D146): .z80 / .sna / .szx, checked by unpacking it. Actions add the Unpack step and then
 * open the memory (unpack), Disasm at PC with base 0x4000 (unpackDisasm, the CPU's view of a 128K), or the screen
 * on Linear graphics (unpackScreen).
 */
function snapshotFindings(d) {
  const z = zxSnapshot(d);
  if (!z) return [];
  const h = z.header;
  const ext = z.format.slice(3);
  const hx = (n) => `0x${n.toString(16).toUpperCase().padStart(4, '0')}`;
  const details = [['Model', h.model], ['Format', `.${ext}${h.version ? ` version ${h.version}` : ''}`],
    ['PC', `${hx(h.pc)}${h.pc < 0x4000 ? ' (in the ROM, not in the snapshot)' : ''}`], ['SP', hx(h.sp)], ['Interrupt mode', String(h.im)], ['Border', String(h.border)]];
  if (h.is128) details.push(['Paged', `bank ${h.port7ffd & 7} at 0xC000, ROM ${(h.port7ffd >> 4) & 1}, screen in bank ${h.port7ffd & 8 ? 7 : 5}`]);
  if (!z.result.ok) details.push(['Note', z.result.note ?? z.result.error ?? 'damaged']);
  details.push(['Unpacked', h.is128 ? 'banks 0–7, 16 KB each (or the 48 KB the CPU sees: base 0x4000)' : '48 KB of RAM, 0x4000–0xFFFF (base 0x4000; no ROM)']);
  const unpack = (layout) => ({ format: z.format, opts: { layout } });
  // the analysis traces from PC and the IM 2 handler (in the memory the CPU sees)
  const entries = zxEntries(h, h.is128 ? unpackAt(z.format, d, 0, { layout: 'cpu' }).data : z.result.data);
  if (h.im === 2 && entries.length > (h.pc >= 0x4000 ? 1 : 0)) details.splice(5, 0, ['IM 2 handler', hx(entries.at(-1) + 0x4000)]);
  return [{
    kind: 'format', id: z.format, title: `ZX Spectrum ${h.model} snapshot (.${ext})`,
    // a .sna has no magic, only its size: medium
    confidence: z.result.ok ? (z.format === 'zx-sna' ? 'medium' : 'high') : 'low',
    details, offset: 0, cpus: ['z80'],
    actions: {
      // each also sets up the other page (the position is shared, so only the chosen page's is set): Disasm works on
      // banks 0-7 of a 128K only with the CPU's view, so its Screen leaves Disasm alone
      unpack: { ...unpack('banks'), what: h.is128 ? 'banks 0–7' : '48K memory' },
      unpackDisasm: { ...unpack('cpu'), cpu: 'z80', base: 0x4000, at: h.pc >= 0x4000 ? h.pc - 0x4000 : 0, entries, screen: zxScreenOffset(h, 'cpu') },
      unpackScreen: { ...unpack('banks'), offset: zxScreenOffset(h, 'banks'), ...(h.is128 ? {} : { cpu: 'z80', base: 0x4000 }) },
    },
  }];
}

/**
 * The files of a Famicom Disk System image (D149): per side the disk, its files and what lies after them; the
 * card lists every file (files: rows with a Disasm of the PRG files — a Range step cuts the file out, base = its
 * load address — and Tiles of the CHR files).
 */
function fdsFindings(d, img) {
  const hx = (n, w = 4) => `0x${n.toString(16).toUpperCase().padStart(w, '0')}`;
  const sides = img.sides.filter((s) => !s.blank);
  const nFiles = sides.reduce((n, s) => n + s.files.length, 0);
  const details = [];
  if (img.header && img.declared !== img.sides.length) details.push(['fwNES header', `says ${img.declared} sides, the data has ${img.sides.length}`]);
  let empty = 0;
  for (const s of img.sides) {
    if (s.blank && !s.data) { empty++; continue; } // only counted: a reader's file may be mostly empty space
    if (s.blank) { details.push([`Side ${s.index + 1}`, `no disk info block, ${s.data.toLocaleString('en-US')} bytes of data`]); continue; }
    const hidden = s.files.filter((f) => f.hidden).length;
    details.push([`Side ${s.index + 1}: ${s.label}`,
      `${s.info.game}${s.info.type} v${s.info.version}, ${s.files.length - hidden} files${hidden ? ` + ${hidden} past the file amount` : ''}${s.count !== null && s.count > s.files.length ? ` (file amount ${s.count}: ${s.count - s.files.length} missing)` : ''}, ${s.tail.len.toLocaleString('en-US')} bytes free${s.tail.data ? `, ${s.tail.data.toLocaleString('en-US')} of them written (from ${hx(s.tail.first, 5)})` : ''}`]);
  }
  if (empty) details.push(['Empty', `${empty} more side${empty === 1 ? '' : 's'} of ${FDS_SIDE.toLocaleString('en-US')} bytes with nothing on ${empty === 1 ? 'it' : 'them'} (00 / FF)`]);
  // the vectors of each side: entries of the files they point into (offsets in the file cut out)
  const vectors = new Map(sides.map((s) => [s, fdsVectors(d, s)]));
  for (const s of sides) {
    const v = vectors.get(s);
    if (v.length) details.push([`Vectors, side ${s.index + 1}`, v.map((x) => `${x.name} ${hx(x.addr)}`).join(', ')]);
  }
  const files = sides.flatMap((s) => s.files.map((f) => {
    const entries = [...new Set(vectors.get(s).filter((v) => v.addr >= f.load && v.addr < f.load + f.size).map((v) => v.addr - f.load))];
    return {
      side: s.index + 1, sideLabel: s.label, ...f,
      actions: f.kind === 0 ? { disasm: { cpu: '6502', base: f.load, range: [f.dataAt, f.size], entries } } : f.kind === 1 ? { tiles: 'nes', offset: f.dataAt } : {},
    };
  }));
  return [{
    kind: 'format', id: 'fds-files', title: `Famicom Disk System: ${sides.length} side${sides.length === 1 ? '' : 's'}, ${nFiles} files`,
    confidence: 'high', details, actions: {}, files,
  }];
}

/** D192: an OKI MSM6295 sample ROM: its table of samples at 0 (and in each 256 KB bank). */
function okiFindings(d) {
  const tables = okiTables(d);
  if (!tables.length || tables[0].start !== 0) return [];
  const all = tables.flatMap((t) => t.samples);
  const secs = all.reduce((t, x) => t + ((x.end - x.start) * 2) / OKI_RATE, 0);
  const longest = all.reduce((x, y) => (y.end - y.start > x.end - x.start ? y : x));
  return [{
    kind: 'format', id: 'oki6295', title: 'OKI MSM6295 sample ROM', confidence: all.length >= 4 ? 'high' : 'medium',
    details: [
      ['Samples', `${all.length} in the table at 0${tables.length > 1 ? ` and in ${tables.length - 1} more 256 KB bank${tables.length > 2 ? 's' : ''}` : ''}`],
      ['Length', `${secs.toFixed(1)} s at ${OKI_RATE} Hz (1 MHz / 132; 6061 Hz with pin 7 low)`],
      ['Longest', `#${longest.index} at ${hexN(longest.start, 5)}, ${(((longest.end - longest.start) * 2) / OKI_RATE).toFixed(2)} s`],
    ],
    actions: { offset: 0, audio: { format: 'oki', rate: OKI_RATE, at: longest.start } }, offset: 0,
  }];
}

export function identify(d, rules) {
  if (!d.length) return [];
  const snap = snapshotFindings(d);
  const fds = fdsImage(d);
  const found = [...consoleFindings(d, rules), ...espFindings(d), ...snap, ...(fds ? fdsFindings(d, fds) : []), ...formatFindings(d, rules), ...okiFindings(d), ...cpuFindings(d, rules)];
  // a snapshot's pages are packed: code statistics over the file mean nothing (its card disassembles the memory);
  // a disk image: the statistics over its program files only (the rest is graphics, tables and empty space)
  // D197: a PE / ELF file names its machine: no guessing of the CPU from statistics (they would pick another one)
  const exe = found.some((f) => f.exe && f.offset === 0);
  const code = snap.length || exe ? [] : codeFinding(d, found, fds ? fdsCodeRanges(fds) : null);
  const all = [...found, ...code, contentFinding(d)];
  return all.sort((a, b) => (KIND_ORDER[a.kind] === 4 || KIND_ORDER[b.kind] === 4 ? KIND_ORDER[a.kind] - KIND_ORDER[b.kind] : 0)
    || ORDER[a.confidence] - ORDER[b.confidence] || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}
