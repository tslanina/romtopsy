// Records page (D155): the data as an array of structures — a layout (start, stride, count, fields) and a table
// of the records, one row each, one column per field. Layouts are kept in the view params (state files,
// bookmarks); Guess finds the stride from the data, Guess fields the fields from its columns; Copy gives a C
// struct, assembler data or CSV. A table the code reads as fields comes here from the Tables page (As records).

import { cpuById, pcOf } from '../core/disasm/index.js';
import { FIELD_TYPES, MAX_STRIDE, MAX_COUNT, MAX_DEFS, MAX_ARRAY, fieldSize, fieldCount, readField, guessStride, guessFields, newDef, cStruct, cSource, asmSource, csv, recordCandidatesJob, fieldReaders, typeFromReads } from '../core/records.js';
import { flowJob, placeName } from '../core/analysis/flow.js';
import { tablesJob, tablesSupported } from '../core/analysis/tables.js';
import { FIXED_PRESETS } from '../core/tabletypes.js';
import { EMPTY_NOTE_HTML } from '../ui/empty-note.js';
import { useCpuButton, useCpuClick } from '../ui/use-cpu.js';

const VIEW_ID = 'records';
const MAX_ROWS = 2000;       // records listed
const GUESS_BYTES = 65536;   // bytes looked at by Guess (stride) at most

const hex = (n, d = 1) => n.toString(16).toUpperCase().padStart(d, '0');
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
const parseHex = (t) => {
  const s = String(t).trim().replace(/^(0x|\$)/i, '');
  return /^[0-9a-f]{1,8}$/i.test(s) ? Number.parseInt(s, 16) : NaN;
};
const SIZED = new Set(['fixed', 'bcd', 'hex', 'ptr']);
const NUMERIC = new Set(['u8', 's8', 'u16', 's16', 'u32', 's32', 'f32', 'f64', 'fixed', 'bcd']);

export function createRecordsView() {
  let ctx = null;
  let root = null;
  let state = null;
  let data = new Uint8Array(0);
  let guesses = null; // { key, result } of the last stride guess
  let tableKey = '';
  let panelKey = '';
  let useBtn = ''; // D187: the Use <CPU> button of the panel's notes
  // D163: Find — { data, cpu, base, fjob, tjob, job, withCode } while it runs and after (not saved with the state)
  let find = null;
  let findTimer = 0;
  // D167: the C records shown the other way than the style (▸ / ▾ clicked), for one layout and style
  const flipped = new Set();
  let flippedFor = '';
  let flipVersion = 0;
  const MAX_CANDS_SHOWN = 100;

  const params = () => state.views[VIEW_ID];
  const set = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });
  const cur = () => params().defs[params().cur] ?? null;
  const cpu = () => cpuById(state.views.disasm.cpu);
  const be = () => cpu().endian === 'be';

  function editDef(patch) {
    const defs = params().defs.slice();
    defs[params().cur] = { ...defs[params().cur], ...patch };
    set({ defs });
  }
  function editField(i, patch) {
    const d = cur();
    const fields = d.fields.slice();
    fields[i] = { ...fields[i], ...patch };
    editDef({ fields });
  }

  /** A new layout: at the selection (its length as the stride) or the position, 16 bytes, records up to 64. */
  function createDef() {
    if (params().defs.length >= MAX_DEFS) { ctx.showMessage(`At most ${MAX_DEFS} layouts`, true); return; }
    const sel = state.selection;
    const start = sel ? sel.start : state.offset;
    const stride = sel ? Math.min(MAX_STRIDE, sel.end - sel.start) : 16;
    const count = Math.max(1, Math.min(64, Math.floor((data.length - start) / stride)));
    const names = new Set(params().defs.map((d) => d.name));
    let n = 1;
    while (names.has(`record${n}`)) n++;
    const defs = [...params().defs, newDef(`record${n}`, start, stride, count)];
    set({ defs, cur: defs.length - 1 });
  }

  // ---- the code that reads the fields (D168) ----

  // the analysis of the Disasm page's CPU and base and its tables, run here in slices (the jobs are shared with the
  // Disasm and Tables pages: cached per data, CPU, base); null when the CPU has no table search or analysis is off
  let code = null;
  let codeTimer = 0;
  function ensureCode() {
    const dp = state.views.disasm;
    const c = cpu();
    if (!data.length || !tablesSupported(c.id) || dp.analysis === false) { code = null; return; }
    if (!code || code.data !== data || code.cpu !== c.id || code.base !== dp.base) {
      code = { data, cpu: c.id, base: dp.base, fjob: flowJob(data, c.id, dp.base, dp.entries ?? [], dp.dataRanges ?? []), tjob: null };
      panelKey = '';
    }
    pumpCode();
  }
  function pumpCode() {
    if (codeTimer || !code || code.tjob?.done) return;
    codeTimer = setTimeout(() => {
      codeTimer = 0;
      if (!root || !code || code.data !== data) return;
      const t0 = performance.now();
      while (performance.now() - t0 < 14) {
        if (!code.fjob.flow.done) { code.fjob.step(4000); continue; }
        if (!code.tjob || code.tjob.flowVersion !== code.fjob.flow.version) code.tjob = tablesJob(code.fjob.flow, data);
        if (code.tjob.done || code.tjob.step(6000)) break;
      }
      if (code.tjob?.done) { panelKey = ''; ctx.requestRender(); } else pumpCode();
    }, 0);
  }
  const codeTables = () => (code?.tjob?.done && code.fjob.flow.done ? code.tjob.result.tables : null);

  /** a read as a link: the place (function + offset, from the analysis) and the instruction */
  function readLink(rd) {
    const fl = code.fjob.flow;
    const c = fl.modeAt.has(rd.from) ? cpuById(fl.modeAt.get(rd.from)) : cpu();
    const ins = c.decode(data, rd.from, pcOf(c, state.views.disasm.base, rd.from), fl.ctxAt.get(rd.from) ? { ...fl.ctxAt.get(rd.from) } : undefined);
    const what = `${rd.float ? 'float' : `${rd.signed ? 's' : 'u'}${rd.width * 8}`}${rd.elem !== undefined ? ` [${rd.elem}]` : ''}`;
    return `<li><a href="#" data-goto="${rd.from}" class="mono">${esc(placeName(fl, rd.from))}</a> <span class="mono muted">${esc(`${ins.mn} ${ins.ops ?? ''}`.trim())}</span> <span class="rc-rd-w">${esc(what)}</span></li>`;
  }

  // ---- Find (D163) ----

  /** Starts Find: with the code of the Disasm page's CPU when the tables can be found in it, else the data alone. */
  function startFind() {
    const dp = state.views.disasm;
    const c = cpu();
    const withCode = tablesSupported(c.id) && dp.analysis !== false;
    find = { data, cpu: c.id, base: dp.base, withCode, fjob: null, tjob: null, job: null };
    if (withCode) find.fjob = flowJob(data, c.id, dp.base, dp.entries ?? [], dp.dataRanges ?? []);
    panelKey = '';
    pumpFind();
    ctx.requestRender();
  }

  function pumpFind() {
    if (findTimer || !find || find.job?.done) return;
    findTimer = setTimeout(() => {
      findTimer = 0;
      if (!root || !find || find.data !== data) return;
      const t0 = performance.now();
      while (performance.now() - t0 < 14) {
        if (find.fjob && !find.fjob.flow.done) { find.fjob.step(4000); continue; }
        if (find.fjob && !find.tjob) find.tjob = tablesJob(find.fjob.flow, data);
        if (find.tjob && !find.tjob.done) { find.tjob.step(6000); continue; }
        if (!find.job) {
          const tables = find.tjob?.result?.tables ?? [];
          find.job = recordCandidatesJob(data, { tables, code: find.fjob?.flow.flags ?? null });
        }
        if (find.job.step(16)) break;
      }
      panelKey = '';
      ctx.requestRender();
      pumpFind();
    }, 0);
  }

  function findStatus() {
    if (!find) return '';
    if (find.fjob && !find.fjob.flow.done) return `tracing the code (${cpuById(find.cpu).name})… ${find.fjob.flow.instructions} instructions`;
    if (find.tjob && !find.tjob.done) return 'looking for the tables the code reads…';
    if (!find.job?.done) return `scanning the data… ${Math.round((find.job?.progress ?? 0) * 100)} %`;
    return '';
  }

  /** The name at a candidate (the Disasm page's names: set or imported from a map, D164), at its start or its table. */
  function candName(cand, names = new Map(state.views.disasm.names ?? [])) {
    return names.get(cand.start) ?? (cand.table !== undefined ? names.get(cand.table) : null) ?? null;
  }

  /** The candidate as a layout: an existing one with its start and stride, else a new one with guessed fields. */
  function openCandidate(k) {
    const cand = find?.job?.result[k];
    if (!cand) return;
    const i = params().defs.findIndex((d) => d.start === cand.start && d.stride === cand.stride);
    if (i >= 0) { set({ cur: i }); return; }
    if (params().defs.length >= MAX_DEFS) { ctx.showMessage(`At most ${MAX_DEFS} layouts`, true); return; }
    const user = candName(cand);
    const c = cpu();
    let name = (user ?? `${cand.from === 'code' ? 'tab' : 'rec'}_${hex(pcOf(c, state.views.disasm.base, cand.start))}`).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);
    const names = new Set(params().defs.map((d) => d.name));
    if (names.has(name)) name = `${name.slice(0, 36)}_${params().defs.length}`;
    const fields = guessFields(data, cand.start, cand.stride, Math.min(cand.count, 4096), be());
    const defs = [...params().defs, { name, start: cand.start, stride: cand.stride, count: cand.count, fields }];
    set({ defs, cur: defs.length - 1 });
    ctx.dispatch({ type: 'setOffset', offset: cand.start });
  }

  function candidatesHtml() {
    if (!find || find.data !== data) return '';
    const busy = findStatus();
    const list = find.job?.done ? find.job.result : [];
    const d = cur();
    const c = cpu();
    const names = new Map(state.views.disasm.names ?? []);
    const rows = list.slice(0, MAX_CANDS_SHOWN).map((x, k) => {
      const on = d && d.start === x.start && d.stride === x.stride;
      const addr = pcOf(c, state.views.disasm.base, x.start);
      return `<button type="button" class="rc-cand${on ? ' on' : ''}" data-cand="${k}" title="${esc([x.from === 'code' ? 'The code reads it as records' : 'The data repeats every stride bytes', x.note].filter(Boolean).join('; '))}">
        <span class="mono">0x${hex(x.start, 6)}</span><span class="num">${x.stride} × ${x.count}</span><span class="rc-from rc-from-${x.from}">${x.from}</span><span class="mono ${candName(x, names) ? '' : 'muted'}">${esc(candName(x, names) ?? (addr !== x.start ? hex(addr) : ''))}</span></button>`;
    }).join('');
    const head = `<h3>Candidates ${list.length ? `<span class="muted">${list.length}</span>` : ''}<button type="button" class="rc-find-close" title="Hide the candidates">×</button></h3>`;
    if (busy) return `<section class="rc-cands">${head}<p class="note muted">${esc(busy)}</p></section>`;
    const how = find.withCode ? `The tables the code (${esc(cpuById(find.cpu).name)}) reads as records first, then data that repeats.` : `Data that repeats (no code: the tables are found in the code of the CPUs of the Tables page, set on the Disasm page).`;
    return `<section class="rc-cands">${head}<p class="note muted">${how} Click one to open it.${useBtn}</p>
      ${list.length ? `<div class="rc-cand-list">${rows}</div>${list.length > MAX_CANDS_SHOWN ? `<p class="note muted">… ${list.length - MAX_CANDS_SHOWN} more, scoring lower</p>` : ''}` : '<p class="note">None found.</p>'}</section>`;
  }

  // ---- the toolbar ----

  function drawToolbar() {
    const d = cur();
    const sel = root.querySelector('.rc-def');
    const opts = params().defs.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('') || '<option value="-1">no layout</option>';
    if (sel.dataset.html !== opts) { sel.innerHTML = opts; sel.dataset.html = opts; }
    sel.value = String(params().cur);
    for (const el of root.querySelectorAll('.rc-needs')) el.hidden = !d;
    for (const b of root.querySelectorAll('.rc-show [data-show]')) b.classList.toggle('on', b.dataset.show === params().show);
    for (const b of root.querySelectorAll('.rc-cstyle [data-cstyle]')) b.classList.toggle('on', b.dataset.cstyle === (params().cstyle ?? 'line'));
    root.querySelector('.rc-cstyle').hidden = !d || params().show !== 'c';
    if (!d) return;
    const setVal = (cls, v) => {
      const el = root.querySelector(cls);
      if (document.activeElement !== el) { el.value = v; el.classList.remove('invalid'); }
    };
    setVal('.rc-name', d.name);
    setVal('.rc-start', `0x${hex(d.start)}`);
    setVal('.rc-stride', String(d.stride));
    setVal('.rc-count', String(d.count));
  }

  // ---- the records ----

  function drawTable() {
    const el = root.querySelector('.rc-table');
    const d = cur();
    if (!d) {
      tableKey = '';
      el.innerHTML = data.length ? `<div class="rc-empty"><p>Describe a structure that repeats in the data — level objects, sprite lists, enemy stats, a menu — and see it as a table: one row per record, one column per field.</p>
        <p><button type="button" class="primary rc-new2">New layout at 0x${hex(state.selection?.start ?? state.offset)}</button></p>
        <p class="muted">Select one record first to take its length as the stride. Tables the code reads as fields come from the Tables page (<i>As records</i>), and <b>Find</b> (in the toolbar) lists the places that look like records.</p></div>` : '';
      return;
    }
    // the records opened / closed by hand: of this layout and style only
    const flipKey = `${params().cur}/${d.start}/${d.stride}/${params().cstyle}`;
    if (flipKey !== flippedFor) { flipped.clear(); flippedFor = flipKey; }
    const key = `${JSON.stringify(d)}/${state.offset}/${state.selection?.start}/${state.selection?.end}/${state.encoding}/${params().show}/${params().cstyle}/${flipVersion}`;
    if (key === tableKey) return;
    tableKey = key;
    const enc = ctx.encoding();
    if (params().show === 'c') { // D161: the records as C source
      const src = cSource(d, data, enc, { cpuBe: be(), max: MAX_ROWS, offsetText: (o) => `0x${hex(o)}` });
      const line = (t) => `<div class="rc-cl">${esc(t) || ' '}</div>`;
      // D167: a record on one line or a field a line — the style for all, ▸ / ▾ for one
      const style = params().cstyle ?? 'line';
      const rows = src.rows.map(({ r, text, lines, deep }) => {
        const rec = d.start + r * d.stride;
        const pos = state.offset >= rec && state.offset < rec + d.stride;
        const open = (style !== 'line') !== flipped.has(r);
        const tog = `<span class="rc-tog" data-tog="${r}" title="${open ? 'One line' : 'A field a line'}">${open ? '▾' : '▸'}</span>`;
        if (!open) return `<div class="rc-cl rc-crow${pos ? ' pos' : ''}" data-r="${r}">${tog}${esc(text)}</div>`;
        const shown = style === 'elements' ? deep : lines; // D168: arrays an element a line too
        return `<div class="rc-crow rc-open${pos ? ' pos' : ''}" data-r="${r}">${shown.map((t, k) => `<div class="rc-cl">${k ? '' : tog}${esc(t)}</div>`).join('')}</div>`;
      }).join('');
      el.innerHTML = `<div class="rc-c mono">${src.head.map(line).join('')}${rows}${src.tail.map(line).join('')}</div>`;
      el.querySelector('.rc-crow.pos')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const n = Math.min(d.count, MAX_ROWS);
    const head = d.fields.map((f, i) => `<th class="${NUMERIC.has(f.type) ? 'num' : ''}" data-fh="${i}" title="+0x${hex(f.off)}, ${esc(typeLabel(f))}">${esc(f.name)}</th>`).join('');
    const sel = state.selection;
    const rows = [];
    for (let r = 0; r < n; r++) {
      const rec = d.start + r * d.stride;
      if (rec >= data.length) break;
      const pos = state.offset >= rec && state.offset < rec + d.stride;
      const cells = d.fields.map((f, i) => {
        const v = readField(data, rec, f, enc);
        const on = sel && sel.start === rec + f.off && sel.end === rec + f.off + fieldSize(f);
        return `<td data-f="${i}" class="${NUMERIC.has(f.type) ? 'num' : ''}${f.type === 'str' ? ' rc-str' : ''}${on ? ' rc-on' : ''}">${v ? esc(v.text) : '—'}</td>`;
      }).join('');
      rows.push(`<tr data-r="${r}"${pos ? ' class="pos"' : ''}><td class="num muted">${r}</td><td class="muted">${hex(rec, 6)}</td>${cells}</tr>`);
    }
    const end = d.start + d.count * d.stride;
    el.innerHTML = `<table class="rp-table rc-records mono"><thead><tr><th class="num">#</th><th>Offset</th>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>
      ${d.count > MAX_ROWS ? `<p class="muted">… the first ${MAX_ROWS} of ${d.count} records (Copy gives all of them)</p>` : ''}
      ${end > data.length ? `<p class="muted">The last records run past the end of the data (0x${hex(data.length)}).</p>` : ''}`;
    el.querySelector('tr.pos')?.scrollIntoView({ block: 'nearest' });
  }

  const typeLabel = (f) => {
    if (f.type === 'str') return `text, ${f.len} bytes`;
    if (f.type === 'bytes') return `${f.len} bytes`;
    if (f.type === 'fixed') return `fixed ${f.signed ? 's' : 'u'}${f.size * 8 - f.frac}.${f.frac} ${f.endian.toUpperCase()}`;
    const size = fieldSize(f) / fieldCount(f);
    return `${FIELD_TYPES.find(([id]) => id === f.type)?.[1] ?? f.type}${SIZED.has(f.type) ? ` ${size * 8}-bit` : ''}${size > 1 ? ` ${f.endian.toUpperCase()}` : ''}${fieldCount(f) > 1 ? ` × ${f.n}` : ''}`;
  };

  // ---- the side panel: fields and guesses ----

  function fieldRow(f, i, reads) {
    const size = fieldSize(f) / fieldCount(f); // of one element
    const typeOpts = FIELD_TYPES.map(([id, l]) => `<option value="${id}"${id === f.type ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const extra = [];
    if (f.type === 'str' || f.type === 'bytes') extra.push(`<label title="Bytes">len <input type="number" class="rc-f-len" min="1" max="4096" value="${f.len}"></label>`);
    if (SIZED.has(f.type)) extra.push(`<select class="rc-f-size" title="Size">${[1, 2, 4].map((s) => `<option value="${s}"${s === f.size ? ' selected' : ''}>${s * 8}-bit</option>`).join('')}</select>`);
    if (size > 1 && f.type !== 'str' && f.type !== 'bytes' && f.type !== 'hex') {
      extra.push(`<select class="rc-f-endian" title="Byte order"><option value="le"${f.endian === 'le' ? ' selected' : ''}>LE</option><option value="be"${f.endian === 'be' ? ' selected' : ''}>BE</option></select>`);
    }
    if (f.type === 'fixed') {
      extra.push(`<label title="Bits after the binary point">frac <input type="number" class="rc-f-frac" min="0" max="${f.size * 8}" value="${f.frac}"></label>`);
      extra.push(`<label><input type="checkbox" class="rc-f-signed"${f.signed ? ' checked' : ''}> signed</label>`);
      extra.push(`<select class="rc-f-preset" title="Common formats"><option value="">preset…</option>${FIXED_PRESETS.map(([l]) => `<option>${l}</option>`).join('')}</select>`);
    }
    // D168: an array of the type
    if (f.type !== 'str' && f.type !== 'bytes') extra.push(`<label title="Elements: more than 1 makes the field an array">× <input type="number" class="rc-f-n" min="1" max="${MAX_ARRAY}" value="${fieldCount(f)}"></label>`);
    // D168: the code that reads it
    let readHtml = '';
    if (reads) {
      if (!reads.length) readHtml = '<div class="rc-reads muted">not read by the traced code (with an index)</div>';
      else {
        const sug = typeFromReads(f, reads);
        const shown = reads.slice(0, 4).map(readLink).join('');
        readHtml = `<details class="rc-reads"${reads.length <= 2 ? ' open' : ''}><summary>read by ${reads.length} instruction${reads.length === 1 ? '' : 's'}${sug ? ` — one signed: <button type="button" class="link-btn rc-f-sug" data-type="${sug}">use ${sug}</button>` : ''}</summary>
          <ul class="an-list">${shown}${reads.length > 4 ? `<li class="muted">… ${reads.length - 4} more</li>` : ''}</ul></details>`;
      }
    }
    return `<div class="rc-field" data-i="${i}">
      <div class="inline"><input type="text" class="rc-f-name mono" value="${esc(f.name)}" aria-label="Field name" spellcheck="false">
        <input type="text" class="rc-f-off mono" value="+0x${hex(f.off, 2)}" aria-label="Offset in the record" title="Offset in the record">
        <button type="button" class="rc-f-del" title="Remove the field">×</button></div>
      <div class="inline"><select class="rc-f-type">${typeOpts}</select>${extra.join('')}</div>${readHtml}</div>`;
  }

  function coverage(d) {
    const used = new Uint8Array(d.stride);
    let overlap = false;
    for (const f of d.fields) for (let k = f.off; k < Math.min(d.stride, f.off + fieldSize(f)); k++) { if (used[k]) overlap = true; used[k] = 1; }
    const gaps = [];
    for (let k = 0; k < d.stride;) {
      if (used[k]) { k++; continue; }
      let e = k;
      while (e < d.stride && !used[e]) e++;
      gaps.push(e - k === 1 ? `+0x${hex(k)}` : `+0x${hex(k)}–0x${hex(e - 1)}`);
      k = e;
    }
    const past = d.fields.some((f) => f.off + fieldSize(f) > d.stride);
    return [gaps.length ? `Not in a field: ${gaps.slice(0, 6).join(', ')}${gaps.length > 6 ? ' …' : ''}.` : 'Every byte of the record is in a field.',
      overlap ? 'Some fields overlap.' : '', past ? 'A field runs past the end of the record.' : ''].filter(Boolean).join(' ');
  }

  function drawPanel() {
    const el = root.querySelector('.rc-side');
    const d = cur();
    const showFind = !!find && find.data === data;
    el.hidden = !d && !showFind;
    if (el.hidden) { panelKey = ''; return; }
    const gkey = d && guesses && guesses.key === `${d.start}/${data.length}` ? guesses : null;
    const tabs = codeTables();
    useBtn = useCpuButton(data, cpu(), ctx); // D187: the CPU the header names, when it differs
    const key = `${useBtn}/${d ? JSON.stringify(d.fields) : '-'}/${d?.stride}/${d?.start}/${d?.count}/${gkey ? gkey.key : ''}/${showFind ? `${findStatus()}/${find.job?.done}/${state.views.disasm.names?.length}/${params().cur}` : ''}/${tabs ? code.fjob.flow.version : code ? 'busy' : 'none'}`;
    if (key === panelKey) return;
    // keep the focus in the panel's inputs (a redraw would drop it)
    if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    panelKey = key;
    const cands = showFind ? candidatesHtml() : '';
    if (!d) { el.innerHTML = cands; return; }
    const g = gkey?.result;
    const guessHtml = !gkey ? '' : !g ? '<p class="note muted">The data there is too uniform or too short to guess.</p>'
      : !g.best ? '<p class="note muted">Nothing repeats there more often than chance: not an array of records, or records of more than 512 bytes.</p>'
        : `<p class="note">Bytes equal one stride further (chance: ${(g.base * 100).toFixed(0)} %) — click to use:</p><div class="rc-guesses">${g.list.map((x) => `<button type="button" data-stride="${x.stride}" class="${x.stride === g.best ? 'on' : ''}">${x.stride} <span class="muted">${(x.match * 100).toFixed(0)} %</span></button>`).join('')}</div>`;
    // D168: which instructions read each field
    const rd = tabs ? fieldReaders(d, tabs) : null;
    let codeNote = '';
    if (!code) codeNote = `<p class="note muted">The code that reads the fields is listed for the CPUs of the Tables page with the analysis on (Disasm page: now ${esc(cpu().name)}).${useBtn}</p>`;
    else if (!tabs) codeNote = '<p class="note muted">Tracing the code for the reads of the fields…</p>';
    else {
      const all = rd.byField.reduce((a, l) => a + l.length, 0);
      const parts = [`${all} read${all === 1 ? '' : 's'} of the fields by the traced code`];
      if (rd.outside.length) parts.push(`${rd.outside.length} of bytes no field covers (+${[...new Set(rd.outside.map((x) => `0x${hex(x.at, 2)}`))].join(', +')})`);
      if (rd.other.length) parts.push(`${rd.other.length} with another step (an element of ${rd.other[0].stride} bytes at a time)`);
      codeNote = `<p class="note muted">${esc(parts.join('; '))}.</p>`;
    }
    el.innerHTML = `${cands}<section><h3>Stride</h3>${guessHtml || '<p class="note muted">Guess (in the toolbar) finds how long a record is from the data at the start.</p>'}</section>
      <section><h3>Fields <span class="muted">${d.fields.length}</span></h3>${codeNote}
        <div class="rc-fields">${d.fields.map((f, i) => fieldRow(f, i, rd ? rd.byField[i] : null)).join('')}</div>
        <div class="inline"><button type="button" class="rc-f-add">Add field</button><button type="button" class="rc-f-sort" title="Order the fields by their offset">Sort</button></div>
        <p class="note muted">${esc(coverage(d))}</p></section>`;
  }

  // ---- events ----

  function onToolbarChange(e) {
    const el = e.target;
    const d = cur();
    if (el.classList.contains('rc-def')) { set({ cur: Number(el.value) }); return; }
    if (!d) return;
    if (el.classList.contains('rc-name')) {
      const v = el.value.trim();
      if (/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(v)) editDef({ name: v }); else el.classList.add('invalid');
    } else if (el.classList.contains('rc-start')) {
      const v = parseHex(el.value);
      if (Number.isFinite(v) && v < data.length) editDef({ start: v }); else el.classList.add('invalid');
    } else if (el.classList.contains('rc-stride')) {
      const v = Math.round(Number(el.value));
      if (v >= 1 && v <= MAX_STRIDE) editDef({ stride: v }); else el.classList.add('invalid');
    } else if (el.classList.contains('rc-count')) {
      const v = Math.round(Number(el.value));
      if (v >= 1 && v <= MAX_COUNT) editDef({ count: v }); else el.classList.add('invalid');
    }
  }

  function copy(text, what) {
    navigator.clipboard?.writeText(text).then(
      () => ctx.showMessage(`Copied ${what}`, false),
      () => ctx.showMessage('The browser did not allow copying', true),
    );
  }

  function onToolbarClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const d = cur();
    if (b.classList.contains('rc-new')) { createDef(); return; }
    if (b.classList.contains('rc-find')) { startFind(); return; }
    if (!d) return;
    if (b.classList.contains('rc-dup')) {
      if (params().defs.length >= MAX_DEFS) return;
      const defs = [...params().defs, { ...d, name: `${d.name}_copy`.slice(0, 40) }];
      set({ defs, cur: defs.length - 1 });
    } else if (b.classList.contains('rc-del')) {
      const defs = params().defs.filter((_, i) => i !== params().cur);
      set({ defs, cur: Math.min(params().cur, defs.length - 1) });
    } else if (b.classList.contains('rc-here')) {
      const sel = state.selection;
      editDef(sel ? { start: sel.start, stride: sel.end - sel.start } : { start: state.offset });
    } else if (b.classList.contains('rc-gstride')) {
      // the selection, else the records of the layout now, else 4 KB from the start
      const sel = state.selection && state.selection.end - state.selection.start >= 64 ? state.selection : null;
      const from = sel ? sel.start : d.start;
      const extent = d.count * d.stride;
      const len = sel ? sel.end - sel.start : extent >= 256 ? Math.min(extent, GUESS_BYTES) : 4096;
      guesses = { key: `${d.start}/${data.length}`, result: guessStride(data, from, len) };
      panelKey = '';
      if (guesses.result?.best) editDef({ stride: guesses.result.best });
      else ctx.requestRender();
    } else if (b.classList.contains('rc-tail')) {
      editDef({ count: Math.max(1, Math.min(MAX_COUNT, Math.floor((data.length - d.start) / d.stride))) });
    } else if (b.classList.contains('rc-gfields')) {
      editDef({ fields: guessFields(data, d.start, d.stride, Math.min(d.count, 4096), be()) });
    } else if (b.dataset.show) set({ show: b.dataset.show });
    else if (b.dataset.cstyle) set({ cstyle: b.dataset.cstyle });
    else if (b.dataset.copy === 'c') copy(cStruct(d, be()), `the C struct ${d.name}`);
    else if (b.dataset.copy === 'cdata') {
      // as the C view shows them: the style, and the records opened or closed by hand
      const src = cSource(d, data, ctx.encoding(), { cpuBe: be() });
      const style = params().cstyle ?? 'line';
      const mine = flippedFor === `${params().cur}/${d.start}/${d.stride}/${params().cstyle}`;
      const open = (r) => (style !== 'line') !== (mine && flipped.has(r));
      copy([...src.head, ...src.rows.flatMap((x) => (open(x.r) ? (style === 'elements' ? x.deep : x.lines) : [x.text])), ...src.tail].join('\n'), `${d.name} as C data (${src.rows.length} records)`);
    }
    else if (b.dataset.copy === 'asm') copy(asmSource(d, data, { cpuId: cpu().id, cpuBe: be() }), `${d.name} as source (${cpu().name} syntax)`);
    else if (b.dataset.copy === 'csv') copy(csv(d, data, ctx.encoding()), `${Math.min(d.count, Math.floor((data.length - d.start) / d.stride) + 1)} records as CSV`);
  }

  function onPanelChange(e) {
    const row = e.target.closest('.rc-field');
    if (!row) return;
    const i = Number(row.dataset.i);
    const f = cur().fields[i];
    const el = e.target;
    if (el.classList.contains('rc-f-name')) {
      const v = el.value.trim();
      if (/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(v)) editField(i, { name: v }); else el.classList.add('invalid');
    } else if (el.classList.contains('rc-f-off')) {
      const v = parseHex(el.value.replace(/^\+/, ''));
      if (Number.isFinite(v) && v < MAX_STRIDE) editField(i, { off: v }); else el.classList.add('invalid');
    } else if (el.classList.contains('rc-f-type')) {
      const type = el.value;
      const patch = { type, endian: f.endian ?? (be() ? 'be' : 'le') };
      if (type === 'str' || type === 'bytes') patch.len = f.len ?? Math.max(1, fieldSize(f));
      if (SIZED.has(type)) patch.size = f.size ?? Math.min(4, Math.max(1, fieldSize(f) === 3 ? 2 : fieldSize(f)));
      if (type === 'fixed') { patch.frac = f.frac ?? patch.size * 4; patch.signed = f.signed ?? true; }
      editField(i, patch);
    } else if (el.classList.contains('rc-f-len')) editField(i, { len: Math.max(1, Math.min(4096, Math.round(Number(el.value)) || 1)) });
    else if (el.classList.contains('rc-f-size')) editField(i, { size: Number(el.value), ...(f.type === 'fixed' ? { frac: Math.min(f.frac, Number(el.value) * 8) } : {}) });
    else if (el.classList.contains('rc-f-endian')) editField(i, { endian: el.value });
    else if (el.classList.contains('rc-f-n')) editField(i, { n: Math.max(1, Math.min(MAX_ARRAY, Math.round(Number(el.value)) || 1)) });
    else if (el.classList.contains('rc-f-frac')) editField(i, { frac: Math.max(0, Math.min(f.size * 8, Math.round(Number(el.value)) || 0)) });
    else if (el.classList.contains('rc-f-signed')) editField(i, { signed: el.checked });
    else if (el.classList.contains('rc-f-preset')) {
      const p = FIXED_PRESETS.find(([l]) => l === el.value);
      if (p) editField(i, { size: p[1], frac: p[2], signed: p[3] });
    }
  }

  function onPanelClick(e) {
    if (useCpuClick(e, ctx)) return;
    const cb = e.target.closest('[data-cand]');
    if (cb) { openCandidate(Number(cb.dataset.cand)); return; }
    const go = e.target.closest('[data-goto]');
    if (go) { // D168: a read of a field, on the Disasm page
      e.preventDefault();
      ctx.dispatch({ type: 'setOffset', offset: Number(go.dataset.goto) });
      ctx.dispatch({ type: 'setView', view: 'disasm' });
      return;
    }
    const sug = e.target.closest('.rc-f-sug');
    if (sug) { e.preventDefault(); editField(Number(sug.closest('.rc-field').dataset.i), { type: sug.dataset.type }); return; }
    if (e.target.closest('.rc-find-close')) { find = null; clearTimeout(findTimer); findTimer = 0; panelKey = ''; ctx.requestRender(); return; }
    const d = cur();
    if (!d) return;
    const st = e.target.closest('[data-stride]');
    if (st) { editDef({ stride: Number(st.dataset.stride) }); return; }
    if (e.target.closest('.rc-f-add')) {
      const end = d.fields.reduce((m, f) => Math.max(m, f.off + fieldSize(f)), 0);
      editDef({ fields: [...d.fields, { name: `f${hex(end, 2)}`, off: end, type: 'u8', endian: be() ? 'be' : 'le' }] });
      return;
    }
    if (e.target.closest('.rc-f-sort')) { editDef({ fields: d.fields.slice().sort((a, b) => a.off - b.off) }); return; }
    const del = e.target.closest('.rc-f-del');
    if (del) {
      const i = Number(del.closest('.rc-field').dataset.i);
      editDef({ fields: d.fields.filter((_, k) => k !== i) });
    }
  }

  function onTableClick(e) {
    if (e.target.closest('.rc-new2')) { createDef(); return; }
    const tog = e.target.closest('[data-tog]');
    if (tog) {
      const r = Number(tog.dataset.tog);
      if (flipped.has(r)) flipped.delete(r); else flipped.add(r);
      flipVersion++;
      tableKey = '';
      ctx.requestRender();
      return;
    }
    const tr = e.target.closest('tr[data-r], .rc-crow[data-r]');
    const d = cur();
    if (!tr || !d) return;
    const rec = d.start + Number(tr.dataset.r) * d.stride;
    const td = e.target.closest('td[data-f]');
    const f = td ? d.fields[Number(td.dataset.f)] : null;
    const start = f ? rec + f.off : rec;
    const end = Math.min(data.length, f ? start + fieldSize(f) : rec + d.stride);
    ctx.dispatch({ type: 'setOffset', offset: Math.min(start, data.length - 1) });
    ctx.dispatch({ type: 'setSelection', selection: { start, end } });
  }

  // ---- mount / render ----

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar rc-toolbar">
        <span class="seg rc-needs rc-show" role="group" aria-label="Show" title="The records as a table, or as C source (the struct and its data)">
          <button type="button" data-show="table" title="One record per row, one column per field">☰ Table</button>
          <button type="button" data-show="c" title="The struct and the records as C source">{ } C</button>
        </span>
        <span class="seg rc-needs rc-cstyle" role="group" aria-label="C records" title="Each record on one line, or a field a line; ▸ / ▾ at a record opens or closes that one">
          <button type="button" data-cstyle="line" title="A record a line (▸ opens one)">Lines</button>
          <button type="button" data-cstyle="fields" title="A field a line, with its name (▾ closes one)">Fields</button>
          <button type="button" data-cstyle="elements" title="A field a line, and the arrays an element a line (▾ closes one)">Elements</button>
        </span>
        <select class="rc-def" aria-label="Layout"></select>
        <button type="button" class="rc-new" title="A new layout at the selection (its length as the stride) or at the position">New</button>
        <button type="button" class="rc-find" title="Find arrays of records: the tables the code reads as records, then the data that repeats every few bytes">Find</button>
        <button type="button" class="rc-dup rc-needs" title="A copy of this layout">Duplicate</button>
        <button type="button" class="rc-del rc-needs" title="Remove this layout">Delete</button>
        <label class="rc-needs">Name <input type="text" class="rc-name mono" spellcheck="false"></label>
        <label class="rc-needs">Start <input type="text" class="rc-start mono hex-field" title="Offset of the first record in the data"></label>
        <button type="button" class="rc-here rc-needs" title="Start at the position; with a selection: start there, its length as the stride">Here</button>
        <label class="rc-needs">Stride <input type="number" class="rc-stride" min="1" max="${MAX_STRIDE}" title="Bytes per record"></label>
        <button type="button" class="rc-gstride rc-needs" title="Guess the stride from the data at the start (or the selection)">Guess</button>
        <label class="rc-needs">Count <input type="number" class="rc-count" min="1" max="${MAX_COUNT}"></label>
        <button type="button" class="rc-tail rc-needs" title="As many records as fit up to the end of the data">To end</button>
        <button type="button" class="rc-gfields rc-needs" title="Fields from the columns of the records: text, words, signed bytes, constant padding">Guess fields</button>
        <span class="rc-needs rc-copy">Copy <button type="button" data-copy="c" title="A C struct of the layout">C struct</button><button type="button" data-copy="cdata" title="The struct and the records as a C array">C data</button><button type="button" data-copy="asm" title="The records as data directives of the CPU on the Disasm page">Source</button><button type="button" data-copy="csv" title="The records as CSV">CSV</button></span>
      </div>
      <div class="view-body"><div class="rc-table"></div><aside class="side-panel rc-side"></aside></div>`;
    const tb = root.querySelector('.rc-toolbar');
    // text and number fields apply on Enter (as Offset and Base do) and when they lose the focus
    const onEnter = (fn) => (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); fn(e); } };
    tb.addEventListener('change', onToolbarChange);
    tb.addEventListener('keydown', onEnter(onToolbarChange));
    tb.addEventListener('click', onToolbarClick);
    const side = root.querySelector('.rc-side');
    side.addEventListener('change', onPanelChange);
    side.addEventListener('keydown', onEnter(onPanelChange));
    side.addEventListener('click', onPanelClick);
    root.querySelector('.rc-table').addEventListener('click', onTableClick);
    tableKey = panelKey = '';
    container.append(root);
  }

  function unmount() {
    clearTimeout(findTimer);
    findTimer = 0;
    clearTimeout(codeTimer);
    codeTimer = 0;
    root?.remove();
    root = null;
  }

  function render(s, pipeline) {
    state = s;
    data = pipeline.data;
    if (!data.length) {
      root.querySelector('.rc-table').innerHTML = `<div class="empty-note">${EMPTY_NOTE_HTML}</div>`;
      root.querySelector('.rc-side').hidden = true;
      for (const el of root.querySelectorAll('.rc-toolbar > *')) el.hidden = true;
      tableKey = '';
      return;
    }
    for (const el of root.querySelectorAll('.rc-toolbar > :not(.rc-needs)')) el.hidden = false;
    if (find && find.data !== data) find = null; // other data: the candidates are of the old one
    if (find) pumpFind();
    if (cur()) ensureCode(); else if (code && code.data !== data) code = null;
    drawToolbar();
    drawTable();
    drawPanel();
  }

  function status() {
    const d = cur();
    if (!d) return 'Records: New makes a layout at the position or the selection';
    const r = Math.floor((state.offset - d.start) / d.stride);
    return `Records: ${d.name} · ${d.stride} bytes × ${d.count}${r >= 0 && r < d.count ? ` · record ${r}` : ''}`;
  }

  return { id: VIEW_ID, title: 'Records', mount, unmount, render, status };
}
