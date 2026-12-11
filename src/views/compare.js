// Compare page (D85): the open files (and the result of the pipeline when it is not the plain file) side by
// side. Three tabs:
//   Hashes     CRC32 / SHA-1 of each, and a search for ROMs by CRC32 / SHA-1 in every file, also as an
//              interleave lane or byte-swapped (core/compare/crcsearch.js); a hit can be saved or added.
//   Relations  romcmp-style relations of every file and pair (core/compare/relations.js); relations a pipeline
//              can undo get a "→ Pipeline" button.
//   Diff       byte diff of two of them with a shift (core/compare/diff.js): map strip, ranges, two hex columns.
// Everything runs locally; long jobs run in slices with Stop.

import { crc32, sha1, crcHex } from '../core/hash.js';
import { parseTargets, createCrcSearch } from '../core/compare/crcsearch.js';
import { createRelationsJob } from '../core/compare/relations.js';
import { loadRules } from './rules.js';
import { diffRanges, bestShift } from '../core/compare/diff.js';
import { fdsImage, fdsCompare } from '../core/identify/fds.js';
import { materialize, sourceRange, windowText } from '../core/compare/variants.js';
import { STEP_LABELS } from '../core/transforms.js';
import { download } from './download.js';
import { theme } from './theme.js';
import { createChecksumJob, headerTargets, storedTarget } from '../core/compare/checksum.js';

const VIEW_ID = 'compare';
const PIPE = '(pipeline result)';
const MAX_LIST = 2000;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n, d = 1) => `0x${n.toString(16).toUpperCase().padStart(d, '0')}`;
const size = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(2)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const hashCache = new WeakMap(); // bytes → { crc, sha }
const DC_LABEL = { info: 'info', note: 'note', suspect: '⚠ suspect' };

export function createCompareView() {
  let ctx = null;
  let root = null;
  let state = null;
  let pipe = null;
  let buffers = [];       // { name, bytes, src } src = source index or -1 for the pipeline result
  let drawnKey = null;
  // hashes tab
  let hashTimer = 0;
  let search = null;      // { job, targets, buffers, sources, t0, elapsed }
  let targetText = '';
  let timer = 0;
  let running = null;     // the job the timer pumps (search or rel)
  // relations tab
  let rel = null;         // { job, buffers, sources, t0, elapsed }
  // diff tab
  const diff = { a: 0, b: 1, shift: 0, sel: 0, key: '', res: null };
  // checksum tab (D156): the inputs, and the search { job, data, auto, t0, elapsed }
  const ck = { at: '', val: '', width: 16, be: true };
  let ckRun = null;

  const params = () => state.views[VIEW_ID];
  const set = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });

  function buildBuffers(withPipe) {
    const bytes = ctx.sourceBytes();
    const out = state.sources.map((s, i) => ({ name: s.name, bytes: bytes[i], src: i }));
    if (withPipe && !pipe.trivial && pipe.data.length) out.push({ name: PIPE, bytes: pipe.data, src: -1 });
    return out;
  }

  // ---- jobs ----

  function stopJobs() {
    clearTimeout(timer);
    timer = 0;
    running = null;
  }

  const isRunning = (j) => !!timer && running === j && !!j;

  /** Stop button of a running job: stops it (true). Otherwise stops any other job. */
  function toggled(j) {
    const was = isRunning(j);
    stopJobs();
    drawnKey = null;
    ctx.requestRender();
    return was;
  }

  function pump(j) {
    running = j;
    timer = setTimeout(() => {
      timer = 0;
      if (!root) return;
      const start = performance.now();
      while (!j.job.done && performance.now() - start < 15) j.job.step(1 << 20);
      j.elapsed = performance.now() - j.t0;
      drawnKey = null;
      ctx.requestRender();
      if (!j.job.done) pump(j);
      else running = null;
    }, 0);
  }

  function startSearch() {
    if (toggled(search)) return;
    const targets = parseTargets(targetText);
    if (!targets.length) {
      ctx.showMessage('No CRC32 (8 hex digits) or SHA-1 (40 hex digits) in the text', true);
      return;
    }
    const bufs = buildBuffers(true);
    search = { job: createCrcSearch(bufs, targets), targets, buffers: bufs, sources: state.sources, t0: performance.now(), elapsed: 0 };
    pump(search);
  }

  async function startRelations() {
    if (toggled(rel)) return;
    const bufs = buildBuffers(params().withPipe);
    if (!bufs.length) return;
    let rules = null;
    try { rules = await loadRules(); } catch { /* the dump check goes without the header checksums */ }
    rel = { job: createRelationsJob(bufs, rules), buffers: bufs, sources: state.sources, t0: performance.now(), elapsed: 0 };
    pump(rel);
  }

  /** D156: a checksum search on the data shown — the typed value or the one stored at the offset, or every header word. */
  function startChecksum(auto) {
    if (toggled(ckRun)) return;
    const data = pipe.data;
    if (!data.length) return;
    let targets;
    if (auto) targets = headerTargets(data);
    else {
      const at = ck.at.trim() ? parseNum(ck.at) : NaN;
      const val = ck.val.trim() ? parseNum(ck.val) : NaN;
      if (Number.isFinite(at)) {
        const t = storedTarget(data, at, ck.width, ck.be);
        if (!t) { ctx.showMessage(`${hex(at)} + ${ck.width / 8} bytes is past the end of the data`, true); return; }
        targets = [t];
      } else if (Number.isFinite(val)) targets = [{ value: val, width: ck.width }];
      else { ctx.showMessage('Type the offset of the stored checksum, or its value', true); return; }
    }
    const cj = createChecksumJob(data, targets, { auto });
    ckRun = { job: { step: () => cj.step(12), get done() { return cj.done; }, get progress() { return cj.progress; } }, cj, data, auto, targets: targets.length, t0: performance.now(), elapsed: 0 };
    pump(ckRun);
  }
  const parseNum = (t) => {
    const s = t.trim();
    if (/^(0x|\$)[0-9a-f]+$/i.test(s)) return Number.parseInt(s.replace(/^(0x|\$)/i, ''), 16);
    if (/^[0-9a-f]+h$/i.test(s)) return Number.parseInt(s.slice(0, -1), 16);
    if (/^[0-9a-f]+$/i.test(s)) return Number.parseInt(s, 16); // hex, as everywhere in romtopsy
    return NaN;
  };

  function checksumHTML() {
    const data = pipe.data;
    if (!data.length) return '<p class="muted">Open a file first.</p>';
    // a selected 1, 2 or 4 bytes: their offset and width
    const sel = state.selection;
    if (!ck.at && sel && [1, 2, 4].includes(sel.end - sel.start)) { ck.at = hex(sel.start); ck.width = (sel.end - sel.start) * 8; }
    const running = isRunning(ckRun);
    const opt = (v, l, cur) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${l}</option>`;
    let out = `<div class="cmp-ck"><p class="muted">Which algorithm over which range of the data shown gives a value: a checksum stored in the data (<b>Stored at</b>: its offset; select it to fill this in), or a value you know (<b>Value</b>, hex). Sums of bytes and words, XOR, each also negated or inverted, CRC-16 / CRC-32, Adler-32, Fletcher-16; ranges from the start, a header, a bank, or the field itself, also without the field's own bytes.</p>
      <div class="cmp-row"><label>Stored at <input type="text" class="mono hex-field cmp-ck-at" value="${esc(ck.at)}" placeholder="offset"></label>
        <span class="muted">or</span> <label>Value <input type="text" class="mono hex-field cmp-ck-val" value="${esc(ck.val)}" placeholder="0x1234"></label>
        <select class="cmp-ck-w" title="Width of the checksum">${opt(8, '8-bit', ck.width)}${opt(16, '16-bit', ck.width)}${opt(32, '32-bit', ck.width)}</select>
        <select class="cmp-ck-be" title="Byte order of the stored value">${opt('be', 'BE', ck.be ? 'be' : 'le')}${opt('le', 'LE', ck.be ? 'be' : 'le')}</select>
        <button type="button" class="primary" data-act="ckfind">${running && !ckRun.auto ? 'Stop' : 'Find'}</button>
        <button type="button" data-act="ckauto" title="Every aligned 16- and 32-bit word of the first 1 KB and the last 256 bytes as a stored checksum, both byte orders">${running && ckRun.auto ? 'Stop' : 'Scan the header words'}</button></div>`;
    if (!ckRun) return `${out}</div>`;
    if (ckRun.data !== data) return `${out}<p class="muted">The data changed since: Find again.</p></div>`;
    const r = ckRun.cj.result;
    if (!r) return `${out}<p class="muted">Searching… ${Math.round(ckRun.job.progress * 100)} %</p></div>`;
    const chance = [8, 16, 32].filter((w) => r.tests[w]).map((w) => `${w}-bit ${r.chance[w] < 0.01 ? '< 0.01' : r.chance[w].toFixed(2)}`).join(', ');
    const doubt = [8, 16, 32].some((w) => r.chance[w] >= 0.5 && r.hits.some((h) => h.width === w));
    out += `<p>${r.hits.length ? `${r.hits.length}${r.more ? `+${r.more}` : ''} hit${r.hits.length + r.more === 1 ? '' : 's'}` : 'No algorithm and range gives it.'} · ${ckRun.auto ? `${ckRun.targets} stored words tried · ` : ''}hits chance alone would give: ${chance}${doubt ? ' — <b>many of these can be chance</b>: check one field with Stored at, or look for the same result in another dump of the same system' : ''}.</p>`;
    if (!r.hits.length) return `${out}</div>`;
    const rows = r.hits.slice(0, MAX_LIST).map((h, i) => {
      const t = h.target;
      const stored = t.at === undefined ? 'typed' : `${hex(t.at)} ${t.width}-bit ${t.width > 8 ? (t.be ? 'BE' : 'LE') : ''}`;
      return `<tr data-ck="${i}"><td>${esc(h.form ? `${h.form} ` : '')}${esc(h.name)}${h.algo.startsWith('crc') || h.algo.startsWith('adler') || h.algo.startsWith('fletcher') ? '' : ` → ${h.width}-bit`}</td>
        <td class="mono">${hex(h.start)}–${hex(h.end - 1)}</td><td class="mono">${h.skip ? `${hex(h.skip[0])}–${hex(h.skip[1] - 1)}` : ''}</td>
        <td class="mono">${esc(stored)}</td><td class="mono">${hex(h.value, h.width / 4)}</td>
        <td class="rp-acts"><button type="button" data-act="ckgo" title="Select the range on the Hex page">Range</button>${t.at !== undefined ? '<button type="button" data-act="ckfield" title="Select the stored value on the Hex page">Field</button>' : ''}</td></tr>`;
    }).join('');
    return `${out}<table class="rp-table cmp-table"><thead><tr><th>Algorithm</th><th>Range</th><th>Without</th><th>Stored</th><th>Value</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // ---- actions ----

  /** Offset in the data of the pages of byte `offset` of a buffer, or null. */
  function pageOffset(buf, offset, sources) {
    if (buf.src < 0) return offset;
    if (sources !== state.sources) return null;
    return ctx.pipeline().invert({ source: buf.src, offset });
  }

  function goTo(buf, offset, sources) {
    const o = pageOffset(buf, offset, sources);
    if (o === null || o === undefined) {
      ctx.showMessage(sources !== state.sources ? 'The files changed since: run again' : `${buf.name} ${hex(offset)} is not in the result of the pipeline`, true);
      return;
    }
    ctx.dispatch({ type: 'setOffset', offset: o });
    ctx.dispatch({ type: 'setView', view: 'hex' });
  }

  function hitBytes(h) {
    const buf = search.buffers[h.buffer];
    return materialize(buf.bytes, h.variant).slice(h.offset, h.offset + h.size);
  }

  function hitName(h) {
    const q = /"([^"]+)"/.exec(search.targets[h.target].label);
    if (q) return q[1];
    const base = search.buffers[h.buffer].name.replace(/\.[^.]*$/, '').replace(/[()]/g, '').trim().replace(/\s+/g, '_');
    return `${base}_${sourceRange(h.variant, h.offset, h.size).start.toString(16).toUpperCase()}_${crcHex(search.targets[h.target].crc ?? crc32(hitBytes(h)))}.bin`;
  }

  function applyFix(fix, bufs) {
    const spec = state.pipeline;
    if (fix.loads) {
      ctx.dispatch({ type: 'setPipeline', pipeline: { ...spec, combine: { type: 'region', size: 0, fill: 0, loads: fix.loads } } });
      ctx.showMessage(`Combine region set: ${fix.loads.map((l) => state.sources[l.src]?.name).join(', ')} (see the Pipeline page)`, false);
      return;
    }
    const src = bufs[fix.bufIndex].src;
    const perSource = spec.perSource.map((list, i) => (i === src ? [...fix.steps, ...list] : list));
    ctx.dispatch({ type: 'setPipeline', pipeline: { ...spec, perSource } });
    ctx.showMessage(`${fix.steps.map((s) => STEP_LABELS[s.type]).join(' + ')} added first on ${state.sources[src]?.name} (see the Pipeline page)`, false);
  }

  // ---- hashes tab ----

  function hashesHTML() {
    const bufs = buildBuffers(true);
    let pending = false;
    const rows = bufs.map((b) => {
      const h = hashCache.get(b.bytes);
      if (!h) pending = true;
      return `<tr><td>${esc(b.name)}</td><td class="mono">${size(b.bytes.length)}</td><td class="mono">${h ? h.crc : '…'}</td><td class="mono cmp-sha">${h ? h.sha : '…'}</td></tr>`;
    }).join('');
    if (pending && !hashTimer) {
      hashTimer = setTimeout(() => {
        hashTimer = 0;
        const b = buildBuffers(true).find((x) => !hashCache.has(x.bytes));
        if (b) hashCache.set(b.bytes, { crc: crcHex(crc32(b.bytes)), sha: sha1(b.bytes) });
        drawnKey = null;
        ctx.requestRender();
      }, 0);
    }
    const files = bufs.length
      ? `<table class="rp-table cmp-table"><thead><tr><th>File</th><th>Size</th><th>CRC32</th><th>SHA-1</th></tr></thead><tbody>${rows}</tbody></table>
         <div class="cmp-row"><button type="button" data-act="copyhashes"${pending ? ' disabled' : ''}>Copy</button></div>`
      : '<p class="muted">Open files first.</p>';
    return `<h3>Files</h3>${files}<h3>Find by CRC32 / SHA-1</h3>
      <p class="muted">One ROM per line; the first 8-hex-digit word is its CRC32, a 40-hex-digit word its SHA-1, so lines like
      <span class="mono">ROM_LOAD( "a.bin", 0, 0x8000, CRC(…) SHA1(…) )</span> work as they are. Looks in every file as it is,
      byte-swapped and as every interleave lane, at every power-of-two size aligned to it (32 B and up), and the whole of each.</p>
      <textarea class="cmp-targets mono" rows="5" spellcheck="false" placeholder="1a2b3c4d&#10;CRC(4249ec61) SHA1(5323cfa6938e6d95db8469f09b2fb5b5c5068bfc)"></textarea>
      <div class="cmp-row"><button type="button" class="primary" data-act="search"${bufs.length ? '' : ' disabled'}>${isRunning(search) ? 'Stop' : 'Search'}</button>
        <span class="rp-bar"><i style="width:${Math.round((search?.job.progress ?? 0) * 100)}%"></i></span>
        <span class="muted">${searchInfo()}</span></div>
      ${searchResultsHTML()}`;
  }

  function searchInfo() {
    if (!search) return '';
    const s = search.job;
    const stale = search.sources !== state.sources ? ' · the files changed since: Search again' : '';
    return `${s.done ? 'done' : isRunning(search) ? `${Math.round(s.progress * 100)} %` : 'stopped'} · ${search.targets.length} ROMs, ${new Set(s.hits.map((h) => h.target)).size} found · ${(search.elapsed / 1000).toFixed(1)} s${stale}`;
  }

  function searchResultsHTML() {
    if (!search) return '';
    const { job, targets, buffers: bufs } = search;
    const rows = [];
    targets.forEach((t, ti) => {
      const hits = job.hits.filter((h) => h.target === ti);
      const label = `<td class="mono cmp-label" title="${esc(t.label)}">${esc(t.label)}</td>`;
      if (!hits.length) {
        rows.push(`<tr class="cmp-none">${label}<td colspan="5" class="muted">${job.done ? 'not found' : '…'}</td></tr>`);
        return;
      }
      for (const h of hits.slice(0, 32)) {
        const i = job.hits.indexOf(h);
        const sha = h.sha === null ? '' : h.sha ? '<span class="cmp-ok" title="The SHA-1 matches too">SHA-1 ✓</span>' : '<span class="cmp-bad" title="The CRC32 matches, the SHA-1 does not">SHA-1 ✗</span>';
        rows.push(`<tr data-hit="${i}">${label}<td>${esc(bufs[h.buffer].name)}</td><td class="mono">${esc(windowText(h.variant, h.offset, h.size))}</td><td class="mono">${size(h.size)}</td><td>${sha}</td>
          <td class="rp-acts"><button type="button" data-act="hgo" title="Open the Hex page at its first byte">Go</button><button type="button" data-act="hsave" title="Save these bytes (in this order) as a file">Save</button><button type="button" data-act="hadd" title="Add these bytes to the open files">+ Add</button></td></tr>`);
      }
    });
    return `<table class="rp-table cmp-table"><thead><tr><th>ROM</th><th>Found in</th><th>Where</th><th>Size</th><th></th><th></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }

  // ---- relations tab ----

  /** The dump check of one file (D124): a row per finding, its level, Go to its first range. */
  function dumpCheckList(findings, bi) {
    const rows = findings.map((f) => {
      const r = f.ranges?.[0];
      const go = r ? `<button type="button" data-act="dcgo" data-b="${bi}" data-o="${r.start}" title="Open the Hex page here">Go</button>` : '';
      return `<li class="dc-${f.level}"><span class="dc-lv">${DC_LABEL[f.level]}</span>${esc(f.text)}${go}</li>`;
    }).join('');
    return `<ul class="dc-list">${rows}</ul>`;
  }

  function relationsHTML() {
    const p = params();
    const info = !rel ? 'Compares every file with every other one, and looks at each on its own.'
      : `${rel.job.done ? 'done' : isRunning(rel) ? `${Math.round(rel.job.progress * 100)} %` : 'stopped'} · ${rel.buffers.length} files · ${(rel.elapsed / 1000).toFixed(1)} s${rel.sources !== state.sources ? ' · the files changed since: Run again' : ''}`;
    let body = '';
    if (rel) {
      const { job, buffers: bufs } = rel;
      const live = rel.sources === state.sources;
      const fixBtn = (k, ok) => (ok && live ? `<button type="button" data-act="fix" data-k="${k}" title="Make the pipeline undo it">→ Pipeline</button>` : '');
      const groups = job.groups.map((g, gi) => {
        const ok = g.members.every((m) => bufs[m].src >= 0);
        return `<li>${esc(g.text)} ${fixBtn(`g${gi}`, ok)}</li>`;
      }).join('');
      const related = new Set();
      const pairs = job.pairs.flatMap((pr, pi) => pr.rels.map((r, ri) => {
        related.add(pr.a);
        related.add(pr.b);
        const ok = r.fix && (r.fix.buffer === 'b' ? bufs[pr.b].src >= 0 : true);
        return `<li class="cmp-${r.kind}">${esc(r.text)} ${fixBtn(`p${pi}.${ri}`, ok)}<button type="button" data-act="todiff" data-k="${pi}.${ri}" title="Open both on the Diff tab">Diff</button></li>`;
      })).join('');
      const self = bufs.map((b, i) => (job.self[i]?.length ? `<li><b>${esc(b.name)}</b>${dumpCheckList(job.self[i], i)}</li>` : '')).join('');
      const lone = job.done ? bufs.filter((_, i) => !related.has(i)).map((b) => esc(b.name)) : [];
      body = `${groups ? `<h3>Made of other files</h3><ul class="cmp-list">${groups}</ul>` : ''}
        <h3>Pairs</h3>${pairs ? `<ul class="cmp-list">${pairs}</ul>` : `<p class="muted">${job.done ? 'No related pairs.' : '…'}</p>`}
        ${lone.length && bufs.length > 1 ? `<p class="muted">Not related to any other file: ${lone.join(', ')}</p>` : ''}
        <h3>Each file <span class="muted dc-sub">(dump check)</span></h3>${self ? `<ul class="cmp-list">${self}</ul>` : `<p class="muted">${job.done ? 'Nothing unusual.' : '…'}</p>`}`;
    }
    return `<div class="cmp-row"><button type="button" class="primary" data-act="relations"${state.sources.length ? '' : ' disabled'}>${isRunning(rel) ? 'Stop' : 'Run'}</button>
      <span class="rp-bar"><i style="width:${Math.round((rel?.job.progress ?? 0) * 100)}%"></i></span>
      <label title="Compare the result of the pipeline with the files too"><input type="checkbox" class="cmp-withpipe"${p.withPipe ? ' checked' : ''}${pipe.trivial ? ' disabled' : ''}> pipeline result</label>
      <span class="muted">${info}</span></div>${body}`;
  }

  // ---- diff tab ----

  function diffState() {
    const bufs = buildBuffers(true);
    if (diff.a >= bufs.length) diff.a = 0;
    if (diff.b >= bufs.length) diff.b = Math.min(1, bufs.length - 1);
    const A = bufs[diff.a];
    const B = bufs[diff.b];
    if (!A || !B) return { bufs, A, B, res: null };
    const key = `${diff.a}/${diff.b}/${diff.shift}/${A.bytes.length}/${B.bytes.length}/${state.sources.length}/${pipe.data.length}`;
    if (key !== diff.key || !diff.res || diff.resA !== A.bytes || diff.resB !== B.bytes) {
      diff.key = key;
      diff.res = diffRanges(A.bytes, B.bytes, diff.shift);
      diff.resA = A.bytes;
      diff.resB = B.bytes;
      diff.sel = Math.min(diff.sel, Math.max(0, diff.res.ranges.length - 1));
    }
    return { bufs, A, B, res: diff.res };
  }

  function hexRows(A, B, r) {
    const [s, e] = r;
    const from = Math.max(0, Math.floor(s / 16) * 16 - 32);
    const to = Math.min(A.bytes.length, Math.max(from + 16 * 8, Math.ceil(Math.min(e, s + 16 * 24) / 16) * 16 + 32));
    const rows = [];
    for (let o = from; o < to; o += 16) {
      let ha = '';
      let hb = '';
      for (let k = 0; k < 16; k++) {
        const i = o + k;
        const j = i - diff.shift;
        const va = i < A.bytes.length ? A.bytes[i] : -1;
        const vb = j >= 0 && j < B.bytes.length ? B.bytes[j] : -1;
        const d = va !== vb && va >= 0 && vb >= 0 ? ' class="cmp-d"' : '';
        ha += `<span${d}>${va < 0 ? '  ' : va.toString(16).toUpperCase().padStart(2, '0')}</span> `;
        hb += `<span${d}>${vb < 0 ? '  ' : vb.toString(16).toUpperCase().padStart(2, '0')}</span> `;
      }
      const jb = o - diff.shift;
      rows.push(`<tr><td class="muted">${hex(o, 6)}</td><td>${ha}</td><td class="muted">${jb >= 0 ? hex(jb, 6) : ''}</td><td>${hb}</td></tr>`);
    }
    return `<table class="cmp-hex mono"><thead><tr><th colspan="2">${esc(A.name)}</th><th colspan="2">${esc(B.name)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }

  // ---- disk images (D149): two Famicom Disk System images side by side and file by file ----

  let fdsCache = { a: null, b: null, res: null };
  function fdsDiff(A, B) {
    if (fdsCache.a !== A.bytes || fdsCache.b !== B.bytes) {
      const ia = fdsImage(A.bytes);
      const ib = ia ? fdsImage(B.bytes) : null;
      fdsCache = { a: A.bytes, b: B.bytes, res: ia && ib ? fdsCompare(A.bytes, ia, B.bytes, ib) : null };
    }
    return fdsCache.res;
  }

  const FDS_STATUS = { same: 'same', changed: 'changed', resized: 'other size', renamed: 'another file', 'only-a': 'only in A', 'only-b': 'only in B' };

  function fdsHTML(res) {
    const rows = res.sides.map((s) => {
      const name = (x) => `${esc(s.label)} · ${esc(`${x.info.game}${x.info.type}`)} v${x.info.version}`;
      if (!s.a || !s.b) return `<tr class="cmp-fds-diff"><th colspan="5">${name(s.a ?? s.b)}: only in ${s.a ? 'A' : 'B'}</th></tr>`;
      const differ = s.files.filter((f) => f.status !== 'same').length;
      const head = `<tr><th colspan="5">${name(s.a)} · ${s.files.length} files${differ ? ` · <span class="cmp-fds-n">${differ} differ</span>` : ' · all files equal'}${s.info.length ? ` · disk info: ${esc(s.info.join(', '))}` : ''}${s.a.at !== s.b.at ? ` · at ${hex(s.a.at)} / ${hex(s.b.at)}` : ''}</th></tr>`;
      // the equal files folded into one row (their names in its tooltip): the differences stay in view
      const same = s.files.filter((f) => f.status === 'same');
      const sameRow = same.length ? `<tr class="muted" title="${esc(same.map((f) => f.name.trim()).join(', '))}"><td></td><td colspan="2">${same.length} file${same.length === 1 ? '' : 's'} the same</td><td>same</td><td></td></tr>` : '';
      const files = sameRow + s.files.filter((f) => f.status !== 'same').map((f) => {
        const x = f.a ?? f.b;
        return `<tr class="${f.status === 'same' ? 'muted' : 'cmp-fds-diff'}"${f.first >= 0 ? ` data-fds="${f.first}" title="Show the first difference"` : ''}>
          <td>${x.no}</td><td class="mono">${esc(f.name)}</td><td>${esc(x.kindName)}${x.hidden ? ' · hidden' : ''}</td><td>${FDS_STATUS[f.status]}${f.header ? ' (header block)' : ''}</td><td class="mono">${f.diff ? `${f.diff.toLocaleString('en-US')} B` : ''}</td></tr>`;
      }).join('');
      const t = s.tail;
      const tail = t.diff || t.a.data || t.b.data
        ? `<tr class="${t.diff ? 'cmp-fds-diff' : 'muted'}"${t.diff ? ` data-fds="${t.a.at}"` : ''}><td></td><td colspan="2">after the files (written: A ${t.a.data.toLocaleString('en-US')} B, B ${t.b.data.toLocaleString('en-US')} B)</td><td>${t.diff ? 'changed' : 'same'}</td><td class="mono">${t.diff ? `${t.diff.toLocaleString('en-US')} B` : ''}</td></tr>` : '';
      return head + files + tail;
    }).join('');
    return `<h3>Disks <span class="muted dc-sub">(Famicom Disk System: sides paired by game, disk and side; files by their place on the side)</span></h3>
      <table class="rp-table cmp-fds">${rows}</table>`;
  }

  function diffHTML() {
    const { bufs, A, B, res } = diffState();
    if (bufs.length < 2) return '<p class="muted">Open two files (or one, and change it with the pipeline: its result is compared too).</p>';
    const opts = (sel) => bufs.map((b, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${esc(b.name)}</option>`).join('');
    const sh = diff.shift < 0 ? `-${hex(-diff.shift)}` : hex(diff.shift);
    let summary = '';
    let list = '';
    let view = '';
    if (res) {
      const ov = res.end - res.start;
      summary = ov <= 0 ? 'The files do not overlap at this shift.'
        : `overlap ${hex(res.start)}–${hex(res.end - 1)} of ${A.name} · ${res.equal.toLocaleString('en-US')} of ${ov.toLocaleString('en-US')} bytes equal (${((res.equal / ov) * 100).toFixed(2)} %) · ${res.count.toLocaleString('en-US')} differing ranges${res.truncated ? ` (first ${res.ranges.length.toLocaleString('en-US')} listed)` : ''}${A.bytes.length !== B.bytes.length ? ` · sizes ${size(A.bytes.length)} / ${size(B.bytes.length)}` : ''}`;
      const r = res.ranges[diff.sel];
      list = res.ranges.slice(0, MAX_LIST).map(([s, e], i) => `<tr data-r="${i}"${i === diff.sel ? ' class="pos"' : ''}><td class="mono">${hex(s, 6)}</td><td class="mono">${hex(s - diff.shift, 6)}</td><td class="mono">${e - s}</td></tr>`).join('');
      list = res.ranges.length ? `<table class="rp-table cmp-ranges"><thead><tr><th>${esc(A.name)}</th><th>${esc(B.name)}</th><th>Bytes</th></tr></thead><tbody>${list}</tbody></table>${res.ranges.length > MAX_LIST ? `<p class="muted">First ${MAX_LIST} ranges.</p>` : ''}` : (ov > 0 ? '<p class="muted">No differences in the overlap.</p>' : '');
      view = r ? `<div class="cmp-row"><button type="button" data-act="dprev"${diff.sel ? '' : ' disabled'}>◀</button><span class="mono">range ${diff.sel + 1} / ${res.ranges.length} · ${hex(r[0])}–${hex(r[1] - 1)}</span><button type="button" data-act="dnext"${diff.sel + 1 < res.ranges.length ? '' : ' disabled'}>▶</button>
        <button type="button" data-act="dgo" title="Open the Hex page here (${esc(A.name)})">Go</button></div>${hexRows(A, B, r)}` : '';
    }
    return `<div class="cmp-row"><label>A <select class="cmp-a">${opts(diff.a)}</select></label><label>B <select class="cmp-b">${opts(diff.b)}</select></label>
      <label title="Where B starts in A: A byte i is compared with B byte i - shift (hex, may be negative)">Shift <input class="cmp-shift mono" value="${sh}" size="10"></label>
      <button type="button" data-act="dauto" title="Find the shift that lines up the most of B with A">Auto</button></div>
      <p class="muted">${esc(summary)}</p>
      ${A && B && fdsDiff(A, B) ? fdsHTML(fdsDiff(A, B)) : ''}
      <canvas class="cmp-strip" height="18" title="Differences over the overlap (click to pick the nearest range)"></canvas>
      <div class="cmp-diff"><div class="cmp-rangelist">${list}</div><div class="cmp-hexwrap">${view}</div></div>`;
  }

  function drawStrip() {
    const cv = root.querySelector('.cmp-strip');
    const res = diff.res;
    if (!cv || !res) return;
    const w = Math.max(1, Math.floor(cv.clientWidth * devicePixelRatio));
    const h = Math.max(1, Math.floor(18 * devicePixelRatio));
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d');
    const t = theme().rgb;
    const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
    g.fillStyle = css(t.codeNo);
    g.fillRect(0, 0, w, h);
    const span = res.end - res.start;
    if (span <= 0) return;
    g.fillStyle = css(t.accent);
    for (const [s, e] of res.ranges) {
      const x0 = Math.floor(((s - res.start) / span) * w);
      const x1 = Math.max(x0 + 1, Math.ceil(((e - res.start) / span) * w));
      g.fillRect(x0, 0, x1 - x0, h);
    }
    const r = res.ranges[diff.sel];
    if (r) {
      g.fillStyle = css(t.text);
      g.fillRect(Math.floor(((r[0] - res.start) / span) * w), 0, Math.max(1, Math.round(devicePixelRatio)), h);
    }
  }

  // ---- drawing ----

  function draw() {
    const tab = params().tab;
    for (const b of root.querySelectorAll('.cmp-tabs button')) b.classList.toggle('on', b.dataset.tab === tab);
    const job = tab === 'hashes' ? search : tab === 'relations' ? rel : tab === 'checksum' ? ckRun : null;
    const key = JSON.stringify([tab, state.sources.map((s) => s.name), pipe.data.length, pipe.trivial, params(), !!timer, job?.job.progress, job?.job.done,
      tab === 'diff' ? [diff.a, diff.b, diff.shift, diff.sel] : tab === 'checksum' ? [ck, state.selection, ckRun?.data === pipe.data] : 0]);
    if (key === drawnKey) return;
    drawnKey = key;
    const body = root.querySelector('.cmp-body');
    const scroll = body.scrollTop;
    const listScroll = body.querySelector('.cmp-rangelist')?.scrollTop ?? 0;
    const ta = body.querySelector('.cmp-targets');
    const focused = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
    body.innerHTML = tab === 'hashes' ? hashesHTML() : tab === 'relations' ? relationsHTML() : tab === 'checksum' ? checksumHTML() : diffHTML();
    const ta2 = body.querySelector('.cmp-targets');
    if (ta2) {
      ta2.value = targetText;
      if (focused) {
        ta2.focus();
        ta2.setSelectionRange(focused[0], focused[1]);
      }
    }
    body.scrollTop = scroll;
    const rl = body.querySelector('.cmp-rangelist');
    if (rl) rl.scrollTop = listScroll;
    if (tab === 'diff') drawStrip();
  }

  function onClick(e) {
    const b = e.target.closest('[data-act]');
    // a differing file of a disk image (D149): its first difference in the range list (the same place in both
    // images only — sides at other offsets do not line up byte by byte)
    const fr = e.target.closest('tr[data-fds]');
    if (!b && fr && diff.res) {
      const at = Number(fr.dataset.fds);
      const k = diff.res.ranges.findIndex(([s, en]) => en > at);
      if (k >= 0 && diff.res.ranges[k][0] <= at) {
        diff.sel = k;
        ctx.requestRender();
      } else ctx.showMessage('This difference is not in the byte ranges: the file sits elsewhere in B (another side order or shift)', true);
      return;
    }
    const tr = e.target.closest('tr[data-r]');
    if (!b && tr) {
      diff.sel = Number(tr.dataset.r);
      ctx.requestRender();
      return;
    }
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'search') startSearch();
    else if (act === 'relations') startRelations();
    else if (act === 'ckfind' || act === 'ckauto') startChecksum(act === 'ckauto');
    else if (act === 'ckgo' || act === 'ckfield') {
      const h = ckRun?.cj.result?.hits[Number(b.closest('tr').dataset.ck)];
      if (!h || ckRun.data !== pipe.data) return;
      const [s, en] = act === 'ckgo' ? [h.start, h.end] : [h.target.at, h.target.at + h.target.width / 8];
      ctx.dispatch({ type: 'setOffset', offset: s });
      ctx.dispatch({ type: 'setSelection', selection: { start: s, end: en } });
      ctx.dispatch({ type: 'setView', view: 'hex' });
    }
    else if (act === 'copyhashes') {
      const text = buildBuffers(true).map((x) => {
        const h = hashCache.get(x.bytes);
        return `${x.name}\t${x.bytes.length}\t${h?.crc ?? ''}\t${h?.sha ?? ''}`;
      }).join('\n');
      navigator.clipboard?.writeText(text).then(() => ctx.showMessage('Hashes copied', false), () => ctx.showMessage('Copy failed', true));
    } else if (act === 'hgo' || act === 'hsave' || act === 'hadd') {
      const h = search.job.hits[Number(b.closest('tr').dataset.hit)];
      if (act === 'hgo') goTo(search.buffers[h.buffer], sourceRange(h.variant, h.offset, h.size).start + (h.variant.kind === 'lanes' ? h.variant.phase * h.variant.unit : 0), search.sources);
      else if (act === 'hsave') download(new Blob([hitBytes(h)]), hitName(h));
      else ctx.addFiles([new File([hitBytes(h)], hitName(h))]);
    } else if (act === 'fix') {
      const k = b.dataset.k;
      if (k[0] === 'g') {
        const g = rel.job.groups[Number(k.slice(1))];
        applyFix({ loads: g.loads.map((l) => ({ ...l, src: rel.buffers[l.src].src })) }, rel.buffers);
      } else {
        const [pi, ri] = k.slice(1).split('.').map(Number);
        const pr = rel.job.pairs[pi];
        const r = pr.rels[ri];
        applyFix({ steps: r.fix.steps, bufIndex: r.fix.buffer === 'b' ? pr.b : pr.a }, rel.buffers);
      }
    } else if (act === 'dcgo') {
      goTo(rel.buffers[Number(b.dataset.b)], Number(b.dataset.o), rel.sources);
    } else if (act === 'todiff') {
      const [pi, ri] = b.dataset.k.split('.').map(Number);
      const pr = rel.job.pairs[pi];
      const r = pr.rels[ri];
      const cur = buildBuffers(true);
      const idx = (buf) => cur.findIndex((x) => x.bytes === buf.bytes);
      diff.a = Math.max(0, idx(rel.buffers[pr.a]));
      diff.b = Math.max(0, idx(rel.buffers[pr.b]));
      diff.shift = r.part?.variant.kind === 'plain' ? r.part.offset : 0;
      diff.sel = 0;
      set({ tab: 'diff' });
    } else if (act === 'dauto') {
      const { A, B } = diffState();
      const s = A && B ? bestShift(A.bytes, B.bytes) : null;
      if (!s) ctx.showMessage('No anchor of B found in A', true);
      else {
        diff.shift = s.shift;
        diff.sel = 0;
        ctx.showMessage(`Shift ${s.shift < 0 ? '-' : ''}${hex(Math.abs(s.shift))}: ${s.votes} of ${s.anchors} anchors agree`, false);
      }
    } else if (act === 'dprev' || act === 'dnext') {
      diff.sel = Math.max(0, Math.min(diff.res.ranges.length - 1, diff.sel + (act === 'dnext' ? 1 : -1)));
      requestAnimationFrame(() => requestAnimationFrame(() => root?.querySelector(`tr[data-r="${diff.sel}"]`)?.scrollIntoView({ block: 'nearest' })));
    } else if (act === 'dgo') {
      const { A } = diffState();
      goTo(A, diff.res.ranges[diff.sel][0], state.sources);
    }
    ctx.requestRender();
  }

  function onChange(e) {
    const t = e.target;
    if (t.classList.contains('cmp-withpipe')) set({ withPipe: t.checked });
    else if (t.classList.contains('cmp-ck-w')) ck.width = Number(t.value);
    else if (t.classList.contains('cmp-ck-be')) ck.be = t.value === 'be';
    else if (t.classList.contains('cmp-ck-at') || t.classList.contains('cmp-ck-val')) return; // kept by the input handler
    else if (t.classList.contains('cmp-a')) { diff.a = Number(t.value); diff.sel = 0; }
    else if (t.classList.contains('cmp-b')) { diff.b = Number(t.value); diff.sel = 0; }
    else if (t.classList.contains('cmp-shift')) {
      const m = /^\s*(-?)\s*(?:0x|\$)?([0-9a-f]+)\s*$/i.exec(t.value);
      if (!m) { t.classList.add('invalid'); return; }
      diff.shift = (m[1] ? -1 : 1) * Number.parseInt(m[2], 16);
      diff.sel = 0;
    }
    ctx.requestRender();
  }

  function onStripClick(e) {
    const cv = e.target.closest('.cmp-strip');
    if (!cv || !diff.res || !diff.res.ranges.length) return;
    const span = diff.res.end - diff.res.start;
    const at = diff.res.start + ((e.offsetX / cv.clientWidth) * span);
    let best = 0;
    let bd = Infinity;
    diff.res.ranges.forEach(([s, en], i) => {
      const d = at < s ? s - at : at >= en ? at - en : 0;
      if (d < bd) { bd = d; best = i; }
    });
    diff.sel = best;
    ctx.requestRender();
    requestAnimationFrame(() => requestAnimationFrame(() => root?.querySelector(`tr[data-r="${diff.sel}"]`)?.scrollIntoView({ block: 'nearest' })));
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <span class="seg cmp-tabs"><button type="button" data-tab="hashes">Hashes</button><button type="button" data-tab="relations">Relations</button><button type="button" data-tab="diff">Diff</button><button type="button" data-tab="checksum" title="Which algorithm and range give a checksum">Checksum</button></span>
        <span class="muted">The open files (and the result of the pipeline, when it changes them) compared with each other</span>
      </div>
      <div class="view-body cmp-body"></div>`;
    root.querySelector('.cmp-tabs').addEventListener('click', (e) => {
      const t = e.target.closest('[data-tab]');
      if (t) set({ tab: t.dataset.tab });
    });
    const body = root.querySelector('.cmp-body');
    body.addEventListener('click', onClick);
    body.addEventListener('click', onStripClick);
    body.addEventListener('change', onChange);
    body.addEventListener('input', (e) => {
      if (e.target.classList.contains('cmp-targets')) targetText = e.target.value;
      // D156: typing in one of Stored at / Value clears the other
      if (e.target.classList.contains('cmp-ck-at')) { ck.at = e.target.value; if (ck.at) { ck.val = ''; const v = body.querySelector('.cmp-ck-val'); if (v) v.value = ''; } }
      if (e.target.classList.contains('cmp-ck-val')) { ck.val = e.target.value; if (ck.val) { ck.at = ''; const v = body.querySelector('.cmp-ck-at'); if (v) v.value = ''; } }
    });
    body.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.target.classList.contains('cmp-ck-at') || e.target.classList.contains('cmp-ck-val'))) {
        e.preventDefault();
        if (e.target.classList.contains('cmp-ck-at')) { ck.at = e.target.value; if (ck.at) ck.val = ''; } else { ck.val = e.target.value; if (ck.val) ck.at = ''; }
        startChecksum(false);
      }
    });
    drawnKey = null;
    container.append(root);
  }

  function unmount() {
    stopJobs();
    clearTimeout(hashTimer);
    hashTimer = 0;
    root?.remove();
    root = null;
  }

  function render(s, pipeline) {
    state = s;
    pipe = pipeline;
    draw();
  }

  /** A new set of files (not added ones): the results of the old files go; the pasted CRCs stay (they are input). */
  function newFiles() {
    stopJobs();
    search = null;
    rel = null;
    ckRun = null;
    ck.at = ck.val = '';
    Object.assign(diff, { a: 0, b: 1, shift: 0, sel: 0, key: '', res: null });
    drawnKey = null;
  }

  function status() {
    const tab = params().tab;
    if (tab === 'hashes') return search ? `Compare: ${new Set(search.job.hits.map((h) => h.target)).size} of ${search.targets.length} ROMs found` : 'Compare: hashes of the open files; paste CRCs to find ROMs';
    if (tab === 'relations') return rel ? `Compare: ${rel.job.pairs.length} related pairs, ${rel.job.groups.length} files made of others` : 'Compare: press Run';
    if (tab === 'checksum') return ckRun?.cj.result ? `Checksum: ${ckRun.cj.result.hits.length} hit${ckRun.cj.result.hits.length === 1 ? '' : 's'}` : 'Checksum: the offset of a stored checksum or a value, then Find';
    return diff.res ? `Compare: ${diff.res.count} differing ranges` : 'Compare: pick two files';
  }

  return { id: VIEW_ID, title: 'Compare', mount, unmount, render, status, newFiles };
}
