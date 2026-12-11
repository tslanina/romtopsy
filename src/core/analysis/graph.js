// Function graph (D108): the basic blocks of a traced function (core/analysis/flow.js) and their edges, and a
// layered layout of them (a simple Sugiyama: loops = back edges, layers by the longest path, dummy points on
// long edges, order by barycenters, x by the neighbors' centers, edges as point lists). No DOM.

import { cpuById, pcOf, offOf } from '../disasm/index.js';
import { F_START, L_LOC, L_SUB, functionsOf } from './flow.js';
import { mapAddress } from './symbolic.js';

export const MAX_BLOCKS = 1500; // D133: the whole graph (was 400: the main loop of a GBC game has 463)
export const NEAR_BLOCKS = 60;  // D133: blocks of the "near the cursor" part of a larger function

/** The offset of a jump / call target, through the mirrors and the copies in RAM the flow knows (V810, D158). */
function targetOff(flow, cpu, addr) {
  const o = offOf(cpu, flow.base, addr);
  if ((o >= 0 && o < (flow.reach ?? flow.flags.length)) || cpu.id !== 'v810') return o;
  const m = mapAddress(flow.copies, cpu, flow.base, flow.reach ?? flow.flags.length, addr);
  return m >= 0 ? m : o;
}

/** The traced instruction at `off`, decoded with the decoder and context of its path. */
export function tracedInsn(flow, data, off) {
  const cc = cpuById(flow.modeAt.get(off) ?? flow.cpu);
  const saved = flow.ctxAt.get(off);
  const pc = pcOf(cc, flow.base, off);
  const d = cc.decode(data, off, pc, saved ? { ...saved } : undefined);
  return { off, pc, ...d, len: d.len || cc.align, cpu: cc };
}

/**
 * Blocks and edges of the function starting at `entry`. A block starts at the entry, at a jump / branch target
 * (labels loc_ and above) and after a conditional branch; it ends at a branch, jump, return or before the next
 * leader (a delay slot stays with its branch). Calls do not end blocks; a jump to another function (a tail
 * call), a fall-through into one and a jump through a register leave the function. The first two are listed
 * with the calls ({ from, to, jump: 'jump' | 'fall' }, D226), drawn as a box beside the block.
 * { entry, blocks: [{ start, insns, exit }], edges: [{ from, to, kind: 'true' | 'false' | 'jump' | 'fall' }],
 *   tooBig } (blocks[0] is the entry; from / to are block indexes)
 */
export function functionGraph(flow, data, entry, maxBlocks = MAX_BLOCKS) {
  const { flags, labels } = flow;
  const index = new Map(); // start -> block index
  const blocks = [];
  const pending = []; // [from index, to offset, kind]
  const queue = [entry];
  const isLeader = (o) => (labels.get(o)?.kind ?? 0) >= L_LOC;
  const otherFunction = (o) => o !== entry && (labels.get(o)?.kind ?? 0) >= L_SUB;
  const inside = (o) => o >= 0 && o < flags.length && flags[o] & F_START;
  const outOfData = (o) => o < 0 || o >= (flow.reach ?? flags.length);
  let tooBig = false;
  while (queue.length) {
    const start = queue.shift();
    if (index.has(start) || !inside(start)) continue;
    if (blocks.length >= maxBlocks) { tooBig = true; break; }
    // calls: [{ from: call offset, to: callee offset }]; a call or jump to an address outside the data (D126):
    // { from, to: 'x' + address, ext: address, jump: true for a jump / branch }
    const b = { start, insns: [], exit: false, calls: [] };
    const me = blocks.length;
    const ext = (from, addr, jump) => b.calls.push({ from, to: `x${addr}`, ext: addr, ...(jump ? { jump } : {}) });
    index.set(start, me);
    blocks.push(b);
    const edge = (to, kind) => {
      if (inside(to) && otherFunction(to)) { // D226: a tail jump or a fall-through into another function: its box
        b.calls.push({ from: o, to, jump: kind === 'fall' ? 'fall' : 'jump' });
        b.exit = true;
        return;
      }
      if (!inside(to)) { b.exit = true; return; }
      pending.push([me, to, kind]);
      queue.push(to);
    };
    let o = start;
    for (;;) {
      const ins = tracedInsn(flow, data, o);
      b.insns.push(ins);
      let next = o + ins.len;
      const res = flow.resolved?.get(o); // an indirect jump / call with known targets (D109)
      const k = res ? res.kind : ins.kind;
      if (res && k === 'call') {
        for (const to of res.targets) if (inside(to)) b.calls.push({ from: o, to });
      } else if (k === 'call' && ins.target !== undefined) { // a known callee (D108: drawn next to the block)
        const cc = ins.switchTo && ins.cpu.modes?.[ins.switchTo] ? cpuById(ins.cpu.modes[ins.switchTo]) : ins.cpu;
        const to = targetOff(flow, cc, ins.target);
        if (outOfData(to)) ext(o, ins.target, false);
        else if (inside(to)) b.calls.push({ from: o, to });
      }
      const ends = k === 'branch' || k === 'jump' || k === 'return' || k === 'stop';
      if (ends && ins.cpu.delayed?.(ins) && inside(next)) { // the delay slot runs with the branch
        const slot = tracedInsn(flow, data, next);
        b.insns.push(slot);
        next += slot.len;
      }
      if (res && k === 'jump') { // a jump through a register or a table: an edge to each target in the function
        for (const to of res.targets) edge(to, 'jump');
        if (!res.targets.length) b.exit = true;
        break;
      }
      const t = ins.target !== undefined && k !== 'data' && k !== 'call' ? targetOff(flow, ins.cpu, ins.target) : -1;
      // a jump / branch whose target is outside the data: its box next to the block (D126)
      const away = ins.target !== undefined && k !== 'data' && k !== 'call' && outOfData(t);
      if (k === 'branch') {
        if (t === next) edge(next, 'fall'); // a branch to the next instruction
        else {
          edge(next, 'false');
          if (away) { ext(o, ins.target, true); b.exit = true; } else if (t >= 0) edge(t, 'true'); else b.exit = true;
        }
        break;
      }
      if (k === 'jump') {
        if (away) { ext(o, ins.target, true); b.exit = true; } else if (t >= 0) edge(t, 'jump'); else b.exit = true;
        break;
      }
      if (k === 'return' || k === 'stop') { b.exit = true; break; }
      if (!inside(next)) { b.exit = true; break; } // the path ended (invalid code or the end of the data)
      if (isLeader(next) || index.has(next)) { edge(next, 'fall'); break; }
      o = next;
    }
  }
  const edges = [];
  for (const [from, to, kind] of pending) if (index.has(to)) edges.push({ from, to: index.get(to), kind });
  return { entry, blocks, edges, tooBig };
}

/** Index of the block of `graph` holding the instruction at `off`, or -1 (the map is kept on the graph). */
export function blockAt(graph, off) {
  if (!graph.at) {
    graph.at = new Map();
    graph.blocks.forEach((b, i) => { for (const ins of b.insns) graph.at.set(ins.off, i); });
  }
  return graph.at.get(off) ?? -1;
}

/**
 * The part of a large function around one block (D133): blocks found breadth-first from `center` along edges in
 * both directions, up to `limit`. Edges from and to the blocks left out end in stub blocks
 * { start, insns: [], calls: [], stub: 'in' | 'out' } (incoming ones first, so the layout puts them on top).
 * Returns null when the whole function fits; else a graph like functionGraph's plus near: { center, keep, total }
 * (keep = the indexes of the original blocks shown).
 */
export function nearGraph(graph, center, limit = NEAR_BLOCKS) {
  const n = graph.blocks.length;
  if (n <= limit) return null;
  const adj = Array.from({ length: n }, () => []);
  for (const e of graph.edges) {
    adj[e.from].push(e.to);
    adj[e.to].push(e.from);
  }
  const keep = new Set([center]);
  const queue = [center];
  while (queue.length && keep.size < limit) {
    for (const w of adj[queue.shift()]) {
      if (keep.size >= limit) break;
      if (!keep.has(w)) { keep.add(w); queue.push(w); }
    }
  }
  const stubsIn = [];
  const stubsOut = [];
  for (const e of graph.edges) {
    const f = keep.has(e.from);
    const t = keep.has(e.to);
    if (!f && t && !stubsIn.includes(e.from)) stubsIn.push(e.from);
    if (f && !t && !stubsOut.includes(e.to)) stubsOut.push(e.to);
  }
  const stub = (i, kind) => ({ start: graph.blocks[i].start, insns: [], calls: [], exit: false, stub: kind });
  const kept = [...keep].sort((a, b) => a - b);
  const blocks = [...stubsIn.map((i) => stub(i, 'in')), ...kept.map((i) => graph.blocks[i]), ...stubsOut.map((i) => stub(i, 'out'))];
  const inAt = new Map(stubsIn.map((i, k) => [i, k]));
  const keptAt = new Map(kept.map((i, k) => [i, stubsIn.length + k]));
  const outAt = new Map(stubsOut.map((i, k) => [i, stubsIn.length + kept.length + k]));
  const edges = [];
  for (const e of graph.edges) {
    const from = keptAt.get(e.from) ?? inAt.get(e.from);
    const to = keptAt.get(e.to) ?? outAt.get(e.to);
    // stub to stub (both ends left out) is not drawn
    if (from === undefined || to === undefined || (!keep.has(e.from) && !keep.has(e.to))) continue;
    edges.push({ from, to, kind: e.kind });
  }
  return { entry: graph.entry, blocks, edges, tooBig: false, near: { center, keep, total: n } };
}

/** The traced function whose graph contains the instruction at `off`, or null: { entry, graph }. */
export function functionContaining(flow, data, off, cache = null) {
  if (!(flow.flags[off] & F_START)) return null;
  const fns = functionsOf(flow);
  let lo = 0;
  let hi = fns.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fns[mid] <= off) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  // the nearest function start below, then a few more (functions can be split)
  for (let i = best; i >= 0 && i > best - 8; i--) {
    const entry = fns[i];
    const key = `${flow.version}/${entry}`;
    let g = cache?.get(key);
    if (!g) {
      g = functionGraph(flow, data, entry);
      cache?.set(key, g);
    }
    if (g.blocks.some((b) => b.insns.some((x) => x.off === off))) return { entry, graph: g };
  }
  // traced code in no function below it (D149: reached only by jumps from further on, e.g. the start of a file cut
  // out of a disk): the graph of the code from here
  const key = `${flow.version}/${off}`;
  let g = cache?.get(key);
  if (!g) {
    g = functionGraph(flow, data, off);
    cache?.set(key, g);
  }
  return g.blocks.length ? { entry: off, graph: g } : null;
}

// ---- layout ----

const GAP_X = 28;
const GAP_Y = 46;
const DUMMY_W = 12;
const MARGIN = 24;
const LANE = 14; // spacing of back-edge lanes

/**
 * Positions for the blocks (sizes: [{ w, h, portW? }] per block: the space a block takes, and the width of the
 * block itself where its edges start and end when the space holds more, e.g. a column of callees) and edge routes.
 * { nodes: [{ x, y, w, h }], edges: [{ from, to, kind, back, points: [[x, y], ...] }], width, height }
 */
export function layoutGraph(graph, sizes) {
  const n = graph.blocks.length;
  const succ = Array.from({ length: n }, () => []);
  graph.edges.forEach((e, i) => succ[e.from].push(i));
  // back edges: edges to a block on the DFS stack (loops); the DFS starts at block 0 and then at every block not
  // reached yet (a part of a function, D133, can have several roots)
  const back = new Uint8Array(graph.edges.length);
  const state = new Uint8Array(n); // 0 new, 1 on stack, 2 done
  const order = []; // post-order
  const stack = [];
  for (let root = 0; root < n; root++) {
    if (state[root]) continue;
    state[root] = 1;
    stack.push([root, 0]);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, i] = top;
      if (i < succ[v].length) {
        top[1]++;
        const ei = succ[v][i];
        const w = graph.edges[ei].to;
        if (state[w] === 1) back[ei] = 1;
        else if (state[w] === 0) { state[w] = 1; stack.push([w, 0]); }
      } else {
        state[v] = 2;
        order.push(v);
        stack.pop();
      }
    }
  }
  // layers by the longest path over forward edges (reverse post-order is a topological order)
  const layer = new Int32Array(n);
  for (let k = order.length - 1; k >= 0; k--) {
    const v = order[k];
    for (const ei of succ[v]) {
      if (back[ei]) continue;
      const w = graph.edges[ei].to;
      if (layer[w] < layer[v] + 1) layer[w] = layer[v] + 1;
    }
  }
  // nodes: blocks, then dummies on forward edges longer than one layer
  const nodes = []; // { block?, layer, w, h, preds: [], succs: [] }
  for (let v = 0; v < n; v++) nodes.push({ block: v, layer: layer[v], w: sizes[v].w, h: sizes[v].h, pw: sizes[v].portW ?? sizes[v].w, preds: [], succs: [] });
  const chains = graph.edges.map(() => null); // forward edge -> node chain
  graph.edges.forEach((e, ei) => {
    if (back[ei]) return;
    const chain = [e.from];
    for (let l = layer[e.from] + 1; l < layer[e.to]; l++) {
      nodes.push({ layer: l, w: DUMMY_W, h: 0, preds: [], succs: [] });
      chain.push(nodes.length - 1);
    }
    chain.push(e.to);
    for (let k = 0; k + 1 < chain.length; k++) {
      nodes[chain[k]].succs.push(chain[k + 1]);
      nodes[chain[k + 1]].preds.push(chain[k]);
    }
    chains[ei] = chain;
  });
  const layers = [];
  for (let i = 0; i < nodes.length; i++) (layers[nodes[i].layer] ??= []).push(i);
  for (let l = 0; l < layers.length; l++) layers[l] ??= [];
  // order: initial by index (blocks in discovery order), then barycenter sweeps
  const pos = new Float64Array(nodes.length);
  const setPos = () => layers.forEach((ls) => ls.forEach((v, i) => { pos[v] = i; }));
  setPos();
  const bary = (v, side) => {
    const ns = nodes[v][side];
    if (!ns.length) return pos[v];
    let s = 0;
    for (const u of ns) s += pos[u];
    return s / ns.length;
  };
  for (let it = 0; it < 6; it++) {
    for (let l = 1; l < layers.length; l++) {
      const key = new Map(layers[l].map((v) => [v, bary(v, 'preds')]));
      layers[l].sort((a, b) => key.get(a) - key.get(b));
      layers[l].forEach((v, i) => { pos[v] = i; });
    }
    for (let l = layers.length - 2; l >= 0; l--) {
      const key = new Map(layers[l].map((v) => [v, bary(v, 'succs')]));
      layers[l].sort((a, b) => key.get(a) - key.get(b));
      layers[l].forEach((v, i) => { pos[v] = i; });
    }
  }
  // x: packed, then pulled toward the neighbors' centers keeping the order and the gaps
  const x = new Float64Array(nodes.length);
  for (const ls of layers) {
    let cx = 0;
    for (const v of ls) { x[v] = cx; cx += nodes[v].w + GAP_X; }
  }
  const center = (v) => x[v] + (nodes[v].pw ?? nodes[v].w) / 2; // the block itself (not its callee column)
  const place = (ls, want) => {
    for (const v of ls) x[v] = want.get(v) - (nodes[v].pw ?? nodes[v].w) / 2;
    for (let i = 1; i < ls.length; i++) x[ls[i]] = Math.max(x[ls[i]], x[ls[i - 1]] + nodes[ls[i - 1]].w + GAP_X);
    for (let i = ls.length - 2; i >= 0; i--) x[ls[i]] = Math.min(x[ls[i]], x[ls[i + 1]] - nodes[ls[i]].w - GAP_X);
    for (let i = 1; i < ls.length; i++) x[ls[i]] = Math.max(x[ls[i]], x[ls[i - 1]] + nodes[ls[i - 1]].w + GAP_X);
  };
  const avg = (v, side) => {
    const ns = nodes[v][side];
    if (!ns.length) return center(v);
    let s = 0;
    for (const u of ns) s += center(u);
    return s / ns.length;
  };
  for (let it = 0; it < 8; it++) {
    for (let l = 1; l < layers.length; l++) place(layers[l], new Map(layers[l].map((v) => [v, avg(v, 'preds')])));
    for (let l = layers.length - 2; l >= 0; l--) place(layers[l], new Map(layers[l].map((v) => [v, avg(v, 'succs')])));
  }
  let minX = Infinity;
  for (let v = 0; v < nodes.length; v++) minX = Math.min(minX, x[v]);
  for (let v = 0; v < nodes.length; v++) x[v] += MARGIN - minX;
  // y: layer by layer, the tallest block decides
  const layerY = [];
  let cy = MARGIN;
  for (const ls of layers) {
    layerY.push(cy);
    let h = 0;
    for (const v of ls) h = Math.max(h, nodes[v].h);
    cy += h + GAP_Y;
  }
  const layerH = layers.map((ls) => Math.max(0, ...ls.map((v) => nodes[v].h)));
  let width = 0;
  for (let v = 0; v < nodes.length; v++) width = Math.max(width, x[v] + nodes[v].w);
  // edges: ports spread over the bottom of the source and the top of the target
  const outs = Array.from({ length: n }, () => []);
  const ins = Array.from({ length: n }, () => []);
  graph.edges.forEach((e, ei) => { outs[e.from].push(ei); ins[e.to].push(ei); });
  const rank = { false: 0, fall: 1, jump: 1, true: 2 };
  for (const list of outs) list.sort((a, b) => rank[graph.edges[a].kind] - rank[graph.edges[b].kind]);
  const port = (list, ei, v) => x[v] + (nodes[v].pw * (list.indexOf(ei) + 1)) / (list.length + 1);
  let lane = width + LANE;
  const edges = graph.edges.map((e, ei) => {
    const sx = port(outs[e.from], ei, e.from);
    const sy = layerY[layer[e.from]] + nodes[e.from].h;
    const tx = port(ins[e.to], ei, e.to);
    const ty = layerY[layer[e.to]];
    if (back[ei]) {
      // out of the bottom, to a lane on the right, up, and into the top of the target
      const lx = lane;
      lane += LANE;
      return { ...e, back: true, points: [[sx, sy], [sx, sy + GAP_Y / 3], [lx, sy + GAP_Y / 3], [lx, ty - GAP_Y / 3], [tx, ty - GAP_Y / 3], [tx, ty]] };
    }
    const pts = [[sx, sy]];
    const chain = chains[ei];
    for (let k = 1; k + 1 < chain.length; k++) {
      const v = chain[k];
      const cxv = center(v);
      pts.push([cxv, layerY[nodes[v].layer]], [cxv, layerY[nodes[v].layer] + layerH[nodes[v].layer]]);
    }
    pts.push([tx, ty]);
    return { ...e, back: false, points: pts };
  });
  const out = [];
  for (let v = 0; v < n; v++) out.push({ x: x[v], y: layerY[layer[v]], w: nodes[v].w, h: nodes[v].h });
  return { nodes: out, edges, width: Math.max(width, lane) + MARGIN, height: cy - GAP_Y + MARGIN };
}
