// Identify page (D82): runs Identify (core/identify) on the data of the pages when the user presses Run, and
// shows the findings as cards: console ROM headers, the format of the whole data, CPU vectors, the ranking
// of the Code score of every CPU model and a summary of the content. Card buttons open the Disasm page with the
// CPU and base, the Tiles page with a preset, or go to an offset.

import { identify } from '../core/identify/identify.js';
import { platformPreset } from '../core/gfx/tilepresets.js';
import { cpuById } from '../core/disasm/index.js';
import { loadRules } from './rules.js';
import { identifyAutorun, setIdentifyAutorun } from '../ui/prefs.js';

const VIEW_ID = 'identify';
const KIND = { console: 'Console ROM', firmware: 'Firmware', format: 'File format', cpu: 'CPU vectors', code: 'Code', content: 'Content' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n, d = 1) => `0x${n.toString(16).toUpperCase().padStart(d, '0')}`;
const pctText = (x) => `${Math.round(x * 100)} %`;

export function createIdentifyView() {
  let ctx = null;
  let root = null;
  let state = null;
  let data = new Uint8Array(0);
  let results = null;     // findings of the last run
  let resultsData = null; // the data they were computed on
  let info = '';
  let running = false;
  let drawn = null;
  let autoTried = null; // D139: the data autorun last ran on (once per data, also when it failed)

  function card(f, i) {
    const acts = [];
    const a = f.actions;
    // a snapshot (D146): the Unpack step first, then a page on the memory
    if (a.unpack) acts.push(`<button type="button" data-act="unpack" data-i="${i}" title="Add an Unpack step: the data becomes the memory of the snapshot (see the Pipeline page)">Unpack · ${esc(a.unpack.what)}</button>`);
    if (a.unpackDisasm) acts.push(`<button type="button" data-act="unpack-disasm" data-i="${i}" title="Unpack (the 48 KB the CPU sees) and disassemble from PC">Disassemble from PC · Z80 @ ${hex(a.unpackDisasm.base, 4)}</button>`);
    if (a.unpackScreen) acts.push(`<button type="button" data-act="unpack-screen" data-i="${i}" title="Unpack and show the screen on Linear gfx (ZX rows and attributes)">Screen</button>`);
    if (a.disasm) acts.push(`<button type="button" data-act="disasm" data-i="${i}" title="Open the Disasm page with this CPU and base">Disassemble · ${esc(cpuById(a.disasm.cpu).name)} @ ${hex(a.disasm.base, 8)}</button>`);
    if (a.tiles) acts.push(`<button type="button" data-act="tiles" data-i="${i}" title="Open the Tiles page with this preset">Tiles · ${esc(platformPreset(a.tiles)?.name ?? a.tiles)}</button>`);
    if (a.audio) acts.push(`<button type="button" data-act="audio" data-i="${i}" title="Open the Audio page with this format and rate">Listen · ${esc(a.audio.format === 'upd7759' ? 'uPD7759 ADPCM' : a.audio.format)}, ${a.audio.rate} Hz</button>`);
    if (a.offset !== undefined) acts.push(`<button type="button" data-act="go" data-i="${i}">Go to ${hex(a.offset)}${a.page === 'audio' ? ' (Audio)' : ''}</button>`);
    // the code ranking (D112): every CPU of the list with its score and a button to disassemble with it
    const details = f.rank ? f.details.filter(([k]) => k === 'Why') : f.details;
    const rank = f.rank ? `<table class="id-rank">${f.rank.map((r, k) => `<tr class="${r.chosen ? 'chosen' : ''}">
        <td class="muted">${r.place}.</td><td>${esc(r.name)}${r.header ? ' <span class="id-tag" title="A CPU of the recognized console header">header</span>' : ''}</td>
        <td class="mono">${r.score.toFixed(2)}</td><td class="muted">${pctText(r.share)}</td>
        <td><button type="button" data-act="rank" data-i="${i}" data-r="${k}" title="Open the Disasm page with ${esc(r.name)} at ${hex(r.base, 8)}">Disasm</button></td></tr>`).join('')}</table>
      <p class="muted id-rank-note">Code score in bits per byte (the mean over the blocks) · share of blocks that look like code</p>` : '';
    // the files of a disk image (D149): each PRG file disassembled on its own (a Range step), each CHR file as tiles
    const files = f.files ? `<table class="id-rank id-files"><tr class="muted"><td>side</td><td>#</td><td>name</td><td>type</td><td>load</td><td>size</td><td></td></tr>${f.files.map((x, k) => `<tr${x.hidden ? ' class="muted" title="Past the file amount of the side: the BIOS does not list it"' : ''}>
        <td>${x.side}</td><td>${x.no}</td><td class="mono">${esc(x.name)}</td><td>${esc(x.kindName)}</td><td class="mono">${hex(x.load, 4)}</td><td class="mono">${x.size}</td>
        <td>${x.actions.disasm ? `<button type="button" data-act="fdisasm" data-i="${i}" data-r="${k}" title="A Range step cuts this file out (${hex(x.dataAt)} +${x.size}); Disasm with base ${hex(x.load, 4)}">Disasm</button>` : ''}${x.actions.tiles ? `<button type="button" data-act="ftiles" data-i="${i}" data-r="${k}" title="The Tiles page at the file (${hex(x.dataAt)}), NES tiles">Tiles</button>` : ''}</td></tr>`).join('')}</table>` : '';
    return `<article class="id-card${f.exe ? ' id-exe' : ''}">
      <header><span class="id-kind">${KIND[f.kind] ?? f.kind}</span><span class="id-conf ${f.confidence}">${f.confidence}</span></header>
      <h4>${esc(f.title)}</h4>
      <table>${details.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>${rank}${files}${f.exe ? exeHtml(f.exe, i) : ''}
      ${acts.length ? `<div class="id-acts">${acts.join('')}</div>` : ''}</article>`;
  }

  /** D197: the sections of a PE / ELF file (entropy, Go, Stats, Disasm), its names and data objects, its imports. */
  function exeHtml(x, i) {
    const h = (v) => `0x${v.toString(16).toUpperCase()}`;
    const kb = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
    const rows = x.sections.map((s, k) => `<tr${s.nobits ? ' class="muted" title="No data in the file (memory the program clears or fills)"' : ''}>
      <td class="mono">${esc(s.name)}</td><td class="mono">${h(s.va)}</td><td class="mono">${s.nobits ? '—' : h(s.off)}</td><td class="mono">${kb(s.nobits ? s.memsize : s.size)}</td>
      <td class="mono">${s.flags}</td><td class="mono" title="Entropy, bits per byte: low for tables and text, 6–7 for code, near 8 packed or encrypted">${s.entropy === null ? '' : s.entropy.toFixed(2)}</td>
      <td>${s.nobits ? '' : `<button type="button" data-act="sgo" data-i="${i}" data-r="${k}" title="The Hex page at the section">Go</button><button type="button" data-act="sstats" data-i="${i}" data-r="${k}" title="Select the section and measure it on the Stats page">Stats</button>`}${s.disasm ? `<button type="button" data-act="sdisasm" data-i="${i}" data-r="${k}" title="Disasm with the base that puts the section at its address">Disasm</button>` : ''}</td></tr>`).join('');
    const acts = [];
    if (x.names.length) acts.push(`<button type="button" data-act="exenames" data-i="${i}" title="The ${x.kind === 'pe' ? 'exported names' : 'symbols'} as names of the Disasm and Tables pages (at their file offsets)">Use ${x.names.length} names</button>`);
    if (x.objects.length) acts.push(`<button type="button" data-act="exeobjects" data-i="${i}" title="Each data object of the symbol table (an array, a table, a string) as a table of the Tables page, with its name and size">${Math.min(x.objects.length, 512)} data objects as tables</button>`);
    const imports = x.imports.length ? `<details class="id-imports"><summary>Imports</summary>${x.imports.map((im) => `<div><b>${esc(im.dll)}</b> <span class="muted">${esc(im.names.slice(0, 200).join(', '))}${im.names.length > 200 ? ` … (${im.names.length})` : ''}</span></div>`).join('')}</details>` : '';
    return `<table class="id-rank id-files id-sections"><tr class="muted"><td>section</td><td>address</td><td>offset</td><td>size</td><td></td><td>entropy</td><td></td></tr>${rows}</table>
      ${acts.length ? `<div class="id-acts">${acts.join('')}</div>` : ''}${imports}`;
  }

  function draw() {
    const stale = results && resultsData !== data;
    const key = `${results ? 1 : 0}/${stale}/${running}/${info}`;
    root.querySelector('.id-run').disabled = running || !data.length;
    root.querySelector('.id-autorun').checked = identifyAutorun();
    root.querySelector('.id-info').textContent = running ? 'Running…'
      : !data.length ? 'Open a file first'
        : stale ? 'The data changed since the last run: Run again'
          : info || 'Identify recognizes console ROM headers, file formats, CPU vectors and code, and summarizes the content.';
    if (key === drawn) return;
    drawn = key;
    root.querySelector('.id-cards').innerHTML = results && !stale ? results.map(card).join('') : '';
  }

  async function run() {
    if (running || !data.length) return;
    running = true;
    draw();
    try {
      const rules = await loadRules();
      await new Promise((r) => setTimeout(r, 20)); // let "Running…" show
      const t0 = performance.now();
      const d = data;
      results = identify(d, rules);
      resultsData = d;
      info = `on the data of the pages · ${d.length.toLocaleString('en-US')} bytes · ${((performance.now() - t0) / 1000).toFixed(1)} s · ${results.length} findings`;
    } catch (e) {
      ctx.showMessage(`Identify failed: ${e.message ?? e}`, true);
    }
    running = false;
    drawn = null;
    ctx.requestRender();
  }

  function act(kind, f, row) {
    const a = f.actions;
    if (kind === 'rank') {
      const r = f.rank[row];
      ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { cpu: r.cpu, base: r.base } });
      ctx.dispatch({ type: 'setOffset', offset: 0 });
      ctx.dispatch({ type: 'setView', view: 'disasm' });
    } else if (kind === 'disasm') {
      ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { cpu: a.disasm.cpu, base: a.disasm.base } });
      ctx.dispatch({ type: 'setOffset', offset: a.disasm.at ?? a.offset ?? 0 });
      ctx.dispatch({ type: 'setView', view: 'disasm' });
    } else if (kind === 'tiles') {
      const p = platformPreset(a.tiles);
      if (!p) return;
      if (p.layout) ctx.dispatch({ type: 'setViewParams', view: 'gfx-tiles', params: { layoutMode: 'gfx', layoutText: p.layout.text, layoutName: p.layout.name } });
      else {
        ctx.dispatch({ type: 'setGfx', pixel: p.pixel });
        ctx.dispatch({ type: 'setViewParams', view: 'gfx-tiles', params: { ...p.tile, layoutMode: 'builtin' } });
      }
      ctx.dispatch({ type: 'setView', view: 'gfx-tiles' });
    } else if (kind === 'sgo' || kind === 'sstats' || kind === 'sdisasm') { // D197: a section of a PE / ELF file
      const s = f.exe.sections[row];
      if (kind === 'sdisasm') ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { cpu: s.disasm.cpu, base: s.disasm.base } });
      if (kind === 'sstats') {
        ctx.dispatch({ type: 'setSelection', selection: { start: s.off, end: Math.min(data.length, s.off + s.size) } });
        ctx.dispatch({ type: 'setViewParams', view: 'stats', params: { scope: 'selection' } });
      }
      ctx.dispatch({ type: 'setOffset', offset: s.off });
      ctx.dispatch({ type: 'setView', view: kind === 'sgo' ? 'hex' : kind === 'sstats' ? 'stats' : 'disasm' });
    } else if (kind === 'exenames' || kind === 'exeobjects') { // D197: names and data objects from the symbol table / exports
      const clean = (n) => {
        let t = n.replace(/[^\w.$@?]/g, '_').slice(0, 64);
        if (!/^[A-Za-z_.$@?]/.test(t)) t = `_${t.slice(0, 63)}`;
        return t;
      };
      const list = kind === 'exenames' ? f.exe.names : f.exe.objects.slice(0, 512).map((o) => [o.off, o.name]);
      const names = new Map(state.views.disasm.names ?? []);
      for (const [off, n] of list) if (names.size < 4096 || names.has(off)) names.set(off, clean(n));
      ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { names: [...names] } });
      if (kind === 'exeobjects') {
        const objs = f.exe.objects.slice(0, 512);
        const p = state.views.tables;
        const specs = new Map(p.specs);
        const counts = new Map(p.counts);
        for (const o of objs) { if (!specs.has(o.off)) specs.set(o.off, { type: 'u8', endian: 'le' }); counts.set(o.off, Math.min(o.size, 1 << 20)); }
        ctx.dispatch({ type: 'setViewParams', view: 'tables', params: { mine: [...new Set([...p.mine, ...objs.map((o) => o.off)])], specs: [...specs], counts: [...counts], kind: 'mine' } });
        ctx.dispatch({ type: 'setView', view: 'tables' });
        ctx.showMessage(`${objs.length} data objects added as tables (bytes; set each one's type on the Tables page)`, false);
      } else ctx.showMessage(`${list.length} names set for the Disasm and Tables pages`, false);
    } else if (kind === 'audio') { // D191
      ctx.dispatch({ type: 'setViewParams', view: 'audio', params: { format: a.audio.format, rate: a.audio.rate } });
      ctx.dispatch({ type: 'setOffset', offset: a.audio.at ?? 0 });
      ctx.dispatch({ type: 'setView', view: 'audio' });
    } else if (kind === 'go') {
      ctx.dispatch({ type: 'setOffset', offset: a.offset });
      ctx.dispatch({ type: 'setView', view: a.page ?? 'hex' });
    } else if (kind === 'fdisasm') {
      const x = f.files[row];
      const spec = state.pipeline;
      const [start, length] = x.actions.disasm.range;
      ctx.dispatch({ type: 'setPipeline', pipeline: { ...spec, common: [...spec.common, { type: 'range', on: true, start, length }] } });
      ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { cpu: x.actions.disasm.cpu, base: x.actions.disasm.base, entries: x.actions.disasm.entries ?? [] } });
      ctx.dispatch({ type: 'setOffset', offset: 0 });
      ctx.dispatch({ type: 'setView', view: 'disasm' });
      ctx.showMessage(`Range step added: the data is now the file ${x.name.trim()} (turn the step off on the Pipeline page to get the disk back)`, false);
    } else if (kind === 'ftiles') {
      const x = f.files[row];
      const p = platformPreset(x.actions.tiles);
      if (p) {
        ctx.dispatch({ type: 'setGfx', pixel: p.pixel });
        ctx.dispatch({ type: 'setViewParams', view: 'gfx-tiles', params: { ...p.tile, layoutMode: 'builtin' } });
      }
      ctx.dispatch({ type: 'setOffset', offset: x.actions.offset });
      ctx.dispatch({ type: 'setView', view: 'gfx-tiles' });
    } else if (kind.startsWith('unpack')) {
      const u = kind === 'unpack' ? a.unpack : kind === 'unpack-disasm' ? a.unpackDisasm : a.unpackScreen;
      const spec = state.pipeline;
      const step = { type: 'unpack', on: true, format: u.format, offset: 0, opts: { ...u.opts } };
      ctx.dispatch({ type: 'setPipeline', pipeline: { ...spec, common: [...spec.common, step] } });
      // the other page ready too (the position is shared: only the chosen page gets its offset)
      if (u.screen !== undefined || kind === 'unpack-screen') {
        ctx.dispatch({ type: 'setGfx', pixel: { kind: 'packed', bpp: 1, order: 'msb' } });
        ctx.dispatch({ type: 'setViewParams', view: 'gfx-linear', params: { width: 256, rows: 'zx-attr' } });
      }
      if (u.cpu) ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { cpu: u.cpu, base: u.base, ...(u.entries ? { entries: u.entries } : {}) } });
      if (kind === 'unpack-disasm') {
        ctx.dispatch({ type: 'setOffset', offset: u.at });
        ctx.dispatch({ type: 'setView', view: 'disasm' });
      } else if (kind === 'unpack-screen') {
        ctx.dispatch({ type: 'setOffset', offset: u.offset });
        ctx.dispatch({ type: 'setView', view: 'gfx-linear' });
      } else {
        ctx.dispatch({ type: 'setOffset', offset: 0 });
        ctx.showMessage('Unpack step added: the data is now the memory of the snapshot (see the Pipeline page)', false);
      }
    }
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <button type="button" class="id-run primary" title="Identify the data of the pages (the result of the pipeline)">Run</button>
        <label title="Identify new data (a new file, a changed pipeline) by itself when this page is shown"><input type="checkbox" class="id-autorun"> Run automatically</label>
        <span class="id-info muted"></span>
      </div>
      <div class="view-body id-body"><div class="id-cards"></div></div>`;
    root.querySelector('.id-run').addEventListener('click', run);
    root.querySelector('.id-autorun').addEventListener('change', (e) => {
      setIdentifyAutorun(e.target.checked);
      ctx.requestRender(); // turned on with data shown: run now
    });
    root.querySelector('.id-cards').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (b && results) act(b.dataset.act, results[Number(b.dataset.i)], Number(b.dataset.r));
    });
    drawn = null;
    container.append(root);
  }

  function unmount() {
    root?.remove();
    root = null;
  }

  function render(s, pipeline) {
    state = s;
    data = pipeline.data;
    draw();
    // D139: new data while the page is shown — a new file or a changed pipeline result — runs by itself
    if (identifyAutorun() && data.length && !running && resultsData !== data && autoTried !== data) {
      autoTried = data;
      run();
    }
  }

  function status() {
    if (running) return 'Identify: running…';
    if (!results) return identifyAutorun() ? 'Identify: open a file' : 'Identify: press Run';
    const best = results.find((f) => f.kind !== 'content');
    return best ? `Identify: ${best.title} (${best.confidence})` : 'Identify: nothing recognized';
  }

  return { id: VIEW_ID, title: 'Identify', mount, unmount, render, status };
}
