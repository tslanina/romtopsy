// Encoding selector in the find row and the .tbl tables (D62). Tables are kept in localStorage (they never
// leave the browser); a table chosen in the URL or a bookmark but missing here falls back to ASCII.

import { BUILTIN_ENCODINGS, TABLE_PREFIX, MAX_TABLE_NAME, builtinEncoding, asciiEncoding } from '../core/encodings.js';
import { tblEncoding, decodeTblFile } from '../core/tbl.js';
import { download } from '../views/download.js';

// the app's name before D127: kept, so stored tables stay
const STORAGE_KEY = 'dview.tables';
const FORMAT = 'dview-tables';
const LOAD = '__load';
const MAX_TABLE_FILE = 1024 * 1024;

const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const tableName = (fileName) =>
  String(fileName).replace(/\.(tbl|txt)$/i, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TABLE_NAME) || 'table';

/**
 * @param {{ getState(): object, dispatch(a: object): void, requestRender(): void,
 *           showMessage(text: string, error: boolean): void }} app
 */
export function setupEncoding(app) {
  const select = document.getElementById('encoding');
  const fileInput = document.getElementById('tbl-input');
  let tables = load();              // [{ name, text }]
  const compiled = new Map();       // name -> { text, enc }
  let optionsKey = '';
  let missingReported = '';

  function load() {
    try {
      const doc = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (!doc || doc.format !== FORMAT || !Array.isArray(doc.items)) return [];
      return doc.items.filter((t) => t && typeof t.name === 'string' && typeof t.text === 'string' && t.name.length <= MAX_TABLE_NAME);
    } catch {
      return [];
    }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ format: FORMAT, version: 1, items: tables }));
    } catch {
      app.showMessage('Tables cannot be stored in this browser; they last until the page is reloaded', true);
    }
  }

  function tableEncoding(name) {
    const t = tables.find((x) => x.name === name);
    if (!t) return null;
    const c = compiled.get(name);
    if (c && c.text === t.text) return c.enc;
    const enc = tblEncoding(name, t.text);
    compiled.set(name, { text: t.text, enc });
    return enc;
  }

  /** Encoding of the state (a missing table -> ASCII). */
  function current() {
    const id = app.getState().encoding;
    if (id.startsWith(TABLE_PREFIX)) return tableEncoding(id.slice(TABLE_PREFIX.length)) ?? asciiEncoding();
    return builtinEncoding(id) ?? asciiEncoding();
  }

  /** Adds or replaces a table and selects it. */
  function addTable(name, text) {
    const enc = tblEncoding(name, text);
    if (enc.entries === 0) throw new Error('no table entries (expected lines like 41=A)');
    tables = tables.filter((t) => t.name !== name).concat({ name, text });
    save();
    app.dispatch({ type: 'setEncoding', encoding: TABLE_PREFIX + name });
    return enc;
  }

  function removeTable(name) {
    tables = tables.filter((t) => t.name !== name);
    compiled.delete(name);
    save();
    if (app.getState().encoding === TABLE_PREFIX + name) app.dispatch({ type: 'setEncoding', encoding: 'ascii' });
    else app.requestRender();
  }

  function saveTable(name) {
    const t = tables.find((x) => x.name === name);
    if (t) download(new Blob([t.text], { type: 'text/plain;charset=utf-8' }), `${name}.tbl`);
  }

  async function loadFile(file) {
    try {
      if (file.size > MAX_TABLE_FILE) throw new Error(`file too large for a table (${file.size} bytes)`);
      const name = tableName(file.name);
      const enc = addTable(name, decodeTblFile(new Uint8Array(await file.arrayBuffer())));
      app.showMessage(`Table ${name}: ${enc.entries} entries${enc.ignored ? `, ${enc.ignored} lines skipped` : ''}`, false);
    } catch (err) {
      app.showMessage(`Table not loaded: ${err.message ?? err}`, true);
    }
  }

  select.addEventListener('change', () => {
    if (select.value === LOAD) {
      select.value = app.getState().encoding;
      fileInput.value = '';
      fileInput.click();
      return;
    }
    app.dispatch({ type: 'setEncoding', encoding: select.value });
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files?.[0]) loadFile(fileInput.files[0]);
  });
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    tables = load();
    app.requestRender();
  });

  function render(state) {
    const id = state.encoding;
    const missing = id.startsWith(TABLE_PREFIX) && !tables.some((t) => TABLE_PREFIX + t.name === id);
    const key = JSON.stringify([tables.map((t) => t.name), missing ? id : '']);
    if (key !== optionsKey) {
      optionsKey = key;
      const opt = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
      const tableOpts = tables.map((t) => opt(TABLE_PREFIX + t.name, `${t.name} (.tbl)`));
      if (missing) tableOpts.push(opt(id, `${id.slice(TABLE_PREFIX.length)} (missing, ASCII shown)`));
      select.innerHTML = BUILTIN_ENCODINGS.map((e) => opt(e.id, e.name)).join('')
        + (tableOpts.length ? `<optgroup label="Tables">${tableOpts.join('')}</optgroup>` : '')
        + opt(LOAD, 'Load .tbl…');
    }
    select.value = id;
    if (missing && missingReported !== id) {
      missingReported = id;
      app.showMessage(`Table ${id.slice(TABLE_PREFIX.length)} is not loaded in this browser; showing ASCII`, true);
    }
  }

  return { current, render, addTable, removeTable, saveTable, tableNames: () => tables.map((t) => t.name) };
}
