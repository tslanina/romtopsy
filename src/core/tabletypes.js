// Element types of a table (D154): how the bytes of a table found in the code (analysis/tables.js) are read.
// A spec: { type, endian: 'le' | 'be', size (fixed / bcd / hex: 1, 2, 4), frac (fixed: fraction bits), signed
// (fixed) } — the per-table choice the Tables page keeps; the default comes from the instructions that read it.

export const TYPES = Object.freeze([
  ['u8', 'u8'], ['s8', 's8'], ['u16', 'u16'], ['s16', 's16'], ['u32', 'u32'], ['s32', 's32'],
  ['f32', 'float (32-bit)'], ['f64', 'double (64-bit)'],
  ['fixed', 'fixed point'],
  ['ptr', 'address'], ['rel', 'offset from the table'], ['lohi', 'lo / hi tables'],
  ['bcd', 'BCD'], ['hex', 'hex only'],
]);
const TYPE_IDS = TYPES.map(([id]) => id);

/** Fixed point presets: [label, size, frac, signed]. */
export const FIXED_PRESETS = Object.freeze([
  ['s1.7', 1, 7, true], ['u0.8', 1, 8, false], ['s8.8', 2, 8, true], ['u8.8', 2, 8, false], ['s1.15', 2, 15, true],
  ['s2.14', 2, 14, true], ['s4.12', 2, 12, true], ['s16.16', 4, 16, true], ['s1.31', 4, 31, true],
]);

const FIXED_SIZES = [1, 2, 4];
const sizeOfType = { u8: 1, s8: 1, u16: 2, s16: 2, u32: 4, s32: 4, f32: 4, f64: 8, lohi: 1, rel: 2 };

/** The size in bytes of one element. */
export const elemSize = (s) => sizeOfType[s.type] ?? s.size ?? 1;

/**
 * The stride of table t read as `spec`: the step the user set, else the element size, or the table's own when its
 * elements are spread out.
 */
export const strideOf = (t, spec) => (spec.type === 'lohi' ? 1 : spec.step ? spec.step : t.stride > t.width ? Math.max(t.stride, elemSize(spec)) : elemSize(spec));
/** Where the elements of table t read as `spec` start: the table, or a byte inside its first element (the y of x, y pairs). */
export const startOf = (t, spec) => t.off + (spec.type === 'lohi' ? 0 : spec.at ?? 0);
export const MAX_STEP = 256;

/** The default spec of a table found in the code. */
export function defaultSpec(t, cpu) {
  if (t.spec) return t.spec; // D214: the maps of an EEC calibration come with theirs (the y of x, y pairs; 2D)
  const endian = t.be ? 'be' : 'le';
  if (t.pair && !t.part) return { type: 'lohi', endian };
  if (t.float) return { type: t.width === 8 ? 'f64' : 'f32', endian };
  if (t.kind === 'offsets') return { type: 'rel', endian };
  const addrW = cpu && (cpu.addrMask <= 0xffff || cpu.id?.startsWith('g65816')) ? 2 : 4;
  if (t.kind === 'pointers' && t.width === addrW) return { type: 'ptr', size: t.width, endian };
  const w = t.width >= 4 ? 4 : t.width;
  return { type: `${t.signed ? 's' : 'u'}${w * 8}`, endian };
}

/** A spec from the saved params, or null when it is not a valid one. */
export function sanitizeSpec(s) {
  if (!s || typeof s !== 'object' || !TYPE_IDS.includes(s.type)) return null;
  const out = { type: s.type, endian: s.endian === 'be' ? 'be' : 'le' };
  if (s.type === 'fixed' || s.type === 'bcd' || s.type === 'hex' || s.type === 'ptr') {
    out.size = FIXED_SIZES.includes(s.size) ? s.size : 2;
  }
  if (s.type === 'fixed') {
    out.frac = Number.isInteger(s.frac) ? Math.max(0, Math.min(out.size * 8, s.frac)) : 8;
    out.signed = s.signed !== false;
  }
  // the step between elements and the byte of an element they start at, both set by the user (a part of each element)
  if (s.type !== 'lohi') {
    const size = elemSize(out);
    if (Number.isInteger(s.step) && s.step >= size && s.step <= MAX_STEP) out.step = s.step;
    if (out.step && Number.isInteger(s.at) && s.at > 0 && s.at + size <= out.step) out.at = s.at;
  }
  // D184: a 2D table (a map: `cols` values a row, stored by rows or by columns) and its axes; a 1D table can have
  // an x axis (a curve: x[i] -> value[i])
  if (Number.isInteger(s.cols) && s.cols >= 2 && s.cols <= MAX_COLS) {
    out.cols = s.cols;
    if (s.order === 'col') out.order = 'col';
  }
  const x = sanitizeAxis(s.x);
  if (x) out.x = x;
  const y = out.cols ? sanitizeAxis(s.y) : null;
  if (y) out.y = y;
  return out;
}

// ---- 2D tables and axes (D184) ----

export const MAX_COLS = 4096;
/** The types an axis can have: numbers only. */
export const AXIS_TYPES = Object.freeze(['u8', 's8', 'u16', 's16', 'u32', 's32', 'f32', 'f64', 'fixed']);

/** An axis from the saved params: { off, type, endian, size / frac / signed (fixed) }, or null. */
export function sanitizeAxis(a) {
  if (!a || typeof a !== 'object' || !Number.isInteger(a.off) || a.off < 0 || a.off >= 2 ** 32 || !AXIS_TYPES.includes(a.type)) return null;
  const s = sanitizeSpec({ type: a.type, endian: a.endian, size: a.size, frac: a.frac, signed: a.signed, step: a.step });
  return s && { off: a.off, ...s };
}

/** Rows of a table of `count` elements read as spec s (1 when it is not 2D). */
export const gridRows = (s, count) => (s.cols ? Math.floor(count / s.cols) : 1);
/** The element index of row r, column k of a 2D table with `rows` rows. */
export const gridIndex = (s, rows, r, k) => (s.order === 'col' ? k * rows + r : r * s.cols + k);

/** The values of an axis: n elements, one after another (or every `step` bytes: the x of x, y pairs, D214). */
export function axisElems(data, axis, n) {
  return exportElems(data, axis.off, axis, axis.step ?? elemSize(axis), n, -1);
}

/**
 * Whether a list of numbers rises (or falls) all the way: an axis does. The last value may repeat (D214: an EEC curve
 * runs its x down to the smallest value and repeats that to its end).
 */
export function monotonic(values) {
  if (values.some((v) => !Number.isFinite(v))) return false;
  let n = values.length;
  while (n > 2 && values[n - 2] === values[n - 1]) n--;
  values = values.slice(0, n);
  if (values.length < 2) return false;
  const up = values[1] > values[0];
  for (let i = 1; i < values.length; i++) if (up ? !(values[i] > values[i - 1]) : !(values[i] < values[i - 1])) return false;
  return true;
}

/**
 * A map header at `off` (D184), the usual layout of the lookup tables of controllers: the counts, then the axes, then
 * the values. dims 2: nx, ny (each `size` bytes), the x axis (nx elements of `axis`), the y axis (ny), the values
 * (ny × nx, by rows); dims 1 (a curve): n, the x axis (n), the values (n). Returns { nx, ny, x, y, values } (offsets;
 * y -1 for a curve) or null when the counts are not 2–256 or the parts do not fit in the data.
 */
export function mapHeader(data, off, { dims, size, be, axis }) {
  const nx = readUint(data, off, size, be);
  const ny = dims === 2 ? readUint(data, off + size, size, be) : 1;
  if (nx === null || ny === null || nx < 2 || nx > 256 || (dims === 2 && (ny < 2 || ny > 256))) return null;
  const a = elemSize(axis);
  const x = off + dims * size;
  const y = dims === 2 ? x + nx * a : -1;
  const values = dims === 2 ? y + ny * a : x + nx * a;
  if (values >= data.length) return null;
  return { nx, ny, x, y, values };
}

/** "u16 BE", "fixed s8.8 LE", "u8 +1 every 2", ... */
export function specLabel(s) {
  const e = elemSize(s) > 1 && s.type !== 'lohi' ? ` ${s.endian.toUpperCase()}` : '';
  const part = `${s.type !== 'lohi' && s.step ? `${s.at ? ` +${s.at}` : ''} every ${s.step}` : ''}${s.cols ? `, ${s.cols} a row` : s.x ? ', with x' : ''}`;
  if (s.type === 'fixed') return `fixed ${s.signed ? 's' : 'u'}${s.size * 8 - s.frac}.${s.frac}${e}${part}`;
  if (s.type === 'ptr' || s.type === 'bcd' || s.type === 'hex') return `${TYPES.find(([id]) => id === s.type)[1]} ${s.size * 8}-bit${e}${part}`;
  return `${s.type === 'lohi' ? 'lo / hi' : s.type}${e}${part}`;
}

function readUint(data, at, size, be) {
  if (at < 0 || at + size > data.length) return null;
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + data[at + (be ? i : size - 1 - i)];
  return v;
}
const signExt = (v, bits) => (bits >= 32 ? v | 0 : (v << (32 - bits)) >> (32 - bits));

/**
 * Element i of a table at `off` with `stride` bytes between elements (lohi: the hi table at `hiOff`):
 * { value: number | null, raw: number[] (the bytes) } or null past the data.
 */
export function readElem(data, off, i, s, stride, hiOff = -1) {
  const be = s.endian === 'be';
  if (s.type === 'lohi') {
    const lo = data[off + i];
    const hi = hiOff >= 0 ? data[hiOff + i] : undefined;
    if (lo === undefined || hi === undefined) return null;
    return { value: lo | (hi << 8), raw: [lo, hi] };
  }
  const size = elemSize(s);
  const at = off + i * stride;
  if (at < 0 || at + size > data.length) return null;
  const raw = [...data.subarray(at, at + size)];
  if (s.type === 'f32' || s.type === 'f64') {
    const dv = new DataView(data.buffer, data.byteOffset + at, size);
    return { value: size === 4 ? dv.getFloat32(0, !be) : dv.getFloat64(0, !be), raw };
  }
  const u = readUint(data, at, Math.min(size, 4), be);
  switch (s.type) {
    case 's8': case 's16': case 's32': return { value: signExt(u, size * 8), raw };
    case 'fixed': return { value: (s.signed ? signExt(u, size * 8) : u) / 2 ** s.frac, raw };
    case 'bcd': {
      let v = 0;
      let ok = true;
      for (const b of be ? raw : [...raw].reverse()) {
        if ((b >> 4) > 9 || (b & 15) > 9) ok = false;
        v = v * 100 + (b >> 4) * 10 + (b & 15);
      }
      return { value: ok ? v : null, raw };
    }
    case 'rel': return { value: off + u, raw }; // the offset in the data it points to
    default: return { value: u, raw };
  }
}

const trimNum = (x) => {
  if (!Number.isFinite(x)) return String(x);
  if (Number.isInteger(x)) return String(x);
  const t = Math.abs(x) >= 1e7 || Math.abs(x) < 1e-4 ? x.toExponential(6) : x.toPrecision(8);
  return t.includes('e') ? t.replace(/\.?0+e/, 'e') : t.replace(/\.?0+$/, '');
};
const hx = (v, d) => `0x${(v >>> 0).toString(16).toUpperCase().padStart(d, '0')}`;

/** The value as text (ptr / rel: an address; name(addr) gives its label, if any). */
export function formatValue(e, s, name = () => null) {
  if (!e) return '';
  if (e.value === null) return '—';
  if (s.type === 'ptr' || s.type === 'lohi') {
    const n = name(e.value);
    return n ? `${hx(e.value, 4)} ${n}` : hx(e.value, 4);
  }
  if (s.type === 'rel') return `→ ${hx(e.value, 4)}`;
  if (s.type === 'hex') return e.raw.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  if (s.type === 'u16' || s.type === 'u32') return `${e.value} (${hx(e.value, s.type === 'u16' ? 4 : 8)})`;
  return trimNum(e.value);
}

/** The bytes as hex in the order of the data. */
export const rawHex = (e) => (e ? e.raw.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ') : '');

// data directives per CPU family: [1, 2, 4 bytes]
const DIRECTIVES = [
  [/^(68000)$/, ['dc.b', 'dc.w', 'dc.l']],
  [/^(arm|thumb|a64|mips|riscv|sh|tricore|v810|e132xs)/, ['.byte', '.hword', '.word']],
  [/./, ['db', 'dw', 'dd']],
];

/** A C identifier from a label: tab_8000 stays, other characters become _. */
export const cName = (label) => {
  const n = String(label).replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(n) ? n : `t_${n}`;
};

/** The elements of a table as read for export: [{ value, raw }] (stops at the end of the data). */
function exportElems(data, start, s, stride, count, hiOff) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const e = readElem(data, start, i, s, stride, hiOff);
    if (!e) break;
    out.push(e);
  }
  return out;
}

const C_INT = { u8: 'uint8_t', s8: 'int8_t', u16: 'uint16_t', s16: 'int16_t', u32: 'uint32_t', s32: 'int32_t' };

/**
 * The table as a C array of its values in the chosen type (D179): integers as their C type, float / double and
 * fixed point as numbers (fixed: converted, the format in a comment), addresses and lo / hi pairs as unsigned hex,
 * offsets as they are stored (from the table), BCD as the numbers it holds. `start` is where the elements start
 * (startOf), `stride` the step between them.
 */
export function tableC(data, s, { start, stride, count, label, hiOff = -1 }) {
  const els = exportElems(data, start, s, stride, count, hiOff);
  const { type, fmt, note } = cFormat(s, start);
  const name = cName(label);
  // D184: the axes first (name_x, name_y), then a 2D table as [rows][cols] — by rows whatever its order in the data
  const axisC = (axis, n, suffix, what) => {
    const a = axisElems(data, axis, n);
    const f = cFormat(axis, axis.off);
    return `static const ${f.type} ${name}_${suffix}[${a.length}] = {${f.note} /* ${what} */\n    ${a.map(f.fmt).join(', ')},\n};\n`;
  };
  if (s.cols) {
    const rows = gridRows(s, els.length);
    const ys = s.y ? axisElems(data, s.y, rows) : null;
    const lines = [];
    for (let r = 0; r < rows; r++) {
      const vals = [];
      for (let k = 0; k < s.cols; k++) vals.push(fmt(els[gridIndex(s, rows, r, k)]));
      lines.push(`    { ${vals.join(', ')} },${ys?.[r] ? ` // y = ${cFormat(s.y, s.y.off).fmt(ys[r])}` : ''}`);
    }
    const head = `${s.x ? axisC(s.x, s.cols, 'x', 'the x axis: one value a column') : ''}${s.y ? axisC(s.y, rows, 'y', 'the y axis: one value a row') : ''}`;
    const order = s.order === 'col' ? ' /* stored by columns in the data */' : '';
    return `${head}static const ${type} ${name}[${rows}][${s.cols}] = {${note}${order}\n${lines.join('\n')}\n};`;
  }
  const per = elemSize(s) === 1 ? 16 : 8;
  const rows = [];
  for (let i = 0; i < els.length; i += per) rows.push(`    ${els.slice(i, i + per).map(fmt).join(', ')},`);
  const head = s.x ? axisC(s.x, els.length, 'x', 'x[i] for each value[i]') : '';
  return `${head}static const ${type} ${name}[${els.length}] = {${note}\n${rows.join('\n')}\n};`;
}

// a C floating constant: the shortest text that reads back as the same value (float: as a float), with an exponent
// from 1e7 on; NaN / infinity as the <math.h> macros
function cFloat(v, suffix) {
  if (Number.isNaN(v)) return 'NAN';
  if (!Number.isFinite(v)) return `${v < 0 ? '-' : ''}INFINITY`;
  let n = v;
  if (suffix === 'f') for (let p = 1; p <= 9; p++) { n = Number(v.toPrecision(p)); if (Math.fround(n) === v) break; }
  let t = String(n);
  if (!t.includes('e') && Math.abs(n) >= 1e7) t = n.toExponential();
  return `${t}${/[.e]/.test(t) ? '' : '.0'}${suffix}`;
}

/** The C type of elements read as spec s, the text of one element, and a comment on the format. */
function cFormat(s, start) {
  const size = elemSize(s);
  const uType = (n) => `uint${n * 8}_t`;
  let type;
  let fmt;
  let note = '';
  switch (s.type) {
    case 'f32': type = 'float'; fmt = (e) => cFloat(e.value, 'f'); break;
    case 'f64': type = 'double'; fmt = (e) => cFloat(e.value, ''); break;
    case 'fixed':
      type = 'float';
      fmt = (e) => cFloat(e.value, 'f');
      note = ` /* fixed ${s.signed ? 's' : 'u'}${size * 8 - s.frac}.${s.frac}: the stored value / ${2 ** s.frac} */`;
      break;
    case 'ptr': case 'hex': type = uType(size); fmt = (e) => hx(e.value, size * 2); break;
    case 'lohi': type = 'uint16_t'; fmt = (e) => hx(e.value, 4); break;
    case 'rel': type = 'uint16_t'; fmt = (e) => hx(e.value - start, 4); note = ' /* offsets from the start of the table */'; break;
    case 'bcd': type = size === 4 ? 'uint32_t' : 'uint16_t'; fmt = (e) => (e.value === null ? `0 /* ${rawHex(e)}: not BCD */` : String(e.value)); break;
    default: type = C_INT[s.type]; fmt = s.type.startsWith('u') ? (e) => hx(e.value, size * 2) : (e) => String(e.value);
  }
  return { type, fmt, note };
}

/**
 * The table as CSV (D179): index, CPU address (addrOf(offset) → text), the bytes and the value in the chosen type
 * (numbers in decimal, addresses and raw words in hex); one row an element.
 */
export function tableCsv(data, s, { start, stride, count, hiOff = -1, addrOf }) {
  const els = exportElems(data, start, s, stride, count, hiOff);
  const size = elemSize(s);
  const value = (e) => {
    if (e.value === null) return '';
    if (s.type === 'ptr' || s.type === 'lohi' || s.type === 'hex') return hx(e.value, Math.max(4, size * 2));
    if (s.type === 'rel') return hx(e.value, 4); // the offset in the data it points to
    return trimNum(e.value);
  };
  // D184: a 2D table as a grid — the x axis (or the column numbers) in the first row, the y axis (or the row
  // numbers) in the first column — so a spreadsheet opens it as the map it is
  if (s.cols) {
    const rows = gridRows(s, els.length);
    const xs = s.x ? axisElems(data, s.x, s.cols).map((e) => trimNum(e.value)) : Array.from({ length: s.cols }, (_, k) => k);
    const ys = s.y ? axisElems(data, s.y, rows).map((e) => trimNum(e.value)) : Array.from({ length: rows }, (_, r) => r);
    const out = [`y \\ x,${xs.join(',')}`];
    for (let r = 0; r < rows; r++) {
      const vals = [];
      for (let k = 0; k < s.cols; k++) vals.push(value(els[gridIndex(s, rows, r, k)]));
      out.push(`${ys[r] ?? ''},${vals.join(',')}`);
    }
    return `${out.join('\n')}\n`;
  }
  const xs = s.x ? axisElems(data, s.x, els.length) : null;
  const out = [`index,address,bytes,${xs ? 'x,' : ''}value`];
  els.forEach((e, i) => {
    const off = s.type === 'lohi' ? start + i : start + i * stride;
    out.push(`${i},${addrOf(off)},${rawHex(e)},${xs ? `${xs[i] ? trimNum(xs[i].value) : ''},` : ''}${value(e)}`);
  });
  return `${out.join('\n')}\n`;
}

/**
 * The table as assembler source: a label line and rows of data directives (8 elements a row) in the syntax of
 * the CPU; elements whose byte order is not the CPU's are written as bytes. Values are the raw element values.
 */
export function tableSource(data, t, s, { cpuId, cpuBe, label, count, hiOff = -1 }) {
  const dirs = DIRECTIVES.find(([re]) => re.test(cpuId))[1];
  const size = elemSize(s);
  const out = [`${label}:`];
  const hex = (v, d) => `0x${v.toString(16).toUpperCase().padStart(d, '0')}`;
  const lines = (vals, dir, d) => {
    for (let i = 0; i < vals.length; i += 8) out.push(`    ${dir} ${vals.slice(i, i + 8).map((v) => hex(v, d)).join(',')}`);
  };
  if (s.type === 'lohi') {
    const lo = [];
    const hi = [];
    for (let i = 0; i < count; i++) { lo.push(data[t.off + i] ?? 0); hi.push(data[hiOff + i] ?? 0); }
    lines(lo, dirs[0], 2);
    out.push(`${label}_hi:`);
    lines(hi, dirs[0], 2);
    return out.join('\n');
  }
  // bytes: other byte order than the CPU's, 8-byte elements, or gaps between the elements (records)
  const stride = t.stride ?? size;
  const part = s.step > size; // a part of each element (the step set by the user): only that part
  const odd = size > 1 && (size > 4 || (s.endian === 'be') !== cpuBe);
  const asBytes = part ? odd : stride !== size || odd;
  const vals = [];
  for (let i = 0; i < count; i++) {
    const at = t.off + i * stride;
    const len = asBytes && !part ? stride : size;
    if (at + len > data.length) break;
    if (asBytes || size === 1) for (let k = 0; k < len; k++) vals.push(data[at + k]);
    else vals.push(readUint(data, at, size, cpuBe));
  }
  if (asBytes || size === 1) lines(vals, dirs[0], 2);
  else lines(vals, dirs[size === 2 ? 1 : 2], size * 2);
  return out.join('\n');
}
