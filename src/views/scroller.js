// Custom vertical scrollbar (D10). Works in rows, not pixels, so it is not bound by the browser's
// maximum element height. It does not own the position: it reports requests through onScroll and the
// view sets the position back on its next render.

const MIN_THUMB_PX = 20;

export function createScroller() {
  const el = document.createElement('div');
  el.className = 'scroller';
  const thumb = document.createElement('div');
  thumb.className = 'scroller-thumb';
  el.append(thumb);

  let total = 0;
  let visible = 1;
  let pos = 0;
  let listener = null;
  let drag = null;

  const maxPos = () => Math.max(0, total - visible);

  function emit(p) {
    const clamped = Math.max(0, Math.min(Math.round(p), maxPos()));
    if (clamped !== pos && listener) {
      pos = clamped; // several requests may arrive before the view renders and sets it back
      listener(clamped);
    }
  }

  function layout() {
    const track = el.clientHeight;
    thumb.hidden = total === 0;
    if (track <= 0) return;
    if (total <= visible) {
      thumb.style.top = '0px';
      thumb.style.height = `${track}px`;
      return;
    }
    const th = Math.min(track, Math.max(MIN_THUMB_PX, Math.round((track * visible) / total)));
    const max = maxPos();
    const top = Math.round(((track - th) * Math.min(pos, max)) / max);
    thumb.style.height = `${th}px`;
    thumb.style.top = `${top}px`;
  }

  thumb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    thumb.setPointerCapture(e.pointerId);
    drag = { startY: e.clientY, startTop: thumb.offsetTop };
    el.classList.add('dragging');
  });
  thumb.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const range = el.clientHeight - thumb.offsetHeight;
    if (range <= 0) return;
    const top = Math.max(0, Math.min(range, drag.startTop + e.clientY - drag.startY));
    emit((top / range) * maxPos());
  });
  const endDrag = () => {
    drag = null;
    el.classList.remove('dragging');
  };
  thumb.addEventListener('pointerup', endDrag);
  thumb.addEventListener('pointercancel', endDrag);

  // Click on the track: one page towards the click.
  el.addEventListener('pointerdown', (e) => {
    if (e.target !== el || e.button !== 0) return;
    e.preventDefault();
    emit(e.offsetY < thumb.offsetTop ? pos - visible : pos + visible);
  });

  new ResizeObserver(layout).observe(el);

  return {
    el,
    /** @param {number} totalRows @param {number} visibleRows rows that fit entirely */
    setRange(totalRows, visibleRows) {
      total = totalRows;
      visible = Math.max(1, visibleRows);
      layout();
    },
    /** May be beyond the regular maximum (e.g. an offset typed near the end); shown clamped. */
    setPosition(row) {
      pos = row;
      layout();
    },
    /** @param {(row: number) => void} cb */
    onScroll(cb) {
      listener = cb;
    },
  };
}
