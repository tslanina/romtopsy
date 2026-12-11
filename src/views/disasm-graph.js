// Function graph panel of the Disasm view (D108): the basic blocks of one function (core/analysis/graph.js) as
// HTML boxes on a pannable / zoomable canvas, the edges as SVG paths below them (green: branch taken, red: not
// taken, neutral: jump / fall through; loops go around on the right). Drag pans, the wheel scrolls (Shift:
// sideways), Ctrl + wheel zooms at the cursor; Fit shows the whole function; the overview in the corner shows
// where the view is (click / drag to move). Clicking a line selects it, an address link follows it. Near cursor /
// Whole (D133): a large function as its part around the cursor, with stub boxes where the edges leave it.

import { layoutGraph } from '../core/analysis/graph.js';

const MIN_SCALE = 0.08; // lower only when Fit needs it (a large whole graph, D133)
const MAX_SCALE = 2;
const OVERVIEW_W = 160;
const OVERVIEW_H = 120;
const CALL_GAP = 40;    // between a block and its column of callees
const CALL_VGAP = 6;    // between callees
const MAX_CALLEES = 8;  // boxes per block (then "+N more")

/** SVG path of an edge: vertical tangents between points on different columns, straight lines for loops. */
function pathOf(e) {
  const p = e.points;
  let d = `M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;
  for (let i = 1; i < p.length; i++) {
    const [x0, y0] = p[i - 1];
    const [x1, y1] = p[i];
    if (e.back || x0 === x1 || y0 === y1) d += ` L${x1.toFixed(1)},${y1.toFixed(1)}`;
    else {
      const my = (y0 + y1) / 2;
      d += ` C${x0.toFixed(1)},${my.toFixed(1)} ${x1.toFixed(1)},${my.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
    }
  }
  return d;
}

/** Curve from the call line (right edge of the block) to the left middle of the callee box. */
const callPath = (sx, sy, tx, ty) => `M${sx.toFixed(1)},${sy.toFixed(1)} C${(sx + CALL_GAP / 2).toFixed(1)},${sy.toFixed(1)} ${(tx - CALL_GAP / 2).toFixed(1)},${ty.toFixed(1)} ${tx.toFixed(1)},${ty.toFixed(1)}`;

/**
 * hooks: { blockHtml(block, index) -> string, callee(off) -> { html, pc }, external(address, jump) -> { html, title }
 *          (a call / jump outside the data, D126), onLine(off), onLink(target, cpu), onHover(off | null),
 *          onScope('near' | 'whole') }
 * returns { el, show(key, graph, focusOff, recenter), highlight(pos, selection), message(text), scope(value, small) }
 */
export function createGraphPanel(hooks) {
  const el = document.createElement('div');
  el.className = 'graph-box';
  el.innerHTML = `<div class="graph-canvas"><svg class="graph-edges" xmlns="http://www.w3.org/2000/svg">
      <defs>${['true', 'false', 'jump', 'fall', 'call'].map((k) => `<marker id="g-arrow-${k}" class="g-arrow-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker>`).join('')}</defs>
      <g class="g-edges"></g></svg><div class="g-blocks"></div></div>
    <div class="graph-tools"><span class="g-title mono"></span><span class="g-zoom mono muted"></span>
      <span class="g-scope seg" role="group" aria-label="Graph scope"><button type="button" data-scope="near">Near cursor</button><button type="button" data-scope="whole">Whole</button></span>
      <button type="button" class="g-fit" title="Show the whole graph">Fit</button></div>
    <canvas class="graph-overview" width="${OVERVIEW_W}" height="${OVERVIEW_H}"></canvas>
    <div class="graph-msg" hidden></div>`;
  const canvas = el.querySelector('.graph-canvas');
  const svg = el.querySelector('.graph-edges');
  const edgesG = el.querySelector('.g-edges');
  const blocksEl = el.querySelector('.g-blocks');
  const msg = el.querySelector('.graph-msg');
  const overview = el.querySelector('.graph-overview');
  let key = null;
  let lay = null;
  let lineEls = new Map(); // off -> line element
  let blockOf = new Map(); // off -> block index
  let blockEls = [];
  let tx = 0;
  let ty = 0;
  let s = 1;
  let drag = null;
  let lastPos = -1;
  let lastSel = '';

  function apply() {
    canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    el.querySelector('.g-zoom').textContent = `${Math.round(s * 100)} %`;
    drawOverview();
  }

  function drawOverview() {
    const g = overview.getContext('2d');
    g.clearRect(0, 0, OVERVIEW_W, OVERVIEW_H);
    if (!lay) return;
    const k = Math.min(OVERVIEW_W / lay.width, OVERVIEW_H / lay.height);
    const css = getComputedStyle(el);
    g.fillStyle = css.getPropertyValue('--muted').trim();
    for (const nd of lay.nodes) g.fillRect(nd.x * k, nd.y * k, Math.max(1, nd.w * k), Math.max(1, nd.h * k));
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    g.strokeStyle = css.getPropertyValue('--accent').trim();
    g.lineWidth = 1;
    g.strokeRect((-tx / s) * k + 0.5, (-ty / s) * k + 0.5, (vw / s) * k, (vh / s) * k);
  }

  /** the scale that shows the whole graph */
  const fitScale = () => Math.min(el.clientWidth / lay.width, el.clientHeight / lay.height);
  const minScale = () => (lay ? Math.min(MIN_SCALE, fitScale()) : MIN_SCALE);

  /** zoom to `ns` keeping the point (px, py) of the box where it is */
  function zoomAt(ns, px, py) {
    ns = Math.min(MAX_SCALE, Math.max(minScale(), ns));
    tx = px - ((px - tx) * ns) / s;
    ty = py - ((py - ty) * ns) / s;
    s = ns;
    apply();
  }

  function fit() {
    if (!lay) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    s = Math.min(MAX_SCALE, 1, fitScale());
    tx = (vw - lay.width * s) / 2;
    ty = Math.max(0, (vh - lay.height * s) / 2);
    apply();
  }

  /** a block in view: horizontally centered, near the top (scale kept, at least 0.6; `scale` sets it) */
  function centerOn(b, scale = null) {
    const nd = lay?.nodes[b];
    if (!nd) return;
    if (scale !== null) s = scale;
    else if (s < 0.6) s = Math.min(1, Math.max(0.6, s));
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    tx = vw / 2 - (nd.x + nd.w / 2) * s;
    // the entry block at the top, another one a little lower (its predecessors stay in sight)
    ty = b === 0 || nd.h * s >= vh * 0.7 ? 40 - nd.y * s : vh * 0.3 - nd.y * s;
    apply();
  }

  // ---- input ----

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.graph-tools, .graph-overview, .da-link, .g-callee[data-t], .g-stub')) return;
    const line = e.target.closest('.g-line, .g-head');
    if (line) { hooks.onLine(Number(line.dataset.off)); return; }
    drag = { x: e.clientX, y: e.clientY, tx, ty };
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    el.classList.add('dragging');
  });
  el.addEventListener('pointermove', (e) => {
    if (drag) {
      tx = drag.tx + e.clientX - drag.x;
      ty = drag.ty + e.clientY - drag.y;
      apply();
      return;
    }
    const line = e.target.closest?.('.g-line');
    hooks.onHover(line ? Number(line.dataset.off) : null);
  });
  const endDrag = () => { drag = null; el.classList.remove('dragging'); };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('pointerleave', () => hooks.onHover(null));
  el.addEventListener('click', (e) => {
    const link = e.target.closest('.da-link, .g-callee[data-t], .g-stub[data-t]');
    if (link) hooks.onLink(Number(link.dataset.t), link.dataset.cpu ?? null);
  });
  el.querySelector('.g-scope').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scope]');
    if (b && !b.disabled) hooks.onScope(b.dataset.scope);
  });
  el.addEventListener('wheel', (e) => {
    if (!lay) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    if (e.ctrlKey) zoomAt(s * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    else {
      const dx = e.shiftKey ? e.deltaY : e.deltaX;
      const dy = e.shiftKey ? 0 : e.deltaY;
      tx -= dx;
      ty -= dy;
      apply();
    }
  }, { passive: false });
  el.querySelector('.g-fit').addEventListener('click', fit);
  const overviewMove = (e) => {
    if (!lay) return;
    const r = overview.getBoundingClientRect();
    const k = Math.min(OVERVIEW_W / lay.width, OVERVIEW_H / lay.height);
    const gx = ((e.clientX - r.left) * (OVERVIEW_W / r.width)) / k;
    const gy = ((e.clientY - r.top) * (OVERVIEW_H / r.height)) / k;
    tx = el.clientWidth / 2 - gx * s;
    ty = el.clientHeight / 2 - gy * s;
    apply();
  };
  overview.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    try { overview.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    overviewMove(e);
  });
  overview.addEventListener('pointermove', (e) => { if (e.buttons & 1) overviewMove(e); });
  new ResizeObserver(() => drawOverview()).observe(el);

  // ---- content ----

  function build(graph) {
    // per block: the distinct callees (up to MAX_CALLEES, then one "+N more" box)
    const callees = graph.blocks.map((b) => {
      const to = [...new Map(b.calls.map((c) => [c.to, c])).values()];
      return { shown: to.slice(0, MAX_CALLEES), more: Math.max(0, to.length - MAX_CALLEES) };
    });
    let html = graph.blocks.map((b, i) => {
      if (b.stub) { // a block left out of the part near the cursor (D133): click centers the graph there
        const x = hooks.stub(b);
        return `<div class="g-block g-stub g-stub-${b.stub}" data-b="${i}" data-t="${x.pc}" title="${x.title}">${x.html}</div>`;
      }
      return `<div class="g-block${b.exit ? ' g-exit' : ''}" data-b="${i}">${hooks.blockHtml(b, i)}</div>`;
    }).join('');
    callees.forEach((c, i) => {
      for (const cl of c.shown) {
        if (cl.ext !== undefined) { // outside the data (D126): a named system routine, or just the address
          const x = hooks.external(cl.ext, !!cl.jump);
          html += `<div class="g-callee g-ext${cl.jump ? ' g-ext-jump' : ''}" data-for="${i}" data-to="${cl.to}" title="${x.title}">${x.html}</div>`;
          continue;
        }
        const x = hooks.callee(cl.to);
        // D226: a tail jump / fall-through into another function: an arrow before the name, a double border
        const how = cl.jump === 'fall' ? 'Runs on into this function' : cl.jump ? 'Jumps to this function' : '';
        html += `<div class="g-callee${cl.jump ? ' g-tail' : ''}" data-for="${i}" data-to="${cl.to}" data-t="${x.pc}" title="${how ? `${how}; it does not return here. ` : ''}Open the graph of this function">${cl.jump ? '→ ' : ''}${x.html}</div>`;
      }
      if (c.more) html += `<div class="g-callee g-more" data-for="${i}">+${c.more} more</div>`;
    });
    blocksEl.innerHTML = html;
    blockEls = [...blocksEl.querySelectorAll('.g-block')];
    const calleeEls = graph.blocks.map(() => []);
    for (const box of blocksEl.querySelectorAll('.g-callee')) calleeEls[Number(box.dataset.for)].push(box);
    // sizes before layout (transforms do not change offset sizes): a block and the column of its callees, each
    // callee box level with its first call (pushed down when they would overlap). All sizes are read before any
    // position is written: reading after a write forces a layout per block, slow with hundreds of them (D133).
    const mids = blockEls.map(() => new Map()); // block -> (call offset -> middle of its line in the block)
    graph.blocks.forEach((b, i) => {
      for (const c of b.calls) {
        if (mids[i].has(c.from)) continue;
        const line = blockEls[i].querySelector(`.g-line[data-off="${c.from}"]`);
        if (line) mids[i].set(c.from, line.offsetTop + line.offsetHeight / 2);
      }
    });
    const lineMid = (i, off) => mids[i].get(off) ?? 0;
    const bws = blockEls.map((b) => b.offsetWidth);
    const calleeH = calleeEls.map((col) => col.map((x) => x.offsetHeight));
    const calleeW = calleeEls.map((col) => col.map((x) => x.offsetWidth));
    const boxY = blockEls.map(() => new Map()); // block -> (box -> y in the block)
    const sizes = blockEls.map((b, i) => {
      const bw = bws[i];
      const bh = b.offsetHeight;
      const col = calleeEls[i];
      if (!col.length) return { w: bw, h: bh };
      const firstCall = new Map();
      for (const c of graph.blocks[i].calls) if (!firstCall.has(String(c.to))) firstCall.set(String(c.to), c.from);
      let bottom = 0;
      col.forEach((box, k) => {
        const from = firstCall.get(box.dataset.to ?? '') ?? graph.blocks[i].calls[graph.blocks[i].calls.length - 1].from;
        const y = Math.max(bottom, lineMid(i, from) - calleeH[i][k] / 2);
        boxY[i].set(box, y);
        bottom = y + calleeH[i][k] + CALL_VGAP;
      });
      const cw = Math.max(...calleeW[i]);
      return { w: bw + CALL_GAP + cw, h: Math.max(bh, bottom - CALL_VGAP), portW: bw };
    });
    lay = layoutGraph(graph, sizes);
    const calls = [];
    lay.nodes.forEach((nd, i) => {
      const blk = blockEls[i];
      blk.style.left = `${nd.x}px`;
      blk.style.top = `${nd.y}px`;
      const bw = bws[i];
      const at = new Map(); // callee offset -> its box position
      calleeEls[i].forEach((box, k) => {
        const bx = nd.x + bw + CALL_GAP;
        const cy = nd.y + boxY[i].get(box);
        box.style.left = `${bx}px`;
        box.style.top = `${cy}px`;
        at.set(box.dataset.to ?? 'more', [bx, cy + calleeH[i][k] / 2]);
      });
      for (const c of graph.blocks[i].calls) {
        const end = at.get(String(c.to)) ?? at.get('more');
        if (!mids[i].has(c.from) || !end) continue;
        calls.push(`<path class="g-edge g-call${c.ext !== undefined ? ' g-ext-edge' : ''}" d="${callPath(nd.x + bw, nd.y + lineMid(i, c.from), end[0], end[1])}" marker-end="url(#g-arrow-call)"/>`);
      }
    });
    svg.setAttribute('width', String(lay.width));
    svg.setAttribute('height', String(lay.height));
    edgesG.innerHTML = lay.edges.map((e) => `<path class="g-edge g-${e.kind}${e.back ? ' g-back' : ''}" d="${pathOf(e)}" marker-end="url(#g-arrow-${e.kind})"/>`).join('') + calls.join('');
    lineEls = new Map();
    blockOf = new Map();
    for (const line of blocksEl.querySelectorAll('.g-line')) {
      const off = Number(line.dataset.off);
      lineEls.set(off, line);
      blockOf.set(off, Number(line.closest('.g-block').dataset.b));
    }
    lastPos = -1;
    lastSel = '';
  }

  return {
    el,
    /** shows a function graph (rebuilt when the key changes); `recenter`: bring focusOff's block into view */
    show(k, graph, title, focusOff, recenter) {
      msg.hidden = true;
      canvas.hidden = false;
      overview.hidden = false;
      el.querySelector('.graph-tools').hidden = false;
      el.querySelector('.g-title').textContent = title;
      const fresh = k !== key;
      if (fresh) {
        key = k;
        build(graph);
      }
      const b = blockOf.get(focusOff);
      if (fresh) {
        // a new function: whole when it fits at (almost) full size, else at 100 % from the entry / focus block
        const k = Math.min(el.clientWidth / lay.width, el.clientHeight / lay.height);
        if (k >= 0.85 && (b === undefined || b === 0)) fit();
        else centerOn(b ?? 0, 1);
      } else if (recenter && b !== undefined) centerOn(b);
      else apply();
    },
    highlight(pos, sel) {
      const selKey = sel ? `${sel.start}-${sel.end}` : '';
      if (pos === lastPos && selKey === lastSel) return;
      lastPos = pos;
      lastSel = selKey;
      for (const [off, line] of lineEls) {
        line.classList.toggle('pos', off === pos);
        line.classList.toggle('sel', !!sel && off >= sel.start && off < sel.end);
      }
      const cur = blockOf.get(pos);
      blockEls.forEach((b, i) => b.classList.toggle('cur', i === cur));
    },
    /** the Near cursor / Whole switch; `small`: the function fits whole into the near part (both are the same) */
    scope(value, small) {
      for (const b of el.querySelectorAll('.g-scope [data-scope]')) {
        b.classList.toggle('on', b.dataset.scope === value);
        b.disabled = small;
        b.title = small ? 'The function is small: it is shown whole either way'
          : b.dataset.scope === 'near' ? 'Only the blocks around the cursor; the edges leaving them end in small boxes (click one to move there)'
            : 'All blocks of the function (large ones make a big graph: Fit, the overview, Ctrl + wheel)';
      }
    },
    message(text) {
      key = null;
      lay = null;
      msg.textContent = text;
      msg.hidden = false;
      canvas.hidden = true;
      overview.hidden = true;
      el.querySelector('.graph-tools').hidden = true;
      blocksEl.innerHTML = '';
      edgesG.innerHTML = '';
    },
  };
}
