// State file (D63, replaces the URL hash of D39): "Save state" / "Load state" as JSON.
//
//   { format: 'romtopsy-state' (before D127: 'dview-state'), version: 1, files: [{ name, size }], pipeline, posBits, anchorBits,
//     selection: { start, end } | null, settings: { view, minimap, encoding, pixel, palette, views } }
//
// Settings in full, like bookmarks. Loading never trusts the file: settings go through the reducer's
// sanitizers, the pipeline through sanitizePipeline; the pipeline, the position and the selection apply
// only to the same files (D64). Files saved before stage 12 have a single `file` instead of `files`.

import { defaultState, reduce } from './state.js';
import { settingsOf, filesOf, parseFiles, parsePipeline } from './bookmarks.js';
import { baseName } from './export.js';

export const STATE_FORMAT = 'romtopsy-state';
const STATE_FORMATS = [STATE_FORMAT, 'dview-state']; // files saved before the rename (D127) load too
export const STATE_VERSION = 1;

/** @returns {string} JSON text of the state file */
export function serializeState(state) {
  return JSON.stringify({
    format: STATE_FORMAT,
    version: STATE_VERSION,
    files: filesOf(state),
    pipeline: state.sources.length ? state.pipeline : null,
    posBits: state.offset * 8 + state.offsetBit,
    anchorBits: state.anchorBits,
    selection: state.selection,
    settings: settingsOf(state),
  }, null, 1);
}

/** Download name: "<first file>.romtopsy-state.json". */
export const stateFileName = (state) => `${state.sources[0] ? baseName(state.sources[0].name) : 'romtopsy'}.romtopsy-state.json`;

/**
 * @returns {{ files: { name: string, size: number }[], pipeline: object|null, posBits: number, anchorBits: number,
 *             selection: { start: number, end: number } | null, settings: object }}
 * @throws {Error} when the text is not a romtopsy (or dview) state file
 */
export function parseState(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error('not a JSON file');
  }
  if (!doc || typeof doc !== 'object' || !STATE_FORMATS.includes(doc.format)) throw new Error('not a romtopsy state file');
  if (!Number.isInteger(doc.version) || doc.version > STATE_VERSION) throw new Error(`unsupported state version ${doc.version}`);
  const bits = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const files = parseFiles(doc.files, doc.file);
  const posBits = bits(doc.posBits);
  const sel = doc.selection;
  const selection = files.length && sel && Number.isSafeInteger(sel.start) && Number.isSafeInteger(sel.end)
    && sel.start >= 0 && sel.end > sel.start ? { start: sel.start, end: sel.end } : null;
  const s = reduce(defaultState(), { type: 'applySettings', settings: doc.settings && typeof doc.settings === 'object' ? doc.settings : {} }, 0);
  return {
    files,
    pipeline: parsePipeline(doc.pipeline, files),
    posBits,
    anchorBits: Number.isSafeInteger(doc.anchorBits) && doc.anchorBits >= 0 ? doc.anchorBits : posBits,
    selection,
    settings: settingsOf(s),
  };
}
