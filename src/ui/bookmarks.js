// Bookmarks panel in the header (D53, D54): add, restore (click), rename (double-click), delete, filter to
// the open file, export / import JSON. Stored in localStorage; without it the list lives until a reload.

import { createBookmark, isForFile, serializeBookmarks, parseBookmarks, mergeBookmarks, cleanName } from '../core/bookmarks.js';
import { download } from '../views/download.js';

const STORAGE_KEY = 'dview.bookmarks'; // the app's name before D127: kept, so stored bookmarks stay
const EXPORT_NAME = 'romtopsy-bookmarks.json';

const hex = (n) => n.toString(16).toUpperCase();
const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * @param {{ getState(): object, restore(bm: object): void, viewTitle(id: string): string,
 *           showMessage(text: string, error: boolean): void }} app
 */
export function setupBookmarks(app) {
  const anchor = document.getElementById('bookmarks');
  const button = anchor.querySelector('.bm-button');
  const panel = anchor.querySelector('.bm-panel');
  panel.innerHTML = `
    <div class="bm-add">
      <input type="text" class="bm-name" spellcheck="false" autocomplete="off" aria-label="Bookmark name">
      <button type="button" class="bm-add-btn">Add</button>
    </div>
    <label class="bm-filter"><input type="checkbox" class="bm-this" checked> This file only</label>
    <ul class="bm-list"></ul>
    <div class="bm-io">
      <button type="button" class="bm-export" title="Save all bookmarks as a JSON file">Export JSON</button>
      <label class="button" title="Add bookmarks from a JSON file">Import JSON<input type="file" class="bm-import" accept=".json,application/json" hidden></label>
    </div>`;
  const $ = (sel) => panel.querySelector(sel);
  const nameInput = $('.bm-name');
  const addButton = $('.bm-add-btn');
  const thisFile = $('.bm-this');
  const listEl = $('.bm-list');

  let items = load();
  let sourceKey = null; // file the list was built for

  function load() {
    try {
      const text = localStorage.getItem(STORAGE_KEY);
      return text ? parseBookmarks(text) : [];
    } catch {
      return [];
    }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, serializeBookmarks(items));
    } catch {
      app.showMessage('Bookmarks cannot be stored in this browser; they last until the page is reloaded', true);
    }
  }

  const defaultName = (state) => `${app.viewTitle(state.view)} 0x${hex(state.offset)}`;

  function buildList() {
    const state = app.getState();
    const src = state.sources[0];
    sourceKey = src ? `${src.name}/${src.size}` : '';
    thisFile.disabled = !src;
    const shown = src && thisFile.checked ? items.filter((bm) => isForFile(bm, src)) : items;
    if (shown.length === 0) {
      listEl.innerHTML = `<li class="bm-empty muted">${items.length === 0 ? 'No bookmarks yet' : 'No bookmarks for this file'}</li>`;
      return;
    }
    listEl.innerHTML = shown.map((bm) => {
      const file = bm.file ? (isForFile(bm, src) && thisFile.checked ? '' : `${esc(bm.file.name)} · `) : '';
      const meta = `${file}${esc(app.viewTitle(bm.settings.view))} · 0x${hex(Math.floor(bm.posBits / 8))}`;
      return `<li data-id="${esc(bm.id)}">
        <button type="button" class="bm-go" title="Restore (double-click to rename)">${esc(bm.name)}</button>
        <span class="bm-meta muted mono">${meta}</span>
        <button type="button" class="bm-del" title="Delete">×</button>
      </li>`;
    }).join('');
  }

  function open(show) {
    panel.hidden = !show;
    button.classList.toggle('active', show);
    if (show) {
      const state = app.getState();
      nameInput.placeholder = defaultName(state);
      buildList();
    }
  }

  function add() {
    const state = app.getState();
    if (!state.sources[0]) return;
    const bm = createBookmark(state, nameInput.value.trim() || defaultName(state));
    items = [bm, ...items];
    save();
    nameInput.value = '';
    nameInput.placeholder = defaultName(state);
    buildList();
    app.showMessage(`Bookmark "${bm.name}" added`, false);
  }

  function rename(li) {
    const bm = items.find((b) => b.id === li.dataset.id);
    const go = li.querySelector('.bm-go');
    if (!bm || !go) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'bm-rename';
    input.value = bm.name;
    go.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit && input.value.trim()) {
        bm.name = cleanName(input.value);
        save();
      }
      buildList();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') {
        e.stopPropagation(); // closes the rename, not the panel
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
  }

  button.addEventListener('click', () => open(panel.hidden));
  addButton.addEventListener('click', add);
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') add();
  });
  thisFile.addEventListener('change', buildList);

  listEl.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    if (e.target.closest('.bm-del')) {
      items = items.filter((b) => b.id !== li.dataset.id);
      save();
      buildList();
    } else if (e.target.closest('.bm-go')) {
      const bm = items.find((b) => b.id === li.dataset.id);
      if (bm) app.restore(bm);
    }
  });
  listEl.addEventListener('dblclick', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li && e.target.closest('.bm-go')) rename(li);
  });

  $('.bm-export').addEventListener('click', () => {
    if (items.length === 0) {
      app.showMessage('No bookmarks to export', true);
      return;
    }
    download(new Blob([serializeBookmarks(items)], { type: 'application/json' }), EXPORT_NAME);
    app.showMessage(`Exported ${items.length} bookmarks`, false);
  });

  $('.bm-import').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = ''; // the same file can be picked again
    if (!file) return;
    try {
      const incoming = parseBookmarks(await file.text());
      const r = mergeBookmarks(items, incoming);
      items = r.items;
      save();
      buildList();
      app.showMessage(`Imported ${r.added} bookmarks${r.skipped ? ` (${r.skipped} already present)` : ''}`, false);
    } catch (err) {
      app.showMessage(`Import failed: ${err.message ?? err}`, true);
    }
  });

  // close on a click outside or Escape
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !anchor.contains(e.target)) open(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) open(false);
  });
  // another tab changed the list
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      items = load();
      if (!panel.hidden) buildList();
    }
  });

  return {
    /** Called on every app render: rebuilds the list only when the open file changed. */
    render(state) {
      const src = state.sources[0];
      addButton.disabled = !src;
      nameInput.disabled = !src;
      if (panel.hidden) return;
      if ((src ? `${src.name}/${src.size}` : '') !== sourceKey) buildList();
      if (document.activeElement !== nameInput) nameInput.placeholder = defaultName(state);
    },
  };
}
