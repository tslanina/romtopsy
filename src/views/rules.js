// The identification rules (D82): src/core/identify/rules.json, a file of the app (same origin), loaded once.

let pending = null;

export function loadRules() {
  // no-cache: revalidate (a 304 when unchanged); a plain static server sends no cache headers, and the browser
  // kept an old rules.json after the app was updated, even across Ctrl+F5 (D125: MSX was missing)
  pending ??= fetch(new URL('../core/identify/rules.json', import.meta.url), { cache: 'no-cache' }).then((r) => {
    if (!r.ok) throw new Error(`rules.json: ${r.status}`);
    return r.json();
  });
  return pending;
}
