// Canvas colors (D19, D56): read once from the CSS tokens on :root in index.html, so every color of the app
// is defined in one place. Canvas tokens are #rrggbb.

import { rgba } from '../core/gfx/rgba.js';

/** Packed RGBA of a pixel outside the data before the checkerboard pass (decoded colors are opaque). */
export const NO_DATA = 0;

const TOKENS = {
  bg: '--bg',
  text: '--text',
  muted: '--muted',
  accent: '--accent',
  accentDim: '--accent-dim',
  nodataA: '--nodata-a',
  nodataB: '--nodata-b',
  wave: '--wave',
  waveDim: '--wave-dim',
  waveCenter: '--wave-center',
  waveSel: '--wave-sel',
  waveSelFg: '--wave-sel-fg',
  mapFill: '--map-fill',
  mapText: '--map-text',
  mapOther: '--map-other',
  codeFill: '--code-fill',
  codeNo: '--code-no',
  codeWeak: '--code-weak',
  codeYes: '--code-yes',
  codeTraced: '--code-traced',
  playhead: '--playhead',
  hmFill: '--hm-fill',
  hmText: '--hm-text',
  hmCode: '--hm-code',
  hmItem: '--hm-item',
  hmSound: '--hm-sound',
  hmPacked: '--hm-packed',
  hmData: '--hm-data',
  hmZero: '--hm-zero',
  hmFF: '--hm-ff',
  hmLow: '--hm-low',
  hmAscii: '--hm-ascii',
  hmHigh: '--hm-high',
  hmEntLo: '--hm-ent-lo',
  hmEntMid: '--hm-ent-mid',
  hmEntHi: '--hm-ent-hi',
  dcSuspect: '--dc-suspect',
  dcNote: '--dc-note',
  dcSrc: '--dc-src',
  heat0: '--heat-0', // D184: the heat map ramp of 2D tables
  heat1: '--heat-1',
  heat2: '--heat-2',
  heat3: '--heat-3',
  heat4: '--heat-4',
  heat5: '--heat-5',
  heat6: '--heat-6',
  sim0: '--sim-0', // D202: the similarity ramp of Stats (self-similarity, like the selection)
  sim1: '--sim-1',
  sim2: '--sim-2',
  sim3: '--sim-3',
  sim4: '--sim-4',
  sim5: '--sim-5',
  sim6: '--sim-6',
};

const FALLBACK = [255, 0, 255]; // a missing token shows up instead of passing unnoticed

let cache = null;

/** @returns {Record<keyof TOKENS, number> & { rgb: Record<keyof TOKENS, number[]> }} */
export function theme() {
  if (cache) return cache;
  const css = getComputedStyle(document.documentElement);
  const t = { rgb: {} };
  for (const [name, prop] of Object.entries(TOKENS)) {
    const m = /^#([0-9a-f]{6})$/i.exec(css.getPropertyValue(prop).trim());
    const n = m ? Number.parseInt(m[1], 16) : -1;
    const c = n < 0 ? FALLBACK : [n >> 16, (n >> 8) & 255, n & 255];
    t.rgb[name] = c;
    t[name] = rgba(c[0], c[1], c[2]);
  }
  cache = t;
  return t;
}

/**
 * Replaces NO_DATA pixels in the top-left w x h of a frame with the checkerboard (D55), 8 device px cells
 * anchored to the canvas, so it does not move with the zoom.
 */
export function checkerNoData(frame32, W, w, h) {
  const { nodataA, nodataB } = theme();
  for (let y = 0; y < h; y++) {
    const row = y * W;
    const yb = (y >> 3) & 1;
    for (let x = 0; x < w; x++) {
      if (frame32[row + x] === NO_DATA) frame32[row + x] = ((x >> 3) & 1) ^ yb ? nodataA : nodataB;
    }
  }
}

/** Checkerboard color of a device pixel. */
export const checkerAt = (x, y) => ((((x >> 3) ^ (y >> 3)) & 1) ? theme().nodataA : theme().nodataB);
