// CPU picker (D116): <cpu-pick>, a drop-in for the CPU <select>s. A button with the chosen CPU opens a panel with a
// search field (CPU, family, platform or chip: "snes", "neo geo", "thumb"), the CPUs Identify finds in the header of
// the current data (Detected), the recently used ones (Recent), and the catalog by group, each family on one row
// with its variants as chips. Keyboard: type to search, Up / Down, Enter, Esc.
//
// Like a <select>: a `value` property and a bubbling "change" event (its detail may carry the `base` of a
// Detected entry), so it also works in forms built from HTML strings.
//   value       the chosen value
//   codes       only the CPUs with a Code score (core/regularity.js)
//   prefix      prefix of the values of CPUs ("code:" for the Code targets)
//   label-prefix  prefix of their labels ("Code: ")
//   extras      JSON [[value, label, title?], ...]: other choices, listed first (Auto, the non-CPU targets)
//   disabled

import { CPUS, cpuById, CPU_IDS } from '../core/disasm/index.js';
import { GROUPS, FAMILIES, searchCatalog, familyOf } from '../core/disasm/catalog.js';
import { hasCodeScore, isTarget } from '../core/regularity.js';
import { cardFor } from '../core/cpucards/index.js';
import { openCard, closeCard, cardOpenAt } from './cpu-card.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const RECENT_KEY = 'dview.cpu-recent'; // the app's name before D127: kept, like every localStorage key
const RECENT_MAX = 5;

// the app's data and how to find the CPUs of its header (set once by the app); results cached per data
const context = { data: () => null, detect: null };
const detected = new WeakMap(); // data -> Promise<[{ cpu, base?, why }]>
export function setCpuPickContext(c) { Object.assign(context, c); }

function detectedFor(data) {
  if (!data?.length || !context.detect) return null;
  if (!detected.has(data)) detected.set(data, Promise.resolve().then(() => context.detect(data)).catch(() => []));
  return detected.get(data);
}

const settled = new WeakMap(); // data -> the Detected list, once known
const waiting = new WeakSet();
/**
 * D187: the CPU the header of the data names when the chosen CPU is of none of its families (a Game Boy ROM on
 * the default Z80): { cpu, base?, why } or null. Unknown at first: then null, and onReady runs when it is known.
 */
export function headerMismatch(data, cpuId, onReady) {
  if (!data?.length) return null;
  if (!settled.has(data)) {
    const p = detectedFor(data);
    if (p && !waiting.has(data)) {
      waiting.add(data); // one wait per data, whoever asks
      p.then((list) => { settled.set(data, list ?? []); onReady?.(); });
    }
    return null;
  }
  const list = settled.get(data);
  const fam = familyOf(cpuId)?.family.id;
  if (!list.length || list.some((x) => x.cpu === cpuId || (fam && familyOf(x.cpu)?.family.id === fam))) return null;
  return list[0];
}

function recentList() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((id) => CPU_IDS.includes(id)) : [];
  } catch {
    return [];
  }
}

function addRecent(id) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentList().filter((x) => x !== id)].slice(0, RECENT_MAX)));
  } catch { /* storage unavailable: no Recent */ }
}

class CpuPick extends HTMLElement {
  #value = '';
  #button = null;
  #info = null; // the ⓘ button of the CPU card (D215)
  #cardCpu = null; // the CPU of the card opened from it
  #panel = null;
  #search = null;
  #list = null;
  #active = 0;
  #activeValue = null; // the value under the keyboard cursor: kept when the Detected list arrives and shifts the rows
  #found = null; // the Detected entries of the open panel
  #outside = (e) => { if (!this.contains(e.target)) this.close(); };

  connectedCallback() {
    if (this.#button) return;
    this.classList.add('cpu-pick');
    if (this.hasAttribute('value')) this.#value = this.getAttribute('value');
    this.#button = document.createElement('button');
    this.#button.type = 'button';
    this.#button.className = 'cp-button';
    this.#button.addEventListener('click', () => (this.#panel ? this.close() : this.open()));
    this.#button.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || (e.key.length === 1 && /\w/.test(e.key))) { // typing on the button starts a search
        e.preventDefault();
        this.open(e.key.length === 1 ? e.key : '');
      }
    });
    this.append(this.#button);
    // D215: the ⓘ button of the CPU card (attribute `card`), for the CPUs that have one
    if (this.hasAttribute('card')) {
      this.#info = document.createElement('button');
      this.#info.type = 'button';
      this.#info.className = 'cp-info';
      // an accent "i" with a label (more visible than the bare circle of D215, D223)
      this.#info.innerHTML = '<span class="cp-info-i" aria-hidden="true">i</span><span class="cp-info-t">CPU card</span>';
      this.#info.title = 'About this CPU: registers, memory, what to watch out for';
      this.#info.setAttribute('aria-haspopup', 'dialog');
      this.#info.addEventListener('click', () => {
        const cpu = this.#cpuOf(this.#value);
        if (cardOpenAt(this.#info)) closeCard(); else if (cpu) { this.#cardCpu = cpu; openCard(this.#info, cpu); }
      });
      this.append(this.#info);
    }
    this.#label();
  }

  disconnectedCallback() {
    this.close();
    if (this.#info && cardOpenAt(this.#info)) closeCard();
  }

  get value() { return this.#value; }
  set value(v) {
    this.#value = String(v ?? '');
    this.#label();
  }

  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(on) {
    this.toggleAttribute('disabled', !!on);
    if (this.#button) this.#button.disabled = !!on;
    if (on) this.close();
  }

  static get observedAttributes() { return ['extras', 'disabled']; }
  attributeChangedCallback(name) {
    if (name === 'disabled' && this.#button) this.#button.disabled = this.disabled;
    this.#label();
  }

  // ---- values ----

  get #prefix() { return this.getAttribute('prefix') ?? ''; }
  #extras() {
    try {
      const v = JSON.parse(this.getAttribute('extras') ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  // codes: a CPU with a Code score; with a prefix, one of the Code targets (they leave out the variants that only map
  // addresses differently, D95)
  #allowed(cpu) {
    if (!CPU_IDS.includes(cpu)) return false;
    if (!this.hasAttribute('codes')) return true;
    return this.#prefix ? isTarget(this.#prefix + cpu) : hasCodeScore(cpu);
  }
  #valueOf(cpu) { return this.#prefix + cpu; }
  #cpuOf(value) {
    const p = this.#prefix;
    const id = value.startsWith(p) ? value.slice(p.length) : null;
    return id !== null && CPU_IDS.includes(id) ? id : null;
  }
  #textOf(value) {
    const x = this.#extras().find((e) => e[0] === value);
    if (x) return x[1];
    const cpu = this.#cpuOf(value);
    return cpu ? `${this.getAttribute('label-prefix') ?? ''}${cpuById(cpu).name}` : value;
  }

  #label() {
    if (!this.#button) return;
    const t = this.#textOf(this.#value);
    // the button shows a CPU's short name when it has one (long variant names, D212); the tooltip the full one
    const cpu = this.#cpuOf(this.#value);
    const s = cpu && cpuById(cpu).short && !this.#extras().some((e) => e[0] === this.#value) ? `${this.getAttribute('label-prefix') ?? ''}${cpuById(cpu).short}` : t;
    this.#button.innerHTML = `<span class="cp-name">${esc(s)}</span><span class="cp-caret">▾</span>`;
    this.#button.title = `${t} — click or type to choose`;
    this.#button.disabled = this.disabled;
    if (this.#info) {
      const has = !!(cpu && cardFor(cpu));
      this.#info.hidden = !has;
      if (cardOpenAt(this.#info) && cpu !== this.#cardCpu) closeCard(); // another CPU: its card is not this one
    }
  }

  // ---- panel ----

  open(query = '') {
    if (this.#panel || this.disabled) return;
    this.#panel = document.createElement('div');
    this.#panel.className = 'cp-panel';
    this.#panel.innerHTML = `<input type="text" class="cp-search" spellcheck="false" autocomplete="off" placeholder="CPU, platform or chip: snes, neo geo, thumb…">
      <div class="cp-list" role="listbox"></div>`;
    this.#search = this.#panel.querySelector('.cp-search');
    this.#list = this.#panel.querySelector('.cp-list');
    this.#search.value = query;
    this.#search.addEventListener('input', () => { this.#activeValue = null; this.#render(); });
    this.#search.addEventListener('keydown', (e) => this.#key(e));
    this.#list.addEventListener('mousedown', (e) => e.preventDefault()); // keep the focus in the search field
    this.#list.addEventListener('click', (e) => {
      const it = e.target.closest('.cp-item');
      if (it) this.#choose(it);
    });
    this.append(this.#panel);
    this.#button.classList.add('active');
    document.addEventListener('mousedown', this.#outside, true);
    this.#found = null;
    const p = detectedFor(context.data());
    if (p) p.then((list) => { if (this.#panel) { this.#found = list; this.#render(); } });
    this.#activeValue = this.#value; // the keyboard cursor starts at the current value
    this.#place();
    this.#render();
    window.addEventListener('resize', this.#away);
    window.addEventListener('scroll', this.#away, true);
    this.#search.focus();
  }

  // fixed position under the button, or above it when there is more room there; within the window
  #place() {
    const r = this.#button.getBoundingClientRect();
    const p = this.#panel.style;
    const width = Math.min(480, window.innerWidth - 16);
    p.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const room = below >= 320 || below >= above ? below : above;
    if (room === below) { p.top = `${r.bottom + 4}px`; p.bottom = ''; } else { p.bottom = `${window.innerHeight - r.top + 4}px`; p.top = ''; }
    p.setProperty('--cp-list-h', `${Math.max(160, Math.min(540, room - 60))}px`);
  }

  // the page scrolled or resized under the panel (not the panel's own list): close it
  #away = (e) => { if (!(e.type === 'scroll' && this.#panel?.contains(e.target))) this.close(); };

  close() {
    if (!this.#panel) return;
    window.removeEventListener('resize', this.#away);
    window.removeEventListener('scroll', this.#away, true);
    document.removeEventListener('mousedown', this.#outside, true);
    this.#panel.remove();
    this.#panel = null;
    this.#button?.classList.remove('active');
  }

  #item(value, html, { title = '', base, cls = '' } = {}) {
    const on = value === this.#value ? ' on' : '';
    return `<button type="button" class="cp-item ${cls}${on}" role="option" data-v="${esc(value)}"${base !== undefined ? ` data-base="${base}"` : ''}${title ? ` title="${esc(title)}"` : ''}>${html}</button>`;
  }

  #render() {
    // words of the label prefix ("Code: ") do not narrow the search: "code 68" finds Code: 68000
    const lp = (this.getAttribute('label-prefix') ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const q = this.#search.value.trim().split(/\s+/).filter((w) => !lp.some((x) => x.startsWith(w.toLowerCase().replace(/[^a-z0-9]/g, '')) && w.replace(/[^a-z0-9]/gi, ''))).join(' ');
    const { cpus, why } = searchCatalog(q, (id) => cpuById(id).name);
    const shown = (cpu) => this.#allowed(cpu) && cpus.has(cpu);
    const out = [];
    const extras = this.#extras().filter(([, label]) => !q || label.toLowerCase().includes(q.toLowerCase()));
    if (extras.length) out.push(`<div class="cp-sec">${extras.map(([v, label, title]) => this.#item(v, esc(label), { title, cls: 'cp-row' })).join('')}</div>`);
    if (!q) {
      const found = (this.#found ?? []).filter((d) => this.#allowed(d.cpu));
      if (this.#found === null && context.data()?.length) out.push('<div class="cp-head">Detected <span class="muted">checking the header…</span></div>');
      else if (found.length) {
        out.push(`<div class="cp-head">Detected</div><div class="cp-sec">${found.map((d) => this.#item(this.#valueOf(d.cpu),
          `${esc(cpuById(d.cpu).name)} <span class="muted">${esc(d.why)}${d.base !== undefined ? ` · base 0x${d.base.toString(16).toUpperCase()}` : ''}</span>`,
          { base: d.base, cls: 'cp-row', title: 'Found by Identify in this data' })).join('')}</div>`);
      }
      const recent = recentList().filter((id) => this.#allowed(id));
      if (recent.length) out.push(`<div class="cp-head">Recent</div><div class="cp-sec cp-chips">${recent.map((id) => this.#item(this.#valueOf(id), esc(cpuById(id).name), { cls: 'cp-chip' })).join('')}</div>`);
    }
    for (const g of GROUPS) {
      const rows = [];
      for (const f of FAMILIES.filter((x) => x.group === g)) {
        const vs = f.variants.filter(([cpu]) => shown(cpu));
        if (!vs.length) continue;
        const tag = vs.map(([cpu]) => why.get(cpu)).find(Boolean);
        const note = tag ? ` <span class="muted">· ${esc(tag)}</span>` : '';
        if (f.variants.length === 1) {
          rows.push(this.#item(this.#valueOf(vs[0][0]), `${esc(f.name)}${note}`, { cls: 'cp-row', title: cpuById(vs[0][0]).name }));
        } else {
          rows.push(`<div class="cp-fam"><span class="cp-fam-name">${esc(f.name)}${note}</span><span class="cp-chips">${vs.map(([cpu, label]) => this.#item(this.#valueOf(cpu), esc(label), { cls: 'cp-chip', title: cpuById(cpu).name })).join('')}</span></div>`);
        }
      }
      if (rows.length) out.push(`<div class="cp-head">${esc(g)}</div><div class="cp-sec">${rows.join('')}</div>`);
    }
    // CPUs outside the catalog (none when the catalog test passes)
    const loose = CPUS.filter((c) => shown(c.id) && !FAMILIES.some((f) => f.variants.some(([cpu]) => cpu === c.id)));
    if (loose.length) out.push(`<div class="cp-head">Other</div><div class="cp-sec">${loose.map((c) => this.#item(this.#valueOf(c.id), esc(c.name), { cls: 'cp-row' })).join('')}</div>`);
    this.#list.innerHTML = out.length ? out.join('') : '<div class="cp-none muted">No CPU matches</div>';
    const items = [...this.#list.querySelectorAll('.cp-item')];
    // the cursor stays on its value (first row with it); a new search starts at the top
    this.#active = this.#activeValue === null ? 0 : Math.max(0, items.findIndex((x) => x.dataset.v === this.#activeValue));
    this.#activate(items);
  }

  #activate(items = [...this.#list.querySelectorAll('.cp-item')]) {
    this.#active = Math.max(0, Math.min(this.#active, items.length - 1));
    items.forEach((x, i) => x.classList.toggle('cur', i === this.#active));
    this.#activeValue = items[this.#active]?.dataset.v ?? null;
    items[this.#active]?.scrollIntoView({ block: 'nearest' });
  }

  #key(e) {
    const items = [...this.#list.querySelectorAll('.cp-item')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      this.#active += e.key === 'ArrowDown' ? 1 : -1;
      this.#activate(items);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[this.#active]) this.#choose(items[this.#active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      this.#button.focus();
    } else if (e.key === 'Tab') this.close();
  }

  #choose(it) {
    const v = it.dataset.v;
    const base = it.dataset.base !== undefined ? Number(it.dataset.base) : undefined;
    this.close();
    this.#button.focus();
    const cpu = this.#cpuOf(v);
    if (cpu) addRecent(cpu);
    const changed = v !== this.#value || base !== undefined;
    this.value = v;
    if (changed) this.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { base } }));
  }
}

if (!customElements.get('cpu-pick')) customElements.define('cpu-pick', CpuPick);
