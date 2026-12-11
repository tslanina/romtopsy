// The romtopsy logo (D139, D140): a tile like an element of the periodic table, the symbol "Rt" in graphite on rust,
// and the version where the atomic number would be. The letters are Roboto Slab Black (weight 900; Apache License
// 2.0, Copyright 2018 The Roboto Slab Project Authors, see NOTICE) turned into one path, so they look the same
// without the font. The same path as img/icon.svg (the favicon has no version: too small to read).

// colors from the :root tokens (D19); img/icon.svg repeats them, a static file cannot read CSS
const TILE = 'var(--logo-tile)';
const INK = 'var(--logo-ink)';

// "Rt", 32 x 32 units, centered in the tile (font size 20.5, letter spacing -0.4)
const RT = 'M5.8 23.2V21.15L7.31 20.83V11.01L5.8 10.69V8.62H12.97Q14.7 8.62 15.97 9.17Q17.24 9.72 17.93 10.73Q18.62 11.75 18.62 13.14Q18.62 14.42 17.93 15.52Q17.23 16.62 16.02 17.29Q14.81 17.95 13.26 17.94L10.82 17.91V20.83L12.34 21.15V23.2ZM15.03 23.2 13.07 17.51 16.12 16.47 17.89 20.81 19.27 21.16V23.2ZM10.82 15.22H13.01Q14.03 15.22 14.58 14.75Q15.13 14.27 15.13 13.37Q15.13 12.44 14.57 11.87Q14.01 11.31 12.97 11.31H10.82ZM24.32 23.43Q22.62 23.43 21.73 22.52Q20.84 21.62 20.84 19.66V14.79H19.49V12.37H20.84V9.7H24.34V12.37H26.11V14.79H24.34V19.65Q24.34 20.18 24.58 20.39Q24.82 20.6 25.24 20.6Q25.42 20.6 25.6 20.58Q25.78 20.56 25.96 20.53L26.2 23.15Q25.74 23.28 25.27 23.36Q24.81 23.43 24.32 23.43Z';

/**
 * SVG of the tile. size: CSS pixels; version: text in the top-left corner (moves the symbol down a little), or
 * omitted for small sizes.
 */
export function logoSvg(size, version = '') {
  const ver = version ? `<text x="3.2" y="6.6" font-family="system-ui, sans-serif" font-size="4.6" font-weight="600" style="fill:${INK}">${version}</text>` : '';
  return `<svg class="logo-tile" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}" role="img" aria-label="romtopsy">
    <rect width="32" height="32" rx="${version ? 4 : 7}" style="fill:${TILE}"/>${ver}
    <path style="fill:${INK}" d="${RT}"${version ? ' transform="translate(0 1.8)"' : ''}/></svg>`;
}
