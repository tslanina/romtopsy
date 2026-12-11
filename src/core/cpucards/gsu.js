// CPU card (D215): Super FX GSU (SNES). Facts from the SNES Development Manual (Super FX) and fullsnes (Martin Korth).

export default {
  family: 'gsu',
  cpus: ['gsu'],
  name: 'Super FX GSU',
  bits: '16-bit',
  intro: 'The GSU-1 / GSU-2 ("Mario Chip") in the cartridges of Star Fox, Yoshi\'s Island, Doom, Vortex and the other Super FX games: a 16-bit RISC that draws polygons and sprites into a bitmap the SNES shows. Its code is in the game ROM, next to the 65C816\'s.',
  registersNote: 'Most instructions take R0 as source and destination unless a prefix chose others: `to`, `from`, `with`.',
  registers: [
    ['R0', '16', 'the default source and destination'],
    ['R1 R2', '16', 'the X and Y of `plot`'],
    ['R3–R10', '16', 'general'],
    ['R11', '16', '**link**: `link #n` puts the return address here, `jmp r11` returns'],
    ['R12 R13', '16', '`loop`: the counter (R12) and the address it jumps back to (R13)'],
    ['R14', '16', 'ROM address: changing it fetches a byte, `getb` reads it'],
    ['R15', '16', '**program counter** (a general register: writing it jumps)'],
    ['SFR', '16', 'status: flags (below), GO (running), ALT1 / ALT2, B (with), IRQ'],
    ['PBR ROMBR RAMBR', '8', 'banks of the program, of ROM reads, of RAM'],
    ['CBR SCBR SCMR COLR POR', '', 'cache base, screen base and mode, plot color and options'],
  ],
  flags: [['Z', '1'], ['CY', '2'], ['S', '3'], ['OV', '4'], ['GO', '5']],
  short: [
    ['Data', '16-bit'],
    ['Addresses', 'ROM banks 0x00–0x3F at 0x8000, RAM banks 0x70–0x71; a 512-byte instruction cache'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–3 bytes; prefix bytes change the next one'],
  ],
  memory: [
    ['R15 (0x301E)', '**start**: the 65C816 writes the GSU\'s R15 through 0x301E; the GSU runs until `stop`'],
  ],
  memoryNote: 'Here: addresses as the GSU sees the ROM, Base 0x008000. Use *Trace here* on a routine the 65C816 starts.',
  watch: [
    'The prefixes `alt1` / `alt2` / `alt3`, `to`, `from`, `with` are lines of their own; the next line shows the instruction they make, with `; Rd=r14` / `; Rs=r1` when they chose other registers.',
    'The byte after a jump runs before it.',
    '`0x06` is `bge` and `0x07` `blt`, by what they do: Nintendo\'s manual has the two names the other way round.',
  ],
  habits: {
    title: 'In Super FX programs',
    items: [
      'A call is `link #4` / `iwt r15,#addr`; the routine returns with `jmp r11`.',
      'Drawing loops: `loop` with R12 / R13 around `plot` or `stw`.',
    ],
  },
  syntax: ['iwt r1,#0x1234 · ibt r2,#-0x05 · lm r3,(0x0120)', 'stw (r4) · with r4 · bne 0x018123 · jmp r11'],
  syntaxNote: 'Official mnemonics in lower case, 0x numbers.',
  source: 'SNES Development Manual (Super FX); fullsnes (Martin Korth).',
};
