// MSX cartridges (D125): the "AB" header, the address the cartridge sits at, the MegaROM mapper guess. A module
// of its own with no dependencies, so that both Identify (consoles.js) and the Z80 decoder (entry points for the
// flow analysis) use it without an import cycle.

const u16le = (d, o) => d[o] | (d[o + 1] << 8);
const inPages12 = (a) => a >= 0x4000 && a < 0xc000;
const printable = (v) => v >= 0x20 && v < 0x7f;

/**
 * The "AB" header of an MSX cartridge: at 0, or at 0x4000 of an image that starts at address 0 (48 / 64 KB).
 * INIT (or, without it, a BASIC program TEXT in page 2, or STATEMENT / DEVICE) must point into pages 1-2,
 * where the BIOS looks for cartridges. { at, init, statement, device, text } or null.
 */
export function msxHeader(d) {
  for (const at of [0, 0x4000]) {
    if (d.length < at + 0x800 || d[at] !== 0x41 || d[at + 1] !== 0x42) continue;
    // a Mega Drive ROM whose stack pointer starts with 0x4142
    if (d.length > 0x104 && d[0x100] === 0x53 && d[0x101] === 0x45 && d[0x102] === 0x47 && d[0x103] === 0x41) continue;
    const init = u16le(d, at + 2);
    const statement = u16le(d, at + 4);
    const device = u16le(d, at + 6);
    const text = u16le(d, at + 8);
    const st = inPages12(statement) ? statement : 0;
    const dev = inPages12(device) ? device : 0;
    const basic = text >= 0x8000 && text < 0xc000 ? text : 0;
    // early cartridges built for address 0 (Beam Rider: INIT 0x0004 = jp 0x0188; Crazy Train 0x0160)
    const low = !at && init >= 0x0004 && init < 0x4000 && init < d.length;
    if (init ? !inPages12(init) && !low : !(basic || st || dev)) continue;
    const h = { at, init, statement: st, device: dev, text: init ? 0 : basic };
    // INIT: code, not fill or text, when it is in the file: text that starts with "AB" has pointers in pages
    // 1-2 too ("ABCD" = INIT 0x4443). (The header itself may be text: "AB" "S@(c) 1984" in Aquattack.)
    const o = init ? init - msxBase(d, h) : -1;
    if (o >= 0 && o + 16 <= d.length) {
      const w = d.subarray(o, o + 16);
      if (w.every((b) => b === w[0]) || w.every(printable)) continue;
    }
    return h;
  }
  return null;
}

/**
 * Address of file offset 0: 0 for an image from address 0 (or a program built for it: INIT below 0x4000),
 * 0x8000 for a 16 KB ROM in page 2, else 0x4000.
 */
export function msxBase(d, h) {
  if (h.at || (h.init && h.init < 0x4000)) return 0;
  const first = h.init || h.text || h.statement || h.device;
  return first >= 0x8000 && d.length <= 0x4000 ? 0x8000 : 0x4000;
}

/**
 * Entry points for the flow analysis: INIT, STATEMENT, DEVICE as file offsets, when the base puts the header
 * where the cartridge sits (the Z80 vectors at 0x0000-0x0066 are outside a cartridge at 0x4000).
 */
export function msxEntries(d, base) {
  const h = msxHeader(d);
  if (!h || msxBase(d, h) !== base) return [];
  return [['msx_init', h.init], ['msx_statement', h.statement], ['msx_device', h.device]]
    .filter(([, a]) => a && a - base >= 0 && a - base < d.length)
    .map(([name, a]) => ({ off: a - base, name }));
}

/**
 * How far the cartridge reaches from offset 0 when the base fits the header: up to 0xBFFF (pages 1-2; 0xC000 and
 * up is RAM, even when the file goes on: the other banks of a MegaROM are not at those addresses). Or undefined.
 */
export function msxReach(d, base) {
  const h = msxHeader(d);
  if (!h || msxBase(d, h) !== base) return undefined;
  return Math.max(0, 0xc000 - base);
}

// MegaROM mappers by the bank registers the program writes (ld (nnnn),a): Konami 0x6000 / 0x8000 / 0xA000,
// Konami SCC 0x5000 / 0x7000 / 0x9000 / 0xB000, ASCII 8K 0x6000 / 0x6800 / 0x7000 / 0x7800, ASCII 16K
// 0x6000 / 0x7000 (0x77FF) only. Checked on Gradius, F1 Spirit, Fantasy Zone, Golvellius (D125). Programs that
// write through a pointer in RAM (Druid: ld hl,0x7800; ld (0xF3CF),hl) stay unknown.
const MSX_REGS = [0x5000, 0x6000, 0x6800, 0x7000, 0x77ff, 0x7800, 0x8000, 0x9000, 0xa000, 0xb000];
export function msxMapper(d) {
  const c = Object.fromEntries(MSX_REGS.map((a) => [a, 0]));
  for (let i = 0; i + 2 < d.length; i++) {
    if (d[i] !== 0x32) continue;
    const a = d[i + 1] | (d[i + 2] << 8);
    if (a in c) c[a]++;
  }
  const own = [
    ['Konami SCC', c[0x5000] + c[0x9000] + c[0xb000], '0x5000 / 0x9000 / 0xB000'],
    ['Konami', c[0x8000] + c[0xa000], '0x8000 / 0xA000'],
    ['ASCII 8K', c[0x6800] + c[0x7800], '0x6800 / 0x7800'],
  ].sort((a, b) => b[1] - a[1]);
  if (own[0][1] >= 3 && own[0][1] >= 2 * own[1][1]) return { name: own[0][0], why: `${own[0][1]} writes to ${own[0][2]}` };
  const a16 = c[0x6000] + c[0x7000] + c[0x77ff];
  if (a16 >= 3 && own[0][1] <= 1) return { name: 'ASCII 16K', why: `${a16} writes to 0x6000 / 0x7000, none to the other mappers' registers` };
  return null;
}
