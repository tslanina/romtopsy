// Names of addresses outside the data (D126): the system a program calls into, when the data (or a hint) tells which one.
// So far the MSX BIOS for MSX cartridges, from the MSX Technical Handbook / MSX2 Technical Handbook: the jump
// table of the main ROM (MSX, MSX2, MSX2+, turbo R entries), its data bytes, and the system area in RAM
// (routines, variables, hooks). Call and jump targets and data references outside the cartridge.

import { msxHeader } from '../identify/msx.js';
import { gbHeader } from '../identify/gb.js';

const MSX_BIOS = [
  [0x0000, 'CHKRAM'], [0x0008, 'SYNCHR'], [0x000c, 'RDSLT'], [0x0010, 'CHRGTR'], [0x0014, 'WRSLT'],
  [0x0018, 'OUTDO'], [0x001c, 'CALSLT'], [0x0020, 'DCOMPR'], [0x0024, 'ENASLT'], [0x0028, 'GETYPR'],
  [0x0030, 'CALLF'], [0x0038, 'KEYINT'], [0x003b, 'INITIO'], [0x003e, 'INIFNK'], [0x0041, 'DISSCR'],
  [0x0044, 'ENASCR'], [0x0047, 'WRTVDP'], [0x004a, 'RDVRM'], [0x004d, 'WRTVRM'], [0x0050, 'SETRD'],
  [0x0053, 'SETWRT'], [0x0056, 'FILVRM'], [0x0059, 'LDIRMV'], [0x005c, 'LDIRVM'], [0x005f, 'CHGMOD'],
  [0x0062, 'CHGCLR'], [0x0066, 'NMI'], [0x0069, 'CLRSPR'], [0x006c, 'INITXT'], [0x006f, 'INIT32'],
  [0x0072, 'INIGRP'], [0x0075, 'INIMLT'], [0x0078, 'SETTXT'], [0x007b, 'SETT32'], [0x007e, 'SETGRP'],
  [0x0081, 'SETMLT'], [0x0084, 'CALPAT'], [0x0087, 'CALATR'], [0x008a, 'GSPSIZ'], [0x008d, 'GRPPRT'],
  [0x0090, 'GICINI'], [0x0093, 'WRTPSG'], [0x0096, 'RDPSG'], [0x0099, 'STRTMS'], [0x009c, 'CHSNS'],
  [0x009f, 'CHGET'], [0x00a2, 'CHPUT'], [0x00a5, 'LPTOUT'], [0x00a8, 'LPTSTT'], [0x00ab, 'CNVCHR'],
  [0x00ae, 'PINLIN'], [0x00b1, 'INLIN'], [0x00b4, 'QINLIN'], [0x00b7, 'BREAKX'], [0x00ba, 'ISCNTC'],
  [0x00bd, 'CKCNTC'], [0x00c0, 'BEEP'], [0x00c3, 'CLS'], [0x00c6, 'POSIT'], [0x00c9, 'FNKSB'],
  [0x00cc, 'ERAFNK'], [0x00cf, 'DSPFNK'], [0x00d2, 'TOTEXT'], [0x00d5, 'GTSTCK'], [0x00d8, 'GTTRIG'],
  [0x00db, 'GTPAD'], [0x00de, 'GTPDL'], [0x00e1, 'TAPION'], [0x00e4, 'TAPIN'], [0x00e7, 'TAPIOF'],
  [0x00ea, 'TAPOON'], [0x00ed, 'TAPOUT'], [0x00f0, 'TAPOOF'], [0x00f3, 'STMOTR'], [0x00f6, 'LFTQ'],
  [0x00f9, 'PUTQ'], [0x00fc, 'RIGHTC'], [0x00ff, 'LEFTC'], [0x0102, 'UPC'], [0x0105, 'TUPC'],
  [0x0108, 'DOWNC'], [0x010b, 'TDOWNC'], [0x010e, 'SCALXY'], [0x0111, 'MAPXY'], [0x0114, 'FETCHC'],
  [0x0117, 'STOREC'], [0x011a, 'SETATR'], [0x011d, 'READC'], [0x0120, 'SETC'], [0x0123, 'NSETCX'],
  [0x0126, 'GTASPC'], [0x0129, 'PNTINI'], [0x012c, 'SCANR'], [0x012f, 'SCANL'], [0x0132, 'CHGCAP'],
  [0x0135, 'CHGSND'], [0x0138, 'RSLREG'], [0x013b, 'WSLREG'], [0x013e, 'RDVDP'], [0x0141, 'SNSMAT'],
  [0x0144, 'PHYDIO'], [0x0147, 'FORMAT'], [0x014a, 'ISFLIO'], [0x014d, 'OUTDLP'], [0x0150, 'GETVCP'],
  [0x0153, 'GETVC2'], [0x0156, 'KILBUF'], [0x0159, 'CALBAS'],
  // MSX2
  [0x015c, 'SUBROM'], [0x015f, 'EXTROM'], [0x0162, 'CHKSLZ'], [0x0165, 'CHKNEW'], [0x0168, 'EOL'],
  [0x016b, 'BIGFIL'], [0x016e, 'NSETRD'], [0x0171, 'NSTWRT'], [0x0174, 'NRDVRM'], [0x0177, 'NWRVRM'],
  // MSX2+, turbo R
  [0x017a, 'RDRES'], [0x017d, 'WRRES'], [0x0180, 'CHGCPU'], [0x0183, 'GETCPU'], [0x0186, 'PCMPLY'], [0x0189, 'PCMREC'],
  // data bytes of the BIOS ROM
  [0x0004, 'CGTABL'], [0x0006, 'VDP.DR'], [0x0007, 'VDP.DW'], [0x002b, 'IDBYT1'], [0x002c, 'IDBYT2'], [0x002d, 'MSXVER'],
  // MSX2 BIOS routines in RAM
  [0xffca, 'EXTBIO'], [0xffcf, 'DISINT'], [0xffd4, 'ENAINT'],
];

// the system area in RAM (D126): routines, variables and hooks a program reads, writes or calls
const MSX_RAM = [
  [0xf380, 'RDPRIM'], [0xf385, 'WRPRIM'], [0xf38c, 'CLPRIM'], [0xf39a, 'USRTAB'],
  [0xf3ae, 'LINL40'], [0xf3af, 'LINL32'], [0xf3b0, 'LINLEN'], [0xf3b1, 'CRTCNT'], [0xf3b2, 'CLMLST'],
  [0xf3b3, 'TXTNAM'], [0xf3b5, 'TXTCOL'], [0xf3b7, 'TXTCGP'], [0xf3b9, 'TXTATR'], [0xf3bb, 'TXTPAT'],
  [0xf3bd, 'T32NAM'], [0xf3bf, 'T32COL'], [0xf3c1, 'T32CGP'], [0xf3c3, 'T32ATR'], [0xf3c5, 'T32PAT'],
  [0xf3c7, 'GRPNAM'], [0xf3c9, 'GRPCOL'], [0xf3cb, 'GRPCGP'], [0xf3cd, 'GRPATR'], [0xf3cf, 'GRPPAT'],
  [0xf3d1, 'MLTNAM'], [0xf3d3, 'MLTCOL'], [0xf3d5, 'MLTCGP'], [0xf3d7, 'MLTATR'], [0xf3d9, 'MLTPAT'],
  [0xf3db, 'CLIKSW'], [0xf3dc, 'CSRY'], [0xf3dd, 'CSRX'], [0xf3de, 'CNSDFG'],
  [0xf3df, 'RG0SAV'], [0xf3e0, 'RG1SAV'], [0xf3e1, 'RG2SAV'], [0xf3e2, 'RG3SAV'], [0xf3e3, 'RG4SAV'],
  [0xf3e4, 'RG5SAV'], [0xf3e5, 'RG6SAV'], [0xf3e6, 'RG7SAV'], [0xf3e7, 'STATFL'], [0xf3e8, 'TRGFLG'],
  [0xf3e9, 'FORCLR'], [0xf3ea, 'BAKCLR'], [0xf3eb, 'BDRCLR'], [0xf3ec, 'MAXUPD'], [0xf3ef, 'MINUPD'],
  [0xf3f2, 'ATRBYT'], [0xf3f3, 'QUEUES'], [0xf3f5, 'FRCNEW'], [0xf3f6, 'SCNCNT'], [0xf3f7, 'REPCNT'],
  [0xf3f8, 'PUTPNT'], [0xf3fa, 'GETPNT'], [0xf672, 'MEMSIZ'], [0xf674, 'STKTOP'], [0xf676, 'TXTTAB'],
  [0xfbd9, 'CLIKFL'], [0xfbda, 'OLDKEY'], [0xfbe5, 'NEWKEY'], [0xfbf0, 'KEYBUF'], [0xfc4a, 'HIMEM'],
  [0xfc9b, 'INTFLG'], [0xfc9e, 'JIFFY'], [0xfca0, 'INTVAL'], [0xfca2, 'INTCNT'], [0xfca9, 'CSRSW'],
  [0xfcab, 'CAPST'], [0xfcac, 'KANAST'], [0xfcaf, 'SCRMOD'], [0xfcb0, 'OLDSCR'], [0xfcc1, 'EXPTBL'],
  [0xfcc5, 'SLTTBL'], [0xfcc9, 'SLTATR'], [0xfd09, 'SLTWRK'], [0xfd89, 'PROCNM'], [0xfd99, 'DEVICE'],
  // hooks
  [0xfd9a, 'H.KEYI'], [0xfd9f, 'H.TIMI'], [0xfda4, 'H.CHPH'], [0xfda9, 'H.DSPC'], [0xfdae, 'H.ERAC'],
  [0xfdb3, 'H.DSPF'], [0xfdb8, 'H.ERAF'], [0xfdbd, 'H.TOTE'], [0xfdc2, 'H.CHGE'], [0xfdc7, 'H.INIP'],
  [0xfdcc, 'H.KEYC'], [0xfdd1, 'H.KYEA'], [0xfdd6, 'H.NMI'], [0xfddb, 'H.PINL'], [0xfde0, 'H.QINL'],
  [0xfde5, 'H.INLI'], [0xfdea, 'H.ONGO'], [0xfdef, 'H.DSKO'], [0xfdf4, 'H.SETS'], [0xfdf9, 'H.NAME'],
  [0xfdfe, 'H.KILL'], [0xfe03, 'H.IPL'],
  // MSX2: the VDP registers 8-23 kept in RAM
  ...Array.from({ length: 16 }, (_, i) => [0xffe7 + i, `RG${8 + i}SAV`]),
];
const MSX = { system: 'MSX BIOS', names: new Map([...MSX_BIOS, ...MSX_RAM]) };

// Game Boy / Color I/O registers (D134), the names of hardware.inc (Gameboy Hardware definitions, rev 2.5, after
// Jones' hardware.inc and Carsten Sorensen's ideas; the author's copy in data/HARDWARE.INC): registers start with
// "r". The sound registers by their NRxx names (the file's rAUD... names are aliases of them).
const GB_IO = [
  [0xff00, 'rP1'], [0xff01, 'rSB'], [0xff02, 'rSC'], [0xff04, 'rDIV'], [0xff05, 'rTIMA'], [0xff06, 'rTMA'],
  [0xff07, 'rTAC'], [0xff0f, 'rIF'],
  [0xff10, 'rNR10'], [0xff11, 'rNR11'], [0xff12, 'rNR12'], [0xff13, 'rNR13'], [0xff14, 'rNR14'],
  [0xff16, 'rNR21'], [0xff17, 'rNR22'], [0xff18, 'rNR23'], [0xff19, 'rNR24'],
  [0xff1a, 'rNR30'], [0xff1b, 'rNR31'], [0xff1c, 'rNR32'], [0xff1d, 'rNR33'], [0xff1e, 'rNR34'],
  [0xff20, 'rNR41'], [0xff21, 'rNR42'], [0xff22, 'rNR43'], [0xff23, 'rNR44'],
  [0xff24, 'rNR50'], [0xff25, 'rNR51'], [0xff26, 'rNR52'],
  [0xff40, 'rLCDC'], [0xff41, 'rSTAT'], [0xff42, 'rSCY'], [0xff43, 'rSCX'], [0xff44, 'rLY'], [0xff45, 'rLYC'],
  [0xff46, 'rDMA'], [0xff47, 'rBGP'], [0xff48, 'rOBP0'], [0xff49, 'rOBP1'], [0xff4a, 'rWY'], [0xff4b, 'rWX'],
  // Game Boy Color
  [0xff4d, 'rKEY1'], [0xff4f, 'rVBK'], [0xff51, 'rHDMA1'], [0xff52, 'rHDMA2'], [0xff53, 'rHDMA3'],
  [0xff54, 'rHDMA4'], [0xff55, 'rHDMA5'], [0xff56, 'rRP'], [0xff68, 'rBCPS'], [0xff69, 'rBCPD'],
  [0xff6a, 'rOCPS'], [0xff6b, 'rOCPD'], [0xff70, 'rSVBK'],
  [0xffff, 'rIE'],
];
const GB = { system: 'Game Boy I/O', names: new Map(GB_IO) };

// ZX Spectrum (D146): entry points of the 48K ROM (the 128K models page it in as ROM 1) under the labels of the
// classic commented disassembly of the ROM, and the system variables (0x5C00-0x5CB5) under their manual names.
// A snapshot holds no ROM: its calls into the ROM are outside the data.
const ZX_ROM = [
  [0x0000, 'START'], [0x0008, 'ERROR-1'], [0x0010, 'PRINT-A-1'], [0x0018, 'GET-CHAR'], [0x0020, 'NEXT-CHAR'],
  [0x0028, 'FP-CALC'], [0x0030, 'BC-SPACES'], [0x0038, 'MASK-INT'], [0x0066, 'RESET'], [0x028e, 'KEY-SCAN'],
  [0x02bf, 'KEYBOARD'], [0x031e, 'K-TEST'], [0x0333, 'K-DECODE'], [0x03b5, 'BEEPER'], [0x03f8, 'BEEP'],
  [0x04c2, 'SA-BYTES'], [0x0556, 'LD-BYTES'], [0x05e3, 'LD-EDGE-2'], [0x05e7, 'LD-EDGE-1'], [0x0605, 'SAVE-ETC'],
  [0x0802, 'LD-BLOCK'], [0x0c0a, 'PO-MSG'], [0x0d6b, 'CLS'], [0x0daf, 'CL-ALL'], [0x0dd9, 'CL-SET'],
  [0x0dfe, 'CL-SC-ALL'], [0x0e44, 'CL-LINE'], [0x0e9b, 'CL-ADDR'], [0x0eac, 'COPY'], [0x0edf, 'CLEAR-PRB'],
  [0x0f2c, 'EDITOR'], [0x10a8, 'KEY-INPUT'], [0x15d4, 'WAIT-KEY'], [0x15de, 'WAIT-KEY1'], [0x15e6, 'INPUT-AD'],
  [0x1601, 'CHAN-OPEN'], [0x1615, 'CHAN-FLAG'], [0x16b0, 'SET-MIN'], [0x1e94, 'FIND-INT1'], [0x1e99, 'FIND-INT2'],
  [0x203c, 'PR-STRING'], [0x2294, 'BORDER'], [0x22aa, 'PIXEL-ADD'], [0x22cb, 'POINT-SUB'], [0x22dc, 'PLOT'],
  [0x22e5, 'PLOT-SUB'], [0x2d28, 'STACK-A'], [0x2d2b, 'STACK-BC'], [0x2da2, 'FP-TO-BC'], [0x2de3, 'PRINT-FP'],
  [0x3d00, 'CHAR-SET'],
];
const ZX_SYSVARS = [
  [0x5c00, 'KSTATE'], [0x5c08, 'LAST-K'], [0x5c09, 'REPDEL'], [0x5c0a, 'REPPER'], [0x5c0b, 'DEFADD'], [0x5c0d, 'K-DATA'],
  [0x5c0e, 'TVDATA'], [0x5c10, 'STRMS'], [0x5c36, 'CHARS'], [0x5c38, 'RASP'], [0x5c39, 'PIP'], [0x5c3a, 'ERR-NR'],
  [0x5c3b, 'FLAGS'], [0x5c3c, 'TV-FLAG'], [0x5c3d, 'ERR-SP'], [0x5c3f, 'LIST-SP'], [0x5c41, 'MODE'], [0x5c42, 'NEWPPC'],
  [0x5c44, 'NSPPC'], [0x5c45, 'PPC'], [0x5c47, 'SUBPPC'], [0x5c48, 'BORDCR'], [0x5c49, 'E-PPC'], [0x5c4b, 'VARS'],
  [0x5c4d, 'DEST'], [0x5c4f, 'CHANS'], [0x5c51, 'CURCHL'], [0x5c53, 'PROG'], [0x5c55, 'NXTLIN'], [0x5c57, 'DATADD'],
  [0x5c59, 'E-LINE'], [0x5c5b, 'K-CUR'], [0x5c5d, 'CH-ADD'], [0x5c5f, 'X-PTR'], [0x5c61, 'WORKSP'], [0x5c63, 'STKBOT'],
  [0x5c65, 'STKEND'], [0x5c67, 'BREG'], [0x5c68, 'MEM'], [0x5c6a, 'FLAGS2'], [0x5c6b, 'DF-SZ'], [0x5c6c, 'S-TOP'],
  [0x5c6e, 'OLDPPC'], [0x5c70, 'OSPPC'], [0x5c71, 'FLAGX'], [0x5c72, 'STRLEN'], [0x5c74, 'T-ADDR'], [0x5c76, 'SEED'],
  [0x5c78, 'FRAMES'], [0x5c7b, 'UDG'], [0x5c7d, 'COORDS'], [0x5c7f, 'P-POSN'], [0x5c80, 'PR-CC'], [0x5c82, 'ECHO-E'],
  [0x5c84, 'DF-CC'], [0x5c86, 'DF-CCL'], [0x5c88, 'S-POSN'], [0x5c8a, 'S-POSNL'], [0x5c8c, 'SCR-CT'], [0x5c8d, 'ATTR-P'],
  [0x5c8e, 'MASK-P'], [0x5c8f, 'ATTR-T'], [0x5c90, 'MASK-T'], [0x5c91, 'P-FLAG'], [0x5c92, 'MEMBOT'], [0x5cb0, 'NMIADD'],
  [0x5cb2, 'RAMTOP'], [0x5cb4, 'P-RAMT'],
];
// the system variables are in RAM, so inside a snapshot's memory: named there too (inside)
const ZX = { system: 'ZX Spectrum', names: new Map([...ZX_ROM, ...ZX_SYSVARS]), inside: new Map(ZX_SYSVARS) };

// WonderSwan / Color I/O ports (D147), under the register names the author gave. A port read and written as
// different registers has both: [read, write].
const WS_PORT_LIST = [
  'REG_DISP_CTRL', 'REG_BACK_COLOR', 'REG_LINE_CUR', 'REG_LINE_CMP', 'REG_SPR_BASE', 'REG_SPR_FIRST', 'REG_SPR_COUNT',
  'REG_MAP_BASE', 'REG_SCR2_WIN_X0', 'REG_SCR2_WIN_Y0', 'REG_SCR2_WIN_X1', 'REG_SCR2_WIN_Y1', 'REG_SPR_WIN_X0',
  'REG_SPR_WIN_Y0', 'REG_SPR_WIN_X1', 'REG_SPR_WIN_Y1', 'REG_SCR1_X', 'REG_SCR1_Y', 'REG_SCR2_X', 'REG_SCR2_Y',
  'REG_LCD_CTRL', 'REG_LCD_ICON', 'REG_LCD_VTOTAL', 'REG_LCD_VSYNC',
].map((n, i) => [i, n]);
const WS_PORTS_AT = [
  [0x1c, ['REG_PALMONO_POOL_0', 'REG_PALMONO_POOL_1', 'REG_PALMONO_POOL_2', 'REG_PALMONO_POOL_3',
    ...Array.from({ length: 16 }, (_, k) => [`REG_PALMONO_${k.toString(16).toUpperCase()}_LO`, `REG_PALMONO_${k.toString(16).toUpperCase()}_HI`]).flat()]],
  [0x40, ['REG_DMA_SRC_LO', 'REG_DMA_SRC_MI', 'REG_DMA_SRC_HI']],
  [0x44, ['REG_DMA_DST_LO', 'REG_DMA_DST_HI', 'REG_DMA_LEN_LO', 'REG_DMA_LEN_HI', 'REG_DMA_CTRL']],
  [0x4a, ['REG_SDMA_SRC_LO', 'REG_SDMA_SRC_MI', 'REG_SDMA_SRC_HI']],
  [0x4e, ['REG_SDMA_LEN_LO', 'REG_SDMA_LEN_MI', 'REG_SDMA_LEN_HI']],
  [0x52, ['REG_SDMA_CTRL']], [0x60, ['REG_DISP_MODE']], [0x62, ['REG_WSC_SYSTEM']],
  [0x6a, ['REG_HYPER_CTRL', 'REG_HYPER_CHAN_CTRL']],
  [0x70, ['REG_UNK_70', 'REG_UNK_71', 'REG_UNK_72', 'REG_UNK_73', 'REG_UNK_74', 'REG_UNK_75', 'REG_UNK_76', 'REG_UNK_77']],
  [0x80, ['REG_SND_CH1_PITCH_LO', 'REG_SND_CH1_PITCH_HI', 'REG_SND_CH2_PITCH_LO', 'REG_SND_CH2_PITCH_HI',
    'REG_SND_CH3_PITCH_LO', 'REG_SND_CH3_PITCH_HI', 'REG_SND_CH4_PITCH_LO', 'REG_SND_CH4_PITCH_HI',
    'REG_SND_CH1_VOL', 'REG_SND_CH2_VOL', 'REG_SND_CH3_VOL', 'REG_SND_CH4_VOL', 'REG_SND_SWEEP_VALUE',
    'REG_SND_SWEEP_TIME', 'REG_SND_NOISE', 'REG_SND_WAVE_BASE', 'REG_SND_CTRL', 'REG_SND_OUTPUT', 'REG_SND_RANDOM_LO',
    'REG_SND_RANDOM_HI', 'REG_SND_VOICE_CTRL', 'REG_SND_HYPERVOICE', 'REG_SND_9697_LO', 'REG_SND_9697_HI',
    'REG_SND_9899_LO', 'REG_SND_9899_HI', 'REG_SND_9A', 'REG_SND_9B', 'REG_SND_9C', 'REG_SND_9D', 'REG_SND_9E']],
  [0xa0, ['REG_HW_FLAGS']],
  [0xa2, ['REG_TMR_CTRL']],
  [0xa4, ['REG_HTMR_FREQ_LO', 'REG_HTMR_FREQ_HI', 'REG_VTMR_FREQ_LO', 'REG_VTMR_FREQ_HI', 'REG_HTMR_CTR_LO',
    'REG_HTMR_CTR_HI', 'REG_VTMR_CTR_LO', 'REG_VTMR_CTR_HI']],
  [0xb0, ['REG_INT_BASE', 'REG_SER_DATA', 'REG_INT_ENABLE', 'REG_SER_STATUS', 'REG_INT_STATUS', 'REG_KEYPAD', 'REG_INT_ACK']],
  [0xba, ['REG_IEEP_DATA_LO', 'REG_IEEP_DATA_HI', 'REG_IEEP_ADDR_LO', 'REG_IEEP_ADDR_HI', ['REG_IEEP_STATUS', 'REG_IEEP_CMD']]],
  [0xc0, ['REG_BANK_ROM2', 'REG_BANK_SRAM', 'REG_BANK_ROM0', 'REG_BANK_ROM1', 'REG_EEP_DATA_LO', 'REG_EEP_DATA_HI',
    'REG_EEP_ADDR_LO', 'REG_EEP_ADDR_HI', ['REG_EEP_STATUS', 'REG_EEP_CMD']]],
  [0xca, ['REG_RTC_STATUS', 'REG_RTC_CMD', 'REG_RTC_DATA', 'REG_GPO_EN', 'REG_GPO_DATA', 'REG_WW_FLASH_CE']],
];
const WS = {
  system: 'WonderSwan I/O',
  names: new Map(),
  ports: new Map([...WS_PORT_LIST, ...WS_PORTS_AT.flatMap(([at, list]) => list.map((n, k) => [at + k, n]))]),
};

/** The name of I/O port `port` of a system for a read (in) or a write (out), or null. */
export function portName(sym, port, write) {
  const n = sym?.ports?.get(port);
  return n === undefined ? null : Array.isArray(n) ? n[write ? 1 : 0] : n;
}

const cache = new WeakMap(); // data -> { system, names } | null, per CPU and hint

/**
 * Names for addresses outside the data, or null: { system, names: Map(address -> name), inside?: Map }. Z80 code of
 * an MSX cartridge gets the MSX BIOS, SM83 code of a Game Boy / Color cartridge the I/O registers (D134), Z80 code
 * of a ZX Spectrum (hint 'zx': the data is a snapshot's memory, D146) the ROM entry points and the system variables;
 * `inside` names addresses that are in the data too; `ports` names I/O ports (portName; V30MZ: WonderSwan, D147).
 */
export function externalSymbols(data, cpuId, hint = '') {
  let per = cache.get(data);
  if (!per) { per = new Map(); cache.set(data, per); }
  const key = `${cpuId}/${hint}`;
  if (!per.has(key)) {
    // the V30MZ is the WonderSwan's own CPU: its I/O ports always (D147)
    per.set(key, cpuId === 'z80' && hint === 'zx' ? ZX
      : cpuId === 'z80' && msxHeader(data) ? MSX : cpuId === 'sm83' && gbHeader(data) ? GB : cpuId === 'v30mz' ? WS : null);
  }
  return per.get(key);
}
