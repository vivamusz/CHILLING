// Both transports expose connect, disconnect, read, and write.
// The replay transport emits synthetic framing data only, never survey values.
import { exchangeCommand } from './protocol.mjs';

export class WebSerialTransport {
  constructor(serial = navigator.serial) {
    this.serial = serial;
    this.port = null;
    this.reader = null;
    this.readDone = null;
    this.finishRead = null;
  }
  async connect(baudRate) {
    const selected = await this.serial.requestPort();
    try { await selected.open({ baudRate }); }
    catch (error) {
      try { await selected.close(); } catch { /* The port may not be open. */ }
      throw error;
    }
    this.port = selected;
  }
  async read(onBytes) {
    const active = this.port;
    if (!active) throw new Error('Transport is disconnected');
    this.readDone = new Promise((resolve) => { this.finishRead = resolve; });
    try {
      while (active === this.port && active.readable) {
        const reader = active.readable.getReader();
        this.reader = reader;
        try {
          while (active === this.port) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value?.length) onBytes(value);
          }
        } finally {
          reader.releaseLock();
          if (this.reader === reader) this.reader = null;
        }
      }
    } finally {
      this.finishRead?.();
      this.finishRead = null;
    }
  }
  async write(bytes) {
    if (!this.port?.writable) throw new Error('Transport is disconnected');
    const writer = this.port.writable.getWriter();
    try { await writer.write(bytes); }
    finally { writer.releaseLock(); }
  }
  async disconnect() {
    const active = this.port;
    this.port = null;
    if (!active) return;
    try { await this.reader?.cancel(); } catch { /* Reader may already be closed. */ }
    await this.readDone;
    await active.close();
  }
}

function syntheticPacket(sequence) {
  const payload = Uint8Array.of(sequence & 255);
  let crc = 0xffff;
  for (const byte of payload) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  const id = 0x7e;
  const lrc = -(id + payload.length + (crc & 255) + (crc >> 8)) & 255;
  return Uint8Array.of(lrc, id, payload.length, crc & 255, crc >> 8, ...payload);
}

export class ReplayTransport {
  constructor(intervalMs = 600) {
    this.intervalMs = intervalMs;
    this.connected = false;
    this.streaming = false;
    this.timer = null;
    this.sequence = 0;
    this.pending = null;
  }
  async connect() { this.connected = true; }
  async read(onBytes) {
    if (!this.connected) throw new Error('Transport is disconnected');
    return new Promise((resolve) => {
      this.pending = resolve;
      this.timer = setInterval(() => {
        if (!this.connected || !this.streaming) return;
        const frame = syntheticPacket(this.sequence++);
        const split = (this.sequence % 4) + 1;
        onBytes(frame.slice(0, split));
        onBytes(frame.slice(split));
      }, this.intervalMs);
    });
  }
  async write(bytes) {
    if (!this.connected) throw new Error('Transport is disconnected');
    const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
    if (same(bytes, exchangeCommand('start'))) this.streaming = true;
    else if (same(bytes, exchangeCommand('stop'))) this.streaming = false;
    else throw new RangeError('Unsupported replay command');
  }
  async disconnect() {
    this.connected = false;
    this.streaming = false;
    clearInterval(this.timer);
    this.timer = null;
    this.pending?.();
    this.pending = null;
  }
}
