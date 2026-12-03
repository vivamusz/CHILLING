// Independent validation of packet framing; no device commands or measurement formulas.
export class PacketScanner {
  constructor() {
    this.buffer = new Uint8Array();
    this.errors = 0;
  }
  push(bytes) {
    const joined = new Uint8Array(this.buffer.length + bytes.length);
    joined.set(this.buffer);
    joined.set(bytes, this.buffer.length);
    const packets = [];
    let offset = 0;
    while (offset + 5 <= joined.length) {
      const length = joined[offset + 2];
      const headerSum = joined[offset] + joined[offset + 1] + length + joined[offset + 3] + joined[offset + 4];
      if ((headerSum & 255) !== 0) { offset++; continue; }
      if (offset + 5 + length > joined.length) break;
      let crc = 0xffff;
      for (let i = offset + 5; i < offset + 5 + length; i++) {
        crc ^= joined[i] << 8;
        for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
      const expected = joined[offset + 3] | (joined[offset + 4] << 8);
      if (crc !== expected) { this.errors++; offset++; continue; }
      packets.push({ id: joined[offset + 1], length });
      offset += 5 + length;
    }
    this.buffer = joined.slice(offset);
    if (this.buffer.length > 260) this.buffer = this.buffer.slice(-4);
    return packets;
  }
  reset() { this.buffer = new Uint8Array(); this.errors = 0; }
}

export function exchangeCommand(action) {
  const code = action === 'start' ? 0x3a : action === 'stop' ? 0x3b : null;
  if (code === null) throw new RangeError('Unsupported exchange action');
  const body = [code, 0xff, 0xff];
  const checksum = -body.reduce((sum, value) => sum + value, 0) & 0xff;
  return Uint8Array.from([...body, checksum]);
}

export function inspectHexLines(text) {
  let valid = 0, invalid = 0, other = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!/^:F8[0-9A-Fa-f]{38}$/.test(line)) { other++; continue; }
    const bytes = line.slice(1).match(/../g).map((part) => parseInt(part, 16));
    if ((bytes.reduce((sum, value) => sum + value, 0) & 255) === 0) valid++;
    else invalid++;
  }
  return { valid, invalid, other };
}

