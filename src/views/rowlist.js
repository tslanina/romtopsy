// Virtual list of text rows for the hex and text views (D43, D44): only the visible rows exist in the DOM
// (a pool of row elements re-filled on scroll), so 64 MB = millions of rows is no problem. Uses the same
// row-based scroller as the graphics views.

import { createScroller } from './scroller.js';

const WHEEL_ROWS = 3;

/**
 * @param {{ className: string, createRow(): HTMLElement, fillRow(el: HTMLElement, row: number): void,
 *           onScrollRow(row: number): void, onWheelRows?(delta: number): void }} spec
 */
export function createRowList(spec) {
  const el = document.createElement('div');
  el.className = 'rowlist';
  const rowsEl = document.createElement('div');
  rowsEl.className = `rowlist-rows ${spec.className}`;
  const scroller = createScroller();
  el.append(rowsEl, scroller.el);

  const pool = [];
  let rowHeight = 0;
  let total = 0;
  let first = 0;
  let wheelAcc = 0;
  let onResize = null;

  function measure() {
    const probe = spec.createRow();
    probe.style.visibility = 'hidden';
    rowsEl.append(probe);
    spec.fillRow(probe, -1);
    rowHeight = probe.getBoundingClientRect().height || 16;
    probe.remove();
  }

  const visibleRows = () => (rowHeight ? Math.max(1, Math.floor(rowsEl.clientHeight / rowHeight)) : 1);

  new ResizeObserver(() => onResize?.()).observe(rowsEl);

  rowsEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const notches = e.deltaMode === 1 ? e.deltaY / 3 : e.deltaMode === 2 ? (e.deltaY * visibleRows()) / WHEEL_ROWS : e.deltaY / 100;
    wheelAcc += notches * WHEEL_ROWS;
    const d = Math.trunc(wheelAcc);
    if (d === 0) return;
    wheelAcc -= d;
    if (spec.onWheelRows) {
      spec.onWheelRows(d); // rows are not a linear position (disassembly): the view steps itself
      return;
    }
    const max = Math.max(0, total - visibleRows());
    let row = first + d;
    if (d > 0) row = Math.min(row, Math.max(max, first));
    row = Math.max(0, row);
    if (row !== first) {
      first = row;
      spec.onScrollRow(row);
    }
  }, { passive: false });

  scroller.onScroll((row) => {
    first = row;
    spec.onScrollRow(row);
  });

  return {
    el,
    rowsEl,
    /** @param {() => void} cb called when the list size changes */
    onResize(cb) {
      onResize = cb;
    },
    visibleRows,
    /** Rows the list fills (including a partly visible one); measures the row height if needed. */
    capacity() {
      if (!rowHeight) measure();
      return Math.ceil(rowsEl.clientHeight / rowHeight) + 1;
    },
    /** Fills the visible rows: totalRows in the list, firstRow at the top. */
    update(totalRows, firstRow) {
      if (!rowHeight) measure();
      total = totalRows;
      first = firstRow;
      const count = Math.ceil(rowsEl.clientHeight / rowHeight) + 1;
      while (pool.length < count) {
        const r = spec.createRow();
        pool.push(r);
        rowsEl.append(r);
      }
      for (let i = 0; i < pool.length; i++) {
        const row = firstRow + i;
        const r = pool[i];
        if (i < count && row < totalRows) {
          r.hidden = false;
          spec.fillRow(r, row);
        } else {
          r.hidden = true;
        }
      }
      scroller.setRange(totalRows, visibleRows());
      scroller.setPosition(firstRow);
    },
  };
}
