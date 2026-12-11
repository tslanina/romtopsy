// Getting files from the user: file input and drag & drop. Files are only read locally.

/**
 * @param {HTMLInputElement} input
 * @param {(files: File[]) => void} onFiles
 */
export function setupFileInput(input, onFiles) {
  input.addEventListener('change', () => {
    if (input.files && input.files.length > 0) onFiles([...input.files]);
    input.value = ''; // allow re-opening the same file
  });
}

/** Which zone of the drop overlay a point is in (D71): the Replace strip, or Add (everything else). */
function zoneAt(overlay, x, y) {
  if (overlay.hidden) return 'add'; // a drop without a drag over the window (scripted)
  const r = overlay.querySelector('.dz-replace')?.getBoundingClientRect();
  return r && !overlay.classList.contains('single') && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? 'replace' : 'add';
}

/**
 * Accepts files dropped anywhere on `target` (D71). With no files open the overlay has one zone (open);
 * with files open it has two: Add to them (the large one, also the default outside the zones) and Replace.
 * @param {HTMLElement} target
 * @param {HTMLElement} overlay element with .dz-add and .dz-replace (and their .dz-text)
 * @param {{ count(): number, onDrop(files: File[], mode: 'add'|'replace'): void }} o
 */
export function setupDropTarget(target, overlay, o) {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const show = (on) => {
    overlay.hidden = !on;
    target.classList.toggle('dragging', on);
  };
  const mark = (zone) => {
    overlay.querySelector('.dz-add').classList.toggle('hot', zone === 'add');
    overlay.querySelector('.dz-replace').classList.toggle('hot', zone === 'replace');
  };

  target.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (depth++ === 0) {
      const n = o.count();
      overlay.classList.toggle('single', n === 0);
      overlay.querySelector('.dz-add .dz-text').textContent = n === 0 ? 'Drop the files to open them'
        : `Add to the ${n} open file${n === 1 ? '' : 's'}`;
      show(true);
    }
  });
  target.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) show(false);
  });
  target.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    mark(zoneAt(overlay, e.clientX, e.clientY));
  });
  target.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    const zone = o.count() === 0 ? 'replace' : zoneAt(overlay, e.clientX, e.clientY);
    show(false);
    const files = [...e.dataTransfer.files];
    if (files.length > 0) o.onDrop(files, zone);
  });
}
