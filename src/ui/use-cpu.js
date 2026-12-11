// D187: on the pages that read the code with the CPU of the Disasm page (Tables, Records), a button with the CPU the
// header of the data names when the chosen one is of another family — a Game Boy ROM opened on the default Z80
// found no tables and said nothing about why.

import { cpuById } from '../core/disasm/index.js';
import { headerMismatch } from './cpu-pick.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The button's HTML (with a leading space), or '' when the CPU fits the header or nothing is known yet. */
export function useCpuButton(data, cpu, ctx) {
  const m = headerMismatch(data, cpu.id, () => ctx.requestRender());
  if (!m) return '';
  const name = cpuById(m.cpu).name;
  const base = m.base !== undefined ? ` data-base="${m.base}"` : '';
  return ` <button type="button" class="use-cpu" data-cpu="${esc(m.cpu)}"${base} title="${esc(`${m.why} names the ${name}; the code is read as ${cpu.name} now. Sets the CPU of the Disasm page${m.base !== undefined ? ' and its base' : ''}.`)}">Use ${esc(name)}</button>`;
}

/** The click on it: the CPU (and the base of the header) for the Disasm page and the pages that use it. */
export function useCpuClick(e, ctx) {
  const b = e.target.closest('.use-cpu');
  if (!b) return false;
  e.preventDefault();
  const params = { cpu: b.dataset.cpu };
  if (b.dataset.base !== undefined) params.base = Number(b.dataset.base);
  ctx.dispatch({ type: 'setViewParams', view: 'disasm', params });
  return true;
}
