// CPU card popup (D215): the card of a CPU (core/cpucards) under the ⓘ button beside the CPU picker. One at a time;
// Esc, a click elsewhere, a resize or a scroll of the page closes it. The switch at its top shows another variant
// of the family without changing the CPU in use.

import { cardFor, keysOf, pick, varies } from '../core/cpucards/index.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** `code`, **bold**, *italic* in an escaped text. */
const fmt = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\*([^*]+)\*/g, '<i>$1</i>');
const plain = (s) => String(s).replace(/[`*]/g, '');

/** The HTML of a card shown as variant `key`. */
export function cardHtml(card, key) {
  const labels = new Map((card.variants ?? []).map(([k, l]) => [k, l]));
  /**
   * a value for this variant; in the tables (mark) marked when the other variants have another one, their values in
   * its tooltip (prose — the intro, the notes — is not: it differs as a whole)
   */
  const val = (v, mark = false, only = null) => {
    const x = pick(v, key);
    if (x === undefined || x === null) return null;
    if (!mark || !varies(v)) return fmt(x);
    const others = keysOf(card).filter((k) => k !== key && (!only || only.includes(k))).map((k) => [k, pick(v, k)]).filter(([, y]) => y !== x);
    if (!others.length) return fmt(x);
    const title = `Other variants — ${others.map(([k, y]) => `${labels.get(k) ?? k}: ${y === undefined || y === null ? '(none)' : plain(y)}`).join('; ')}`;
    return `<span class="cc-diff" title="${esc(title)}">${fmt(x)}</span>`;
  };
  /** the cells of a row ([a, b, c] or { name / address …, only }) for this variant, or null when it is not one of it */
  const row = (r, fields) => {
    if (!Array.isArray(r) && r.only && !r.only.includes(key)) return null;
    const cells = (Array.isArray(r) ? r : fields.map((f) => r[f])).map((c) => val(c, true, Array.isArray(r) ? null : r.only));
    return cells[0] === null ? null : cells;
  };
  const out = [];
  const switcher = card.variants?.length > 1
    ? `<span class="cc-vars" role="group" aria-label="Variant">${card.variants.map(([k, l]) => `<button type="button" class="cc-var${k === key ? ' on' : ''}" data-key="${esc(k)}">${esc(l)}</button>`).join('')}</span>` : '';
  out.push(`<div class="cc-hd"><b class="cc-name">${val(card.name)}</b>${card.bits ? `<span class="cc-bits">${val(card.bits)}</span>` : ''}<button type="button" class="cc-close link-btn" title="Close (Esc)">×</button></div>`);
  if (switcher) out.push(`<div class="cc-varrow">${switcher}</div>`);
  if (card.intro) out.push(`<p class="cc-sub">${val(card.intro)}</p>`);

  if (card.registers?.length) {
    out.push('<h3>Registers</h3>');
    if (pick(card.registersNote, key)) out.push(`<p class="cc-sub">${val(card.registersNote)}</p>`);
    const rows = card.registers.map((r) => row(r, ['name', 'size', 'role'])).filter(Boolean);
    out.push(`<table class="cc-regs"><thead><tr><th>Name</th><th>Size</th><th>Role</th></tr></thead><tbody>${rows.map(([n, s, r]) => `<tr><td class="cc-r">${n}</td><td class="cc-w">${s ?? ''}</td><td>${r ?? ''}</td></tr>`).join('')}</tbody></table>`);
    const flags = pick(card.flags, key);
    if (flags?.length) out.push(`<div class="cc-flags">${flags.map(([f, under, dim]) => `<span class="${dim ? 'dim' : ''}">${esc(f)}<i>${esc(under ?? '')}</i></span>`).join('')}</div>`);
    if (pick(card.flagsNote, key)) out.push(`<p class="cc-sub">${val(card.flagsNote)}</p>`);
  }
  if (card.short?.length) {
    const rows = card.short.map((r) => row(r, ['term', 'text'])).filter(Boolean);
    out.push(`<h3>In short</h3><dl class="cc-dl">${rows.map(([t, d]) => `<dt>${t}</dt><dd>${d}</dd>`).join('')}</dl>`);
  }
  if (card.memory?.length) {
    const rows = card.memory.map((r) => row(r, ['address', 'text'])).filter(Boolean);
    out.push(`<h3>Memory and start</h3><table class="cc-mem"><tbody>${rows.map(([a, t]) => `<tr><td class="cc-r">${a}</td><td>${t}</td></tr>`).join('')}</tbody></table>`);
    if (pick(card.memoryNote, key)) out.push(`<p class="cc-sub">${val(card.memoryNote)}</p>`);
  }
  const list = (items) => items.map((x) => val(x)).filter((x) => x !== null).map((x) => `<li>${x}</li>`).join('');
  if (card.watch?.length) {
    const li = list(card.watch);
    if (li) out.push(`<h3>Watch out</h3><ul>${li}</ul>`);
  }
  if (card.habits?.items?.length) {
    const li = list(card.habits.items);
    if (li) out.push(`<h3>${val(card.habits.title)}</h3><ul>${li}</ul>`);
  }
  const syntax = pick(card.syntax, key);
  if (syntax?.length) {
    out.push(`<h3>Syntax here</h3><div class="cc-syn mono">${syntax.map(esc).join('<br>')}</div>`);
    if (pick(card.syntaxNote, key)) out.push(`<p class="cc-sub">${val(card.syntaxNote)}</p>`);
  }
  if (pick(card.source, key)) out.push(`<div class="cc-src">Source: ${val(card.source)}</div>`);
  return out.join('');
}

let open = null; // { pop, anchor, off }

/** Closes the card that is open. */
export function closeCard() {
  if (!open) return;
  open.off();
  open.pop.remove();
  open.anchor.classList.remove('on');
  open.anchor.setAttribute('aria-expanded', 'false');
  open = null;
}

/** Whether a card is open under this button. */
export const cardOpenAt = (anchor) => open?.anchor === anchor;

/** Opens the card of a CPU under (or above) a button. */
export function openCard(anchor, cpuId) {
  closeCard();
  const found = cardFor(cpuId);
  if (!found) return;
  const { card } = found;
  let key = found.key;
  const pop = document.createElement('div');
  pop.className = 'cc-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'About this CPU');
  const draw = () => { pop.innerHTML = cardHtml(card, key); };
  draw();
  pop.addEventListener('click', (e) => {
    const v = e.target.closest('.cc-var');
    if (v) { key = v.dataset.key; const top = pop.scrollTop; draw(); pop.scrollTop = top; return; }
    if (e.target.closest('.cc-close')) { closeCard(); anchor.focus(); }
  });
  document.body.append(pop);
  // under the button, or above it when there is more room there; within the window
  const r = anchor.getBoundingClientRect();
  const width = Math.min(600, window.innerWidth - 16);
  pop.style.width = `${width}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left - 40, window.innerWidth - width - 8))}px`;
  const below = window.innerHeight - r.bottom - 12;
  const above = r.top - 12;
  if (below >= 360 || below >= above) { pop.style.top = `${r.bottom + 6}px`; pop.style.maxHeight = `${below}px`; } else { pop.style.bottom = `${window.innerHeight - r.top + 6}px`; pop.style.maxHeight = `${above}px`; }
  const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) closeCard(); };
  const key0 = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeCard(); anchor.focus(); } };
  const away = (e) => { if (!(e.type === 'scroll' && pop.contains(e.target))) closeCard(); };
  document.addEventListener('mousedown', outside, true);
  document.addEventListener('keydown', key0, true);
  window.addEventListener('resize', away);
  window.addEventListener('scroll', away, true);
  const off = () => {
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', key0, true);
    window.removeEventListener('resize', away);
    window.removeEventListener('scroll', away, true);
  };
  anchor.classList.add('on');
  anchor.setAttribute('aria-expanded', 'true');
  open = { pop, anchor, off };
}
