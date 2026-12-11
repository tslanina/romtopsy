// PE and ELF executables (D197), for finding the data in them — not to analyze the code (that is what IDA and
// the like are for): the sections with their file offsets and addresses, the overlay after them, PE imports
// (with the imphash), exports and resources, ELF symbols with their sizes (the data objects: tables, arrays,
// strings), and the CPU when romtopsy has a disassembler for it. No DOM.

import { u16le, u16be, u32le, u32be } from './bytes.js';

const ascii = (d, o, max = 256) => {
  let s = '';
  for (let i = o; i < Math.min(d.length, o + max) && d[i]; i++) s += String.fromCharCode(d[i]);
  return s;
};

// ---- MD5 (for the imphash) ----

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
/** MD5 of bytes, as hex. */
export function md5(bytes) {
  const n = bytes.length;
  const total = ((n + 8) >> 6) + 1;
  const w = new Uint32Array(total * 16);
  for (let i = 0; i < n; i++) w[i >> 2] |= bytes[i] << ((i & 3) * 8);
  w[n >> 2] |= 0x80 << ((n & 3) * 8);
  w[total * 16 - 2] = (n * 8) >>> 0;
  w[total * 16 - 1] = Math.floor(n / 0x20000000);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let blk = 0; blk < total; blk++) {
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; } else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; } else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; } else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const t = d;
      d = c;
      c = b;
      const x = (a + f + MD5_K[i] + w[blk * 16 + g]) | 0;
      const s = MD5_S[(i >> 4) * 4 + (i & 3)];
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
      a = t;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((k) => ((v >>> k) & 255).toString(16).padStart(2, '0')).join('')).join('');
}

// ---- PE ----

const PE_MACHINE = { 0x14c: ['x86 (32-bit)', null], 0x8664: ['x86-64', null], 0x1c0: ['ARM', 'arm'], 0x1c2: ['ARM Thumb', 'thumb'], 0x1c4: ['ARM Thumb-2', 'thumb2'],
  0xaa64: ['ARM64', 'a64'], 0x166: ['MIPS', 'mips'], 0x1a2: ['SH-3', 'sh4'], 0x1a3: ['SH-3 DSP', 'sh4'], 0x1a6: ['SH-4', 'sh4'], 0x5032: ['RISC-V 32', 'riscv32'], 0x5064: ['RISC-V 64', 'riscv64'] };
export const PE_RESOURCE_TYPES = { 1: 'cursor', 2: 'bitmap', 3: 'icon', 4: 'menu', 5: 'dialog', 6: 'string table', 7: 'font directory', 8: 'font', 9: 'accelerators',
  10: 'raw data (RCDATA)', 11: 'message table', 12: 'cursor group', 14: 'icon group', 16: 'version', 17: 'dialog include', 19: 'plug and play', 20: 'VxD',
  21: 'animated cursor', 22: 'animated icon', 23: 'HTML', 24: 'manifest' };
const MAX_LIST = 20000;

/**
 * The PE file at s (an MZ header pointing to "PE\0\0"), or null. Offsets in the result are of `d`.
 * @returns {{ kind: 'pe', machine, machineName, cpu, wide, imageBase, entry, entryOff, subsystem, dll, sections:
 *   [{ name, va, vsize, off, size, flags: 'rwx', code }], end, overlay: { off, size, signature } | null,
 *   imports: [{ dll, names: string[] }], imphash, exports: [{ name, va, off }], resources: [{ type, name, lang, off,
 *   size }] }}
 */
export function parsePE(d, s = 0) {
  if (d[s] !== 0x4d || d[s + 1] !== 0x5a || s + 0x40 > d.length) return null;
  const lfanew = u32le(d, s + 0x3c);
  const h = s + lfanew;
  if (lfanew < 0x40 || h + 24 > d.length || u32be(d, h) !== 0x50450000) return null;
  const c = h + 4;
  const machine = u16le(d, c);
  const nsec = u16le(d, c + 2);
  const optSize = u16le(d, c + 16);
  const chars = u16le(d, c + 18);
  const o = c + 20;
  const magic = u16le(d, o);
  if (nsec < 1 || nsec > 96 || (magic !== 0x10b && magic !== 0x20b)) return null;
  const wide = magic === 0x20b;
  const entry = u32le(d, o + 16);
  const imageBase = wide ? u32le(d, o + 24) + u32le(d, o + 28) * 2 ** 32 : u32le(d, o + 28);
  const subsystem = u16le(d, o + 68);
  const ndirs = Math.min(16, u32le(d, o + (wide ? 108 : 92)));
  const dirAt = o + (wide ? 112 : 96);
  const dir = (k) => (k < ndirs ? { rva: u32le(d, dirAt + 8 * k), size: u32le(d, dirAt + 8 * k + 4) } : { rva: 0, size: 0 });
  const sections = [];
  let end = o + optSize + nsec * 40 - s;
  for (let i = 0; i < nsec; i++) {
    const p = o + optSize + i * 40;
    if (p + 40 > d.length) return null;
    const sc = u32le(d, p + 36);
    const sec = { name: ascii(d, p, 8), va: u32le(d, p + 12), vsize: u32le(d, p + 8), off: s + u32le(d, p + 20), size: u32le(d, p + 16),
      flags: `${sc & 0x40000000 ? 'r' : '-'}${sc & 0x80000000 ? 'w' : '-'}${sc & 0x20000000 ? 'x' : '-'}`, code: !!(sc & 0x20000020) };
    if (sec.size && sec.off - s) end = Math.max(end, sec.off - s + sec.size);
    sections.push(sec);
  }
  const rvaToOff = (rva) => {
    for (const sec of sections) {
      if (rva >= sec.va && rva < sec.va + Math.max(sec.vsize, sec.size) && rva - sec.va < sec.size) return sec.off + rva - sec.va;
    }
    return rva < sections[0]?.va && s + rva < d.length ? s + rva : -1; // the headers
  };
  const [machineName, cpu] = PE_MACHINE[machine] ?? [`machine 0x${machine.toString(16)}`, null];
  // the overlay: data after the last section (often an installer's payload, or the signature)
  const cert = dir(4); // its "RVA" is a file offset
  let overlay = null;
  if (s + end < d.length) {
    const signature = cert.size > 0 && cert.rva >= end && cert.rva + cert.size <= d.length - s + 8;
    overlay = { off: s + end, size: d.length - s - end, signature };
  }
  // imports
  const imports = [];
  const imp = dir(1);
  let count = 0;
  if (imp.rva) {
    let p = rvaToOff(imp.rva);
    for (let k = 0; p >= 0 && p + 20 <= d.length && k < 1024; k++, p += 20) {
      const oft = u32le(d, p);
      const nameRva = u32le(d, p + 12);
      const ft = u32le(d, p + 16);
      if (!oft && !nameRva && !ft) break;
      const no = rvaToOff(nameRva);
      const dll = no >= 0 ? ascii(d, no, 260) : '?';
      const names = [];
      let t = rvaToOff(oft || ft);
      for (let j = 0; t >= 0 && t + 8 <= d.length && j < 8192 && count < MAX_LIST; j++, t += wide ? 8 : 4) {
        const lo = u32le(d, t);
        const hi = wide ? u32le(d, t + 4) : 0;
        if (!lo && !hi) break;
        if (wide ? hi & 0x80000000 : lo & 0x80000000) names.push(`#${lo & 0xffff}`);
        else {
          const hn = rvaToOff(lo & 0x7fffffff);
          names.push(hn >= 0 ? ascii(d, hn + 2, 256) : '?');
        }
        count++;
      }
      imports.push({ dll, names });
    }
  }
  // imphash: the imports as "library.function" in lower case, the library without its extension; ordinals as ordN
  const parts = [];
  for (const im of imports) {
    const lib = im.dll.toLowerCase().replace(/\.(dll|ocx|sys)$/, '');
    for (const n of im.names) parts.push(`${lib}.${n.startsWith('#') ? `ord${n.slice(1)}` : n.toLowerCase()}`);
  }
  const imphash = parts.length ? md5(new TextEncoder().encode(parts.join(','))) : null;
  // exports
  const exports = [];
  const exp = dir(0);
  if (exp.rva) {
    const e = rvaToOff(exp.rva);
    if (e >= 0 && e + 40 <= d.length) {
      const nNames = Math.min(u32le(d, e + 24), MAX_LIST);
      const funcs = rvaToOff(u32le(d, e + 28));
      const namesAt = rvaToOff(u32le(d, e + 32));
      const ords = rvaToOff(u32le(d, e + 36));
      for (let i = 0; i < nNames && funcs >= 0 && namesAt >= 0 && ords >= 0; i++) {
        const no = rvaToOff(u32le(d, namesAt + 4 * i));
        const ord = u16le(d, ords + 2 * i);
        const rva = u32le(d, funcs + 4 * ord);
        const forwarded = rva >= exp.rva && rva < exp.rva + exp.size;
        if (no >= 0 && !forwarded) exports.push({ name: ascii(d, no, 256), va: imageBase + rva, off: rvaToOff(rva) });
      }
    }
  }
  // resources: type / name / language, each leaf a piece of the file
  const resources = [];
  const rs = dir(2);
  const root = rs.rva ? rvaToOff(rs.rva) : -1;
  if (root >= 0) {
    const nameAt = (v) => {
      if (!(v & 0x80000000)) return v;
      const p = root + (v & 0x7fffffff);
      const len = u16le(d, p);
      let t = '';
      for (let i = 0; i < Math.min(len, 64); i++) t += String.fromCharCode(u16le(d, p + 2 + 2 * i));
      return t;
    };
    const entries = (p) => {
      if (p + 16 > d.length) return [];
      const n = Math.min(u16le(d, p + 12) + u16le(d, p + 14), 4096);
      return Array.from({ length: n }, (_, i) => ({ id: u32le(d, p + 16 + 8 * i), to: u32le(d, p + 20 + 8 * i) }));
    };
    for (const t of entries(root)) {
      if (!(t.to & 0x80000000)) continue;
      for (const nm of entries(root + (t.to & 0x7fffffff))) {
        if (!(nm.to & 0x80000000)) continue;
        for (const lg of entries(root + (nm.to & 0x7fffffff))) {
          if (lg.to & 0x80000000) continue;
          const leaf = root + lg.to;
          const off = rvaToOff(u32le(d, leaf));
          const size = u32le(d, leaf + 4);
          if (off < 0 || !size || off + size > d.length || resources.length >= 4096) continue;
          const ty = nameAt(t.id);
          resources.push({ type: typeof ty === 'number' ? PE_RESOURCE_TYPES[ty] ?? `type ${ty}` : ty, typeId: typeof ty === 'number' ? ty : null, name: nameAt(nm.id), lang: lg.id, off, size });
        }
      }
    }
  }
  return {
    kind: 'pe', machine, machineName, cpu, wide, imageBase, entry: imageBase + entry, entryOff: rvaToOff(entry), subsystem, dll: !!(chars & 0x2000),
    sections, end, overlay, imports, imphash, exports, resources,
  };
}

// ---- ELF ----

const ELF_MACHINE = { 2: ['SPARC', null], 3: ['x86 (32-bit)', null], 4: ['68000', '68000'], 8: ['MIPS', 'mips'], 20: ['PowerPC', 'ppc'], 21: ['PowerPC 64', null],
  36: ['NEC V800', 'v810'], 40: ['ARM', 'arm'], 42: ['SuperH', 'sh4'], 44: ['TriCore', 'tricore'], 46: ['H8/300', 'h8'], 47: ['H8/300H', 'h8h'], 48: ['H8S', 'h8s'],
  62: ['x86-64', null], 183: ['AArch64', 'a64'], 243: ['RISC-V', 'riscv'] };
const SHT_NOBITS = 8;

/**
 * The ELF file at s, or null.
 * @returns {{ kind: 'elf', machine, machineName, cpu, wide, le, type, entry, entryOff, sections: [{ name, va, off, size,
 *   flags, code, nobits }], segments: [{ va, off, size, memsize, flags }], end, overlay, symbols: [{ name, va, off, size,
 *   type: 'func'|'object'|'other', section }], needed: [library], imported: [symbol] }} (entryOff -1 for entry 0: a
 *   shared library has none)
 */
export function parseELF(d, s = 0) {
  if (d[s] !== 0x7f || d[s + 1] !== 0x45 || d[s + 2] !== 0x4c || d[s + 3] !== 0x46) return null;
  const wide = d[s + 4] === 2;
  const le = d[s + 5] === 1;
  if ((d[s + 4] !== 1 && !wide) || (d[s + 5] !== 1 && d[s + 5] !== 2)) return null;
  const r16 = (p) => (le ? u16le(d, s + p) : u16be(d, s + p));
  const r32 = (p) => (le ? u32le(d, s + p) : u32be(d, s + p));
  const r64 = (p) => (le ? r32(p) + r32(p + 4) * 2 ** 32 : r32(p) * 2 ** 32 + r32(p + 4));
  const rw = (p) => (wide ? r64(p) : r32(p));
  const type = r16(0x10);
  const machine = r16(0x12);
  const entry = rw(0x18);
  const phoff = rw(wide ? 0x20 : 0x1c);
  const shoff = rw(wide ? 0x28 : 0x20);
  const phent = r16(wide ? 0x36 : 0x2a);
  const phnum = r16(wide ? 0x38 : 0x2c);
  const shent = r16(wide ? 0x3a : 0x2e);
  const shnum = r16(wide ? 0x3c : 0x30);
  const shstr = r16(wide ? 0x3e : 0x32);
  const segments = [];
  let end = Math.max(wide ? 0x40 : 0x34, phoff + phent * phnum, shoff + shent * shnum);
  for (let i = 0; i < phnum && s + phoff + (i + 1) * phent <= d.length; i++) {
    const p = phoff + i * phent;
    if (r32(p) !== 1) continue; // PT_LOAD
    const seg = wide
      ? { off: r64(p + 8), va: r64(p + 16), size: r64(p + 32), memsize: r64(p + 40), f: r32(p + 4) }
      : { off: r32(p + 4), va: r32(p + 8), size: r32(p + 16), memsize: r32(p + 20), f: r32(p + 24) };
    segments.push({ va: seg.va, off: s + seg.off, size: seg.size, memsize: seg.memsize, flags: `${seg.f & 4 ? 'r' : '-'}${seg.f & 2 ? 'w' : '-'}${seg.f & 1 ? 'x' : '-'}` });
    end = Math.max(end, seg.off + seg.size);
  }
  const raw = [];
  for (let i = 0; i < shnum && s + shoff + (i + 1) * shent <= d.length; i++) {
    const p = shoff + i * shent;
    const sh = wide
      ? { name: r32(p), type: r32(p + 4), flags: r64(p + 8), addr: r64(p + 16), off: r64(p + 24), size: r64(p + 32), link: r32(p + 40), entsize: r64(p + 56) }
      : { name: r32(p), type: r32(p + 4), flags: r32(p + 8), addr: r32(p + 12), off: r32(p + 16), size: r32(p + 20), link: r32(p + 24), entsize: r32(p + 36) };
    raw.push(sh);
    if (sh.type !== SHT_NOBITS && sh.type !== 0) end = Math.max(end, sh.off + sh.size);
  }
  if (end > d.length - s + 0x100000) return null; // headers that point far past the data: not an ELF file
  const strAt = raw[shstr] && raw[shstr].type !== SHT_NOBITS ? s + raw[shstr].off : -1;
  const sections = raw.map((sh) => ({
    name: strAt >= 0 ? ascii(d, strAt + sh.name, 64) : '', va: sh.addr, off: s + sh.off, size: sh.type === SHT_NOBITS ? 0 : sh.size, memsize: sh.size,
    flags: `${sh.flags & 2 ? 'r' : '-'}${sh.flags & 1 ? 'w' : '-'}${sh.flags & 4 ? 'x' : '-'}`, code: !!(sh.flags & 4), nobits: sh.type === SHT_NOBITS, type: sh.type,
  }));
  const vaToOff = (va) => {
    for (const sec of sections) if (!sec.nobits && sec.size && va >= sec.va && va < sec.va + sec.size && sec.flags[0] === 'r') return sec.off + va - sec.va;
    for (const seg of segments) if (va >= seg.va && va < seg.va + seg.size) return seg.off + va - seg.va;
    return -1;
  };
  // symbols (.symtab, else .dynsym): functions and data objects with their sizes
  const symbols = [];
  const tabs = raw.map((sh, i) => ({ sh, i })).filter(({ sh }) => sh.type === 2 || sh.type === 11);
  tabs.sort((a, b) => a.sh.type - b.sh.type); // the full table first
  const seen = new Set();
  const imported = new Set();
  let thumbFuncs = 0;
  for (const { sh } of tabs) {
    const strtab = raw[sh.link];
    if (!strtab || strtab.type === SHT_NOBITS) continue;
    const ent = wide ? 24 : 16;
    for (let p = sh.off; p + ent <= sh.off + sh.size && s + p + ent <= d.length && symbols.length < MAX_LIST; p += ent) {
      const name = ascii(d, s + strtab.off + r32(p), 4096); // C++ mangled names run past 128 (D201)
      const info = wide ? d[s + p + 4] : d[s + p + 12];
      const shndx = wide ? r16(p + 6) : r16(p + 14);
      let va = wide ? r64(p + 8) : r32(p + 4);
      const size = wide ? r64(p + 16) : r32(p + 8);
      const t = info & 15;
      if (name && shndx === 0 && sh.type === 11 && imported.size < MAX_LIST) imported.add(name); // undefined: imported (D201)
      if (!name || shndx === 0 || shndx >= 0xff00 || (t !== 1 && t !== 2)) continue;
      if (t === 2 && machine === 40 && va & 1) { va -= 1; thumbFuncs++; } // Thumb functions have bit 0 set
      const key = `${name}@${va}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sec = sections[shndx];
      // in its section (a relocatable file has every section at 0: the value counts from the section); .bss: no data in the file
      const off = sec?.nobits ? -1 : sec && va >= sec.va && va < sec.va + sec.size ? sec.off + va - sec.va : vaToOff(va);
      symbols.push({ name, va, off, size, type: t === 1 ? 'object' : 'func', section: sec?.name ?? '' });
    }
  }
  // the libraries it needs (DT_NEEDED in .dynamic, names in the section it links to) (D201)
  const needed = [];
  for (const sh of raw) {
    if (sh.type !== 6 || !raw[sh.link] || raw[sh.link].type === SHT_NOBITS) continue; // SHT_DYNAMIC
    const ent = wide ? 16 : 8;
    for (let p = sh.off; p + ent <= sh.off + sh.size && s + p + ent <= d.length && needed.length < 256; p += ent) {
      const tag = wide ? r64(p) : r32(p);
      if (tag === 0) break;
      if (tag === 1) needed.push(ascii(d, s + raw[sh.link].off + (wide ? r64(p + 8) : r32(p + 4)), 256));
    }
  }
  let [machineName, cpu] = ELF_MACHINE[machine] ?? [`machine ${machine}`, null];
  if (cpu === 'arm') cpu = entry & 1 || thumbFuncs ? (le ? 'thumb2' : 'thumb2-be') : le ? 'arm' : 'arm-be';
  else if (cpu === 'mips') cpu = le ? 'mips' : 'mips-be';
  else if (cpu === 'riscv') cpu = wide ? 'riscv64' : 'riscv32';
  else if (cpu === 'sh4') cpu = le ? 'sh4' : 'sh2';
  else if (cpu === 'ppc' && le) cpu = null; // little-endian PowerPC (Windows NT): not in the disassembler (D218)
  const overlay = s + end < d.length ? { off: s + end, size: d.length - s - end, signature: false } : null;
  return {
    kind: 'elf', machine, machineName, cpu, wide, le, type: { 1: 'relocatable', 2: 'executable', 3: 'shared object', 4: 'core' }[type] ?? `type ${type}`,
    entry, entryOff: entry ? vaToOff(machine === 40 ? Math.floor(entry / 2) * 2 : entry) : -1, sections, segments, end, overlay, symbols,
    needed, imported: [...imported],
  };
}

/** The base that puts the file offset `off` of a section at its address: base + off = va (the Disasm page's Base). */
export const sectionBase = (sec) => sec.va - sec.off;
