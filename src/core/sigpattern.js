// Code patterns (D179): the bytes of a routine as a hex search pattern ("A9 ?? 8D", the Find row's Hex mode) in
// which the bytes that another build of the program would change are ?? — the addresses. So the same routine is
// found in another version of the program, or a hook placed in one version is found in the next one. No DOM.
//
// Which bytes hold an address is found from the decoder itself, the same way for every CPU: a byte of an
// instruction with a target holds (part of) it when flipping a bit of it changes the target and nothing else (the
// mnemonic and the length stay). A target relative to the instruction (a branch, a PC-relative load) moves with
// the routine: those bytes stay when the target is inside the pattern, and become ?? when it is outside (a call to
// another function). Absolute targets are always ??. Jump table entries are ??; a literal pool word inside the
// pattern that a PC-relative load reads is ?? when it looks like an address (above 0xFFFF on a 32-bit CPU).
// Not found: addresses formed by two instructions (MIPS lui + addiu, RISC-V auipc + addi).

const FLIPS = [0x01, 0x10, 0x80];
const MOVE = 0x100; // decoded this much further on, a relative target moves by as much

function decodeAt(cpu, bytes, pc, ctx) {
  try {
    return cpu.decode(bytes, 0, pc, ctx ? { ...ctx } : undefined);
  } catch {
    return null;
  }
}

/**
 * The bytes of one instruction that hold its target: { at: indexes, relative } or null when it has no target.
 * `bytes` starts at the instruction (and holds at least cpu.maxLen bytes when the data has them).
 */
export function targetBytes(cpu, bytes, pc, ctx) {
  const d0 = decodeAt(cpu, bytes, pc, ctx);
  if (!d0 || d0.target === undefined || d0.invalid) return null;
  const len = d0.len || cpu.align;
  const mask = cpu.addrMask ?? 0xffffffff;
  const moved = decodeAt(cpu, bytes, (pc + MOVE) & mask, ctx);
  const relative = !!moved && moved.target !== undefined && (((moved.target - d0.target) & mask) >>> 0) === MOVE;
  const buf = Uint8Array.from(bytes);
  const at = [];
  for (let k = 0; k < len && k < buf.length; k++) {
    for (const x of FLIPS) {
      buf[k] ^= x;
      const d = decodeAt(cpu, buf, pc, ctx);
      buf[k] ^= x;
      if (d && !d.invalid && d.mn === d0.mn && (d.len || cpu.align) === len && d.target !== undefined && d.target !== d0.target) {
        at.push(k);
        break;
      }
    }
  }
  return { at, relative, target: d0.target, kind: d0.kind, mn: d0.mn };
}

/**
 * The pattern of the rows of a listing between offsets [start, end):
 * rows: [{ off, len, pc, cpu, ctx?, item?: true, data?: true }] in order (instructions, jump table entries,
 * data rows). The CPU is `cpu`; pc0 is the address of `start`. Returns { text, length, masked } (text: "A9 ?? 8D",
 * without ?? at either end).
 */
export function codePattern(data, rows, { start, end, pc0, cpu }) {
  const n = end - start;
  const wild = new Uint8Array(n);
  const mask = cpu.addrMask ?? 0xffffffff;
  const dist = (addr) => ((addr - pc0) & mask) >>> 0; // from the start, unsigned (a target before it is far)
  const inside = (addr) => dist(addr) < n;
  const wide = mask > 0xffff;
  const pools = []; // [offset, size] of literal words the code reads
  for (const r of rows) {
    if (r.off < start || r.off >= end) continue;
    const len = Math.min(r.len || 1, end - r.off);
    if (r.item) { // a jump table entry: an address or an offset to code that moves
      if (len >= 2) wild.fill(1, r.off - start, r.off - start + len);
      continue;
    }
    if (r.data) continue;
    const rc = r.cpu ?? cpu;
    const bytes = data.subarray(r.off, Math.min(data.length, r.off + Math.max(rc.maxLen ?? 8, len)));
    const t = targetBytes(rc, bytes, r.pc, r.ctx);
    if (!t) continue;
    if (t.relative && inside(t.target)) {
      if (t.kind === 'data') pools.push([start + dist(t.target),/(\.w|ldrh|lh|lhu)\b/i.test(t.mn) ? 2 : 4]);
      continue;
    }
    for (const k of t.at) if (r.off + k < end) wild[r.off - start + k] = 1;
  }
  if (wide) {
    for (const [o, size] of pools) {
      if (o < start || o + size > end) continue;
      let v = 0;
      for (let k = 0; k < size; k++) v = v * 256 + data[o + (cpu.endian === 'be' ? k : size - 1 - k)];
      if (v > 0xffff) wild.fill(1, o - start, o - start + size);
    }
  }
  let a = 0;
  let b = n;
  while (a < b && wild[a]) a++;
  while (b > a && wild[b - 1]) b--;
  const parts = [];
  let masked = 0;
  for (let i = a; i < b; i++) {
    if (wild[i]) { parts.push('??'); masked++; } else parts.push(data[start + i].toString(16).toUpperCase().padStart(2, '0'));
  }
  return { text: parts.join(' '), length: b - a, masked, from: start + a };
}
