// Platform tile presets (D34): pixel format + tile layout parameters for common platforms and data types.
// A preset sets state.gfx.pixel fields of its kind and the tiles view's tile fields; palette, tiles per
// row, zoom and grid are left alone.

const packed = (bpp, order = 'msb') => ({ kind: 'packed', bpp, order });
const planar = (planes, unit = 1, planeOrder = 'lsb') => ({ kind: 'planar', planes, unit, planeOrder });

/** Tile fields; sub-tiles default to none (= the tile). */
const tile = (tileW, tileH, { sub = [tileW, tileH], order = 'row', planes = 'row' } = {}) => ({
  tileW, tileH, subW: sub[0], subH: sub[1], subOrder: order, planeLayout: planes,
});

const p = (id, group, name, pixel, t) => Object.freeze({ id, group, name, pixel: Object.freeze(pixel), tile: Object.freeze(t) });

/** A preset given as a gfx_layout text (D67): it switches the tiles view to gfx_layout mode. */
const g = (id, group, name, layoutName, text) => Object.freeze({ id, group, name, layout: Object.freeze({ name: layoutName, text }) });

const NGP = `// Neo Geo Pocket / Color: 8x8, 2bpp, one 16-bit little-endian word per row,
// bits 15-14 = leftmost pixel (k1ge.cpp)
static const gfx_layout ngp_8x8 =
{
	8,8,
	RGN_FRAC(1,1),
	2,
	{ 0, 1 },
	{ 8, 10, 12, 14, 0, 2, 4, 6 },
	{ STEP8(0,16) },
	8*16
};
`;

const PCE_SPRITES = `// PC Engine sprites: 16x16 cells, 4 planes of 16 words each (little-endian in
// the data, bit 15 = leftmost pixel); 32-wide sprites are two cells side by side,
// a second row of cells follows 2 cells later
static const gfx_layout pce_sprite_16x16 =
{
	16,16,
	RGN_FRAC(1,1),
	4,
	{ 48*16, 32*16, 16*16, 0 },
	{ STEP8(8,1), STEP8(0,1) },
	{ STEP16(0,16) },
	64*16
};

static const gfx_layout pce_sprite_32x32 =
{
	32,32,
	RGN_FRAC(1,1),
	4,
	{ 48*16, 32*16, 16*16, 0 },
	{ STEP8(8,1), STEP8(0,1), STEP8(1024+8,1), STEP8(1024,1) },
	{ STEP16(0,16), STEP16(2048,16) },
	4*64*16
};
`;

export const PLATFORM_PRESETS = Object.freeze([
  p('gb', 'Nintendo', 'Game Boy / Color 2bpp 8×8', planar(2), tile(8, 8)),
  p('gb-obj16', 'Nintendo', 'Game Boy OBJ 8×16', planar(2), tile(8, 16)),
  p('nes', 'Nintendo', 'NES 2bpp 8×8', planar(2), tile(8, 8, { planes: 'tile' })),
  p('nes-spr16', 'Nintendo', 'NES sprites 8×16', planar(2), tile(8, 16, { sub: [8, 8], planes: 'tile' })),
  p('snes-2', 'Nintendo', 'SNES 2bpp 8×8', planar(2), tile(8, 8)),
  p('snes-4', 'Nintendo', 'SNES 4bpp 8×8', planar(4), tile(8, 8, { planes: 'pairs' })),
  p('snes-8', 'Nintendo', 'SNES 8bpp 8×8', planar(8), tile(8, 8, { planes: 'pairs' })),
  p('snes-m7', 'Nintendo', 'SNES Mode 7 8bpp 8×8', packed(8), tile(8, 8)),
  p('gba-4', 'Nintendo', 'GBA 4bpp 8×8', packed(4, 'lsb'), tile(8, 8)),
  p('gba-8', 'Nintendo', 'GBA 8bpp 8×8', packed(8), tile(8, 8)),
  p('vb', 'Nintendo', 'Virtual Boy 2bpp 8×8', packed(2, 'lsb'), tile(8, 8)),

  p('tms', 'Sega', 'SG-1000/MSX/Coleco 1bpp 8×8', packed(1), tile(8, 8)),           // TMS9918 patterns
  p('tms-spr16', 'Sega', 'SG-1000/MSX/Coleco sprites 16×16', packed(1), tile(16, 16, { sub: [8, 8], order: 'col' })),
  p('sms', 'Sega', 'Master System / Game Gear 4bpp 8×8', planar(4), tile(8, 8)),
  p('sms-spr16', 'Sega', 'Master System sprites 8×16', planar(4), tile(8, 16)),
  p('md', 'Sega', 'Mega Drive 4bpp 8×8', packed(4), tile(8, 8)),
  p('md-16', 'Sega', 'Mega Drive sprites 16×16', packed(4), tile(16, 16, { sub: [8, 8], order: 'col' })),
  p('md-24', 'Sega', 'Mega Drive sprites 24×24', packed(4), tile(24, 24, { sub: [8, 8], order: 'col' })),
  p('md-32', 'Sega', 'Mega Drive sprites 32×32', packed(4), tile(32, 32, { sub: [8, 8], order: 'col' })),

  p('pce-bg', 'NEC / Bandai', 'PC Engine BG 4bpp 8×8', planar(4), tile(8, 8, { planes: 'pairs' })),
  g('pce-spr16', 'NEC / Bandai', 'PC Engine sprites 16×16 (gfx_layout)', 'pce_sprite_16x16', PCE_SPRITES),
  g('pce-spr32', 'NEC / Bandai', 'PC Engine sprites 32×32 (gfx_layout)', 'pce_sprite_32x32', PCE_SPRITES),
  p('ws', 'NEC / Bandai', 'WonderSwan 2bpp 8×8', planar(2), tile(8, 8)),
  p('wsc-planar', 'NEC / Bandai', 'WonderSwan Color 4bpp planar 8×8', planar(4), tile(8, 8)),
  p('wsc-packed', 'NEC / Bandai', 'WonderSwan Color 4bpp packed 8×8', packed(4), tile(8, 8)),

  g('ngp', 'SNK', 'Neo Geo Pocket / Color 2bpp 8×8 (gfx_layout)', 'ngp_8x8', NGP),

  p('zx', 'Other', 'ZX Spectrum 1bpp 8×8', packed(1), tile(8, 8)),
  p('c64-hires', 'Other', 'C64 chars hi-res 1bpp 8×8', packed(1), tile(8, 8)),
  p('c64-multi', 'Other', 'C64 chars multicolor 2bpp 4×8', packed(2), tile(4, 8)),

  p('mame-8x8x1', 'Arcade (MAME)', 'gfx_8x8x1', packed(1), tile(8, 8)),
  p('mame-8x8x4-msb', 'Arcade (MAME)', 'gfx_8x8x4_packed_msb', packed(4), tile(8, 8)),
  p('mame-8x8x4-lsb', 'Arcade (MAME)', 'gfx_8x8x4_packed_lsb', packed(4, 'lsb'), tile(8, 8)),
  p('mame-16x16x4-msb', 'Arcade (MAME)', 'gfx_16x16x4_packed_msb', packed(4), tile(16, 16)),
  p('mame-16x16x4-lsb', 'Arcade (MAME)', 'gfx_16x16x4_packed_lsb', packed(4, 'lsb'), tile(16, 16)),
  p('mame-row2x2-msb', 'Arcade (MAME)', 'gfx_8x8x4_row_2x2_group_packed_msb', packed(4), tile(16, 16, { sub: [8, 8], order: 'row' })),
  p('mame-row2x2-lsb', 'Arcade (MAME)', 'gfx_8x8x4_row_2x2_group_packed_lsb', packed(4, 'lsb'), tile(16, 16, { sub: [8, 8], order: 'row' })),
  p('mame-col2x2-msb', 'Arcade (MAME)', 'gfx_8x8x4_col_2x2_group_packed_msb', packed(4), tile(16, 16, { sub: [8, 8], order: 'col' })),
  p('mame-col2x2-lsb', 'Arcade (MAME)', 'gfx_8x8x4_col_2x2_group_packed_lsb', packed(4, 'lsb'), tile(16, 16, { sub: [8, 8], order: 'col' })),
  p('mame-8x8x8', 'Arcade (MAME)', '8×8 8bpp raw', packed(8), tile(8, 8)),
]);

const BY_ID = new Map(PLATFORM_PRESETS.map((x) => [x.id, x]));

export function platformPreset(id) {
  return BY_ID.get(id);
}

/**
 * Key of the settings that affect decoding: fields of other pixel kinds, the plane layout of non-planar
 * formats and the sub-tile order of single-row/column compound tiles do not matter.
 */
export function decodingKey(pixel, t) {
  const px = pixel.kind === 'packed' ? [pixel.kind, pixel.bpp, pixel.order]
    : pixel.kind === 'planar' ? [pixel.kind, pixel.planes, pixel.unit, pixel.planeOrder]
      : [pixel.kind, pixel.color, pixel.endian, pixel.expand];
  const compound = t.subW !== t.tileW || t.subH !== t.tileH;
  const cols = t.tileW / t.subW;
  const rows = t.tileH / t.subH;
  const order = compound && cols > 1 && rows > 1 ? t.subOrder : '';
  const sub = compound ? `${t.subW}x${t.subH}` : '';
  const planes = pixel.kind === 'planar' ? t.planeLayout : '';
  return [...px, t.tileW, t.tileH, sub, order, planes].join('/');
}

/**
 * One preset per distinct decoding (the first in list order), e.g. Game Boy / SNES 2bpp / WonderSwan
 * decode the same: random presets draw from these, so every click changes the image.
 * @returns {string[]} ids
 */
export function distinctPresets() {
  const seen = new Set();
  const ids = [];
  for (const x of PLATFORM_PRESETS) {
    const key = x.layout ? `gfx/${x.layout.name}/${x.layout.text}` : decodingKey(x.pixel, x.tile);
    if (!seen.has(key)) {
      seen.add(key);
      ids.push(x.id);
    }
  }
  return ids;
}

/**
 * Presets whose decoding equals the current settings (several presets may share a format).
 * @returns {string[]} ids
 */
export function matchingPresets(pixel, viewParams) {
  if (viewParams.layoutMode === 'gfx') {
    return PLATFORM_PRESETS.filter((x) => x.layout && x.layout.text === viewParams.layoutText
      && x.layout.name === viewParams.layoutName).map((x) => x.id);
  }
  const key = decodingKey(pixel, viewParams);
  return PLATFORM_PRESETS.filter((x) => !x.layout && decodingKey({ ...pixel, ...x.pixel }, { ...viewParams, ...x.tile }) === key).map((x) => x.id);
}
