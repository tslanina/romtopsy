// The pipeline as C++ in the style of a MAME driver (stage 12b, D66): ROM_START with the region and its
// loads (CRC32 / SHA1 computed locally), and an init function that applies the steps in order. No DOM.
//
// MAME loads files as they are, so steps on a file become code on that file's bytes inside the region
// (gathered through its load, transformed, scattered back). Steps that change the size (Range, Lanes) on a
// file have no MAME equivalent and are left out with a warning; on the region they compact the data to its
// start and shrink `len` for the following steps.

import { regionSize, STEP_LABELS, stepSummary, CONDITIONAL } from './transforms.js';
import { crc32 } from './hash.js';

export { crc32 };

const hex = (n, w = 0) => `0x${n.toString(16).padStart(w, '0')}`;
const HEXU = (n, w) => n.toString(16).padStart(w, '0');

// ---- hashes ----

/** { crc: '8 hex digits', sha1: '40 hex digits' } (crypto.subtle: local, nothing leaves the browser). */
export async function romHashes(data) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', data));
  return { crc: HEXU(crc32(data), 8), sha1: [...digest].map((b) => HEXU(b, 2)).join('') };
}

// ---- ROM_START ----

function loadMacro(l) {
  const { group: g, skip: s } = l;
  const rev = l.reverse && g > 1;
  if (g === 1 && s === 0) return 'ROM_LOAD';
  if (g === 1 && s === 1) return 'ROM_LOAD16_BYTE';
  if (g === 1 && s === 3) return 'ROM_LOAD32_BYTE';
  if (g === 1 && s === 7) return 'ROM_LOAD64_BYTE';
  if (g === 2 && s === 0) return rev ? 'ROM_LOAD16_WORD_SWAP' : 'ROM_LOAD';
  if (g === 2 && s === 2) return rev ? 'ROM_LOAD32_WORD_SWAP' : 'ROM_LOAD32_WORD';
  if (g === 2 && s === 6) return rev ? 'ROM_LOAD64_WORD_SWAP' : 'ROM_LOAD64_WORD';
  return null;
}

/** C identifier from a file name. */
export function identifierOf(name) {
  const s = String(name ?? '').replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return !s ? 'unknown' : /^[0-9]/.test(s) ? `set_${s}` : s;
}

function romStart(spec, files, opts, warn) {
  const sizes = files.map((f) => f.size);
  const region = spec.combine;
  const size = regionSize(region, sizes);
  const loaded = region.loads.reduce((s, l) => s + Math.max(0, (l.length ? Math.min(l.length, sizes[l.src] - l.from) : sizes[l.src] - l.from)), 0);
  let flags = '0';
  if (region.fill === 0xff) flags = 'ROMREGION_ERASEFF';
  else if (region.fill) flags = `ROMREGION_ERASEVAL(${hex(region.fill, 2)})`;
  else if (loaded < size) flags = 'ROMREGION_ERASE00';
  const lines = [`ROM_START( ${opts.set} )`, `\tROM_REGION( ${hex(size, 5)}, "${opts.region}", ${flags} )`];
  for (const l of region.loads) {
    const f = files[l.src];
    if (!f) continue;
    const avail = Math.max(0, f.size - l.from);
    const len = l.length ? Math.min(l.length, avail) : avail;
    const hash = `CRC(${f.crc ?? '00000000'}) SHA1(${f.sha1 ?? '0'.repeat(40)})`;
    let macro = loadMacro(l);
    let tail = '';
    if (!macro) {
      macro = 'ROMX_LOAD';
      if (l.skip > 15) warn(`${f.name}: skip ${l.skip} is more than MAME's ROM_SKIP allows (15)`);
      tail = `, ROM_GROUPSIZE(${l.group}) | ROM_SKIP(${l.skip})${l.reverse && l.group > 1 ? ' | ROM_REVERSE' : ''}`;
    }
    const name = `"${f.name}"`;
    if (l.from === 0) {
      lines.push(`\t${macro}( ${name}, ${hex(l.offset, 5)}, ${hex(len, 5)}, ${hash}${tail} )`);
    } else {
      // the first `from` bytes land at the same place and are overwritten by the continuation
      lines.push(`\t${macro}( ${name}, ${hex(l.offset, 5)}, ${hex(l.from, 5)}, ${hash}${tail} ) // skipped part, overwritten by ROM_CONTINUE`);
      lines.push(`\tROM_CONTINUE( ${hex(l.offset, 5)}, ${hex(len, 5)} )`);
      if (len < l.from) warn(`${f.name}: the load starts at 0x${l.from.toString(16)} but is shorter than that; the skipped bytes stay in the region`);
    }
    if (l.from + len < f.size) lines.push(`\tROM_IGNORE( ${hex(f.size - l.from - len, 5)} )`);
  }
  lines.push('ROM_END');
  return lines.join('\n');
}

// ---- steps ----

const condExpr = (c, v) => `(${v} & ${hex(c.mask >>> 0)}) == ${hex(c.value >>> 0)}`;
const hasCond = (s) => CONDITIONAL.has(s.type) && s.cond && s.cond.mask;

/**
 * C++ lines of one step working on `rom[0..len)` (names given), indented by `t` tabs.
 */
function stepCode(step, rom, len, t, warn, where) {
  const ind = (k = 0) => '\t'.repeat(t + k);
  const out = [];
  const title = `${STEP_LABELS[step.type]}: ${stepSummary(step)}`;
  if (!step.on) return [`${ind()}// (off) ${title}`];
  out.push(`${ind()}// ${title}`);
  const ifc = (v) => (hasCond(step) ? `if (${condExpr(step.cond, v)}) ` : '');
  switch (step.type) {
    case 'xor': {
      if (step.key.length === 1) {
        out.push(`${ind()}for (offs_t i = 0; i < ${len}; i++)`, `${ind(1)}${ifc('i')}${rom}[i] ^= ${hex(step.key[0], 2)};`);
      } else {
        out.push(`${ind()}{`, `${ind(1)}static const uint8_t key[${step.key.length}] = { ${step.key.map((b) => hex(b, 2)).join(', ')} };`,
          `${ind(1)}for (offs_t i = 0; i < ${len}; i++)`, `${ind(2)}${ifc('i')}${rom}[i] ^= key[i % ${step.key.length}];`, `${ind()}}`);
      }
      break;
    }
    case 'data8':
      out.push(`${ind()}for (offs_t i = 0; i < ${len}; i++)`, `${ind(1)}${ifc('i')}${rom}[i] = bitswap<8>(${rom}[i], ${step.bits.join(', ')});`);
      break;
    case 'data16': {
      const bs = (hi, lo) => `bitswap<16>((${rom}[${hi}] << 8) | ${rom}[${lo}], ${step.bits.join(', ')})`;
      const body = (hi, lo, at) => [
        ...(hasCond(step) ? [`${ind(2)}if (!(${condExpr(step.cond, at)})) continue;`] : []),
        `${ind(2)}const uint16_t w = ${bs(hi, lo)};`,
        `${ind(2)}${rom}[${hi}] = w >> 8;`,
        `${ind(2)}${rom}[${lo}] = w & 0xff;`,
      ];
      if (step.pair === 'halves') {
        out.push(`${ind()}{`, `${ind(1)}const offs_t half = ${len} / 2;`, `${ind(1)}for (offs_t i = 0; i < half; i++)`, `${ind(1)}{`,
          ...body('i', 'i + half', 'i'), `${ind(1)}}`, `${ind()}}`);
      } else {
        const [hi, lo] = step.pair === 'be' ? ['i', 'i + 1'] : ['i + 1', 'i'];
        out.push(`${ind()}for (offs_t i = 0; i + 1 < ${len}; i += 2)`, `${ind()}{`, ...body(hi, lo, 'i').map((l) => l.slice(1)), `${ind()}}`);
      }
      break;
    }
    case 'addr': {
      const n = step.bits.length;
      const mask = 2 ** n - 1;
      let f = `bitswap<${n}>(i, ${step.bits.join(', ')})`;
      // bits above the list pass through (only matters when the data is larger than 2^n)
      if (n < 32) f = `((i & ~offs_t(${hex(mask)})) | ${f})`;
      if (step.xor) f = `${f} ^ ${hex(step.xor >>> 0)}`;
      out.push(`${ind()}{`, `${ind(1)}std::vector<uint8_t> buf(&${rom}[0], &${rom}[${len}]);`, `${ind(1)}for (offs_t i = 0; i < ${len}; i++)`, `${ind(1)}{`,
        ...(hasCond(step) ? [`${ind(2)}if (!(${condExpr(step.cond, 'i')})) continue;`] : []),
        `${ind(2)}const offs_t j = ${f};`, `${ind(2)}${rom}[i] = j < ${len} ? buf[j] : 0;`, `${ind(1)}}`, `${ind()}}`);
      break;
    }
    case 'byteswap':
      out.push(`${ind()}for (offs_t i = 0; i + ${step.group} <= ${len}; i += ${step.group})`, `${ind(1)}std::reverse(&${rom}[i], &${rom}[i + ${step.group}]);`);
      break;
    case 'range': {
      warn(`${where}: Range keeps 0x${step.start.toString(16)}… at the start of the region; MAME keeps the region size`);
      const end = step.length ? `std::min<offs_t>(${len}, ${hex(step.start + step.length)})` : len;
      out.push(`${ind()}{`, `${ind(1)}const offs_t end = ${end};`, `${ind(1)}const offs_t start = std::min<offs_t>(${hex(step.start)}, end);`,
        `${ind(1)}memmove(&${rom}[0], &${rom}[start], end - start);`, `${ind(1)}${len} = end - start;`, `${ind()}}`);
      break;
    }
    case 'lanes':
      warn(`${where}: Lanes compacts the data to the start of the region; MAME keeps the region size`);
      out.push(`${ind()}{`, `${ind(1)}offs_t o = 0;`, `${ind(1)}for (offs_t u = ${step.phase}; u < ${len} / ${step.unit}; u += ${step.count})`,
        `${ind(2)}for (offs_t b = 0; b < ${step.unit}; b++)`, `${ind(3)}${rom}[o++] = ${rom}[u * ${step.unit} + b];`, `${ind(1)}${len} = o;`, `${ind()}}`);
      break;
    case 'unpack':
      warn(`${where}: Unpack has no MAME equivalent and is left out (a driver unpacks in its own code)`);
      out.push(`${ind()}// not exported: unpack in the driver's own code`);
      break;
    default:
  }
  return out;
}

/** Region offset expression of byte t of a load (t counted from the load's first file byte). */
function loadPos(l, t) {
  const stride = l.group + l.skip;
  if (l.group === 1) return stride === 1 ? `${hex(l.offset)} + ${t}` : `${hex(l.offset)} + ${t} * ${stride}`;
  const inGroup = l.reverse ? `${l.group - 1} - ${t} % ${l.group}` : `${t} % ${l.group}`;
  return `${hex(l.offset)} + (${t} / ${l.group}) * ${stride} + ${inGroup}`;
}

function fileSteps(spec, files, s, t, warn) {
  const steps = spec.perSource[s] ?? [];
  if (!steps.length) return [];
  const f = files[s];
  const ind = (k = 0) => '\t'.repeat(t + k);
  const usable = steps.filter((st) => {
    if (st.on && (st.type === 'range' || st.type === 'lanes' || st.type === 'unpack')) {
      warn(`${f.name}: ${STEP_LABELS[st.type]} on a file has no MAME equivalent and is not exported (use the load's offset and length)`);
      return false;
    }
    return true;
  });
  if (!usable.some((st) => st.on)) return usable.map((st) => `${ind()}// (off) ${f.name}: ${STEP_LABELS[st.type]}: ${stepSummary(st)}`);
  const loads = spec.combine.loads.filter((l) => l.src === s);
  if (!loads.length) {
    warn(`${f.name}: not loaded into the region; its steps are not exported`);
    return [];
  }
  const lens = loads.map((l) => {
    const avail = Math.max(0, f.size - l.from);
    return l.length ? Math.min(l.length, avail) : avail;
  });
  if (loads.length > 1 || loads[0].from || lens[0] < f.size) warn(`${f.name}: its steps see only the loaded bytes; parts of the file outside the region read as 0`);
  const out = [`${ind()}{`, `${ind(1)}// ${f.name}: steps on the file, before it is combined`, `${ind(1)}std::vector<uint8_t> file(${hex(f.size)}, 0);`];
  loads.forEach((l, k) => out.push(`${ind(1)}for (offs_t t = 0; t < ${hex(lens[k])}; t++)`, `${ind(2)}file[${hex(l.from)} + t] = rom[${loadPos(l, 't')}];`));
  out.push(`${ind(1)}uint8_t *const f = file.data();`, `${ind(1)}offs_t flen = ${hex(f.size)};`);
  for (const st of usable) out.push(...stepCode(st, 'f', 'flen', t + 1, warn, f.name));
  loads.forEach((l, k) => out.push(`${ind(1)}for (offs_t t = 0; t < ${hex(lens[k])}; t++)`, `${ind(2)}rom[${loadPos(l, 't')}] = file[${hex(l.from)} + t];`));
  out.push(`${ind()}}`);
  return out;
}

/**
 * @param {object} spec pipeline
 * @param {{ name: string, size: number, crc?: string, sha1?: string }[]} files
 * @param {{ set?: string, region?: string, cls?: string }} [options]
 * @returns {{ text: string, romStart: string, init: string, warnings: string[] }}
 */
export function exportCpp(spec, files, options = {}) {
  const opts = {
    set: identifierOf(options.set || files[0]?.name),
    region: options.region || 'maincpu',
    cls: options.cls || 'driver_state',
  };
  const warnings = [];
  const warn = (w) => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  const rs = romStart(spec, files, opts, warn);
  const body = [];
  files.forEach((_, s) => {
    const code = fileSteps(spec, files, s, 1, warn);
    if (code.length) body.push(...code, '');
  });
  spec.common.forEach((st, k) => {
    body.push(...stepCode(st, 'rom', 'len', 1, warn, `step ${k + 1}`), '');
  });
  while (body.length && body[body.length - 1] === '') body.pop();
  const shrinks = spec.common.some((st) => st.on && (st.type === 'range' || st.type === 'lanes'));
  const usesLen = body.some((l) => /\blen\b/.test(l) && !/^\s*\/\//.test(l));
  const init = [
    `void ${opts.cls}::init_${opts.set}()`,
    '{',
    `\tuint8_t *const rom = memregion("${opts.region}")->base();`,
    ...(usesLen ? [`\t${shrinks ? '' : 'const '}offs_t len = memregion("${opts.region}")->bytes();`] : []),
    ...(body.length ? ['', ...body] : ['\t// no steps']),
    '}',
  ].join('\n');
  const head = [
    `// Generated by romtopsy from ${files.map((f) => f.name).join(', ') || 'no files'}.`,
    ...warnings.map((w) => `// warning: ${w}`),
  ].join('\n');
  return { text: `${head}\n\n${rs}\n\n${init}\n`, romStart: rs, init, warnings };
}
