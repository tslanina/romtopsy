// Hex view (D13, D43): offset, bytes, ASCII; rows aligned to the start of the data; read-only. Selection
// is shared (state.selection); the side panel holds the value inspector (D45).

import { HEX_ROW_BYTES, HEX_GROUPS } from '../core/state.js';
import { asciiEncoding, formatHex, formatText, formatCArray, rowTokens, tokenDisplay, MAX_COPY_BYTES } from '../core/text.js';
import { isNarrowChar, textCols } from '../core/chars.js';
import { inspect, binary8 } from '../core/inspect.js';
import { createRowList } from './rowlist.js';
import { attachByteSelection } from './byteselect.js';
import { binName } from '../core/export.js';
import { download } from './download.js';

const VIEW_ID = 'hex';
const MAX_ROW_BYTES = Math.max(...HEX_ROW_BYTES);
const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).toUpperCase().padStart(2, '0'));
const CONT = { text: ' ', plain: true };  // byte of a token shown on the previous row
const TRAIL = null;                       // byte covered by the wide cell of its token

const opt = (v, label = v) => `<option value="${v}">${label}</option>`;
const hex = (n) => n.toString(16).toUpperCase();

function parseHex(text) {
  const s = text.trim().replace(/^(0x|\$)/i, '');
  return /^[0-9a-f]{1,13}$/i.test(s) ? Number.parseInt(s, 16) : NaN;
}

export function createHexView() {
  let ctx = null;
  let root = null;
  let list = null;
  let inspector = null;
  let state = null;
  let data = new Uint8Array(0);
  let hover = '';
  let offsetDigits = 8;
  let enc = asciiEncoding();

  // Text column of a row for a multi-byte encoding: per byte a cell { text, plain, len }, CONT or TRAIL.
  function textCells(base, bpr) {
    const cells = new Array(bpr).fill(CONT);
    const { lead, tokens } = rowTokens(enc, data, base, base + bpr, true);
    for (let i = 0; i < Math.min(lead, bpr); i++) cells[i] = CONT;
    for (const t of tokens) {
      const i = t.o - base;
      const text = tokenDisplay(t);
      cells[i] = { text, len: t.len, plain: t.len === 1 && isNarrowChar(text) };
      for (let k = 1; k < t.len && i + k < bpr; k++) cells[i + k] = TRAIL;
    }
    return cells;
  }

  function createRow() {
    const row = document.createElement('div');
    row.className = 'hex-row';
    const off = document.createElement('span');
    off.className = 'hx-off';
    const bytes = document.createElement('span');
    bytes.className = 'hx-bytes';
    const ascii = document.createElement('span');
    ascii.className = 'hx-ascii';
    for (let i = 0; i < MAX_ROW_BYTES; i++) {
      const b = document.createElement('span');
      b.className = 'hb';
      b.dataset.i = String(i);
      bytes.append(b);
      const a = document.createElement('span');
      a.className = 'ha';
      a.dataset.i = String(i);
      ascii.append(a);
    }
    row.append(off, bytes, ascii);
    return row;
  }

  function fillRow(row, r) {
    const params = state?.views[VIEW_ID] ?? { bytesPerRow: 16, group: 1 };
    const bpr = params.bytesPerRow;
    const base = r < 0 ? 0 : r * bpr;
    row.dataset.base = String(base);
    row.firstChild.textContent = hex(base).padStart(offsetDigits, '0');
    const bytes = row.children[1].children;
    const ascii = row.children[2].children;
    const sel = state?.selection;
    const pos = state?.offset ?? -1;
    const single = enc.single;
    const cells = r >= 0 && !single ? textCells(base, bpr) : null;
    for (let i = 0; i < MAX_ROW_BYTES; i++) {
      const hb = bytes[i];
      const ha = ascii[i];
      if (i >= bpr) {
        hb.hidden = ha.hidden = true;
        continue;
      }
      hb.hidden = false;
      const at = base + i;
      const inData = r < 0 || at < data.length;
      const b = r < 0 ? 0x41 : data[at];
      hb.textContent = inData ? HEX[b] : '  ';
      const selected = inData && sel && at >= sel.start && at < sel.end;
      const gap = i > 0 && i % params.group === 0;
      const mark = `${selected ? ' sel' : ''}${inData && at === pos ? ' pos' : ''}`;
      hb.className = `hb${gap ? ' g' : ''}${mark}`;
      const cell = !inData ? CONT : r < 0 ? { text: 'A', plain: true } : single ? { text: single.text[b], plain: true } : cells[i];
      ha.hidden = cell === TRAIL;
      if (cell === TRAIL) continue;
      ha.textContent = cell.text;
      ha.className = cell.plain ? `ha${mark}` : `ha wide cw${Math.min(4, cell.len)}${mark}`;
      if (cell.plain) ha.removeAttribute('title');
      else ha.title = textCols(cell.text) > cell.len ? cell.text : '';
    }
  }

  function byteAt(e) {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    if (!t || !(t.classList.contains('hb') || t.classList.contains('ha'))) return null;
    const at = Number(t.parentElement.parentElement.dataset.base) + Number(t.dataset.i);
    return at < data.length ? at : null;
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <label>Bytes/row <select class="h-bpr">${HEX_ROW_BYTES.map((n) => opt(n)).join('')}</select></label>
        <label>Group <select class="h-group">${HEX_GROUPS.map((n) => opt(n)).join('')}</select></label>
        <span class="copy-group">Copy
          <button type="button" class="h-copy" data-format="hex">Hex</button>
          <button type="button" class="h-copy" data-format="text" title="Selection as text in the current encoding">Text</button>
          <button type="button" class="h-copy" data-format="c">C array</button>
        </span>
        <span class="copy-group">Select from
          <input type="text" class="h-from mono hex-field" spellcheck="false" autocomplete="off" placeholder="hex" title="Selection start (hex), Enter applies">
          length <input type="text" class="h-len mono hex-field" spellcheck="false" autocomplete="off" placeholder="hex" title="Selection length (hex), Enter applies">
        </span>
        <button type="button" class="h-save" title="Save the selected bytes as a .bin file">Save .bin</button>
      </div>
      <div class="view-body"></div>`;
    list = createRowList({
      className: 'hex-rows mono',
      createRow,
      fillRow,
      onScrollRow: (row) => ctx.dispatch({ type: 'setPositionBits', bits: row * state.views[VIEW_ID].bytesPerRow * 8 }),
    });
    list.onResize(() => ctx.requestRender());
    inspector = document.createElement('aside');
    inspector.className = 'side-panel inspector';
    root.querySelector('.view-body').append(list.el, inspector);

    const set = (params) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params });
    root.querySelector('.h-bpr').addEventListener('change', (e) => set({ bytesPerRow: Number(e.target.value) }));
    root.querySelector('.h-group').addEventListener('change', (e) => set({ group: Number(e.target.value) }));
    for (const b of root.querySelectorAll('.h-copy')) b.addEventListener('click', () => copy(b.dataset.format));
    root.querySelector('.h-save').addEventListener('click', saveBin);
    for (const field of root.querySelectorAll('.h-from, .h-len')) {
      field.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyRangeFields();
        if (e.key === 'Escape') {
          field.blur();
          ctx.requestRender();
        }
      });
      field.addEventListener('input', () => field.classList.remove('invalid'));
      field.addEventListener('blur', () => ctx.requestRender()); // abandoned edits revert
    }

    attachByteSelection(list.rowsEl, {
      byteAt,
      dispatch: (a) => ctx.dispatch(a),
      getSelection: () => state?.selection ?? null,
      onHover: (byte) => {
        const text = byte === null ? '' : `cursor 0x${hex(byte)} · 0x${HEX[data[byte]]} (${data[byte]})`;
        if (text !== hover) {
          hover = text;
          ctx.refreshStatus();
        }
      },
    });
    inspector.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) ctx.dispatch({ type: 'setOffset', offset: Number(go.dataset.go) });
    });
    container.append(root);
  }

  function unmount() {
    root?.remove();
    root = list = inspector = null;
    hover = '';
  }

  function render(s, pipeline) {
    state = s;
    data = pipeline.data;
    enc = ctx.encoding();
    offsetDigits = Math.max(6, hex(Math.max(0, data.length - 1)).length);
    const params = s.views[VIEW_ID];
    root.querySelector('.h-bpr').value = String(params.bytesPerRow);
    root.querySelector('.h-group').value = String(params.group);
    const noSel = !s.selection;
    for (const b of root.querySelectorAll('.h-copy')) b.disabled = noSel;
    root.querySelector('.h-save').disabled = noSel;
    const from = root.querySelector('.h-from');
    const len = root.querySelector('.h-len');
    if (document.activeElement !== from && document.activeElement !== len) {
      from.value = noSel ? '' : hex(s.selection.start);
      len.value = noSel ? '' : hex(s.selection.end - s.selection.start);
      from.classList.remove('invalid');
      len.classList.remove('invalid');
    }
    const total = Math.ceil(data.length / params.bytesPerRow);
    list.update(total, Math.floor(s.offset / params.bytesPerRow));
    renderInspector();
  }

  function renderInspector() {
    const at = state.selection?.start ?? state.offset;
    if (data.length === 0) {
      inspector.innerHTML = '<h3>Inspector</h3><p class="muted">No data</p>';
      return;
    }
    const rows = inspect(data, at).map(({ label, size, signed, value }) => {
      if (value === null) return `<tr><td>${label}</td><td class="muted">—</td><td></td></tr>`;
      const text = signed ? String(value) : `0x${hex(value).padStart(size * 2, '0')} <span class="muted">${value}</span>`;
      const go = !signed && size > 1 && value < data.length
        ? `<button type="button" data-go="${value}" title="Go to offset 0x${hex(value)}">Go</button>` : '';
      return `<tr><td>${label}</td><td class="mono">${text}</td><td>${go}</td></tr>`;
    });
    const src = ctx.sourceText?.(at) ?? '';
    inspector.innerHTML = `
      <h3>Inspector <span class="muted mono">@ 0x${hex(at)}</span></h3>
      ${src ? `<p class="mono inspect-src" title="Where this byte comes from in the files (pipeline)">${src.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>` : ''}
      <table class="inspect"><tbody>
        <tr><td>bin</td><td class="mono">${binary8(data[at])}</td><td></td></tr>
        ${rows.join('')}
      </tbody></table>`;
  }

  /** Copies the selection; returns a message for the status line. */
  function copy(format = 'hex') {
    const sel = state?.selection;
    if (!sel) return;
    const n = sel.end - sel.start;
    if (n > MAX_COPY_BYTES) {
      ctx.showMessage(`Selection too large to copy (${n} bytes, max ${MAX_COPY_BYTES})`, true);
      return;
    }
    const bytes = data.subarray(sel.start, sel.end);
    const text = format === 'text' ? formatText(bytes, enc) : format === 'c' ? formatCArray(bytes) : formatHex(bytes);
    navigator.clipboard.writeText(text).then(
      () => ctx.showMessage(`Copied ${n} bytes as ${format === 'c' ? 'C array' : format === 'text' ? `text (${enc.name})` : 'hex'}`, false),
      (err) => ctx.showMessage(`Copy failed: ${err.message ?? err}`, true),
    );
  }

  /** From / Length fields (hex) -> shared selection; scrolls to its start if that is not visible. */
  function applyRangeFields() {
    const fromEl = root.querySelector('.h-from');
    const lenEl = root.querySelector('.h-len');
    const start = parseHex(fromEl.value);
    const length = parseHex(lenEl.value);
    const okStart = Number.isSafeInteger(start) && start < data.length;
    const okLen = Number.isSafeInteger(length) && length > 0;
    fromEl.classList.toggle('invalid', !okStart);
    lenEl.classList.toggle('invalid', !okLen);
    if (!okStart || !okLen) return;
    fromEl.blur();
    lenEl.blur();
    ctx.dispatch({ type: 'setSelection', selection: { start, end: Math.min(data.length, start + length) } });
    const bpr = state.views[VIEW_ID].bytesPerRow;
    const first = Math.floor(state.offset / bpr);
    const row = Math.floor(start / bpr);
    if (row < first || row >= first + list.visibleRows()) ctx.dispatch({ type: 'setPositionBits', bits: row * bpr * 8 });
  }

  function saveBin() {
    const sel = state?.selection;
    if (!sel) return;
    const name = binName(state.sources[0]?.name, sel.start, sel.end - sel.start);
    download(new Blob([data.subarray(sel.start, sel.end)], { type: 'application/octet-stream' }), name);
    ctx.showMessage(`Saved ${sel.end - sel.start} bytes as ${name}`, false);
  }

  function status(s) {
    const params = s.views[VIEW_ID];
    const row = Math.floor(s.offset / params.bytesPerRow);
    const base = `row ${row} / ${Math.max(0, Math.ceil(data.length / params.bytesPerRow) - 1)} · ${params.bytesPerRow} bytes/row`;
    return hover ? `${base} · ${hover}` : base;
  }

  return { id: VIEW_ID, title: 'Hex', mount, unmount, render, status, copy };
}
