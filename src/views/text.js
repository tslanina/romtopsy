// Text view (D12, D44, D62): the data through the current encoding, in two layouts:
//   Grid  one byte = one column (multi-byte characters and multi-letter table entries take as many columns
//         as they have bytes, clipped with … when longer); fixed width or broken at LF / NUL / table codes;
//   Flow  natural text: tokens as they decode, lines broken at the break codes and wrapped at `width`
//         display columns.
// Selection is shared (state.selection).

import { TEXT_WIDTH_MIN, TEXT_WIDTH_MAX } from '../core/state.js';
import {
  asciiEncoding, buildLineIndex, lineOf, formatText, rowTokens, tokenDisplay, effectiveBreak, breakTest, MAX_COPY_BYTES,
} from '../core/text.js';
import { isNarrowChar, textCols } from '../core/chars.js';
import { TABLE_PREFIX } from '../core/encodings.js';
import { createRowList as createRowListBase } from './rowlist.js';
import { attachByteSelection } from './byteselect.js';

const VIEW_ID = 'text';
const WIDTH_SLIDER_MAX = 256;
const BREAK_LABELS = { none: 'None (fixed width)', lf: 'LF (0x0A)', nul: 'NUL (0x00)', lfnul: 'LF + NUL', table: 'Table end codes' };
const LAYOUT_LABELS = { grid: 'Grid (byte columns)', flow: 'Flow (natural text)' };

const hex = (n) => n.toString(16).toUpperCase();
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const opts = (labels) => Object.entries(labels).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');

export function createTextView() {
  let ctx = null;
  let root = null;
  let list = null;
  let state = null;
  let data = new Uint8Array(0);
  let enc = asciiEncoding();
  let mode = 'none';      // break mode in effect
  let flow = false;
  let index = null;       // line index (null = fixed-width grid)
  let indexKey = '';
  let lineCount = 0;
  let hover = '';
  let offsetDigits = 8;
  let charWidth = 0;
  const objIds = new WeakMap();
  let nextId = 1;

  const params = () => state.views[VIEW_ID];

  function objId(o) {
    let id = objIds.get(o);
    if (!id) {
      id = nextId++;
      objIds.set(o, id);
    }
    return id;
  }

  function lineRange(row) {
    if (!index) {
      const start = row * params().width;
      return { start, end: Math.min(data.length, start + params().width) };
    }
    const start = index.starts[row];
    return { start, end: row + 1 < index.count ? index.starts[row + 1] : data.length };
  }

  /** Tokens of a row, split into the content and the trailing break run. */
  function rowContent(row) {
    const { start, end } = lineRange(row);
    const { lead, tokens } = rowTokens(enc, data, start, end, !index);
    const isBreak = index ? breakTest(mode) : null;
    let k = tokens.length;
    if (isBreak) {
      for (let j = 0; j < tokens.length; j++) {
        if (isBreak(data, tokens[j].o, tokens[j])) {
          k = j;
          break;
        }
      }
    }
    return { start, end, lead, content: tokens.slice(0, k), breaks: tokens.slice(k) };
  }

  function createRow() {
    const row = document.createElement('div');
    row.className = 'text-row';
    row.innerHTML = '<span class="tx-off"></span><span class="tx-line"></span>';
    return row;
  }

  function fillRow(row, r) {
    const [off, line] = row.children;
    if (r < 0) {
      off.textContent = '0'.repeat(offsetDigits);
      line.textContent = 'M'.repeat(10);
      return;
    }
    const rc = rowContent(r);
    row.dataset.start = String(rc.start);
    off.textContent = hex(rc.start).padStart(offsetDigits, '0');
    const s = state.selection;
    const inSel = (o, len) => !!s && o < s.end && o + len > s.start;
    let html = '';
    if (flow) {
      for (const t of rc.content) {
        html += `<span class="tx-t${t.ok ? '' : ' tx-np'}${inSel(t.o, t.len) ? ' sel' : ''}" data-o="${t.o}">${esc(tokenDisplay(t))}</span>`;
      }
    } else {
      // runs of one-column characters as plain text; wider tokens as fixed-width cells
      let run = ' '.repeat(rc.lead);
      let runSel = false;
      const flush = () => {
        if (run) html += runSel ? `<span class="sel">${esc(run)}</span>` : esc(run);
        run = '';
      };
      for (const t of rc.content) {
        const sel = inSel(t.o, t.len);
        const text = tokenDisplay(t);
        if (t.len === 1 && isNarrowChar(text)) {
          if (sel !== runSel) {
            flush();
            runSel = sel;
          }
          run += text;
        } else {
          flush();
          const title = textCols(text) > t.len ? ` title="${esc(text)}"` : '';
          html += `<span class="tx-cell cw${Math.min(4, t.len)}${sel ? ' sel' : ''}"${title}>${esc(text)}</span>`;
        }
      }
      flush();
    }
    if (rc.breaks.length) {
      const b = rc.breaks[0];
      const glyph = b.brk ? tokenDisplay(b) : data[b.o] === 0x0a ? '↵' : '␀';
      const n = rc.breaks.length;
      html += `<span class="tx-brk${inSel(b.o, rc.end - b.o) ? ' sel' : ''}" data-o="${b.o}">${esc(glyph)}${n > 1 ? `×${n}` : ''}</span>`;
    }
    line.innerHTML = html;
  }

  function byteAt(e) {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const row = t?.closest?.('.text-row');
    if (!row || row.hidden || row.dataset.start === undefined) return null;
    const hit = t.closest('[data-o]');
    if (hit) return Number(hit.dataset.o);
    const line = row.children[1];
    const start = Number(row.dataset.start);
    const rowIndex = index ? lineOf(index, start) : Math.floor(start / params().width);
    const rc = rowContent(rowIndex);
    const brk = rc.breaks.length ? rc.breaks[0].o : -1;
    if (flow) {
      // past the last token: the break, or the last byte of the line
      return brk >= 0 ? brk : rc.end > rc.start ? rc.end - 1 : null;
    }
    const r = line.getBoundingClientRect();
    if (!charWidth) {
      const probe = document.createElement('span');
      probe.textContent = 'M'.repeat(100);
      line.append(probe);
      charWidth = probe.getBoundingClientRect().width / 100;
      probe.remove();
    }
    const contentEnd = brk >= 0 ? brk : rc.end;
    const col = Math.max(0, Math.floor((e.clientX - r.left) / charWidth));
    const at = start + col < contentEnd ? start + col : brk >= 0 ? brk : rc.end - 1;
    return at >= 0 && at < data.length ? at : null;
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <label>Layout <select class="t-layout">${opts(LAYOUT_LABELS)}</select></label>
        <span class="width-group">
          <label>Width <input class="t-width mono" type="number" min="${TEXT_WIDTH_MIN}" max="${TEXT_WIDTH_MAX}" step="1"></label>
          <input class="t-width-slider" type="range" min="${TEXT_WIDTH_MIN}" max="${WIDTH_SLIDER_MAX}" step="1" aria-label="Width">
        </span>
        <label>Break at <select class="t-break">${opts(BREAK_LABELS)}</select></label>
        <span class="copy-group">Copy <button type="button" class="t-copy">Text</button></span>
        <span class="copy-group t-tbl" hidden>Table
          <button type="button" class="t-tbl-save" title="Save the current table as a .tbl file">Save .tbl</button>
          <button type="button" class="t-tbl-remove" title="Remove the current table from this browser">Remove</button>
        </span>
      </div>
      <div class="view-body"></div>`;
    list = createRowList();
    list.onResize(() => ctx.requestRender());
    root.querySelector('.view-body').append(list.el);

    const set = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });
    const width = root.querySelector('.t-width');
    width.addEventListener('change', () => {
      const v = Number.parseInt(width.value, 10);
      if (Number.isFinite(v)) set({ width: v });
      else ctx.requestRender();
    });
    const slider = root.querySelector('.t-width-slider');
    slider.addEventListener('input', () => set({ width: Number(slider.value) }));
    root.querySelector('.t-break').addEventListener('change', (e) => set({ breakAt: e.target.value }));
    root.querySelector('.t-layout').addEventListener('change', (e) => set({ layout: e.target.value }));
    root.querySelector('.t-copy').addEventListener('click', () => copy());
    const tableName = () => (state.encoding.startsWith(TABLE_PREFIX) ? state.encoding.slice(TABLE_PREFIX.length) : null);
    root.querySelector('.t-tbl-save').addEventListener('click', () => {
      if (tableName()) ctx.saveTable(tableName());
    });
    root.querySelector('.t-tbl-remove').addEventListener('click', () => {
      const name = tableName();
      if (name && window.confirm(`Remove the table "${name}" from this browser?`)) ctx.removeTable(name);
    });

    attachByteSelection(list.rowsEl, {
      byteAt,
      dispatch: (a) => ctx.dispatch(a),
      getSelection: () => state?.selection ?? null,
      onHover: (byte) => {
        const text = byte === null ? '' : `cursor 0x${hex(byte)} · 0x${data[byte].toString(16).toUpperCase().padStart(2, '0')}`;
        if (text !== hover) {
          hover = text;
          ctx.refreshStatus();
        }
      },
    });
    container.append(root);
  }

  function createRowList() {
    return createRowListBase({
      className: 'text-rows mono',
      createRow,
      fillRow,
      onScrollRow: (row) => ctx.dispatch({ type: 'setPositionBits', bits: lineRange(row).start * 8 }),
    });
  }

  function unmount() {
    root?.remove();
    root = list = null;
    hover = '';
    charWidth = 0;
  }

  function render(s, pipeline) {
    state = s;
    data = pipeline.data;
    enc = ctx.encoding();
    offsetDigits = Math.max(6, hex(Math.max(0, data.length - 1)).length);
    const { width, breakAt, layout } = params();
    flow = layout === 'flow';
    mode = effectiveBreak(breakAt, enc);
    const key = `${objId(data)}/${objId(enc)}/${mode}/${width}/${layout}`;
    if (key !== indexKey) {
      index = buildLineIndex(data, mode, width, enc, layout);
      indexKey = key;
    }
    lineCount = index ? index.count : Math.ceil(data.length / width);
    const widthInput = root.querySelector('.t-width');
    if (document.activeElement !== widthInput) widthInput.value = String(width);
    root.querySelector('.t-width-slider').value = String(width);
    root.querySelector('.t-layout').value = layout;
    const brkSel = root.querySelector('.t-break');
    brkSel.value = breakAt;
    brkSel.querySelector('option[value="table"]').disabled = !enc.isTable;
    brkSel.title = breakAt === 'table' && !enc.isTable ? 'Table end codes need a .tbl encoding; no breaks now' : '';
    root.querySelector('.t-tbl').hidden = !enc.isTable;
    root.querySelector('.t-copy').disabled = !s.selection;
    const first = data.length === 0 ? 0 : index ? lineOf(index, s.offset) : Math.floor(s.offset / width);
    list.update(lineCount, first);
  }

  function copy() {
    const sel = state?.selection;
    if (!sel) return;
    const n = sel.end - sel.start;
    if (n > MAX_COPY_BYTES) {
      ctx.showMessage(`Selection too large to copy (${n} bytes, max ${MAX_COPY_BYTES})`, true);
      return;
    }
    navigator.clipboard.writeText(formatText(data.subarray(sel.start, sel.end), enc)).then(
      () => ctx.showMessage(`Copied ${n} bytes as text (${enc.name})`, false),
      (err) => ctx.showMessage(`Copy failed: ${err.message ?? err}`, true),
    );
  }

  function status(s) {
    const first = data.length === 0 ? 0 : index ? lineOf(index, s.offset) : Math.floor(s.offset / params().width);
    const unit = flow ? 'columns' : 'bytes';
    const base = `line ${first} / ${Math.max(0, lineCount - 1)} · ${params().width} ${unit}`;
    return hover ? `${base} · ${hover}` : base;
  }

  return { id: VIEW_ID, title: 'Text', mount, unmount, render, status, copy };
}
