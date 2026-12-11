// CPU card (D215): Sharp SM83 (Game Boy / Game Boy Color). Facts from the Game Boy Programming Manual (Nintendo) and
// Pan Docs.

export default {
  family: 'sm83',
  cpus: ['sm83'],
  name: 'Sharp SM83',
  bits: '8-bit',
  intro: 'The CPU of the Game Boy (1989) and Game Boy Color, in the LR35902 / CPU-CGB chips. A Z80 cousin: the 8080 core with some Z80 ideas (CB bit instructions, relative jumps), no IX / IY, no second register set, no I/O ports.',
  registers: [
    ['A', '8', '**accumulator**'],
    ['F', '8', 'flags in the top 4 bits (below); the low 4 are always 0'],
    ['B C D E H L', '8', 'pairs BC, DE, HL; **HL** is the pointer: `[hl]`, `[hl+]`, `[hl-]`'],
    ['SP', '16', '**stack pointer**, grows down; usually in high RAM or work RAM'],
    ['PC', '16', 'program counter'],
  ],
  flags: [['Z', '7'], ['N', '6'], ['H', '5'], ['C', '4'], ['0', '3', true], ['0', '2', true], ['0', '1', true], ['0', '0', true]],
  flagsNote: 'No sign or parity flag: `jp m` / `jp pe` of the Z80 do not exist.',
  short: [
    ['Data', '8-bit, with 16-bit pairs'],
    ['Addresses', '16-bit: 64 KB; I/O is memory-mapped at 0xFF00–0xFF7F'],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–3 bytes; CB prefix for bit operations, shifts and `swap`'],
    ['Clock', '4.19 MHz (Game Boy Color double speed: 8.39 MHz)'],
  ],
  memory: [
    ['0x0100', '**entry** after the boot ROM: usually `nop` / `jp 0x0150`; the header (logo, title, cartridge type, checksums) follows to 0x014F'],
    ['0x0000–0x3FFF', 'ROM bank 0, always there; `rst` targets at 0x00–0x38'],
    ['0x4000–0x7FFF', 'switchable ROM bank (the cartridge\'s MBC)'],
    ['0x8000–0x9FFF', 'video RAM (tiles, maps)'],
    ['0xA000–0xBFFF', 'cartridge RAM (battery saves)'],
    ['0xC000–0xDFFF', 'work RAM (Game Boy Color: banks at 0xD000)'],
    ['0xFE00–0xFE9F', 'sprite attributes (OAM)'],
    ['0xFF00–0xFF7F', 'I/O registers: `ldh [0xFF40], a`'],
    ['0xFF80–0xFFFE', 'high RAM: fast, the usual home of the DMA routine and the stack'],
    ['0x0040–0x0060', '**interrupts**: VBlank 0x40, LCD 0x48, timer 0x50, serial 0x58, joypad 0x60; 0xFFFF enables them'],
  ],
  memoryNote: 'Here: a cartridge at Base 0; its code reaches the first 32 KB of the file (banks 0 and 1), addresses above are RAM and I/O. The I/O registers are named as in hardware.inc (`rLCDC` = 0xFF40).',
  watch: [
    '`stop` is 2 bytes (`10 00`).',
    '`ldh` reaches the I/O registers and high RAM with one byte: `ldh [0xFF40], a`, `ldh [c], a`.',
    '`ld hl, sp + 0x5` and `add sp, -0x2`: signed byte offsets.',
    'A call into 0x4000–0x7FFF goes to whatever bank the code switched in before (a write to 0x2000–0x3FFF).',
  ],
  habits: {
    title: 'In Game Boy programs',
    items: [
      'Bank switching: `ld a, n` / `ld [0x2000], a` before a call into 0x4000–0x7FFF; trampolines in bank 0 do it for the other banks.',
      'A short routine copied to high RAM starts the sprite DMA (`ldh [0xFF46], a` and a wait loop).',
    ],
  },
  syntax: ['ld [hl+], a · ldh [0xFF40], a · ld hl, sp + 0x5', 'swap a · jr nz, 0x0150 · stop'],
  syntaxNote: 'RGBDS style in lower case, 0x numbers: memory in square brackets.',
  source: 'Game Boy Programming Manual (Nintendo); Pan Docs (gbdev.io).',
};
