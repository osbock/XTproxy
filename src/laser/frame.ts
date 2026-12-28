/** The binary envelope around every message. See docs/PROTOCOL.md section 3. */

export const FRAME_JSON = 4;
const HEADER = 10;

/** CRC-16/ARC */
export function crc16(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
  }
  return crc;
}

export function encodeFrame(payload: Uint8Array, type = FRAME_JSON): Buffer {
  const frame = Buffer.alloc(HEADER + payload.length);
  frame.writeUInt16BE(0xbabe, 0);
  frame.writeUIntBE(payload.length, 2, 3);
  frame[5] = type;
  frame.writeUInt16BE(crc16(payload), 6);
  frame.writeUInt16BE(crc16(frame.subarray(0, 8)), 8);
  frame.set(payload, HEADER);
  return frame;
}

export interface Frame { type: number; payload: Buffer }

/** Reassembles frames that arrive split, joined or mixed with noise. */
export class FrameReader {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Uint8Array): Frame[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const frames: Frame[] = [];
    let pos = 0;
    while (pos + HEADER <= this.buffer.length) {
      const header = this.buffer.subarray(pos, pos + HEADER);
      if (header.readUInt16BE(0) !== 0xbabe || crc16(header.subarray(0, 8)) !== header.readUInt16BE(8)) { pos++; continue; }
      const end = pos + HEADER + header.readUIntBE(2, 3);
      if (end > this.buffer.length) break;
      const payload = this.buffer.subarray(pos + HEADER, end);
      const unchecked = (header[5]! & 0x80) !== 0;
      if (!unchecked && crc16(payload) !== header.readUInt16BE(6)) { pos++; continue; }
      frames.push({ type: header[5]! & 0x7f, payload });
      pos = end;
    }
    this.buffer = this.buffer.subarray(pos);
    return frames;
  }
}
