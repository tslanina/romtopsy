// Search bar in the header (D41, D62): pattern, Text / Hex / Relative, Match case, value size for relative
// search, Prev / Next. A hit sets the offset with the anchor (the image aligns to it) and selects the match
// (D42). A relative hit can be turned into a .tbl ("Make table").

import { parseHexPattern, textPattern, relativePattern, pointerPattern, parseRange, countMatches, find, REL_MIN_LETTERS } from '../core/search.js';
import { tableFromRelative } from '../core/tbl.js';
import { cpuById } from '../core/disasm/index.js';

const hx = (n, digits = 2) => `0x${n.toString(16).toUpperCase().padStart(digits, '0')}`;

/**
 * The pointer settings in use (D142): 'auto' size / endian and an empty base come from the Disasm page's CPU and
 * base. { size, endian, align, base, banked, cpuName }
 */
export function pointerSettings(state) {
  const s = state.search;
  const d = state.views.disasm;
  const c = cpuById(d.cpu);
  const autoSize = c.addrDigits <= 4 ? 2 : c.addrDigits <= 6 ? 3 : 4;
  return {
    size: s.ptrSize === 'auto' ? autoSize : s.ptrSize,
    endian: s.ptrEndian === 'auto' ? (c.endian === 'be' ? 'be' : 'le') : s.ptrEndian,
    align: s.ptrAlign,
    base: s.ptrBase ?? (s.ptrBanked ? 0x4000 : d.base), // the bank window of GB / MSX starts at 0x4000
    banked: s.ptrBanked,
    cpuName: c.name,
  };
}

/** Pattern for state.search, or null when it is empty or invalid. */
export function patternOf(search, enc, state = null) {
  if (!search.query) return null;
  if (search.mode === 'hex') return parseHexPattern(search.query);
  if (search.mode === 'rel') return relativePattern(search.query, search.unit);
  if (search.mode === 'ptr') {
    const r = parseRange(search.query);
    if (!r || !state) return null;
    const ps = pointerSettings(state);
    if (ps.banked && ps.size !== 2) return null;
    return pointerPattern({ ...r, ...ps });
  }
  return textPattern(search.query, enc, search.matchCase);
}

/**
 * @param {{ getState(): object, getData(): Uint8Array, dispatch(a: object): void, encoding(): object,
 *           addTable(name: string, text: string): object, showMessage(text: string, error: boolean): void }} app
 */
export function setupSearch(app) {
  const $ = (s) => document.querySelector(s);
  const input = $('#find');
  const mode = $('#find-mode');
  const unit = $('#find-unit');
  const matchCase = $('#find-case');
  const caseLabel = $('#find-case-label');
  const result = $('#find-result');
  const makeTable = $('#find-make-table');
  const ptr = {
    box: $('#find-ptr'), here: $('#find-ptr-here'), size: $('#find-ptr-size'), endian: $('#find-ptr-endian'),
    align: $('#find-ptr-align'), base: $('#find-ptr-base'), banked: $('#find-ptr-banked'),
  };
  let lastHit = null; // relative hit: { query, offset, unit, upper, lower, others }
  let counted = { key: '', n: 0 }; // D142: pointers found in the whole data, for "n of N"

  const set = (search) => {
    lastHit = null;
    makeTable.hidden = true;
    app.dispatch({ type: 'setSearch', search });
  };
  input.addEventListener('input', () => set({ query: input.value }));
  mode.addEventListener('change', () => set({ mode: mode.value }));
  unit.addEventListener('change', () => set({ unit: unit.value }));
  matchCase.addEventListener('change', () => set({ matchCase: matchCase.checked }));
  // pointer search (D142)
  ptr.size.addEventListener('change', () => set({ ptrSize: ptr.size.value === 'auto' ? 'auto' : Number(ptr.size.value) }));
  ptr.endian.addEventListener('change', () => set({ ptrEndian: ptr.endian.value }));
  ptr.align.addEventListener('change', () => set({ ptrAlign: Number(ptr.align.value) }));
  ptr.banked.addEventListener('change', () => set({ ptrBanked: ptr.banked.checked }));
  const applyBase = () => {
    const t = ptr.base.value.trim().replace(/^(0x|\$)/i, '');
    if (!t) { ptr.base.classList.remove('invalid'); set({ ptrBase: null }); return; }
    if (/^[0-9a-f]+$/i.test(t)) { ptr.base.classList.remove('invalid'); set({ ptrBase: Number.parseInt(t, 16) }); } else ptr.base.classList.add('invalid');
  };
  ptr.base.addEventListener('change', applyBase);
  ptr.base.addEventListener('keydown', (e) => { if (e.key === 'Enter') { applyBase(); run(1); } });
  ptr.here.addEventListener('click', () => {
    const s = app.getState();
    const q = s.selection && s.selection.end - s.selection.start > 1
      ? `${hx(s.selection.start, 1).slice(2)}-${hx(s.selection.end - 1, 1).slice(2)}` : hx(s.offset, 1).slice(2);
    input.value = q;
    set({ query: q });
    run(1, s.selection ? s.selection.end : s.offset + 1); // the pointers after the place first, then wrapped
  });

  function invalidText(search) {
    if (search.mode === 'ptr') {
      return pointerSettings(app.getState()).banked && pointerSettings(app.getState()).size !== 2
        ? '16 KB banks need 16-bit pointers' : 'an offset like 1A2B, or a range 1A2B-1A40';
    }
    if (search.mode === 'rel') return `relative search needs ${REL_MIN_LETTERS}+ letters, two of them different`;
    if (search.mode === 'text') return 'text not in the encoding';
    return 'invalid pattern';
  }

  function run(dir, from = null) {
    const state = app.getState();
    const data = app.getData();
    const p = patternOf(state.search, app.encoding(), state);
    lastHit = null;
    makeTable.hidden = true;
    if (!p) {
      result.textContent = state.search.query ? invalidText(state.search) : '';
      return;
    }
    if (data.length === 0) {
      result.textContent = 'no data';
      return;
    }
    const sel = state.selection;
    const start = from ?? (dir > 0 ? (sel ? sel.start + 1 : state.offset) : (sel ? sel.start - 1 : state.offset - 1));
    const { index, wrapped } = find(data, p, start, dir);
    if (index < 0) {
      result.textContent = p.pointer ? 'no pointers found' : 'not found';
      return;
    }
    app.dispatch({ type: 'setOffset', offset: index });
    app.dispatch({ type: 'setSelection', selection: { start: index, end: index + p.length } });
    let text = `match at ${hx(index, 1)}${wrapped ? ' (wrapped)' : ''}`;
    if (p.pointer) {
      const ps = pointerSettings(state);
      const key = `${state.search.query}/${ps.size}/${ps.endian}/${ps.align}/${ps.base}/${ps.banked}/${data.length}/${data[0]}`;
      if (counted.key !== key) counted = { key, n: countMatches(data, p) };
      text = `pointer at ${hx(index, 1)}${wrapped ? ' (wrapped)' : ''} · ${counted.n} in all · ${ps.size * 8}-bit ${ps.endian.toUpperCase()}, base ${hx(ps.base, 1)}${ps.banked ? ', 16 KB banks' : ''}`;
    }
    if (p.hit) {
      const h = p.hit(data, index);
      const digits = p.unit === 'u8' ? 2 : 4;
      if (h.upper !== null) text += ` · A=${hx(h.upper, digits)}`;
      if (h.lower !== null) text += ` · a=${hx(h.lower, digits)}`;
      lastHit = { query: state.search.query, offset: index, unit: p.unit, ...h };
      makeTable.hidden = false;
    }
    result.textContent = text;
  }

  makeTable.addEventListener('click', () => {
    if (!lastHit) return;
    const name = `relative ${hx(lastHit.offset, 1)}`;
    try {
      const enc = app.addTable(name, tableFromRelative(lastHit));
      app.showMessage(`Table "${name}" made from the relative hit (${enc.entries} entries) and selected`, false);
    } catch (err) {
      app.showMessage(`Table not made: ${err.message ?? err}`, true);
    }
  });

  $('#find-next').addEventListener('click', () => run(1));
  $('#find-prev').addEventListener('click', () => run(-1));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      run(e.shiftKey ? -1 : 1);
    }
    if (e.key === 'Escape') input.blur();
  });

  return {
    /** Syncs the controls with the state. */
    render(state) {
      if (document.activeElement !== input && input.value !== state.search.query) input.value = state.search.query;
      mode.value = state.search.mode;
      unit.value = state.search.unit;
      unit.hidden = state.search.mode !== 'rel';
      matchCase.checked = state.search.matchCase;
      caseLabel.hidden = state.search.mode !== 'text';
      input.placeholder = state.search.mode === 'hex' ? 'hex bytes like A9 ?? 8D'
        : state.search.mode === 'rel' ? 'a word, e.g. Princess (unknown table)'
          : state.search.mode === 'ptr' ? 'pointers to an offset (1A2B) or a range (1A2B-1A40)' : 'text, through the encoding';
      const isPtr = state.search.mode === 'ptr';
      ptr.box.hidden = !isPtr;
      if (isPtr) {
        const ps = pointerSettings(state);
        ptr.size.value = String(state.search.ptrSize);
        ptr.size.options[0].textContent = `auto (${ps.size * 8}-bit)`;
        ptr.endian.value = state.search.ptrEndian;
        ptr.endian.options[0].textContent = `auto (${ps.endian.toUpperCase()})`;
        ptr.align.value = String(state.search.ptrAlign);
        ptr.banked.checked = state.search.ptrBanked;
        ptr.base.placeholder = hx(state.search.ptrBanked ? 0x4000 : state.views.disasm.base, 1);
        if (document.activeElement !== ptr.base) ptr.base.value = state.search.ptrBase === null ? '' : hx(state.search.ptrBase, 1);
        ptr.size.title = `Size of a pointer in the data (auto: from the Disasm CPU, ${ps.cpuName})`;
      }
      const bad = state.search.query !== '' && !patternOf(state.search, app.encoding(), state);
      input.classList.toggle('invalid', bad);
    },
    clearResult() {
      result.textContent = '';
    },
    /** D179: Hex mode with a pattern (a code pattern of the Disasm page), not searched yet. */
    setHex(q) {
      set({ mode: 'hex', query: q });
      input.value = q;
      result.textContent = '';
    },
    /** Pointer mode with size / byte order / base from the Disasm page, searching for pointers to `off` (D142). */
    pointersTo(off) {
      const q = hx(off, 1).slice(2);
      set({ mode: 'ptr', query: q, ptrSize: 'auto', ptrEndian: 'auto', ptrBase: null });
      input.value = q;
      run(1, off + 1);
    },
  };
}
