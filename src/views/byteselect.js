// Mouse selection of a byte range in the hex and text views (D43): press and drag selects, Shift+click
// extends the current selection, a plain click selects one byte. Without a button pressed the byte
// under the pointer is reported for the status line.

/**
 * @param {HTMLElement} el
 * @param {{ byteAt(e: PointerEvent): number|null, dispatch(a: object): void, getSelection(): object|null,
 *           onHover(byte: number|null): void }} opt
 */
export function attachByteSelection(el, opt) {
  let anchor = null;

  const select = (a, b) => {
    opt.dispatch({ type: 'setSelection', selection: { start: Math.min(a, b), end: Math.max(a, b) + 1 } });
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const byte = opt.byteAt(e);
    if (byte === null) return;
    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // synthetic event
    }
    const sel = opt.getSelection();
    if (e.shiftKey && sel) {
      // keep the end farther from the click
      anchor = byte >= sel.start ? sel.start : sel.end - 1;
    } else {
      anchor = byte;
    }
    select(anchor, byte);
  });

  el.addEventListener('pointermove', (e) => {
    const byte = opt.byteAt(e);
    if (anchor !== null && e.buttons & 1) {
      if (byte !== null) select(anchor, byte);
    } else {
      opt.onHover(byte);
    }
  });

  const end = () => {
    anchor = null;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('pointerleave', () => opt.onHover(null));
}
