// Symbol files (D164): names for the Disasm page from the map a linker writes or a list of symbols — a GNU ld map
// (`-Map=game.map`: `0x08006470  types` lines), "address name" lists (no$gba .sym, many assemblers' .sym / .lbl),
// VICE labels (`al C:c000 .start`, ca65 -Ln). Only the names whose address falls in the data (the CPU and base of
// the Disasm page) are kept. No DOM; the file is read in the browser and goes nowhere.

const NAME_RE = /^[A-Za-z_.$@?][\w.$@?]{0,63}$/; // as the names of the Disasm page (state.js, D111)

/**
 * The symbols of a map / symbol file: [{ addr, name }] in file order. Section lines (`.text 0x… 0x… file.o`),
 * assignments (`. = 0x…`, `PROVIDE (…)`), fill and comments are not symbols.
 */
export function parseSymbols(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/[;#].*$/, '').trimEnd();
    let m = /^\s*al\s+(?:C:)?([0-9a-f]{1,8})\s+\.?(\S+)\s*$/i.exec(line); // VICE
    if (!m) m = /^\s+0x([0-9a-f]{1,16})\s+([A-Za-z_.$@?][\w.$@?]*)\s*$/i.exec(line); // GNU ld: indented, address, name
    if (!m) m = /^\s*(?:0x|\$)?([0-9a-f]{4,8})h?\s+([A-Za-z_.$@?][\w.$@?]*)\s*$/i.exec(line); // address name
    if (!m) { // name = $addr, name: 0x…
      const k = /^\s*([A-Za-z_.$@?][\w.$@?]*)\s*(?:=|:|\s)\s*(?:0x|\$)([0-9a-f]{1,8})\s*$/i.exec(line);
      if (k) m = [k[0], k[2], k[1]];
    }
    if (!m) continue;
    const addr = Number.parseInt(m[1].slice(-8), 16);
    const name = m[2];
    if (!Number.isFinite(addr) || !NAME_RE.test(name)) continue;
    out.push({ addr, name });
  }
  return out;
}

/** How fit a name is to stand for its address when several share it: real names before linker markers. */
function rank(name) {
  let r = 0;
  if (/_(end|size|limit)$/i.test(name)) r -= 3; // the end of what is before: _binary_x_bin_end
  if (/^__|^\.L|^\$/.test(name)) r -= 2; // the linker's and compiler's own: __bss_start, .L12
  else if (/^_binary_/.test(name)) r -= 1; // a file linked in: _binary_x_bin_start
  else if (name.startsWith('_')) r -= 0.5; // _main (a C name with the underscore) after main
  return r;
}

/**
 * The names of the symbols at offsets of the data: toOff(addr) → offset or -1 (the CPU's map with the base).
 * One name per offset (the most fit, the first of equals). { pairs: [[offset, name]] sorted, outside: symbols not in
 * the data, dup: names dropped for another at the same offset }.
 */
export function symbolsToNames(symbols, toOff, length) {
  const best = new Map();
  let outside = 0;
  let dup = 0;
  for (const s of symbols) {
    const o = toOff(s.addr);
    if (!(o >= 0 && o < length)) { outside++; continue; }
    const had = best.get(o);
    if (had) { dup++; if (rank(s.name) > rank(had)) best.set(o, s.name); } else best.set(o, s.name);
  }
  return { pairs: [...best].sort((a, b) => a[0] - b[0]), outside, dup };
}
