# romtopsy

A browser tool for looking at raw binary data — arcade and console ROMs, firmware, the data files of old
programs — in every way at once: as graphics, tiles, hex, text, machine code, tables and sound, and for getting
that data out again.

**Use it at [romtopsy.com](https://romtopsy.com)** · [Help](https://romtopsy.com/help.html) ·
[What's new](https://romtopsy.com/help.html#changes)

![Pipeline page: scrambled tiles next to the same tiles with their data lines fixed](img/help/pipeline-data.png)

Your files stay on your computer: romtopsy is a static page, and files are read and processed only in the
browser, never uploaded.

## What it does

- **Unscramble**: undo swapped address and data lines and XOR keys step by step, watching the result; export the
  steps as a MAME `ROM_START` block.
- **Graphics**: bitmaps of any pixel format, console tiles and MAME `gfx_layout`, screens from tile maps and
  palettes.
- **Disassemble**: dozens of CPU families, from Z80, 6502 and 68000 to ARM, MIPS, SuperH, PowerPC, TriCore and
  Ford's EEC-IV / EEC-V. Code is traced, with names, cross-references, function graphs, switch tables and a card
  for each CPU.
- **Tables and records**: the tables the code reads and what they hold (sine, notes, calibration maps), and arrays
  of structures shown as C.
- **Identify and unpack**: console headers, executables, embedded files and packed streams.
- **Text, sound, comparison and statistics**: relative search and `.tbl` files, PCM and ADPCM samples saved as
  WAV, dump comparison and dump checks, entropy, randomness tests and crypto constants.

The [help page](https://romtopsy.com/help.html) describes every page of the app.

## Run it locally

There is no build step and there are no dependencies. With [Node.js](https://nodejs.org/) 18 or later, run in
this folder:

```
node serve.mjs
```

then open http://localhost:8000/ (`node serve.mjs 8080` for another port). [serve.mjs](serve.mjs) is a small
server with no dependencies that serves the folder to this computer only.

Any other static web server works too, as long as it sends `.js` files as JavaScript, for example:

```
python -m http.server 8000
```

(On Windows, Python takes the types from the registry, which sometimes maps `.js` to plain text; the app then does
not start.) Opening `index.html` straight from the disk (`file://`) does not work, because
browsers do not load ES modules from there.

`.htaccess` holds the security headers the site is served with (Content Security Policy and others). Use the same
headers if you host romtopsy yourself.

## About this repository

This repository holds the files of the published app: the same files as romtopsy.com. It is updated at each
release. The tests, the tools that build the CPU models and the test data are kept separately.

Comments in the code refer to entries such as `(D139)`. These are entries of the project's internal design log,
which is not published.

**Issues** are welcome: bug reports, files that romtopsy reads wrong (describe them, but do not attach
copyrighted ROMs), and ideas. **Pull requests** are not accepted for now.

## License

[Apache License 2.0](LICENSE). Copies and works based on romtopsy keep its [NOTICE](NOTICE) file. Earlier
versions, published under the name dview, were released under the MIT License.

Product, company and platform names (Ford, Bosch, Nintendo, Sega, …) are trademarks of their respective owners.
They are used only to name the hardware and file formats romtopsy works with; romtopsy is not affiliated with or
endorsed by any of them.

romtopsy by Tomasz 'dox' Slanina ([doxdev.com](https://doxdev.com)).
