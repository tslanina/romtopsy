// Data pipeline: sources -> per-source steps -> combine region -> common steps -> data (D5, D64).
//
// Every stage result is materialized (D1). A rebuild reuses the results of an earlier pipeline whose stages
// have the same description (editing a common step does not recompute the per-source chains).

import {
  applyStep, stepSize, mapStep, invertStep, applyRegion, mapRegion, invertRegion, defaultPipeline, MAX_OUTPUT,
} from './transforms.js';

/**
 * @typedef {{ source: number, offset: number }} SourceRef
 * @typedef {{ kind: 'source'|'combine'|'common', source?: number, index?: number }} StepWhere
 * @typedef {{ where: StepWhere, spec: object, input: Uint8Array, output: Uint8Array }} StepIO
 * @typedef {{ data: Uint8Array, spec: object, steps: StepIO[], trivial: boolean,
 *             mapOffset(offset: number): SourceRef[], invert(ref: SourceRef): number|null, cache: Map }} Pipeline
 */

const MAX_REFS = 8;
const sourceIds = new WeakMap();
let nextSourceId = 1;
const idOf = (d) => {
  if (!sourceIds.has(d)) sourceIds.set(d, nextSourceId++);
  return sourceIds.get(d);
};

/** The region is exactly source 0 (one load of the whole file at 0). */
function isPlainLoad(region, inputs) {
  const l = region.loads;
  return l.length === 1 && l[0].src === 0 && l[0].offset === 0 && l[0].from === 0 && l[0].length === 0
    && l[0].group === 1 && l[0].skip === 0 && (!region.size || region.size === inputs[0].length);
}

/** True for one source, loaded as a whole, and no step switched on. */
function isTrivial(spec, sources) {
  const on = (list) => list.some((s) => s.on);
  return sources.length === 1 && isPlainLoad(spec.combine, sources) && !spec.perSource.some(on) && !on(spec.common);
}

/**
 * @param {Uint8Array[]} sources
 * @param {object} [spec] pipeline description (transforms.js); default: concat of the sources
 * @param {Pipeline} [prev] earlier pipeline whose stage results may be reused
 * @returns {Pipeline}
 */
export function buildPipeline(sources, spec = null, prev = null) {
  const sizes = sources.map((s) => s.length);
  spec ??= defaultPipeline(sizes);
  const oldCache = prev?.cache ?? new Map();
  const cache = new Map();
  const steps = [];

  const run = (key, input, step, where) => {
    let output = oldCache.get(key);
    if (!output) output = applyStep(step, input);
    cache.set(key, output);
    steps.push({ where, spec: step, input, output });
    return output;
  };

  // per-source chains
  const srcOut = [];
  const srcKeys = [];
  sources.forEach((d, s) => {
    let key = `s${idOf(d)}`;
    let cur = d;
    (spec.perSource[s] ?? []).forEach((step, index) => {
      key += `|${JSON.stringify(step)}`;
      cur = run(key, cur, step, { kind: 'source', source: s, index });
    });
    srcOut.push(cur);
    srcKeys.push(key);
  });

  // combine
  let key = `c[${srcKeys.join(';')}]${JSON.stringify(spec.combine)}`;
  let cur = oldCache.get(key);
  if (!cur) {
    // one file loaded as a whole: no copy
    cur = !sources.length ? new Uint8Array(0) : isPlainLoad(spec.combine, srcOut) ? srcOut[0] : applyRegion(spec.combine, srcOut);
  }
  cache.set(key, cur);
  const combineSizes = srcOut.map((d) => d.length);
  steps.push({ where: { kind: 'combine' }, spec: spec.combine, input: null, output: cur, inputs: srcOut });

  // common chain
  spec.common.forEach((step, index) => {
    key += `|${JSON.stringify(step)}`;
    cur = run(key, cur, step, { kind: 'common', index });
  });
  if (cur.length > MAX_OUTPUT) throw new RangeError(`the result would be ${cur.length} bytes; the limit is ${MAX_OUTPUT}`);
  const data = cur;

  const chain = (list, kind, source) => steps.filter((s) => s.where.kind === kind && (source === undefined || s.where.source === source));

  function mapOffset(offset) {
    if (offset < 0 || offset >= data.length) return [];
    let offs = [offset];
    for (const st of chain(spec.common, 'common').reverse()) {
      offs = [...new Set(offs.flatMap((o) => mapStep(st.spec, o, st.input.length, st.input)))].slice(0, MAX_REFS);
    }
    let refs = offs.flatMap((o) => mapRegion(spec.combine, combineSizes, o));
    refs = refs.flatMap((r) => {
      let list = [r.offset];
      for (const st of chain(null, 'source', r.source).reverse()) {
        list = [...new Set(list.flatMap((o) => mapStep(st.spec, o, st.input.length, st.input)))].slice(0, MAX_REFS);
      }
      return list.map((o) => ({ source: r.source, offset: o }));
    });
    const seen = new Set();
    return refs.filter((r) => {
      const k = `${r.source}:${r.offset}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, MAX_REFS);
  }

  function invert(ref) {
    if (!ref || ref.source < 0 || ref.source >= sources.length) return null;
    let o = ref.offset;
    for (const st of chain(null, 'source', ref.source)) {
      o = invertStep(st.spec, o, st.input.length, st.input);
      if (o === null) return null;
    }
    o = invertRegion(spec.combine, combineSizes, { source: ref.source, offset: o });
    if (o === null) return null;
    for (const st of chain(spec.common, 'common')) {
      o = invertStep(st.spec, o, st.input.length, st.input);
      if (o === null) return null;
    }
    return o >= 0 && o < data.length ? o : null;
  }

  return { data, spec, steps, trivial: isTrivial(spec, sources), mapOffset, invert, cache, sizes: combineSizes };
}

/** Same pipeline with every step switched off (the "before" of a whole-pipeline comparison). */
export function bypassedSpec(spec) {
  const off = (list) => list.map((s) => ({ ...s, on: false }));
  return { ...spec, perSource: spec.perSource.map(off), common: off(spec.common) };
}

// keep stepSize exported for callers that need sizes without applying
export { stepSize };
