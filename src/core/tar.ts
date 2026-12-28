/** Minimal reader for the plain, uncompressed tar files xTool Studio writes. */

const BLOCK = 512;

function text(block: Uint8Array, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return new TextDecoder().decode(end < 0 ? field : field.subarray(0, end));
}

function octal(block: Uint8Array, start: number, length: number): number {
  const s = text(block, start, length).trim();
  if (!/^[0-7]+$/.test(s)) throw new Error("Not a valid job file: damaged tar header");
  return parseInt(s, 8);
}

export function readTar(data: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  if (data.length < BLOCK) throw new Error("Not a valid job file");
  let pos = 0;
  while (pos + BLOCK <= data.length) {
    const header = data.subarray(pos, pos + BLOCK);
    if (header.every((b) => b === 0)) return files;

    // The checksum is computed with its own field read as spaces.
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i]!;
    if (sum !== octal(header, 148, 8)) throw new Error("Not a valid job file: tar checksum mismatch");

    const size = octal(header, 124, 12);
    const start = pos + BLOCK;
    if (start + size > data.length) throw new Error("Job file is cut short");
    const type = header[156];
    if (type === 0 || type === 0x30) files.set(text(header, 0, 100), data.subarray(start, start + size));
    pos = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  // No end marker: Studio may still be writing the file.
  throw new Error("Job file is cut short");
}
