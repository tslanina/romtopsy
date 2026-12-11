// Pipeline presets (D69): pipelines that reproduce the decryption of known MAME sets, with what MAME calls
// the set, its driver, the region and the expected files (name, size, CRC32); optionally the gfx_layout of
// the driver for the Tiles page. User presets have the same shape (stored by the UI). No DOM.

import { defaultStep, presetLoads, sanitizePipeline, addressBits, MAX_STEPS } from './transforms.js';
import { parseBitswap, rolBits } from './bitswap.js';
import { MAX_LAYOUT_TEXT } from './gfx/gfxlayout.js';

export const PRESET_FORMAT = 'romtopsy-pipeline-presets';
const PRESET_FORMATS = [PRESET_FORMAT, 'dview-pipeline-presets']; // files saved before the rename (D127)
export const MAX_USER_PRESETS = 200;

// ---- building blocks ----

const file = (name, size, crc) => ({ name, size, crc });
const concat = (sizes) => ({ type: 'region', size: 0, fill: 0, loads: presetLoads('concat', sizes) });
const interleave2 = (sizes) => ({ type: 'region', size: 0, fill: 0, loads: presetLoads('il2x1', sizes) });
const cond = (mask, value) => ({ mask, value });
const addr = (mame, size, extra = {}) => ({ ...defaultStep('addr', size), bits: parseBitswap(mame, addressBits(size)), ...extra });
const data16 = (pair, list) => ({ ...defaultStep('data16'), pair, bits: list });
const data8 = (list, c) => ({ ...defaultStep('data8'), bits: list, ...(c ? { cond: c } : {}) });
const xor = (key, c) => ({ ...defaultStep('xor'), key, ...(c ? { cond: c } : {}) });

// ---- gfx layouts as they are in the drivers ----

const DARKMIST_LAYOUTS = `// seibu/darkmist.cpp
static const gfx_layout charlayout =
{
	8,8,
	RGN_FRAC(1,2),
	4,
	{ 0, 4, RGN_FRAC(1,2)+0, RGN_FRAC(1,2)+4 },
	{ 0, 1, 2, 3, 8+0, 8+1, 8+2, 8+3 },
	{ 0*16, 1*16, 2*16, 3*16, 4*16, 5*16, 6*16, 7*16 },
	16*8
};

static const gfx_layout tilelayout =
{
	16,16,
	RGN_FRAC(1,2),
	4,
	{ 0, 4, RGN_FRAC(1,2)+0, RGN_FRAC(1,2)+4 },
	{ 0, 1, 2, 3, 8+0, 8+1, 8+2, 8+3,
			16+0, 16+1, 16+2, 16+3, 24+0, 24+1, 24+2, 24+3 },
	{ 0*32, 1*32, 2*32, 3*32, 4*32, 5*32, 6*32, 7*32,
			8*32, 9*32, 10*32, 11*32, 12*32, 13*32, 14*32, 15*32 },
	32*16
};
`;

const MUSTACHE_LAYOUTS = `// seibu/mustache.cpp
static const gfx_layout charlayout =
{
	8,8,
	RGN_FRAC(1,3),
	3,
	{ RGN_FRAC(0,3), RGN_FRAC(1,3),RGN_FRAC(2,3)},
	{ STEP8(7,-1) },
	{ STEP8(0,8) },
	8*8
};
static const gfx_layout spritelayout =
{
	16,16,
	RGN_FRAC(1,4),
	4,
	{ RGN_FRAC(1,4), RGN_FRAC(3,4),RGN_FRAC(0,4),RGN_FRAC(2,4)},
	{ STEP16(15,-1) },
	{ STEP16(0,16) },
	16*16
};
`;

// ---- Dark Mist (seibu/darkmist.cpp) ----

const DM_D16 = [9, 14, 7, 2, 6, 8, 3, 15, 10, 13, 5, 12, 0, 11, 4, 1];
const DM_FGBG = 'bitswap<24>(i, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 5, 4, 3, 2, 12, 11, 10, 9, 8, 1, 0, 7, 6)';
const darkmist = (id, region, note, files, pipeline, tiles = null) => ({
  id, game: 'Dark Mist', set: 'darkmist', driver: 'seibu/darkmist.cpp', region, note, files, pipeline, tiles,
});

const fgbg = (id, region, a, b) => darkmist(id, region,
  'decrypt_fgbgtiles(): 16-bit data line swap on words made of the two halves of the region, then an address line swap.',
  [a, b], { perSource: [[], []], combine: concat([0x10000, 0x10000]), common: [data16('halves', DM_D16), addr(DM_FGBG, 0x20000)] },
  { text: DARKMIST_LAYOUTS, name: 'tilelayout' });

const DM_SPR_FILES = [file('dm_09.rom', 0x10000, '52154b50'), file('dm_11.rom', 0x8000, '3118e2f9'), file('dm_10.rom', 0x10000, '34fd52b5'), file('dm_12.rom', 0x8000, 'cc4b9839')];

// ---- the list ----

export const PIPELINE_PRESETS = Object.freeze([
  fgbg('darkmist-fg', 'fg_gfx', file('dm_05.rom', 0x10000, 'ca79a738'), file('dm_06.rom', 0x10000, '9629ed2c')),
  fgbg('darkmist-bg', 'bg_gfx', file('dm_01.rom', 0x10000, '652aee6b'), file('dm_02.rom', 0x10000, 'e2dd15aa')),
  darkmist('darkmist-spr', 'spr_gfx',
    'decrypt_gfx(): the same data line swap, another address line swap; four loads with gaps in a 0x40000 region.',
    DM_SPR_FILES, {
      perSource: [[], [], [], []],
      combine: { type: 'region', size: 0x40000, fill: 0, loads: [0, 0x10000, 0x20000, 0x30000].map((offset, src) => ({ src, offset, from: 0, length: 0, skip: 0, group: 1, reverse: false })) },
      common: [data16('halves', DM_D16), addr('bitswap<24>(i, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 12, 11, 10, 9, 8, 5, 4, 3, 13, 7, 6, 1, 0, 2)', 0x40000)],
    }, { text: DARKMIST_LAYOUTS, name: 'tilelayout' }),
  darkmist('darkmist-tx', 'tx_gfx', 'decrypt_gfx(): text layer, the same data line swap and its own address line swap.',
    [file('dm_13.rom', 0x2000, '38bb38d9'), file('dm_14.rom', 0x2000, 'ac5a31f3')], {
      perSource: [[], []], combine: concat([0x2000, 0x2000]),
      common: [data16('halves', DM_D16), addr('bitswap<24>(i, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 3, 2, 1, 11, 10, 9, 8, 0, 7, 6, 5, 4)', 0x4000)],
    }, { text: DARKMIST_LAYOUTS, name: 'charlayout' }),
  darkmist('darkmist-bgmap', 'bg_map', 'Background map (512×64 tiles): ROM_LOAD16_BYTE pair, then an address line swap.',
    [file('dm_03.rom', 0x8000, '60b40c2a'), file('dm_04.rom', 0x8000, 'd47b8cd9')], {
      perSource: [[], []], combine: interleave2([0x8000, 0x8000]),
      common: [addr('bitswap<24>(i, 23, 22, 21, 20, 19, 18, 17, 16, 7, 6, 5, 4, 3, 15, 14, 13, 12, 9, 8, 2, 1, 11, 10, 0)', 0x10000)],
    }),
  darkmist('darkmist-fgmap', 'fg_map', 'Foreground map (64×256 tiles): ROM_LOAD16_BYTE pair, then an address line swap.',
    [file('dm_07.rom', 0x4000, '889b1277'), file('dm_08.rom', 0x4000, 'f76f6f46')], {
      perSource: [[], []], combine: interleave2([0x4000, 0x4000]),
      common: [addr('bitswap<24>(i, 23, 22, 21, 20, 19, 18, 17, 16, 15, 6, 5, 4, 3, 12, 11, 10, 9, 14, 13, 2, 1, 8, 7, 0)', 0x8000)],
    }),
  darkmist('darkmist-snd', 't5182:external', 'decrypt_snd(): data lines of the T5182 external ROM (sound data).',
    [file('dm_17.rom', 0x8000, '7723dcae')], { perSource: [[]], combine: concat([0x8000]), common: [data8([7, 1, 2, 3, 4, 5, 6, 0])] }),
  darkmist('darkmist-prg', 'maincpu (data)', 'init_darkmist(), data reads of the first 32 KB: XOR 0x20 and a data line swap, each where a pattern of address lines holds. Conditions that MAME writes as "!= 0" over two lines become two steps. Opcodes (M1) decrypt differently and are not produced.',
    [file('dm_15.rom', 0x8000, '21e6503c')], {
      perSource: [[]], combine: concat([0x8000]),
      common: [xor([0x20], cond(0x28, 0x08)), xor([0x20], cond(0x2a, 0x02)), data8([7, 6, 5, 2, 3, 4, 1, 0], cond(0x200, 0)), data8([7, 6, 5, 2, 3, 4, 1, 0], cond(0x220, 0x220))],
    }),

  // ---- Taiwan Chess Legend (igs/goldstar.cpp, init_tcl) ----
  {
    id: 'tcl-prg', game: 'Taiwan Chess Legend', set: 'tcl', driver: 'igs/goldstar.cpp', region: 'maincpu',
    note: 'init_tcl(): XOR 0x11 / 0x44 by A15, then a rotate per A1A0 (and XOR 0xF0 for A1A0 = 3) over the first 64 KB; the second 64 KB becomes the decrypted part inverted. MAME: only the first part is decrypted (and verified). The copy into the upper half is an address step on A16 = 1 that reads the lower half (address XOR 0x10000).',
    files: [file('tcl.16f', 0x20000, '8e694a58')],
    pipeline: {
      perSource: [[]], combine: concat([0x20000]),
      common: [
        { ...addr('bitswap<17>(i, 16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0)', 0x20000), xor: 0x10000, cond: cond(0x10000, 0x10000) },
        xor([0x11], cond(0x8000, 0)), xor([0x44], cond(0x8000, 0x8000)),
        data8(rolBits(4), cond(3, 0)), data8(rolBits(7), cond(3, 1)), data8(rolBits(2), cond(3, 2)),
        xor([0xf0], cond(3, 3)),
        xor([0xff], cond(0x10000, 0x10000)),
      ],
    },
    tiles: null,
  },

  // ---- Toki (seibu/toki.cpp, init_toki) ----
  {
    id: 'toki-oki', game: 'Toki', set: 'toki', driver: 'seibu/toki.cpp', region: 'oki',
    note: 'init_toki(): the OKI M6295 sample ROM has address lines A13 and A15 swapped. Listen on the Audio page (OKI ADPCM, about 8 kHz) before and after.',
    files: [file('9.m1', 0x20000, 'ae7a6b8b')],
    pipeline: { perSource: [[]], combine: concat([0x20000]), common: [addr('bitswap<24>(i, 23, 22, 21, 20, 19, 18, 17, 16, 13, 14, 15, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0)', 0x20000)] },
    tiles: null,
  },

  // ---- Seta V810 sub CPU: Mayjinsen / Mayjinsen 2 (seta/simple_st0016.cpp), JSK (seta/ssv.cpp) ----
  {
    id: 'mayjinsn-v810', game: 'Mayjinsen / Mayjinsen 2', set: 'mayjinsn', driver: 'seta/simple_st0016.cpp', region: 'sub',
    note: 'The NEC V810 sub CPU (mahjong AI): four EPROMs, one byte lane each (ROM_LOAD32_BYTE), mapped at 0xFFF80000, so the reset vector 0xFFFFFFF0 is in the last 16 bytes. Mayjinsen 2 (mayjisn2: sx007-01…04) has the same code.',
    files: [file('sx003.01', 0x20000, 'd210bfe5'), file('sx003.02', 0x20000, '61911eed'), file('sx003.03', 0x20000, '71a438ea'), file('sx003.04', 0x20000, 'fa15459f')],
    pipeline: { perSource: [[], [], [], []], combine: { type: 'region', size: 0, fill: 0, loads: presetLoads('il4x1', [0x20000, 0x20000, 0x20000, 0x20000]) }, common: [] },
    tiles: null,
    disasm: { cpu: 'v810', base: 0xfff80000 },
  },
  {
    id: 'jsk-v810', game: 'Joryuu Syougi Kyoushitsu', set: 'jsk', driver: 'seta/ssv.cpp', region: 'sub',
    note: 'The NEC V810 sub CPU (shogi AI) of an SSV board, mapped at 0xFFF80000 as in Mayjinsen; the byte lanes are u52, u38, u24, u4 (not in name order).',
    files: [file('jsk-u52.bin', 0x20000, 'b11aef0c'), file('jsk-u38.bin', 0x20000, '8e5c0de3'), file('jsk-u24.bin', 0x20000, '1fa6e156'), file('jsk-u4.bin', 0x20000, 'ec22fb41')],
    pipeline: { perSource: [[], [], [], []], combine: { type: 'region', size: 0, fill: 0, loads: presetLoads('il4x1', [0x20000, 0x20000, 0x20000, 0x20000]) }, common: [] },
    tiles: null,
    disasm: { cpu: 'v810', base: 0xfff80000 },
  },

  // ---- Mustache Boy (seibu/mustache.cpp, init_mustache) ----
  {
    id: 'mustache-spr', game: 'Mustache Boy', set: 'mustache', driver: 'seibu/mustache.cpp', region: 'sprites',
    note: 'init_mustache(), sprites: 16-bit data line swap on words made of the two halves of the region, then an address line swap (A13 / A14 moved down). The same family of Seibu protection as Dark Mist.',
    files: [file('mustache.a4', 0x8000, 'd5c3bbbf'), file('mustache.a7', 0x8000, 'e2a6012d'), file('mustache.a5', 0x8000, 'c975fb06'), file('mustache.a8', 0x8000, '2e180ee4')],
    pipeline: {
      perSource: [[], [], [], []], combine: concat([0x8000, 0x8000, 0x8000, 0x8000]),
      common: [data16('halves', [5, 7, 11, 4, 15, 10, 3, 14, 9, 2, 13, 8, 1, 12, 0, 6]),
        addr('bitswap<24>(i,23, 22, 21, 20, 19, 18, 17, 16, 15, 12, 11, 10, 9, 8, 7, 6, 5, 4, 13, 14, 3, 2, 1, 0)', 0x20000)],
    },
    tiles: { text: MUSTACHE_LAYOUTS, name: 'spritelayout' },
  },
].map((p) => Object.freeze({ ...p, builtin: true })));

export const builtinPreset = (id) => PIPELINE_PRESETS.find((p) => p.id === id) ?? null;

// ---- user presets: sanitizing, file format ----

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** A valid preset or null (user presets from localStorage or an imported file). */
export function sanitizePreset(p) {
  if (!p || typeof p !== 'object' || !Array.isArray(p.files) || !p.files.length || p.files.length > 64) return null;
  const files = p.files.map((f) => ({
    name: str(f?.name, 260),
    size: Number.isInteger(f?.size) && f.size >= 0 ? f.size : 0,
    crc: typeof f?.crc === 'string' && /^[0-9a-f]{8}$/i.test(f.crc) ? f.crc.toLowerCase() : '',
  }));
  if (files.some((f) => !f.name)) return null;
  const pipeline = sanitizePipeline(p.pipeline, files.map((f) => f.size));
  if (pipeline.common.length > MAX_STEPS) return null;
  const t = p.tiles;
  const tiles = t && typeof t.text === 'string' && t.text.length <= MAX_LAYOUT_TEXT && typeof t.name === 'string' && /^\w{0,100}$/.test(t.name)
    ? { text: t.text, name: t.name } : null;
  const id = str(p.id, 100) || `user-${Math.random().toString(36).slice(2, 10)}`;
  const dz = p.disasm;
  const disasm = dz && typeof dz.cpu === 'string' && /^[\w-]{1,20}$/.test(dz.cpu) && Number.isInteger(dz.base) && dz.base >= 0 && dz.base <= 0xffffffff
    ? { cpu: dz.cpu, base: dz.base } : null;
  return {
    id, game: str(p.game, 200) || 'Untitled', set: str(p.set, 100), driver: str(p.driver, 200), region: str(p.region, 100),
    note: str(p.note, 4000), files, pipeline, tiles, ...(disasm ? { disasm } : {}), builtin: false,
  };
}

export function serializePresets(list) {
  const clean = list.map(({ builtin, ...p }) => p);
  return JSON.stringify({ format: PRESET_FORMAT, version: 1, presets: clean }, null, 2);
}

/** Presets of an exported file (invalid ones are skipped). */
export function parsePresets(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('not a JSON file');
  }
  const list = Array.isArray(j) ? j : PRESET_FORMATS.includes(j?.format) ? j.presets : null;
  if (!Array.isArray(list)) throw new Error('not a romtopsy pipeline presets file');
  return list.slice(0, MAX_USER_PRESETS).map(sanitizePreset).filter(Boolean);
}

// ---- matching the loaded files ----

/**
 * Which loaded file stands for each expected file: by CRC, then name (case-insensitive), then size, then in
 * order among the rest.
 * @param {{ name, size, crc }[]} expected
 * @param {{ name, size, crc }[]} loaded crc may be '' while it is unknown
 * @returns {{ assign: number[], how: ('crc'|'name'|'size'|'order'|'missing')[], exact: boolean }}
 */
export function matchFiles(expected, loaded) {
  const used = new Set();
  const assign = expected.map(() => -1);
  const how = expected.map(() => 'missing');
  const pass = (kind, test) => {
    expected.forEach((e, i) => {
      if (assign[i] >= 0) return;
      const j = loaded.findIndex((l, k) => !used.has(k) && test(e, l));
      if (j >= 0) {
        assign[i] = j;
        how[i] = kind;
        used.add(j);
      }
    });
  };
  pass('crc', (e, l) => e.crc && l.crc && e.crc === l.crc && e.size === l.size);
  pass('name', (e, l) => e.name.toLowerCase() === l.name.toLowerCase());
  pass('size', (e, l) => e.size === l.size);
  pass('order', () => true);
  return { assign, how, exact: how.every((h) => h === 'crc') };
}

/**
 * The preset's pipeline for the loaded files: its per-file steps and loads follow the assignment; loaded
 * files the preset does not use get no loads; loads of missing files are dropped.
 */
export function presetSpecFor(preset, assign, loadedCount) {
  const p = preset.pipeline;
  const perSource = Array.from({ length: loadedCount }, () => []);
  assign.forEach((j, i) => {
    if (j >= 0) perSource[j] = JSON.parse(JSON.stringify(p.perSource[i] ?? []));
  });
  const loads = p.combine.loads.filter((l) => assign[l.src] >= 0).map((l) => ({ ...l, src: assign[l.src] }));
  return { perSource, combine: { ...p.combine, loads }, common: JSON.parse(JSON.stringify(p.common)) };
}

/** Presets whose files all match the loaded ones by CRC. */
export function matchingPresetIds(list, loaded) {
  return list.filter((p) => matchFiles(p.files, loaded).exact).map((p) => p.id);
}
