import test from 'node:test';
import assert from 'node:assert/strict';
import { PacketScanner, exchangeCommand, inspectHexLines } from '../protocol.mjs';
import { ReplayTransport, WebSerialTransport } from '../transport.mjs';

function frame(id, payload) {
  let crc = 0xffff;
  for (const byte of payload) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  const low = crc & 255, high = crc >> 8;
  return Uint8Array.of(-(id + payload.length + low + high) & 255, id, payload.length, low, high, ...payload);
}

test('scanner joins split headers and payloads and separates coalesced frames', () => {
  const scanner = new PacketScanner();
  const first = frame(7, [1, 2, 3]);
  const second = frame(8, [4]);
  assert.deepEqual(scanner.push(first.slice(0, 2)), []);
  assert.deepEqual(scanner.push(first.slice(2, 6)), []);
  const tail = Uint8Array.of(...first.slice(6), ...second);
  assert.deepEqual(scanner.push(tail), [{ id: 7, length: 3 }, { id: 8, length: 1 }]);
  assert.equal(scanner.errors, 0);
});

test('scanner skips noise and invalid CRC then recovers', () => {
  const scanner = new PacketScanner();
  const broken = frame(11, [10, 20]);
  broken[5] ^= 1;
  const valid = frame(12, [30]);
  assert.deepEqual(scanner.push(Uint8Array.of(0, 9, 1, ...broken, ...valid)), [{ id: 12, length: 1 }]);
  assert.equal(scanner.errors, 1);
  scanner.reset();
  assert.equal(scanner.errors, 0);
});

test('scanner accepts independent CRC16-CCITT check vector', () => {
  // CRC("123456789") = 0x29B1 with initial value 0xFFFF.
  const scanner = new PacketScanner();
  const packet = Uint8Array.of(0x1c, 1, 9, 0xb1, 0x29, ...new TextEncoder().encode('123456789'));
  assert.deepEqual(scanner.push(packet), [{ id: 1, length: 9 }]);
});

test('exchange command has fixed bytes and rejects unknown actions', () => {
  assert.deepEqual(Array.from(exchangeCommand('start')), [0x3a, 0xff, 0xff, 0xc8]);
  assert.deepEqual(Array.from(exchangeCommand('stop')), [0x3b, 0xff, 0xff, 0xc7]);
  assert.throws(() => exchangeCommand('arm'), RangeError);
});

test('local line inspection counts valid, invalid and unrelated input', () => {
  const body = [0xf8, ...Array(18).fill(0)];
  const valid = ':' + [...body, -body.reduce((a, b) => a + b, 0) & 255].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const invalid = valid.slice(0, -2) + '00';
  assert.deepEqual(inspectHexLines(`${valid}\n${invalid}\nother\n`), { valid: 1, invalid: 1, other: 1 });
});

test('replay emits synthetic frames only after start and stops on disconnect', async () => {
  const transport = new ReplayTransport(5);
  const scanner = new PacketScanner();
  let packets = 0;
  await transport.connect();
  const reading = transport.read((bytes) => { packets += scanner.push(bytes).length; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(packets, 0);
  await transport.write(exchangeCommand('start'));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(packets > 0);
  await transport.write(exchangeCommand('stop'));
  const stopped = packets;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(packets, stopped);
  await transport.disconnect();
  await reading;
  await assert.rejects(transport.write(exchangeCommand('start')));
});

test('Web Serial transport opens, reads, writes and closes through one interface', async () => {
  const incoming = [Uint8Array.of(1, 2), Uint8Array.of(3)];
  let closed = false, released = false, written = null, baud = null;
  const reader = {
    async read() { return incoming.length ? { value: incoming.shift(), done: false } : new Promise((resolve) => { this.finish = resolve; }); },
    async cancel() { this.finish?.({ done: true }); },
    releaseLock() { released = true; },
  };
  const port = {
    readable: { getReader: () => reader },
    writable: { getWriter: () => ({ write: async (bytes) => { written = bytes; }, releaseLock() {} }) },
    async open(options) { baud = options.baudRate; },
    async close() { assert.ok(released); closed = true; },
  };
  const transport = new WebSerialTransport({ requestPort: async () => port });
  await transport.connect(9600);
  const received = [];
  const reading = transport.read((bytes) => received.push(...bytes));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await transport.write(Uint8Array.of(9));
  await transport.disconnect();
  await reading;
  assert.equal(baud, 9600);
  assert.deepEqual(received, [1, 2, 3]);
  assert.deepEqual(Array.from(written), [9]);
  assert.ok(closed);
});
