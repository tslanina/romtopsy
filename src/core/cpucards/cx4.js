// CPU card (D215): Capcom Cx4 (Hitachi HG51B169). Facts from fullsnes (Martin Korth) and the ares HG51B core (ISC).

export default {
  family: 'cx4',
  cpus: ['cx4'],
  name: 'Capcom Cx4 (HG51B169)',
  bits: '24-bit',
  intro: 'Hitachi\'s HG51B169 in Mega Man X2 and X3 (1994–95): wireframes, rotation and scaling of sprites, trigonometry for the 65C816. 16-bit opcodes in the game ROM.',
  registers: [
    ['a', '24', '**accumulator**; the ALU takes it shifted (`add a<<8,r3`)'],
    ['mh ml', '24', 'the 48-bit product of a multiply'],
    ['mdr', '24', 'data of the SNES bus (the game ROM and RAM)'],
    ['mar', '24', 'address on the SNES bus'],
    ['rom', '24', 'the value read from the 3 KB data ROM inside the chip'],
    ['ram dpr', '', 'the value read from the data RAM, and its pointer'],
    ['p', '', '**page register**: the page of a far jump or call (`ld p,#n`)'],
    ['r0–r15', '24', 'general registers'],
    ['pc', '8', 'program counter within the 256-word page; a small stack of return addresses'],
  ],
  short: [
    ['Data', '24-bit'],
    ['Addresses', 'program in pages of 256 instruction words, read from the game ROM'],
    ['Byte order', 'little-endian 16-bit opcodes'],
    ['Instructions', 'all 16 bits'],
  ],
  memory: [
    ['0x028000–0x029FFF', 'the program in both games (LoROM Base 0x808000): the functions the 65C816 calls are its vectors'],
  ],
  memoryNote: 'Here: the vectors are the functions (`build_oam`, `sqrt`, `draw_wireframe`…), so the analysis traces the whole program. The data ROM (`cx4.rom`: 1/x, square root and sine tables) is recognized by Identify.',
  watch: [
    'Jumps stay in the 256-word page; a far jump goes to page `p`, followed through `ld p,#n`.',
    '`subr` subtracts the other way round (r − a).',
    'Reads of the SNES bus and the RAM take cycles: a `wait` follows them.',
  ],
  habits: {
    title: 'In the Cx4 program',
    items: [
      'Each function the game calls ends with `ret`; the 65C816 starts it by writing its number and waits for the busy flag.',
    ],
  },
  syntax: ['add a<<8,r3 · subr a<<16,#0xAA · rdram 1,[dpr+a]', 'call p:0x86 · swap a,r11 · ret'],
  syntaxNote: 'Lower case, 0x numbers; the shift of `a` in the operand.',
  source: 'fullsnes (Martin Korth); the ares HG51B core (ISC licence) where fullsnes is silent.',
};
