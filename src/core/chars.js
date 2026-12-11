// Character helpers shared by the encodings and the text views (D62).

/** Shown for bytes that are not text in the current encoding. */
export const NON_PRINTABLE = '·';

/** East Asian wide / fullwidth code points (approximation good for JIS X 0208 and Hangul). */
export function isWide(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x20000
  );
}

/** Display width of a string in monospace columns. */
export function textCols(s) {
  let n = 0;
  for (const ch of s) n += isWide(ch.codePointAt(0)) ? 2 : 1;
  return n;
}

/** One narrow character: can go into a plain text run of the byte grid. */
export function isNarrowChar(s) {
  return s.length === 1 && !isWide(s.charCodeAt(0));
}
