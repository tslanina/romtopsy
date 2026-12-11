// Input files. The only core module that touches the File API (Blob.arrayBuffer is also available in Node).

export const MAX_SOURCE_BYTES = 64 * 1024 * 1024; // D1

/**
 * @typedef {{ name: string, bytes: Uint8Array }} Source
 */

/**
 * Reads a File/Blob into memory.
 * @param {{ name: string, size: number, arrayBuffer(): Promise<ArrayBuffer> }} file
 * @returns {Promise<Source>}
 */
export async function loadSource(file) {
  if (file.size > MAX_SOURCE_BYTES) {
    throw new RangeError(
      `${file.name}: ${file.size} bytes exceeds the ${MAX_SOURCE_BYTES / (1024 * 1024)} MB limit`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { name: file.name, bytes };
}
