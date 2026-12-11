// The CPU picker's catalog (D116): every disassembler CPU in a family, families in groups, platform names and
// aliases as search tags. A new CPU = a variant in its family here (tests check that every CPU is listed once).

export const GROUPS = Object.freeze(['8-bit', '16-bit', '32 / 64-bit', 'DSP and coprocessors']);

/**
 * { id, name, group, tags: search words (platforms, chips, aliases), variants: [[cpu id, short label]] }.
 * A family with one variant is one row; the others show their variants as chips.
 */
export const FAMILIES = Object.freeze([
  // 8-bit
  { id: 'z80', name: 'Zilog Z80', group: '8-bit', variants: [['z80', 'Z80']],
    tags: 'ZX Spectrum, MSX, Master System, Game Gear, SG-1000, ColecoVision, Amstrad CPC, CP/M, Neo Geo sound, Mega Drive sound, arcade sound, Pac-Man, Galaxian' },
  { id: 'i8080', name: 'Intel 8080 / 8085', group: '8-bit', variants: [['8080', '8080'], ['8085', '8085']],
    tags: 'Space Invaders, Midway 8080, Taito 8080, Altair, IMSAI, Sol-20, CP/M, KR580, TRS-80 Model 100, Kyotronic, Intel SDK-85, arcade' },
  { id: 'sm83', name: 'Sharp SM83', group: '8-bit', variants: [['sm83', 'SM83']],
    tags: 'Game Boy, Game Boy Color, GB, GBC, LR35902, DMG' },
  { id: '65xx', name: 'MOS 6502', group: '8-bit', variants: [['6502', 'NMOS'], ['65c02', '65C02']],
    tags: 'NES, Famicom, 2A03, Atari 2600, Atari 7800, Atari 8-bit, Commodore 64, C64, 6510, Apple II, BBC Micro, Lynx, PC Engine, HuC6280, arcade' },
  { id: '6809', name: 'Motorola 6809', group: '8-bit', variants: [['6809', '6809']],
    tags: 'Vectrex, CoCo, Dragon, Williams, Konami, Namco, Capcom, Atari, Data East, arcade' },
  { id: 'mcs48', name: 'Intel 8048', group: '8-bit', variants: [['mcs48', 'MCS-48'], ['upi41', 'UPI-41 / 42']],
    tags: 'MCS-48, 8035, 8039, 8040, 8049, 8050, 8748, 8749, 8041, 8042, 8741, 8742, 80C48, Odyssey 2, Videopac, Donkey Kong sound, Nintendo sound, Gottlieb, Konami, keyboard controller, PC keyboard, sound, microcontroller, MCU' },
  { id: 'mcs51', name: 'Intel 8051', group: '8-bit', variants: [['mcs51', 'MCS-51']],
    tags: '8031, 8032, 8052, 8751, 80C51, AT89, DS5002FP, microcontroller, MCU, protection, fruit machine' },
  { id: 'upd7810', name: 'NEC uPD7810', group: '8-bit', variants: [['upd7810', 'uPD7810 / 78C10']],
    tags: 'uCOM-87AD, uPD7811, uPD78C10, uPD78C11, uPD78C12, uPD78C14, Super Cassette Vision, Epoch, PC-6001 printer, Casio, synthesizer, Roland, Yamaha, printer, fax' },
  // 16-bit
  { id: 'g65816', name: 'WDC 65C816', group: '16-bit', variants: [['g65816-lorom', 'SNES LoROM'], ['g65816-hirom', 'SNES HiROM'], ['g65816', 'linear']],
    tags: 'SNES, Super Famicom, Super Nintendo, SA-1, Apple IIgs, 65816' },
  { id: '68000', name: 'Motorola 68000', group: '16-bit', variants: [['68000', '68000']],
    tags: 'Mega Drive, Genesis, Sega CD, 32X, Neo Geo, CPS1, CPS2, Amiga, Atari ST, X68000, Macintosh, System 16, arcade, 68k' },
  { id: 'tms9900', name: 'TI TMS9900', group: '16-bit', variants: [['tms9900', 'TMS9900'], ['tms9995', 'TMS9995']],
    tags: 'TI-99/4A, TI99, Geneve, TMS9980, TMS9940, TI-990, Tomy Tutor, Pyuuta, pinball, Gottlieb, terminal' },
  { id: 'c166', name: 'Infineon C166', group: '16-bit', variants: [['c167', 'C16x (C167)'], ['c166', 'SAB 80C166']],
    tags: 'C166, C167, C164, C161, C165, Siemens, Infineon, Bosch, ME7, ME7.5, EDC15, ECU, engine control, VW, Audi, automotive, industrial, PLC' },
  { id: 'eec', name: 'Ford 8061 / 8065 (EEC-IV / EEC-V)', group: '16-bit', variants: [['eec8061', '8061 (EEC-IV)'], ['eec8065', '8065 (EEC-V), one bank'], ['eec8065-4x64', '8065, 256 KB (banks 0, 1, 8, 9)'],
    ['eec8065-2x56', '8065, 112 KB (banks 1, 8)'], ['eec8065-2x56r', '8065, 112 KB (banks 8, 1)']],
    tags: 'Ford, EEC-IV, EEC-V, EEC, ECU, engine control, PCM, Mustang, Lincoln, Mercury, Mazda, automotive, 8096' },
  { id: 'h8', name: 'Hitachi H8', group: '16-bit', variants: [['h8', 'H8/300'], ['h8h', 'H8/300H'], ['h8s', 'H8S']],
    tags: 'Namco System 11, System 12, System 22, System 23, ND-1, Yamaha, LEGO RCX, Metro, Subsino, Taito, sound, I/O' },
  { id: 'x86', name: 'Intel x86 (16-bit)', group: '16-bit', variants: [['8086', '8086 / 8088'], ['80186', '80186 / 80188'], ['v30', 'NEC V20 / V30'], ['v30mz', 'NEC V30MZ']],
    tags: 'WonderSwan, WonderSwan Color, PC, IBM PC, XT, DOS, BIOS, Irem M72, Irem M90, Irem M92, Gottlieb, Leland, Atari, Nichibutsu, Tandy, PC-98, 8086, 8088, 80186, 80188, V20, V30, V33, x86' },
  { id: 'tlcs900h', name: 'Toshiba TLCS-900/H', group: '16-bit', variants: [['tlcs900h', 'TLCS-900/H']],
    tags: 'Neo Geo Pocket, Neo Geo Pocket Color, NGP, NGPC' },
  { id: 'sm8500', name: 'Sharp SM8500', group: '16-bit', variants: [['sm8500', 'SM8500']],
    tags: 'Tiger game.com, gamecom' },
  // 32 / 64-bit
  { id: 'arm', name: 'ARM', group: '32 / 64-bit',
    variants: [['arm', 'A32'], ['thumb', 'Thumb'], ['thumb2', 'Thumb-2'], ['a64', 'AArch64'], ['arm-be', 'A32 BE'], ['thumb-be', 'Thumb BE'], ['thumb2-be', 'Thumb-2 BE']],
    tags: 'Game Boy Advance, GBA, Nintendo DS, NDS, 3DS, ST018, phone, Cortex, ARM7, ARM9, Raspberry Pi, AArch64, ARM64, IGS' },
  { id: 'mips', name: 'MIPS', group: '32 / 64-bit', variants: [['mips', 'little-endian'], ['mips-be', 'big-endian'], ['mips-psx', 'R3000A PS1']],
    tags: 'PlayStation, PS1, PSX, Nintendo 64, N64, Namco System 11, System 12, System 23, ZN, Konami 573, Midway Seattle, Vegas, Aleck64, GTE, R4300' },
  { id: 'ppc', name: 'PowerPC', group: '32 / 64-bit', variants: [['ppc', '603 / 750 / 7xx'], ['ppc-mpc5xx', 'MPC5xx (ECU)'], ['ppc-403', '403GA / GCX'], ['ppc-gekko', 'Gekko / Broadway']],
    tags: 'PPC, Power, GameCube, Wii, Triforce, Model 3, Konami Viper, M2, Cobra, Hornet, GTI Club, ZR107, NWK-TR, Firebeat, beatmania III, pop\'n music, Taito PJC, 403, 602, 604, Bosch, EDC16, ME9, MED9, MPC555, MPC561, MPC562, MPC563, MPC565, MPC8240, G3, 603e, 750, ECU, engine control, automotive' },
  { id: 'riscv', name: 'RISC-V', group: '32 / 64-bit', variants: [['riscv32', 'RV32'], ['riscv32-mcu', 'RV32 MCU'], ['riscv64', 'RV64']],
    tags: 'ESP32-C3, ESP32-C6, ESP32-H2, ESP32-P4, CH32V, GD32VF103, microcontroller' },
  { id: 'sh', name: 'Hitachi SuperH', group: '32 / 64-bit', variants: [['sh2', 'SH-1 / SH-2'], ['sh4', 'SH-3 / SH-4'], ['sh4-be', 'SH-4 BE']],
    tags: 'Saturn, ST-V, 32X, Dreamcast, Naomi, Atomiswave, Cave CV1000, Psikyo, Kaneko, SH2, SH4' },
  { id: 'v810', name: 'NEC V810', group: '32 / 64-bit', variants: [['v810', 'V810']],
    tags: 'Virtual Boy, PC-FX, Seta' },
  { id: 'e132xs', name: 'Hyperstone E1-32XS', group: '32 / 64-bit', variants: [['e132xs', 'E1-32XS']],
    tags: 'arcade, Hyperstone, E1-32' },
  { id: 'tricore', name: 'Infineon TriCore', group: '32 / 64-bit', variants: [['tricore', 'TriCore']],
    tags: 'ECU, engine control, Bosch, MED17, EDC17, MG1, Continental, SIMOS, AURIX, AUDO, automotive' },
  { id: 'transputer', name: 'Inmos transputer / ST20', group: '32 / 64-bit', variants: [['transputer', 'transputer']],
    tags: 'ST20, T800, T805, T425, set-top box, satellite receiver' },
  // DSP and coprocessors
  { id: 'tms320', name: 'TI TMS320', group: 'DSP and coprocessors', variants: [['tms32010', 'C1x'], ['tms32025', 'C2x']],
    tags: 'DSP, TMS32010, TMS320C10, TMS320C15, TMS320C25, TMS32020, TMS320C31, Namco C67, Namco C71, Namco System 21, System 22, Toaplan, Midway, Atari, Taito' },
  { id: 'gsu', name: 'Super FX GSU', group: 'DSP and coprocessors', variants: [['gsu', 'GSU']],
    tags: 'SNES, Super Famicom, Mario Chip, Star Fox, Yoshi\'s Island, Doom, Vortex, Stunt Race FX, GSU-1, GSU-2' },
  { id: 'cx4', name: 'Capcom Cx4', group: 'DSP and coprocessors', variants: [['cx4', 'Cx4']],
    tags: 'SNES, Super Famicom, Mega Man X2, Mega Man X3, Rockman X, HG51B169' },
  { id: 'upd77c25', name: 'NEC uPD77C25', group: 'DSP and coprocessors', variants: [['upd7725', 'uPD7725 DSP-n'], ['upd96050', 'uPD96050 ST01x']],
    tags: 'SNES, Super Famicom, DSP-1, DSP-2, DSP-3, DSP-4, ST010, ST011, Pilotwings, Super Mario Kart, Top Gear 3000, Morita Shogi, F1 ROC' },
]);

const BY_CPU = new Map(FAMILIES.flatMap((f) => f.variants.map(([cpu, label]) => [cpu, { family: f, label }])));

/** { family, label } of a CPU id, or null */
export const familyOf = (cpu) => BY_CPU.get(cpu) ?? null;

/** Every CPU id of the catalog, in its order. */
export const CATALOG_CPUS = Object.freeze([...BY_CPU.keys()]);

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Search: each word of the query must start a word of the family name, a variant label, the CPU id or name, or a
 * tag (so "neo geo" finds the 68000, the Z80 and the TLCS-900/H). Returns { cpus: Set of ids, why: Map cpu ->
 * the tag that matched, when only a tag did }.
 */
export function searchCatalog(query, nameOf = (id) => id) {
  const q = norm(query).split(' ').filter(Boolean);
  const cpus = new Set();
  const why = new Map();
  if (!q.length) return { cpus: new Set(CATALOG_CPUS), why };
  // a query word starts a word of the text, or (3+ characters) appears in it without spaces: "neogeo", "65816"
  const hit = (text) => {
    const words = norm(text).split(' ');
    const joined = words.join('');
    return q.every((w) => words.some((x) => x.startsWith(w)) || (w.length >= 3 && joined.includes(w)));
  };
  const startsAny = (t) => q.some((w) => norm(t).split(' ').some((x) => x.startsWith(w)));
  for (const f of FAMILIES) {
    const famHit = hit(`${f.name} ${f.id}`);
    const tags = f.tags.split(',').map((t) => t.trim());
    // the tag to show: one that has every query word, else (words spread over several tags) the first that has one
    const tag = famHit ? null : tags.find(hit) ?? (hit(f.tags) ? tags.find(startsAny) ?? tags[0] : null);
    for (const [cpu, label] of f.variants) {
      if (famHit || hit(`${label} ${cpu} ${nameOf(cpu)} ${f.name}`)) cpus.add(cpu);
      else if (tag) {
        cpus.add(cpu);
        why.set(cpu, tag);
      }
    }
  }
  return { cpus, why };
}
