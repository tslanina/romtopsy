// Ripper page (D82): scans the data of the pages for embedded known formats (core/identify/ripper.js) when the
// user presses Scan, in slices with a progress bar (Stop ends it). The list shows offset, format, size, info and
// a thumbnail of images (object URLs of the bytes, nothing leaves the browser). A row click sets the position;
// Go opens the Hex page there; Save downloads the item. Filters: kinds and nested items (state).
// D113: packed streams of the chosen families (guessed from the header unless the user picks them) are listed
// too, with a gray thumbnail of the first unpacked tiles; Unpack / + Add work for every format of the registry.

import { createRipJob } from '../core/identify/ripper.js';
import { loadRules } from './rules.js';
import { download } from './download.js';
import { FORMAT_BY_ID, FAMILIES, unpackAt } from '../core/compress/index.js';
import { guessFamilies } from '../core/compress/scan.js';
import { decodeItem } from '../core/audio/samples.js';
import { buildWav } from '../core/audio/audio.js';
import { guessSound } from '../core/identify/ripper.js';

// D192: streams of sound blocks the scan can look for (a scan of any data finds chance hits: auto is by platform)
const SOUND_KINDS = [['brr', 'BRR', 'SNES BRR samples: runs of 9-byte blocks ending with the end flag (auto on for SNES ROMs and SPC files)'],
  ['spu', 'SPU', 'PlayStation SPU ADPCM: runs of 16-byte blocks ending with the end flag (auto on for PS-X EXE files and CD images)']];

const ALL_FAMILIES = FAMILIES.map((f) => f.id);

// the last finished scan, for the Map page's overlay (D114)
let lastScan = null;
/** items of the last finished scan of exactly this data buffer, or null */
export const ripperItemsFor = (data) => (lastScan && lastScan.data === data ? lastScan.items : null);

// tile thumbnails of unpacked bytes: [tile bytes, pixel value at (x, y) of a tile]
const TILE_KINDS = {
  md4: [32, (b, o, x, y) => (b[o + y * 4 + (x >> 1)] >> (x & 1 ? 0 : 4)) & 15, 17],
  gba4: [32, (b, o, x, y) => (b[o + y * 4 + (x >> 1)] >> (x & 1 ? 4 : 0)) & 15, 17],
  snes2: [16, (b, o, x, y) => (((b[o + y * 2] >> (7 - x)) & 1) | (((b[o + y * 2 + 1] >> (7 - x)) & 1) << 1)), 85],
};
const THUMB_TILES_X = 16;
const THUMB_TILES_Y = 6;

/** gray tiles of the first unpacked bytes as a PNG data URL */
function tileThumb(bytes, kind) {
  const t = TILE_KINDS[kind];
  if (!t || !bytes?.length) return '';
  const [size, px, scale] = t;
  const tiles = Math.min(Math.floor(bytes.length / size), THUMB_TILES_X * THUMB_TILES_Y);
  if (!tiles) return '';
  const cols = Math.min(tiles, THUMB_TILES_X);
  const rows = Math.ceil(tiles / cols);
  const canvas = document.createElement('canvas');
  canvas.width = cols * 8;
  canvas.height = rows * 8;
  const g = canvas.getContext('2d');
  const img = g.createImageData(canvas.width, canvas.height);
  for (let k = 0; k < tiles; k++) {
    const tx = (k % cols) * 8;
    const ty = Math.floor(k / cols) * 8;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const v = px(bytes, k * size, x, y) * scale;
        const i = ((ty + y) * canvas.width + tx + x) * 4;
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
    }
  }
  g.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

const VIEW_ID = 'ripper';
const MAX_ROWS = 5000;
const THUMB_MAX = 8 << 20;
const MIME = { png: 'image/png', gif: 'image/gif', jpeg: 'image/jpeg', bmp: 'image/bmp' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n, d = 6) => `0x${n.toString(16).toUpperCase().padStart(d, '0')}`;
const size = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(2)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

export function createRipperView() {
  let ctx = null;
  let root = null;
  let state = null;
  let data = new Uint8Array(0);
  let sources = [];
  let job = null;
  let jobData = null;
  let timer = 0;
  let urls = [];          // thumbnail object URLs of the current list
  let drawnKey = null;
  let t0 = 0;
  let elapsed = 0;

  const params = () => state.views[VIEW_ID];
  let guessedFor = null;
  let guessed = null;
  /** families of the packed stream phase: the user's choice, or guessed from the header of the data */
  let soundFor = null;
  let soundGuess = [];
  function soundKinds() {
    if (params().sound) return params().sound;
    if (soundFor !== data) { soundFor = data; soundGuess = data.length ? guessSound(data) : []; }
    return soundGuess;
  }

  function families() {
    if (params().packed) return params().packed;
    if (guessedFor !== data) {
      guessedFor = data;
      guessed = data.length ? guessFamilies(data) : null;
    }
    return guessed ?? ALL_FAMILIES;
  }

  function stop() {
    clearTimeout(timer);
    timer = 0;
  }

  function clearThumbs() {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
  }

  function pump() {
    timer = setTimeout(() => {
      timer = 0;
      if (!job || !root) return;
      const start = performance.now();
      while (!job.done && performance.now() - start < 15) job.step(1 << 18);
      elapsed = performance.now() - t0;
      if (job.done) lastScan = { data: jobData, items: job.items };
      ctx.requestRender();
      if (!job.done) pump();
    }, 0);
  }

  async function scan() {
    if (timer) { // Stop
      stop();
      ctx.requestRender();
      return;
    }
    if (!data.length) return;
    try {
      const rules = await loadRules();
      clearThumbs();
      job = createRipJob(data, rules, { packed: families(), sound: soundKinds() });
      jobData = data;
      t0 = performance.now();
      drawnKey = null;
      pump();
      ctx.requestRender();
    } catch (e) {
      ctx.showMessage(`Ripper failed: ${e.message ?? e}`, true);
    }
  }

  const baseName = () => (sources.length === 1 ? sources[0].name.replace(/\.[^.]*$/, '') : sources.length ? 'data' : 'data');

  function visible() {
    if (!job) return [];
    const p = params();
    return job.items.map((it, i) => ({ it, i })).filter(({ it }) => (p.nested || it.parent < 0) && !p.hidden.includes(it.format.kind));
  }

  function thumb(it) {
    if (it.preview && it.previewKind) {
      it.thumbUrl ??= tileThumb(it.preview, it.previewKind); // data URL, kept with the item
      return it.thumbUrl ? `<img class="rp-thumb rp-tiles" src="${it.thumbUrl}" alt="" title="The first tiles unpacked, in gray">` : '';
    }
    if (it.format.kind !== 'image' || !MIME[it.format.id] || it.size > THUMB_MAX || it.truncated) return '';
    const url = URL.createObjectURL(new Blob([jobData.subarray(it.offset, it.offset + it.size)], { type: MIME[it.format.id] }));
    urls.push(url);
    return `<img class="rp-thumb" src="${url}" alt="" loading="lazy">`;
  }

  function drawList() {
    const rows = visible();
    const pos = state.offset;
    const key = `${job?.items.length}/${job?.done}/${JSON.stringify(params())}/${jobData === data}`;
    if (key !== drawnKey) {
      drawnKey = key;
      clearThumbs();
      const body = rows.slice(0, MAX_ROWS).map(({ it, i }) => `<tr data-i="${i}" class="${it.parent >= 0 ? 'nested' : ''}">
        <td class="mono">${it.parent >= 0 ? '↳ ' : ''}${hex(it.offset)}</td>
        <td><span class="rp-kind ${esc(it.format.kind)}">${esc(it.format.kind)}</span> ${esc(it.format.name)}</td>
        <td class="mono">${it.unknown ? `≤ ${size(it.size)}` : size(it.size)}${it.truncated ? ' (cut)' : ''}${it.approx ? ' (approx.)' : ''}</td>
        <td>${esc(it.info)}${it.unknown ? ' <span class="muted">(no length in the format: up to the next item)</span>' : ''}</td>
        <td>${thumb(it)}</td>
        <td class="rp-acts"><button type="button" data-act="go" title="Open the Hex page here">Go</button>${it.format.audio ? '<button type="button" data-act="listen" title="Open the Audio page at this sample, with its format and rate">Listen</button>' : ''}<button type="button" data-act="save" title="${it.format.audio ? 'Decode the sample and save it as a WAV file' : 'Save these bytes as a file'}">Save .${esc(it.format.ext)}</button>${FORMAT_BY_ID[it.format.unpack] ? '<button type="button" data-act="step" title="Add an Unpack step at the end of the pipeline: the data of the pages becomes this stream unpacked (undo on the Pipeline page)">Step</button><button type="button" data-act="unpack" title="Unpack and save the result">Unpack</button><button type="button" data-act="add" title="Unpack and add the result to the open files (look at it in Tiles, Hex, Disasm)">+ Add</button>' : ''}</td></tr>`).join('');
      root.querySelector('.rp-list').innerHTML = rows.length
        ? `<table class="rp-table"><thead><tr><th>Offset</th><th>Format</th><th>Size</th><th>Info</th><th>Preview</th><th></th></tr></thead><tbody>${body}</tbody></table>${rows.length > MAX_ROWS ? `<p class="muted">First ${MAX_ROWS} of ${rows.length} items.</p>` : ''}`
        : (job?.done ? '<p class="muted rp-empty">No known formats found.</p>' : '');
    }
    for (const tr of root.querySelectorAll('.rp-table tbody tr')) {
      const it = job.items[Number(tr.dataset.i)];
      tr.classList.toggle('pos', pos >= it.offset && pos < it.offset + Math.max(1, it.size));
    }
  }

  function drawToolbar() {
    const running = !!timer;
    const btn = root.querySelector('.rp-scan');
    btn.textContent = running ? 'Stop' : 'Scan';
    btn.disabled = !data.length;
    const stale = job && jobData !== data;
    const bar = root.querySelector('.rp-bar i');
    bar.style.width = `${Math.round((job && !stale ? job.progress : 0) * 100)}%`;
    root.querySelector('.rp-info').textContent = !data.length ? 'Open a file first'
      : stale ? 'The data changed since the scan: Scan again'
        : !job ? 'Scans the data of the pages for embedded files (images, music, sound, archives, executables) and packed streams.'
          : `${job.done ? 'done' : running ? `${Math.round(job.progress * 100)} %${job.phase === 'packed' ? ' (packed streams)' : ''}` : 'stopped'} · ${job.items.length} items · ${(elapsed / 1000).toFixed(1)} s`;
    const p = params();
    const fams = families();
    const famHtml = `<span class="muted" title="Packed streams without a magic are looked for in these families. ${p.packed ? 'Chosen by you' : 'Guessed from the header of the data'}">Packed${p.packed ? '' : ' (auto)'}:</span>${
      FAMILIES.map((f) => `<label class="rp-chip" title="${esc(f.title)}"><input type="checkbox" data-fam="${f.id}"${fams.includes(f.id) ? ' checked' : ''}> ${esc(f.name)}</label>`).join('')
    }${p.packed ? '<button type="button" class="rp-auto" title="Guess the families from the header of the data again">Auto</button>' : ''}`;
    const snd = soundKinds();
    const soundHtml = `<span class="muted" title="Streams of sound blocks without a header are looked for in these formats. ${p.sound ? 'Chosen by you' : 'Guessed from the data'}">Sound${p.sound ? '' : ' (auto)'}:</span>${
      SOUND_KINDS.map(([id, name, title]) => `<label class="rp-chip" title="${esc(title)}"><input type="checkbox" data-snd="${id}"${snd.includes(id) ? ' checked' : ''}> ${name}</label>`).join('')
    }${p.sound ? '<button type="button" class="rp-snd-auto" title="Guess from the data again">Auto</button>' : ''}`;
    const fe = root.querySelector('.rp-fams');
    const all = famHtml + soundHtml;
    if (fe.dataset.html !== all) { fe.innerHTML = all; fe.dataset.html = all; }
    root.querySelector('.rp-nested').checked = p.nested;
    const counts = {};
    for (const it of job && !stale ? job.items : []) counts[it.format.kind] = (counts[it.format.kind] ?? 0) + 1;
    const chips = Object.entries(counts).map(([k, n]) => `<label class="rp-chip"><input type="checkbox" data-kind="${esc(k)}"${p.hidden.includes(k) ? '' : ' checked'}> ${esc(k)} ${n}</label>`).join('');
    const el = root.querySelector('.rp-chips');
    if (el.dataset.html !== chips) { el.innerHTML = chips; el.dataset.html = chips; }
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <button type="button" class="rp-scan primary" title="Scan the data of the pages (the result of the pipeline)">Scan</button>
        <span class="rp-bar"><i></i></span>
        <span class="rp-info muted"></span>
        <label title="Show the items found inside other items"><input type="checkbox" class="rp-nested"> nested</label>
        <span class="rp-chips"></span>
        <span class="rp-fams"></span>
      </div>
      <div class="view-body rp-body"><div class="rp-list"></div></div>`;
    const set = (prm) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: prm });
    root.querySelector('.rp-scan').addEventListener('click', scan);
    root.querySelector('.rp-nested').addEventListener('change', (e) => set({ nested: e.target.checked }));
    root.querySelector('.rp-chips').addEventListener('change', (e) => {
      const k = e.target.dataset.kind;
      if (!k) return;
      const hidden = params().hidden.filter((x) => x !== k);
      if (!e.target.checked) hidden.push(k);
      set({ hidden });
    });
    root.querySelector('.rp-fams').addEventListener('change', (e) => {
      const snd = e.target.dataset.snd;
      if (snd) {
        const now = soundKinds().filter((x) => x !== snd);
        if (e.target.checked) now.push(snd);
        set({ sound: now });
        return;
      }
      const id = e.target.dataset.fam;
      if (!id) return;
      const now = families().filter((x) => x !== id);
      if (e.target.checked) now.push(id);
      set({ packed: now });
    });
    root.querySelector('.rp-fams').addEventListener('click', (e) => {
      if (e.target.closest('.rp-auto')) set({ packed: null });
      if (e.target.closest('.rp-snd-auto')) set({ sound: null });
    });
    root.querySelector('.rp-list').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-i]');
      if (!tr || !job) return;
      const it = job.items[Number(tr.dataset.i)];
      const act = e.target.closest('[data-act]')?.dataset.act;
      const name = `${baseName()}_${it.offset.toString(16).toUpperCase().padStart(6, '0')}`;
      // the bytes of the scan, also when the data changed since (the offsets are of the scanned data)
      if (act === 'save' && it.format.audio) { // D191, D192: the sample decoded (uPD7759: in time)
        const r = decodeItem(jobData, it);
        if (r) {
          download(new Blob([buildWav([r.pcm], Math.round(r.rate))], { type: 'audio/wav' }), `${name}.wav`);
          return;
        }
      }
      if (act === 'save') {
        download(new Blob([jobData.slice(it.offset, it.offset + it.size)]), `${name}.${it.format.ext}`);
        return;
      }
      if (act === 'listen') {
        ctx.dispatch({ type: 'setViewParams', view: 'audio', params: { format: it.format.audio, rate: it.format.rate } });
        ctx.dispatch({ type: 'setOffset', offset: it.offset });
        ctx.dispatch({ type: 'setView', view: 'audio' });
        return;
      }
      if (act === 'step' && jobData !== data) {
        ctx.showMessage('The data changed since the scan: Scan again before adding a step', true);
        return;
      }
      if (act === 'step') {
        const spec = state.pipeline;
        const step = { type: 'unpack', on: true, format: it.format.unpack, offset: it.offset, opts: { ...(it.format.opts ?? {}) } };
        ctx.dispatch({ type: 'setPipeline', pipeline: { ...spec, common: [...spec.common, step] } });
        ctx.dispatch({ type: 'setOffset', offset: 0 });
        ctx.showMessage(`Unpack step added: the data is now ${it.format.name} at ${hex(it.offset)} unpacked (see the Pipeline page)`, false);
        return;
      }
      if (act === 'unpack' || act === 'add') {
        const r = unpackAt(it.format.unpack, jobData, it.offset, it.format.opts ?? {});
        if (!r?.ok) {
          ctx.showMessage(`${it.format.name} at ${hex(it.offset)}: ${r?.error ?? 'not valid'}${r?.data.length ? ` (${r.data.length} bytes unpacked so far)` : ''}`, true);
          if (!r?.data.length) return;
        } else if (r.note) ctx.showMessage(`${it.format.name} at ${hex(it.offset)}: ${r.note}`, false);
        if (act === 'unpack') download(new Blob([r.data]), `${name}.bin`);
        else ctx.addFiles([new File([r.data], `${name}.bin`)]);
        return;
      }
      ctx.dispatch({ type: 'setOffset', offset: it.offset });
      if (act === 'go') ctx.dispatch({ type: 'setView', view: 'hex' });
    });
    drawnKey = null;
    container.append(root);
  }

  function unmount() {
    stop();
    clearThumbs();
    root?.remove();
    root = null;
  }

  function render(s, pipeline) {
    state = s;
    sources = s.sources;
    if (data !== pipeline.data && timer) stop(); // the data changed: the scan is of no use
    data = pipeline.data;
    drawToolbar();
    drawList();
  }

  /** New files opened (not added): the scan of the old ones goes away, also for the Map overlay. */
  function newFiles() {
    stop();
    clearThumbs();
    job = null;
    jobData = null;
    lastScan = null;
    drawnKey = null;
  }

  function status() {
    if (!job) return 'Ripper: press Scan';
    return `Ripper: ${job.items.length} items${job.done ? '' : ' so far'} · click a row to go there, Go opens the Hex page`;
  }

  return { id: VIEW_ID, title: 'Ripper', mount, unmount, render, status, newFiles };
}
