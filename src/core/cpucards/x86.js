// CPU card (D215): Intel x86, 16-bit (8086 / 8088, 80186 / 80188, NEC V20 / V30, NEC V30MZ). Facts from the Intel
// iAPX 86/88, 186/188 User's Manual, NEC's V20 / V30 user's manual, and for the WonderSwan the WSdev wiki.

export default {
  family: 'x86',
  variants: [['8086', '8086 / 8088', ['8086']], ['80186', '80186 / 80188', ['80186']], ['v30', 'V20 / V30', ['v30']], ['v30mz', 'V30MZ', ['v30mz']]],
  name: { 8086: 'Intel 8086 / 8088', 80186: 'Intel 80186 / 80188', v30: 'NEC V20 / V30', v30mz: 'NEC V30MZ' },
  bits: '16-bit',
  intro: {
    8086: '1978: the IBM PC (the 8088), PC clones and their BIOSes, arcade boards (Irem M72, Gottlieb, Leland sound).',
    80186: '1982: the 8086 with timers, DMA and an interrupt controller on the chip, and a few more instructions (`pusha`, `enter`, `imul` by a constant, shifts by a count). ISA cards, terminals, arcade boards.',
    v30: 'NEC\'s 8086 / 80186 clones (1984): the 80186 instructions plus NEC\'s own — bit operations, BCD strings, an 8080 mode. Irem M92, Seibu boards, PC-98, PCs as faster 8088s (the V20).',
    v30mz: 'The WonderSwan and WonderSwan Color CPU (Bandai, 1999): NEC\'s pipelined core of the 80186 instruction set, without NEC\'s extensions. 3.072 MHz.',
  },
  registers: [
    ['AX', '16 (AH AL)', '**accumulator**: `mul` / `div`, `in` / `out`, the string loads and stores (`lodsb`, `stosw`)'],
    ['BX', '16 (BH BL)', 'base: the only general register for `[bx]` addresses, `xlatb`'],
    ['CX', '16 (CH CL)', '**count**: `loop`, `rep`, shifts by CL'],
    ['DX', '16 (DH DL)', 'data: the high word of `mul` / `div`, the port of `in al, dx`'],
    ['SI DI', '16', 'source and destination of the string instructions (`movsb`: DS:SI → ES:DI), indexes'],
    ['BP', '16', 'frame pointer: `[bp + 0x4]` reads the stack (segment SS)'],
    ['SP', '16', '**stack pointer** in SS, grows down'],
    ['CS DS ES SS', '16', '**segments**: an address is segment × 16 + offset; code, data, extra (string target), stack'],
    ['IP', '16', 'instruction pointer within CS'],
    ['FLAGS', '16', 'flags (below)'],
  ],
  flags: [['O', '11'], ['D', '10'], ['I', '9'], ['T', '8'], ['S', '7'], ['Z', '6'], ['A', '4'], ['P', '2'], ['C', '0']],
  flagsNote: 'D: the string instructions count down. I: interrupts on. T: single step. A: carry out of the low nibble (BCD).',
  short: [
    ['Data', '16-bit, with byte halves of AX–DX'],
    ['Addresses', '20-bit: 1 MB, in 64 KB segments (segment × 16 + offset); 64 K I/O ports'],
    ['Bus', { 8086: '16-bit data (the 8088: 8-bit), address and data multiplexed', 80186: '16-bit data (the 80188: 8-bit)', v30: 'the V30 16-bit, the V20 8-bit data', v30mz: '16-bit data' }],
    ['Byte order', 'little-endian'],
    ['Instructions', '1–6 bytes (prefixes add more): opcode, ModRM (register / memory operand), displacement, immediate'],
  ],
  memory: [
    ['0x00000–0x003FF', 'interrupt vectors: 256 × offset, segment; `int 0x21` jumps through 0x84'],
    ['0xFFFF0', '**reset**: CS:IP = 0xFFFF:0x0000, usually a far jump into the ROM'],
    { address: '0x00000–0x0FFFF', text: 'internal RAM (WonderSwan 16 KB, Color 64 KB): the vectors, the work RAM, tiles and maps', only: ['v30mz'] },
    { address: '0x10000–0x1FFFF', text: 'cartridge save RAM (bank port 0xC1)', only: ['v30mz'] },
    { address: '0x20000–0xFFFFF', text: 'cartridge ROM: segments 2 and 3 and 4–F in banks (ports 0xC2, 0xC3, 0xC0); 0xF0000 is the last 64 KB of the ROM at start', only: ['v30mz'] },
  ],
  memoryNote: {
    v30mz: 'Here: the last 1 MB of the ROM ends at 0xFFFFF (Identify sets the Base); the ROM\'s last 16 bytes hold the start jump and the cartridge footer. The I/O ports have their WonderSwan names.',
    '*': 'Here: a BIOS or boot ROM ends at 0xFFFFF (Identify sets the Base when a far jump sits at 0xFFFF0).',
  },
  watch: [
    'Near jumps and calls stay in the 64 KB of CS; `jmp 0xF000:0x0000` and `call far [bx]` change CS.',
    'Which data `[bx]` reads depends on DS, set somewhere before; `[bp]` uses SS, `es:` a prefix.',
    '`rep movsb` copies CX bytes from DS:SI to ES:DI, upwards unless D is set.',
    { 8086: 'The 80186 opcodes do something else on the 8086 (0x60–0x6F are jumps): shown as undocumented.', v30mz: 'NEC\'s extensions (`test1`, `ins`…), the coprocessor escapes and `salc` are not V30MZ instructions: shown as data.', v30: 'NEC names for NEC\'s instructions (`test1`, `add4s`, `brkem`).' },
  ],
  habits: {
    title: { v30mz: 'In WonderSwan programs', '*': 'In x86 programs' },
    items: [
      { v30mz: 'The hardware through `in` / `out`: the display, sound, keys; the interrupt vectors start at the entry the program writes to port 0xB0.', '*': 'BIOS and DOS services through `int` (0x10 video, 0x13 disk, 0x21 DOS) on PCs; arcade boards talk to their hardware through ports or fixed addresses.' },
      'Data addressed as a segment loaded into DS just before (`mov ax, 0x2000` / `mov ds, ax`) and an offset: the Tables page follows it.',
    ],
  },
  syntax: ['mov ax, word ptr es:[bx + 0x10] · jmp 0xF000:0x0000', 'out 0xB0, al · rep movsb · call far [bx]'],
  syntaxNote: 'Intel syntax in lower case, 0x numbers.',
  source: { v30mz: 'Intel iAPX 186/188 User\'s Manual (the instruction set); WonderSwan memory and ports: WSdev wiki (ws.nesdev.org).', v30: 'NEC V20 / V30 User\'s Manual; Intel iAPX 86/88, 186/188 User\'s Manual.', '*': 'Intel iAPX 86/88, 186/188 User\'s Manual.' },
};
