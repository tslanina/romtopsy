// Bookmarks (D53, D54): a view, its full settings and a position, kept in localStorage and exported /
// imported as JSON. No DOM here; the UI part is ui/bookmarks.js.
//
//   { id, name, created, file: { name, size } | null, posBits, anchorBits,
//     settings: { view, minimap, pixel, palette, views } }    (the shape of the 'applySettings' action)
//
// Settings are stored in full, not as differences from the defaults: changing a default later must not
// change what an old bookmark shows.

import { defaultState, reduce } from './state.js';
import { sanitizePipeline } from './transforms.js';

export const BOOKMARKS_FORMAT = 'romtopsy-bookmarks';
const BOOKMARKS_FORMATS = [BOOKMARKS_FORMAT, 'dview-bookmarks']; // files saved before the rename (D127)
export const BOOKMARKS_VERSION = 1;
export const MAX_NAME_LENGTH = 200;

const clone = (o) => JSON.parse(JSON.stringify(o));

/** Settings of a state in the shape applySettings takes. */
export function settingsOf(state) {
  return clone({
    view: state.view, minimap: state.minimap, encoding: state.encoding, pixel: state.gfx.pixel, palette: state.gfx.palette, views: state.views,
  });
}

export function newId() {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 2 ** 32).toString(36)}`;
}

/**
 * @param {object} state AppState
 * @param {string} name
 * @param {{ id?: string, created?: number }} [opts]
 */
export function createBookmark(state, name, opts = {}) {
  const src = state.sources[0];
  return {
    id: opts.id ?? newId(),
    name: cleanName(name),
    created: opts.created ?? Date.now(),
    file: src ? { name: src.name, size: src.size } : null,
    files: filesOf(state),
    pipeline: state.sources.length ? clone(state.pipeline) : null,
    posBits: state.offset * 8 + state.offsetBit,
    anchorBits: state.anchorBits,
    settings: settingsOf(state),
  };
}

/** Files of the state as { name, size } (D64: the pipeline and the position belong to this set). */
export const filesOf = (state) => state.sources.map((s) => ({ name: s.name, size: s.size }));

/** Same files in the same order. */
export const sameFiles = (a, b) => a.length === b.length && a.every((f, i) => f.name === b[i].name && f.size === b[i].size);

/** Valid { name, size } list from a file (old records have only `file`). */
export function parseFiles(files, file) {
  const ok = (f) => f && typeof f === 'object' && typeof f.name === 'string' && Number.isSafeInteger(f.size) && f.size >= 0;
  const list = Array.isArray(files) ? files.filter(ok).slice(0, 64) : ok(file) ? [file] : [];
  return list.map((f) => ({ name: f.name, size: f.size }));
}

/** Pipeline of a record, sanitized for its files; null without files. */
export const parsePipeline = (pipeline, files) => (files.length ? sanitizePipeline(pipeline ?? null, files.map((f) => f.size)) : null);

/**
 * State with the bookmark's view and settings; the position too when data is loaded (dataSize > 0),
 * clamped to it. Settings missing from the bookmark get the defaults.
 */
export function applyBookmark(state, bm, dataSize) {
  const def = defaultState();
  let s = { ...state, view: def.view, minimap: def.minimap, encoding: def.encoding, gfx: def.gfx, views: def.views };
  s = reduce(s, { type: 'applySettings', settings: bm.settings }, dataSize);
  if (dataSize > 0) s = reduce(s, { type: 'restorePosition', posBits: bm.posBits, anchorBits: bm.anchorBits }, dataSize);
  return s;
}

/** True when the bookmark belongs to the given loaded file ({ name, size }). */
export const isForFile = (bm, src) => !!(bm.file && src && bm.file.name === src.name && bm.file.size === src.size);

/** @returns {string} JSON text of the export file (and of the localStorage entry) */
export function serializeBookmarks(items) {
  return JSON.stringify({ format: BOOKMARKS_FORMAT, version: BOOKMARKS_VERSION, items }, null, 1);
}

/**
 * Parses and normalizes an export file. Settings go through the reducer's sanitizers (unknown keys and
 * invalid values dropped), so a damaged or foreign file cannot put odd values into the state.
 * @returns {object[]} bookmarks
 * @throws {Error} when the text is not a romtopsy (or dview) bookmarks file
 */
export function parseBookmarks(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error('not a JSON file');
  }
  if (!doc || typeof doc !== 'object' || !BOOKMARKS_FORMATS.includes(doc.format)) throw new Error('not a romtopsy bookmarks file');
  if (!Number.isInteger(doc.version) || doc.version > BOOKMARKS_VERSION) throw new Error(`unsupported bookmarks version ${doc.version}`);
  if (!Array.isArray(doc.items)) throw new Error('no bookmark list in the file');
  const out = [];
  for (const it of doc.items) {
    const bm = normalizeBookmark(it);
    if (bm) out.push(bm);
  }
  return out;
}

function normalizeBookmark(it) {
  if (!it || typeof it !== 'object' || typeof it.name !== 'string') return null;
  const bits = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const posBits = bits(it.posBits);
  const file = it.file && typeof it.file === 'object' && typeof it.file.name === 'string' && Number.isSafeInteger(it.file.size) && it.file.size >= 0
    ? { name: it.file.name, size: it.file.size } : null;
  const s = reduce(defaultState(), { type: 'applySettings', settings: it.settings && typeof it.settings === 'object' ? it.settings : {} }, 0);
  const files = parseFiles(it.files, file);
  return {
    id: typeof it.id === 'string' && it.id.length > 0 && it.id.length <= 64 ? it.id : newId(),
    name: cleanName(it.name),
    created: Number.isFinite(it.created) ? it.created : 0,
    file,
    files,
    pipeline: parsePipeline(it.pipeline, files),
    posBits,
    anchorBits: Number.isSafeInteger(it.anchorBits) && it.anchorBits >= 0 ? it.anchorBits : posBits,
    settings: settingsOf(s),
  };
}

/** Appends the incoming bookmarks whose id is not in the list yet. @returns {{ items, added, skipped }} */
export function mergeBookmarks(items, incoming) {
  const ids = new Set(items.map((b) => b.id));
  const out = items.slice();
  let added = 0;
  for (const bm of incoming) {
    if (ids.has(bm.id)) continue;
    ids.add(bm.id);
    out.push(bm);
    added++;
  }
  return { items: out, added, skipped: incoming.length - added };
}

export function cleanName(name) {
  const s = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  return s || 'bookmark';
}
