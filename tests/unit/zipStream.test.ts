// @vitest-environment node

import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { createZipStream, crc32, ZIP32_LIMITS, ZipLimitError } from '@/lib/export/zipStream';
import { ExportSnapshotChangedError } from '@/lib/export/v6/streams';

const EOCD = [0x50, 0x4b, 0x05, 0x06];

type Collected = { bytes: Uint8Array; error: unknown };

async function collect(readable: ReadableStream<Uint8Array>): Promise<Collected> {
  const reader = readable.getReader();
  const parts: Uint8Array[] = [];
  let error: unknown = null;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      parts.push(next.value);
    }
  } catch (caught) {
    error = caught;
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return { bytes, error };
}

function containsSignature(bytes: Uint8Array, signature: number[]): boolean {
  outer: for (let index = 0; index + signature.length <= bytes.length; index += 1) {
    for (let offset = 0; offset < signature.length; offset += 1) {
      if (bytes[index + offset] !== signature[offset]) continue outer;
    }
    return true;
  }
  return false;
}

/** Deterministic incompressible bytes. */
function noise(length: number, seed = 7): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out[index] = state >>> 24;
  }
  return out;
}

describe('createZipStream', () => {
  it('produces an archive JSZip opens with matching entries, CRCs, UTF-8 names and a directory', async () => {
    const zip = createZipStream({ modifiedAt: new Date(Date.UTC(2026, 8, 23, 12, 34, 56)) });
    const collected = collect(zip.readable);
    const large = noise(700_000);
    await zip.addFile('plain.txt', 'hello');
    await zip.addFile('empty.json', '');
    await zip.addDirectory('données/');
    await zip.addFile('données/研究-ü.md', 'Ünïcödé — 研究 🙂');
    await zip.addFile('binary.bin', large);
    await zip.finish();
    const { bytes, error } = await collected;
    expect(error).toBeNull();
    expect(containsSignature(bytes, EOCD)).toBe(true);

    const loaded = await JSZip.loadAsync(bytes, { checkCRC32: true });
    expect(Object.keys(loaded.files)).toEqual(['plain.txt', 'empty.json', 'données/', 'données/研究-ü.md', 'binary.bin']);
    expect(loaded.files['données/'].dir).toBe(true);
    expect(await loaded.file('plain.txt')!.async('string')).toBe('hello');
    expect(await loaded.file('empty.json')!.async('string')).toBe('');
    expect(await loaded.file('données/研究-ü.md')!.async('string')).toBe('Ünïcödé — 研究 🙂');
    expect(await loaded.file('binary.bin')!.async('uint8array')).toEqual(large);
    expect(loaded.files['plain.txt'].date.toISOString()).toBe('2026-09-23T12:34:56.000Z');
  });

  it('streams one entry from chunks with correct cumulative CRC and lengths', async () => {
    const zip = createZipStream();
    const out = collect(zip.readable);
    async function* chunks() { yield '研究\n'; yield '"quoted"'; yield ''; yield 'final\n'; }
    await zip.addFile('analysis.jsonl', chunks());
    await zip.finish();
    const { bytes, error } = await out;
    expect(error).toBeNull();
    const loaded = await JSZip.loadAsync(bytes, { checkCRC32: true });
    expect(await loaded.file('analysis.jsonl')!.async('string')).toBe('研究\n"quoted"final\n');
  });

  it('counts cumulative chunk bytes and abandons a file on a source failure without closing records', async () => {
    for (const failSource of [true, false]) {
      const zip = createZipStream({ limits: { maxEntryBytes: 10 } });
      const out = collect(zip.readable);
      async function* chunks() {
        yield '123456';
        if (failSource) throw new ExportSnapshotChangedError();
        yield '78901';
      }
      await expect(zip.addFile('analysis.jsonl', chunks())).rejects.toThrow();
      await expect(zip.finish()).rejects.toThrow();
      const { bytes, error } = await out;
      expect(error).toBeInstanceOf(failSource ? ExportSnapshotChangedError : ZipLimitError);
      expect(containsSignature(bytes, EOCD)).toBe(false);
    }
  });

  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('an aborted stream errors and never emits a central directory', async () => {
    const zip = createZipStream();
    const collected = collect(zip.readable);
    await zip.addFile('first.json', '{"a":1}');
    await zip.abort(new Error('snapshot changed'));
    await expect(zip.addFile('second.json', '{}')).rejects.toThrow();
    await expect(zip.finish()).rejects.toThrow();
    const { bytes, error } = await collected;
    expect(error).toBeInstanceOf(Error);
    expect(containsSignature(bytes, EOCD)).toBe(false);
    await expect(JSZip.loadAsync(bytes)).rejects.toThrow();
  });

  it('abort while an entry is streaming leaves no central directory', async () => {
    const zip = createZipStream({ highWaterMarkBytes: 1024 });
    const reader = zip.readable.getReader();
    const pending = zip.addFile('big.bin', noise(2_000_000));
    const first = await reader.read();
    expect(first.done).toBe(false);
    await zip.abort(new Error('client went away'));
    await expect(pending).rejects.toThrow();
    const parts: Uint8Array[] = [first.value!];
    await expect((async () => {
      for (;;) {
        const next = await reader.read();
        if (next.done) return;
        parts.push(next.value);
      }
    })()).rejects.toThrow();
    for (const part of parts) expect(containsSignature(part, EOCD)).toBe(false);
  });

  it('applies backpressure, so buffered output stays bounded while the consumer is idle', async () => {
    const zip = createZipStream({ highWaterMarkBytes: 16 * 1024 });
    let settled = false;
    const adding = zip.addFile('noise.bin', noise(4_000_000)).then(() => {
      settled = true;
    });
    for (let tick = 0; tick < 50; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    const collected = collect(zip.readable);
    await adding;
    await zip.finish();
    const { bytes, error } = await collected;
    expect(error).toBeNull();
    expect((await JSZip.loadAsync(bytes, { checkCRC32: true })).file('noise.bin')).not.toBeNull();
  });

  it('refuses ZIP64-sized archives instead of writing them (entries, entry size, archive size)', async () => {
    expect(ZIP32_LIMITS).toEqual({ maxEntries: 0xfffe, maxEntryBytes: 0xfffffffe, maxArchiveBytes: 0xfffffffe });

    const byEntries = createZipStream({ limits: { maxEntries: 2 } });
    const entriesOut = collect(byEntries.readable);
    await byEntries.addFile('a', 'a');
    await byEntries.addFile('b', 'b');
    await expect(byEntries.addFile('c', 'c')).rejects.toMatchObject({ limit: 'entries' });
    expect((await entriesOut).error).toBeInstanceOf(ZipLimitError);
    expect(containsSignature((await entriesOut).bytes, EOCD)).toBe(false);

    const bySize = createZipStream({ limits: { maxEntryBytes: 10 } });
    const sizeOut = collect(bySize.readable);
    await expect(bySize.addFile('large', 'x'.repeat(11))).rejects.toMatchObject({ limit: 'entry-size' });
    expect((await sizeOut).error).toBeInstanceOf(ZipLimitError);

    const byArchive = createZipStream({ limits: { maxArchiveBytes: 200 } });
    const archiveOut = collect(byArchive.readable);
    await expect(byArchive.addFile('noise.bin', noise(1000))).rejects.toMatchObject({ limit: 'archive-size' });
    expect(containsSignature((await archiveOut).bytes, EOCD)).toBe(false);
  });

  it('rejects duplicate and malformed entry names without finalizing', async () => {
    const zip = createZipStream();
    const out = collect(zip.readable);
    await zip.addFile('same.json', '{}');
    await expect(zip.addFile('same.json', '{}')).rejects.toThrow(TypeError);
    expect(containsSignature((await out).bytes, EOCD)).toBe(false);
    const other = createZipStream();
    void collect(other.readable);
    await expect(other.addFile('/absolute', 'x')).rejects.toThrow(TypeError);
  });
});
