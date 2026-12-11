// Minimap next to the scrollbar (D38): the whole data top to bottom, the visible part framed. Click or
// drag jumps there. What is drawn comes from the view (data map or image thumbnail); it is redrawn only
// when its key or the size changes.

export function createMinimap() {
  const el = document.createElement('div');
  el.className = 'minimap';
  el.innerHTML = '<canvas class="minimap-canvas"></canvas><div class="minimap-view"></div>';
  const canvas = el.querySelector('canvas');
  const g2d = canvas.getContext('2d', { alpha: false });
  const frameEl = el.querySelector('.minimap-view');
  let drawnKey = null;
  let listener = null;
  let dragging = false;

  const ro = new ResizeObserver((entries) => {
    const entry = entries[0];
    const box = entry.devicePixelContentBoxSize?.[0];
    const w = box ? box.inlineSize : Math.round(entry.contentRect.width * devicePixelRatio);
    const h = box ? box.blockSize : Math.round(entry.contentRect.height * devicePixelRatio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      drawnKey = null;
      listener?.({ resized: true });
    }
  });
  try {
    ro.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    ro.observe(canvas);
  }

  const fractionAt = (e) => {
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // not an active pointer (synthetic event)
    }
    dragging = true;
    listener?.({ fraction: fractionAt(e) });
  });
  el.addEventListener('pointermove', (e) => {
    if (dragging) listener?.({ fraction: fractionAt(e) });
  });
  const end = () => {
    dragging = false;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);

  return {
    el,
    /** @param {(e: { fraction?: number, resized?: boolean }) => void} cb */
    onEvent(cb) {
      listener = cb;
    },
    /**
     * @param {string} key identifies the content; draw() runs only when it (or the size) changes
     * @param {(out: Uint32Array, W: number, H: number) => void} draw
     * @param {number} top visible part, fraction of the data 0..1
     * @param {number} bottom
     */
    update(key, draw, top, bottom) {
      const W = canvas.width;
      const H = canvas.height;
      if (W > 0 && H > 0 && key !== drawnKey) {
        const img = g2d.createImageData(W, H);
        draw(new Uint32Array(img.data.buffer), W, H);
        g2d.putImageData(img, 0, 0);
        drawnKey = key;
      }
      frameEl.hidden = !(bottom > top);
      frameEl.style.top = `${(top * 100).toFixed(4)}%`;
      frameEl.style.height = `max(3px, ${((bottom - top) * 100).toFixed(4)}%)`;
    },
  };
}
