import { expect, it } from 'vitest';
import { ReliableDelivery } from '../../../../shared/remote-chat/delivery';
import { Assembler, CHUNK_CHARS, WIDE_CHUNK_CHARS, chatMessageCharLimit, chunks, fitsRelayChunkLimit }
  from '../../../../shared/remote-chat/framing';
import { MAX_PACKET_PLAIN_BYTES } from '../../../../shared/remote-chat/packetCompression';
import { SendQueue } from '../../../../shared/remote-chat/sendQueue';

it.each(['\\', '"', '汉', '📷', '\r\n'])('fits dual-path %j chunks inside the authenticated wire limit', char => {
  const message = { kind: 'event' as const, event: char.repeat(WIDE_CHUNK_CHARS * 2) };
  const parts = Array.from(chunks(message, 'responses:9007199254740991', 'direct', { wide: true }));
  expect(parts.length).toBeGreaterThan(1);
  const assembler = new Assembler(false, true);
  for (const [i, text] of parts.entries()) {
    const payload = JSON.stringify({ kind: 'data', lane: 'responses', sequence: Number.MAX_SAFE_INTEGER, text });
    expect(new TextEncoder().encode(payload).length).toBeLessThanOrEqual(MAX_PACKET_PLAIN_BYTES);
    const delivery = new ReliableDelivery({ send: () => true, accept: () => {} });
    delivery.enqueue(text);
    expect(fitsRelayChunkLimit(text)).toBe(true);
    const received = assembler.accept(text, i ? 'relay' : 'direct');
    expect(received).toEqual(i === parts.length - 1 ? message : null);
  }
  expect(() => new Assembler().accept(parts[0])).toThrow();
});

it('keeps legacy chunks unchanged, enforces relay limits and rejects mixed widths', () => {
  const message = { kind: 'event' as const, event: 'a'.repeat(WIDE_CHUNK_CHARS * 2) };
  const original = Array.from(chunks(message, 'ordered:1', 'direct'));
  const wide = Array.from(chunks(message, 'ordered:1', 'direct', { wide: true }));
  expect(JSON.parse(original[0])).not.toHaveProperty('wide');
  expect(JSON.parse(original[0]).text).toHaveLength(CHUNK_CHARS);
  const total = Math.floor(chatMessageCharLimit('relay') / WIDE_CHUNK_CHARS) + 1;
  expect(fitsRelayChunkLimit(JSON.stringify({ total, wide: true }))).toBe(false);
  expect(fitsRelayChunkLimit(JSON.stringify({ total }))).toBe(true);
  const assembler = new Assembler(false, true);
  assembler.accept(wide[0]);
  expect(() => assembler.accept(JSON.stringify({ ...JSON.parse(original[1]), total: wide.length }))).toThrow();
});

it('credits only acknowledged attachment bytes across a change to one connected path', async () => {
  const callbacks: Array<() => void> = [], progress: number[] = [];
  const queue = new SendQueue({ capacity: async () => {}, wide: () => callbacks.length === 0,
    send: (_, delivered) => { if (delivered) callbacks.push(delivered); } });
  await queue.send({ kind: 'request', method: 'request', id: '1',
    body: { attachments: [{ data: 'f'.repeat(WIDE_CHUNK_CHARS * 2) }] } },
  (_, items) => progress.push(items![0].percent));
  expect(callbacks).toHaveLength(3);
  expect(progress).toEqual([]);
  callbacks.forEach(delivered => delivered());
  expect(progress).toEqual([49, 99, 100]);
  queue.close();
});
