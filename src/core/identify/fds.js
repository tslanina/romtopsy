// Famicom Disk System images (D149): .fds sides of 65500 bytes (with or without the 16-byte fwNES header), any
// number of them one after another — a disk reader joins the sides and disks it read into one file, so every side
// boundary is checked for its own disk info block and the header's side count is not trusted. Per side: the disk
// info block (block 1), the file amount (block 2) and the files (header block 3, data block 4) as the BIOS reads
// them, the files past the file amount ("hidden": the BIOS lists only the file amount, games still load or write
// the others), and what lies after the last file (writes past the files, leftovers). From the published disk
// format (block codes 1-4, no CRCs in .fds). No DOM.

export const FDS_SIDE = 65500;
const MAGIC = '*NINTENDO-HVC*';
export const FDS_KINDS = ['PRG', 'CHR', 'VRAM'];

const isInfo = (d, p) => p + 56 <= d.length && d[p] === 1
  && [...MAGIC].every((ch, k) => d[p + 1 + k] === ch.charCodeAt(0));
const ascii = (d, p, n) => String.fromCharCode(...d.subarray(p, p + n)).replace(/[^\x20-\x7e]/g, '.');
const bcd = (b) => b.toString(16).padStart(2, '0');

/** Fields of the disk info block worth naming: [offset in the block, length, name]. */
export const FDS_INFO_FIELDS = [[15, 1, 'maker'], [16, 3, 'game'], [19, 1, 'game type'], [20, 1, 'version'],
  [21, 1, 'side'], [22, 1, 'disk number'], [23, 1, 'disk type'], [25, 1, 'boot file'], [31, 3, 'manufactured']];

function parseSide(d, at, end, index) {
  const info = {
    maker: d[at + 15], game: ascii(d, at + 16, 3), type: ascii(d, at + 19, 1), version: d[at + 20],
    side: d[at + 21], disk: d[at + 22], boot: d[at + 25],
    made: `${bcd(d[at + 31])}-${bcd(d[at + 32])}-${bcd(d[at + 33])}`, // Showa year, month, day (BCD)
  };
  let p = at + 56;
  let count = null;
  if (p + 2 <= end && d[p] === 2) {
    count = d[p + 1];
    p += 2;
  }
  const files = [];
  while (p + 17 <= end && d[p] === 3 && d[p + 16] === 4) {
    const size = d[p + 13] | (d[p + 14] << 8);
    const dataAt = p + 17;
    if (dataAt + size > end) break;
    const kind = d[p + 15];
    files.push({
      no: d[p + 1], id: d[p + 2], name: ascii(d, p + 3, 8), load: d[p + 11] | (d[p + 12] << 8), size, kind,
      kindName: FDS_KINDS[kind] ?? `type ${kind}`, headerAt: p, dataAt, hidden: count !== null && files.length >= count,
    });
    p = dataAt + size;
  }
  // after the last file: the space the disk has left; anything but zeros there was written past the files
  let tailData = 0;
  let tailFirst = -1;
  for (let i = p; i < end; i++) {
    if (d[i] !== 0) {
      tailData++;
      if (tailFirst < 0) tailFirst = i;
    }
  }
  const label = `${info.side ? 'B' : 'A'}`;
  return {
    index, at, end, info, count, files, filesEnd: p, tail: { at: p, len: end - p, data: tailData, first: tailFirst },
    key: `${info.game}${info.type}/${info.disk}/${info.side}`, label: `disk ${info.disk + 1} side ${label}`,
  };
}

/**
 * A Famicom Disk System image, or null: { header (fwNES), declared (its side count), sides: [side | { blank }] }.
 * A side: { index, at, end, info, count, files: [{ no, id, name, load, size, kind, kindName, headerAt, dataAt,
 * hidden }], filesEnd, tail: { at, len, data (non-zero bytes), first }, key (game/disk/side), label }.
 */
export function fdsImage(d) {
  const header = d.length >= 16 && d[0] === 0x46 && d[1] === 0x44 && d[2] === 0x53 && d[3] === 0x1a;
  const start = header ? 16 : 0;
  if (!isInfo(d, start)) return null;
  const sides = [];
  for (let at = start, i = 0; at + 56 <= d.length; at += FDS_SIDE, i++) {
    const end = Math.min(d.length, at + FDS_SIDE);
    if (isInfo(d, at)) sides.push(parseSide(d, at, end, i));
    else {
      let data = 0;
      for (let k = at; k < end; k++) if (d[k] !== 0 && d[k] !== 0xff) data++;
      sides.push({ index: i, at, end, blank: true, data });
    }
  }
  return { header, declared: header ? d[4] : null, sides };
}

/**
 * The vectors of a side (D149): the BIOS jumps through 0xDFF6-0xDFFF (NMI 1-3, reset, IRQ), which a PRG file of
 * the side loads: [{ name, addr }] or [].
 */
export function fdsVectors(d, side) {
  const f = (side.files ?? []).find((x) => x.kind === 0 && x.load <= 0xdff6 && x.load + x.size >= 0xe000);
  if (!f) return [];
  const at = (a) => f.dataAt + a - f.load;
  return [['NMI 1', 0xdff6], ['NMI 2', 0xdff8], ['NMI 3', 0xdffa], ['reset', 0xdffc], ['IRQ', 0xdffe]]
    .map(([name, a]) => ({ name, addr: d[at(a)] | (d[at(a) + 1] << 8) }));
}

/** The data of the PRG files (at least 256 bytes): where to look for code (Identify's ranking). */
export function fdsCodeRanges(img) {
  const out = [];
  for (const s of img.sides) for (const f of s.files ?? []) if (f.kind === 0 && f.size >= 256) out.push([f.dataAt, f.dataAt + f.size]);
  return out;
}

const sameBytes = (a, ai, b, bi, n) => {
  let diff = 0;
  let first = -1;
  for (let k = 0; k < n; k++) {
    if (a[ai + k] !== b[bi + k]) {
      diff++;
      if (first < 0) first = k;
    }
  }
  return { diff, first };
};

/**
 * Two disk images compared side by side (sides matched by game, disk number and side, so a reader's file with the
 * sides in another order still pairs up), file by file (by position on the side): { sides: [{ key, label, a, b,
 * info: [field names that differ], files: [{ name, a, b, status: 'same' | 'changed' | 'resized' | 'renamed' |
 * 'only-a' | 'only-b', diff, first (offset in A) }], tail: { a, b, diff } }] }.
 */
export function fdsCompare(da, ia, db, ib) {
  const out = [];
  const used = new Set();
  const sa = ia.sides.filter((s) => !s.blank);
  const sb = ib.sides.filter((s) => !s.blank);
  for (const A of sa) {
    const B = sb.find((s) => !used.has(s) && s.key === A.key);
    if (B) used.add(B);
    out.push(compareSide(da, A, db, B ?? null));
  }
  for (const B of sb) if (!used.has(B)) out.push(compareSide(da, null, db, B));
  return { sides: out };
}

function compareSide(da, A, db, B) {
  const side = { key: (A ?? B).key, label: (A ?? B).label, a: A, b: B, info: [], files: [], tail: null };
  if (!A || !B) return side;
  let named = 0;
  for (const [o, n, name] of FDS_INFO_FIELDS) {
    const k = sameBytes(da, A.at + o, db, B.at + o, n).diff;
    named += k;
    if (k) side.info.push(name);
  }
  if (sameBytes(da, A.at, db, B.at, 56).diff > named) side.info.push('other bytes'); // e.g. the rewrite dates
  const n = Math.max(A.files.length, B.files.length);
  for (let i = 0; i < n; i++) {
    const fa = A.files[i];
    const fb = B.files[i];
    if (!fa || !fb) {
      side.files.push({ name: (fa ?? fb).name, a: fa ?? null, b: fb ?? null, status: fa ? 'only-a' : 'only-b', diff: 0, first: -1 });
      continue;
    }
    const len = Math.min(fa.size, fb.size);
    const c = sameBytes(da, fa.dataAt, db, fb.dataAt, len);
    const hdr = sameBytes(da, fa.headerAt, db, fb.headerAt, 16).diff;
    const status = fa.name !== fb.name ? 'renamed' : fa.size !== fb.size ? 'resized' : c.diff || hdr ? 'changed' : 'same';
    side.files.push({ name: fa.name, a: fa, b: fb, status, diff: c.diff + Math.abs(fa.size - fb.size), first: c.first >= 0 ? fa.dataAt + c.first : -1, header: hdr > 0 });
  }
  const tl = Math.min(A.tail.len, B.tail.len);
  side.tail = { a: A.tail, b: B.tail, diff: sameBytes(da, A.tail.at, db, B.tail.at, tl).diff };
  return side;
}
