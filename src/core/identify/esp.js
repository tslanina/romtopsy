// Espressif ESP32 firmware images (D92), from ESP-IDF components/bootloader_support/include/esp_app_format.h:
//   esp_image_header_t (24 bytes, packed): +0 magic 0xE9, +1 segment count (<= 16), +2 SPI mode, +3 SPI speed / size,
//   +4 entry address, +8 WP pin, +9 SPI pin drive[3], +12 chip id (16-bit), +14 min chip rev, +15 / +17 min / max
//   chip rev full, +19 reserved[4], +23 hash appended;
//   then segments: load address (32-bit), length (32-bit), data; then padding to a 16-byte boundary with the
//   checksum byte last (XOR of the segment data, seed 0xEF) and, when hash appended is set, a SHA-256 digest.
// Images are looked for at the start of the data, at 0x1000 (ESP32 / S2 bootloader), at 0x10000 (the usual
// factory app) and in the app partitions of a partition table at 0x8000 (32-byte entries, magic AA 50).

export const ESP_CHIPS = new Map([
  [0x00, 'ESP32'], [0x02, 'ESP32-S2'], [0x05, 'ESP32-C3'], [0x09, 'ESP32-S3'], [0x0c, 'ESP32-C2'], [0x0d, 'ESP32-C6'],
  [0x10, 'ESP32-H2'], [0x12, 'ESP32-P4'], [0x14, 'ESP32-C61'], [0x17, 'ESP32-C5'], [0x19, 'ESP32-H21'], [0x1c, 'ESP32-H4'],
  [0x20, 'ESP32-S31'],
]);
const XTENSA = new Set([0x00, 0x02, 0x09]); // the others are RISC-V cores without D

const u16 = (d, o) => d[o] | (d[o + 1] << 8);
const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;

/** The image at `off`, or null: { offset, chip, chipName, riscv, entry, segments: [{ load, length, data }], size, checksumOk, hashAppended } */
export function espImageAt(d, off) {
  if (off < 0 || off + 24 > d.length || d[off] !== 0xe9) return null;
  const count = d[off + 1];
  const chip = u16(d, off + 12);
  if (count < 1 || count > 16 || !ESP_CHIPS.has(chip) || d[off + 2] > 5) return null;
  const segments = [];
  let p = off + 24;
  let sum = 0xef;
  for (let i = 0; i < count; i++) {
    if (p + 8 > d.length) return null;
    const load = u32(d, p);
    const length = u32(d, p + 4);
    if (length > 0x1000000 || p + 8 + length > d.length) return null;
    for (let k = p + 8; k < p + 8 + length; k++) sum ^= d[k];
    segments.push({ load, length, data: p + 8 });
    p += 8 + length;
  }
  while ((p - off) % 16 !== 15) p++; // the checksum is the last byte of a 16-byte block
  if (p >= d.length) return null;
  const hashAppended = d[off + 23] === 1;
  return {
    offset: off, chip, chipName: ESP_CHIPS.get(chip), riscv: !XTENSA.has(chip), entry: u32(d, off + 4), segments,
    size: p + 1 - off + (hashAppended ? 32 : 0), checksumOk: d[p] === sum, hashAppended,
  };
}

/** App partitions of a partition table at 0x8000: [{ label, offset, size }]. */
export function espPartitions(d, at = 0x8000) {
  const out = [];
  for (let o = at; o + 32 <= d.length && o < at + 0xc00; o += 32) {
    if (d[o] !== 0xaa || d[o + 1] !== 0x50) break;
    let label = '';
    for (let k = 0; k < 16 && d[o + 12 + k]; k++) label += String.fromCharCode(d[o + 12 + k]);
    out.push({ type: d[o + 2], subtype: d[o + 3], offset: u32(d, o + 4), size: u32(d, o + 8), label });
  }
  return out;
}

const hex = (n, w = 1) => `0x${n.toString(16).toUpperCase().padStart(w, '0')}`;

/** Identify findings for every ESP image in the data. */
export function espFindings(d) {
  const parts = espPartitions(d);
  const where = new Map([[0, 'start'], [0x1000, 'bootloader (0x1000)'], [0x10000, 'app (0x10000)']]);
  for (const p of parts) if (p.type === 0) where.set(p.offset, `partition "${p.label}"`);
  const out = [];
  for (const [off, place] of where) {
    const img = espImageAt(d, off);
    if (!img) continue;
    const details = [
      ['Chip', `${img.chipName} (${img.riscv ? 'RISC-V' : 'Xtensa, not in the disassembler'})`],
      ['Entry', hex(img.entry, 8)],
      ['Segments', img.segments.map((s) => `${hex(s.load, 8)} ${hex(s.length)} @${hex(s.data)}`).join(', ')],
      ['Checksum', img.checksumOk ? 'ok' : 'does not match'],
    ];
    if (img.hashAppended) details.push(['SHA-256', 'appended']);
    if (parts.length && off === 0) details.push(['Partition table', parts.map((p) => `${p.label} ${hex(p.offset)}`).join(', ')]);
    const actions = { offset: off };
    const seg = img.segments.find((s) => img.entry >= s.load && img.entry < s.load + s.length);
    if (img.riscv && seg) {
      // the base maps the entry segment (other segments load elsewhere: use their load address as the base)
      actions.disasm = { cpu: 'riscv32-mcu', base: seg.load - seg.data };
      actions.offset = seg.data + (img.entry - seg.load);
    }
    out.push({
      kind: 'firmware', id: 'esp-image', title: `${img.chipName} firmware image, ${place}`,
      confidence: img.checksumOk ? 'high' : 'medium', details, actions, offset: off,
    });
  }
  return out;
}
