// @vitest-environment node
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { crc32, createZipStream } from '@/lib/export/zipStream';
import {
  DOCX_MIME_TYPE,
  MAX_DOCX_BYTES,
  MAX_DOCX_XML_BYTES,
  extractDocxText,
  extractDocxTranscript,
  hasOle2Magic,
  hasZipMagic,
  isDocxFileName,
  parseDocxTranscript,
} from '@/lib/import/docx';
import { MAX_DOCX_ZIP_ENTRIES } from '@/lib/import/docxZip';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

const encoder = new TextEncoder();

function wrapDoc(body: string, extraNamespaces = ''): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}"${extraNamespaces}><w:body>${body}</w:body></w:document>`
  );
}

function p(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function tc(paragraphs: string | string[]): string {
  const list = Array.isArray(paragraphs) ? paragraphs : [paragraphs];
  return `<w:tc>${list.map((text) => (text === '' ? '<w:p/>' : p(text))).join('')}</w:tc>`;
}

function tr(cells: Array<string | string[]>): string {
  return `<w:tr>${cells.map(tc).join('')}</w:tr>`;
}

function tbl(rows: Array<Array<string | string[]>>): string {
  return `<w:tbl>${rows.map(tr).join('')}</w:tbl>`;
}

interface ZipMemberInput {
  name: string;
  data: string | Uint8Array;
  method?: number;
  flags?: number;
  extra?: Uint8Array;
  localExtra?: Uint8Array;
  diskStart?: number;
  uncompressedSizeOverride?: number;
  crcOverride?: number;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function buildZip(
  members: ZipMemberInput[],
  eocdOverrides?: {
    diskNumber?: number;
    cdStartDisk?: number;
    entriesOnDisk?: number;
    totalEntries?: number;
    cdOffset?: number;
  }
): Uint8Array {
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localOffset = 0;

  for (const member of members) {
    const raw = typeof member.data === 'string' ? encoder.encode(member.data) : member.data;
    const method = member.method ?? 8;
    const payload = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const nameBytes = encoder.encode(member.name);
    const flags = member.flags ?? 0x0800;
    const extra = member.extra ?? new Uint8Array(0);
    const localExtra = member.localExtra ?? extra;
    const crc = member.crcOverride ?? crc32(raw);
    const uncompressedSize = member.uncompressedSizeOverride ?? raw.byteLength;
    const compressedSize = payload.byteLength;

    const localHeader = new Uint8Array(30 + nameBytes.byteLength + localExtra.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, (flags & 8) !== 0 ? 0 : crc, true);
    lv.setUint32(18, (flags & 8) !== 0 ? 0 : compressedSize, true);
    lv.setUint32(22, (flags & 8) !== 0 ? 0 : uncompressedSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, localExtra.byteLength, true);
    localHeader.set(nameBytes, 30);
    localHeader.set(localExtra, 30 + nameBytes.byteLength);

    localChunks.push(localHeader, payload);
    let entryBytes = localHeader.byteLength + payload.byteLength;

    if ((flags & 8) !== 0) {
      const dd = new Uint8Array(12);
      const dv = new DataView(dd.buffer);
      dv.setUint32(0, crc, true);
      dv.setUint32(4, compressedSize, true);
      dv.setUint32(8, uncompressedSize, true);
      localChunks.push(dd);
      entryBytes += dd.byteLength;
    }

    const centralHeader = new Uint8Array(46 + nameBytes.byteLength + extra.byteLength);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressedSize, true);
    cv.setUint32(24, uncompressedSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, extra.byteLength, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, member.diskStart ?? 0, true);
    cv.setUint32(42, localOffset, true);
    centralHeader.set(nameBytes, 46);
    centralHeader.set(extra, 46 + nameBytes.byteLength);
    centralChunks.push(centralHeader);

    localOffset += entryBytes;
  }

  const centralBytes = concatBytes(centralChunks);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, eocdOverrides?.diskNumber ?? 0, true);
  ev.setUint16(6, eocdOverrides?.cdStartDisk ?? 0, true);
  ev.setUint16(8, eocdOverrides?.entriesOnDisk ?? members.length, true);
  ev.setUint16(10, eocdOverrides?.totalEntries ?? members.length, true);
  ev.setUint32(12, centralBytes.byteLength, true);
  ev.setUint32(16, eocdOverrides?.cdOffset ?? localOffset, true);
  ev.setUint16(20, 0, true);

  return concatBytes([...localChunks, centralBytes, eocd]);
}

function makeDocx(
  xml: string,
  options?: {
    method?: number;
    extraMembers?: ZipMemberInput[];
    flags?: number;
  }
): Uint8Array {
  return buildZip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      method: options?.method ?? 8,
    },
    {
      name: 'word/document.xml',
      data: xml,
      method: options?.method ?? 8,
      flags: options?.flags,
    },
    ...(options?.extraMembers ?? []),
  ]);
}

describe('docx helpers', () => {
  it('exposes canonical constants, MIME type, filename checks, and ZIP magic checks', () => {
    expect(MAX_DOCX_BYTES).toBe(4 * 1024 * 1024);
    expect(MAX_DOCX_XML_BYTES).toBe(8 * 1024 * 1024);
    expect(DOCX_MIME_TYPE).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );

    expect(isDocxFileName('interview-01.docx')).toBe(true);
    expect(isDocxFileName('  /folder/Session.DOCX  ')).toBe(true);
    expect(isDocxFileName('C:\\transcripts\\P04.Docx')).toBe(true);
    expect(isDocxFileName('.docx')).toBe(false);
    expect(isDocxFileName('folder/.docx')).toBe(false);
    expect(isDocxFileName('interview.doc')).toBe(false);
    expect(isDocxFileName('interview.docx.txt')).toBe(false);

    expect(hasZipMagic(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(hasZipMagic(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(true);
    expect(hasZipMagic(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBe(false);
    expect(hasZipMagic(new Uint8Array([0x50, 0x4b, 0x03]))).toBe(false);
  });
});

describe('docx transcript extraction & parsing', () => {
  it.each([0, 8] as const)(
    'extracts speaker-labeled paragraphs, split bold runs, entities, tabs, breaks, and CJK (method=%i)',
    async (method) => {
      const body = [
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Inter</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>viewer:</w:t></w:r><w:r><w:t xml:space="preserve"> Walk me through Q&amp;A &lt;v1&gt;.</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>Participant: We built a follow</w:t><w:noBreakHyphen/><w:t>up &quot;plan&quot; &#x1F600;</w:t><w:br/><w:t>Then we shipped it.</w:t></w:r></w:p>',
        p('访谈者：您对这个流程有什么感受？'),
        p('受访者：整体很顺畅，&apos;节奏&apos;刚刚好。'),
      ].join('');

      const parsed = await parseDocxTranscript(makeDocx('\uFEFF' + wrapDoc(body), { method }));
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(parsed.format).toBe('markdown');
      expect(parsed.sourceLabel).toBeNull();
      expect(parsed.speakers).toEqual(['Interviewer', 'Participant', '访谈者', '受访者']);
      expect(parsed.segments).toEqual([
        {
          speaker: 'Interviewer',
          text: 'Walk me through Q&A <v1>.',
          timestamp: null,
          offsetMs: null,
        },
        {
          speaker: 'Participant',
          text: 'We built a follow-up "plan" 😀\nThen we shipped it.',
          timestamp: null,
          offsetMs: null,
        },
        {
          speaker: '访谈者',
          text: '您对这个流程有什么感受？',
          timestamp: null,
          offsetMs: null,
        },
        {
          speaker: '受访者',
          text: "整体很顺畅，'节奏'刚刚好。",
          timestamp: null,
          offsetMs: null,
        },
      ]);
    }
  );

  it('reads ZIP data descriptors produced by createZipStream and bare 12-byte descriptors', async () => {
    const zip = createZipStream();
    const collected = new Response(zip.readable).arrayBuffer();
    await zip.addFile('word/document.xml', wrapDoc(p('Interviewer: Hello') + p('Participant: Ready')));
    await zip.finish();

    const fromStream = await parseDocxTranscript(new Uint8Array(await collected));
    expect(fromStream.ok).toBe(true);
    if (!fromStream.ok) return;
    expect(fromStream.segments.map((s) => `${s.speaker}: ${s.text}`)).toEqual([
      'Interviewer: Hello',
      'Participant: Ready',
    ]);

    const bareDescriptorBytes = makeDocx(
      wrapDoc(p('Interviewer: Bare descriptor') + p('Participant: Works')),
      { flags: 0x0808 }
    );
    const fromBare = await parseDocxTranscript(bareDescriptorBytes);
    expect(fromBare.ok).toBe(true);
  });

  it('supports namespace aliases, default namespaces, and Strict OOXML namespaces', async () => {
    const aliased = wrapDoc(p('Interviewer: Aliased\r\nline') + p('Participant: Copy'))
      .replaceAll('w:', 'wml:')
      .replace('xmlns:w=', 'xmlns:wml=');
    const resAliased = await parseDocxTranscript(makeDocx(aliased));
    expect(resAliased.ok).toBe(true);
    if (resAliased.ok) {
      expect(resAliased.segments[0].text).toBe('Aliased\nline');
    }

    const strictXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<document xmlns="http://purl.oclc.org/ooxml/wordprocessingml/main"><body>` +
      `<p><r><t>Interviewer: Strict</t></r></p>` +
      `<p><r><t>Participant: Accepted</t></r></p>` +
      `</body></document>`;
    const resStrict = await parseDocxTranscript(makeDocx(strictXml));
    expect(resStrict.ok).toBe(true);
    if (resStrict.ok) {
      expect(resStrict.speakers).toEqual(['Interviewer', 'Participant']);
    }
  });

  it('preserves speaker and offsetMs for Otter / MS Teams / Word Transcribe multi-line headers', async () => {
    const body = [
      '<w:p><w:r><w:t>Speaker 1</w:t><w:tab/><w:t>0:04</w:t></w:r></w:p>',
      p('Welcome to the session.'),
      '<w:p><w:r><w:t xml:space="preserve">Speaker 2 \u00A000:04:12</w:t></w:r></w:p>',
      p('Thanks for having me.'),
      p('Speaker 1   0:05:01'),
      p('Let us begin.'),
    ].join('');

    const parsed = await parseDocxTranscript(makeDocx(wrapDoc(body)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.speakers).toEqual(['Speaker 1', 'Speaker 2']);
    expect(parsed.segments).toEqual([
      {
        speaker: 'Speaker 1',
        text: 'Welcome to the session.',
        timestamp: '0:04',
        offsetMs: 4_000,
      },
      {
        speaker: 'Speaker 2',
        text: 'Thanks for having me.',
        timestamp: '00:04:12',
        offsetMs: 252_000,
      },
      {
        speaker: 'Speaker 1',
        text: 'Let us begin.',
        timestamp: '0:05:01',
        offsetMs: 301_000,
      },
    ]);
  });

  it('extracts 2-column Word transcript tables, skipping header rows and joining multi-paragraph utterances', async () => {
    const body = tbl([
      ['Speaker', 'Transcript'],
      ['Interviewer:', 'How did onboarding go?'],
      ['Participant', ['The first week was smooth.', 'By week two we needed better docs.']],
      ['', 'That is when we started writing our own playbook.'],
    ]);

    const parsed = await parseDocxTranscript(makeDocx(wrapDoc(body)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.speakers).toEqual(['Interviewer', 'Participant']);
    expect(parsed.segments).toEqual([
      {
        speaker: 'Interviewer',
        text: 'How did onboarding go?',
        timestamp: null,
        offsetMs: null,
      },
      {
        speaker: 'Participant',
        text: 'The first week was smooth.\nBy week two we needed better docs.\nThat is when we started writing our own playbook.',
        timestamp: null,
        offsetMs: null,
      },
    ]);
  });

  it('extracts 3-column timed Word tables in both [Time|Speaker|Text] and [Speaker|Time|Text] layouts with exact offsetMs', async () => {
    const tableA = tbl([
      ['Timestamp', 'Speaker', 'Utterance'],
      ['00:00:15', 'Interviewer', 'Tell me about the clinic shift.'],
      ['04:12', 'Participant', ['We arrive at six.', 'Handovers take ten minutes.']],
      ['[00:05:02.500]', '', 'Then rounds start right away.'],
    ]);

    const parsedA = await parseDocxTranscript(makeDocx(wrapDoc(tableA)));
    expect(parsedA.ok).toBe(true);
    if (!parsedA.ok) return;

    expect(parsedA.segments).toEqual([
      {
        speaker: 'Interviewer',
        text: 'Tell me about the clinic shift.',
        timestamp: '00:00:15',
        offsetMs: 15_000,
      },
      {
        speaker: 'Participant',
        text: 'We arrive at six.\nHandovers take ten minutes.',
        timestamp: '04:12',
        offsetMs: 252_000,
      },
      {
        speaker: 'Participant',
        text: 'Then rounds start right away.',
        timestamp: '00:05:02.500',
        offsetMs: 302_500,
      },
    ]);

    const tableB = tbl([
      ['说话人', '时间', '内容'],
      ['访谈者', '(0:30)', '请问您平时怎么记录笔记？'],
      ['受访者', '01:05.250', '我一般先录语音再整理。'],
    ]);

    const parsedB = await parseDocxTranscript(makeDocx(wrapDoc(tableB)));
    expect(parsedB.ok).toBe(true);
    if (!parsedB.ok) return;

    expect(parsedB.segments).toEqual([
      {
        speaker: '访谈者',
        text: '请问您平时怎么记录笔记？',
        timestamp: '0:30',
        offsetMs: 30_000,
      },
      {
        speaker: '受访者',
        text: '我一般先录语音再整理。',
        timestamp: '00:01:05.250',
        offsetMs: 65_250,
      },
    ]);
  });

  it('excludes Track Changes deletions, moveFrom, field instrText, drawings, and mc:Fallback while keeping insertions and mc:Choice', async () => {
    const body = [
      '<w:p>',
      '<w:r><w:t>Interviewer: </w:t></w:r>',
      '<w:del><w:r><w:delText>DELETED QUESTION </w:delText><w:t>DELETED TEXT </w:t></w:r></w:del>',
      '<w:moveFrom><w:r><w:t>MOVED OLD </w:t></w:r></w:moveFrom>',
      '<w:ins><w:r><w:t>Current question</w:t></w:r></w:ins>',
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
      '<w:r><w:instrText> HYPERLINK "https://example.invalid" </w:instrText></w:r>',
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
      '<w:r><w:t> about the guide?</w:t></w:r>',
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      '</w:p>',
      '<w:p>',
      '<w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>WATERMARK</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r>',
      '<mc:AlternateContent>',
      '<mc:Choice Requires="w14"><w:r><w:t>Participant: Choice answer only.</w:t></w:r></mc:Choice>',
      '<mc:Fallback><w:r><w:t>Participant: Fallback duplicate.</w:t></w:r></mc:Fallback>',
      '</mc:AlternateContent>',
      '</w:p>',
    ].join('');

    const parsed = await parseDocxTranscript(
      makeDocx(wrapDoc(body, ` xmlns:mc="${MC_NS}"`), {
        extraMembers: [{ name: 'word/', data: '', method: 0 }],
      })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.segments).toEqual([
      {
        speaker: 'Interviewer',
        text: 'Current question about the guide?',
        timestamp: null,
        offsetMs: null,
      },
      {
        speaker: 'Participant',
        text: 'Choice answer only.',
        timestamp: null,
        offsetMs: null,
      },
    ]);
  });
});

describe('docx hostile & invalid inputs', () => {
  it('returns empty for zero-byte input and documents with no readable text', async () => {
    const emptyBytes = await extractDocxText(new Uint8Array(0));
    expect(emptyBytes).toMatchObject({ ok: false, reason: 'empty' });

    const blankDoc = await extractDocxText(makeDocx(wrapDoc('<w:p/><w:p><w:r><w:t>   </w:t></w:r></w:p>')));
    expect(blankDoc).toMatchObject({ ok: false, reason: 'empty' });

    const parsedBlank = await parseDocxTranscript(makeDocx(wrapDoc('<w:p/>')));
    expect(parsedBlank).toMatchObject({ ok: false, reason: 'empty' });
  });

  it('returns a clear actionable message for legacy .doc OLE2 files', async () => {
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    const extracted = await extractDocxText(ole2);
    expect(extracted.ok).toBe(false);
    if (extracted.ok) return;
    expect(extracted.reason).toBe('invalid-docx');
    expect(extracted.error).toMatch(/\.doc/i);
    expect(extracted.error).toMatch(/\.docx/i);
    expect(extracted.error).toMatch(/\.txt/i);

    const parsed = await parseDocxTranscript(ole2);
    expect(parsed).toMatchObject({ ok: false, reason: 'invalid-format' });
  });

  it('enforces the 4 MiB compressed input cap', async () => {
    const oversized = new Uint8Array(MAX_DOCX_BYTES + 1);
    oversized.set([0x50, 0x4b, 0x03, 0x04], 0);
    const result = await extractDocxText(oversized);
    expect(result).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('rejects >8 MiB uncompressed XML both by header and mid-stream on forged deflate zip bombs', async () => {
    const nineMiB = wrapDoc(p('A: ' + 'x'.repeat(MAX_DOCX_XML_BYTES + 256 * 1024)));
    const honestBomb = makeDocx(nineMiB, { method: 8 });
    expect(honestBomb.byteLength).toBeLessThan(64 * 1024);

    const resHonest = await extractDocxText(honestBomb);
    expect(resHonest).toMatchObject({ ok: false, reason: 'too-large' });

    // Forge uncompressedSize down to MAX_DOCX_XML_BYTES so it passes pre-check and must abort mid-stream.
    const forgedMax = buildZip([
      {
        name: 'word/document.xml',
        data: nineMiB,
        method: 8,
        uncompressedSizeOverride: MAX_DOCX_XML_BYTES,
      },
    ]);
    const resForgedMax = await extractDocxText(forgedMax);
    expect(resForgedMax).toMatchObject({ ok: false, reason: 'too-large' });

    // Forge uncompressedSize to 512 bytes: must abort on the very first inflated chunk.
    const forgedSmall = buildZip([
      {
        name: 'word/document.xml',
        data: nineMiB,
        method: 8,
        uncompressedSizeOverride: 512,
      },
    ]);
    const resForgedSmall = await extractDocxText(forgedSmall);
    expect(resForgedSmall).toMatchObject({ ok: false, reason: 'invalid-docx' });
  });

  it('rejects ZIP archives exceeding entry count cap, encrypted, multi-disk, traversal, Zip64, or unsupported methods', async () => {
    const tooMany: ZipMemberInput[] = [
      { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0 },
      ...Array.from({ length: MAX_DOCX_ZIP_ENTRIES }, (_, i) => ({
        name: `extra/f${i}.txt`,
        data: '',
        method: 0,
      })),
    ];
    expect(await extractDocxText(buildZip(tooMany))).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const encrypted = buildZip([
      { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0, flags: 0x0001 },
    ]);
    expect(await extractDocxText(encrypted)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const multiDisk = buildZip(
      [{ name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0 }],
      { diskNumber: 1 }
    );
    expect(await extractDocxText(multiDisk)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    for (const badPath of ['../outside.xml', '/abs/path.xml', 'word\\document.xml', 'a/./b.xml', 'word//document.xml']) {
      const traversal = buildZip([
        { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0 },
        { name: badPath, data: 'x', method: 0 },
      ]);
      expect(await extractDocxText(traversal)).toMatchObject({ ok: false, reason: 'invalid-docx' });
    }

    const duplicate = buildZip([
      { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0 },
      { name: 'word/document.xml', data: wrapDoc(p('B: Second')), method: 0 },
    ]);
    expect(await extractDocxText(duplicate)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const zip64Extra = new Uint8Array([0x01, 0x00, 0x00, 0x00]);
    const withZip64 = buildZip([
      { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0, extra: zip64Extra },
    ]);
    expect(await extractDocxText(withZip64)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const zip64Sentinel = buildZip(
      [{ name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0 }],
      { entriesOnDisk: 0xffff, totalEntries: 0xffff }
    );
    expect(await extractDocxText(zip64Sentinel)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const badMethod = buildZip([
      { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 14 },
    ]);
    expect(await extractDocxText(badMethod)).toMatchObject({ ok: false, reason: 'invalid-docx' });
  });

  it('rejects missing word/document.xml, truncated headers, bad CRC, corrupt deflate, conflicting local headers, and invalid UTF-8', async () => {
    const noDoc = buildZip([{ name: '[Content_Types].xml', data: '<Types/>', method: 0 }]);
    expect(await extractDocxText(noDoc)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const secretPhrase = 'private synthetic transcript phrase';
    const valid = makeDocx(wrapDoc(p(`Interviewer: ${secretPhrase}`) + p('Participant: World')), {
      method: 8,
    });
    expect(await extractDocxText(valid.subarray(0, valid.byteLength - 1))).toMatchObject({
      ok: false,
      reason: 'invalid-docx',
    });
    expect(await extractDocxText(valid.subarray(0, 12))).toMatchObject({
      ok: false,
      reason: 'invalid-docx',
    });

    // Corrupt compressed deflate stream bytes inside word/document.xml and confirm content-free error.
    const singleDeflated = buildZip([
      { name: 'word/document.xml', data: wrapDoc(p(`Interviewer: ${secretPhrase}`)), method: 8 },
    ]);
    const corruptDeflate = singleDeflated.slice();
    const docDataStart = 30 + 'word/document.xml'.length;
    corruptDeflate.fill(0xff, docDataStart, docDataStart + 16);
    const corruptResult = await extractDocxText(corruptDeflate);
    expect(corruptResult).toMatchObject({ ok: false, reason: 'invalid-docx' });
    if (!corruptResult.ok) {
      expect(corruptResult.error).not.toContain(secretPhrase);
    }

    // Conflicting local header compression method vs central directory.
    const conflictingMethod = singleDeflated.slice();
    new DataView(conflictingMethod.buffer).setUint16(8, 0, true);
    expect(await extractDocxText(conflictingMethod)).toMatchObject({
      ok: false,
      reason: 'invalid-docx',
    });

    const badCrc = buildZip([
      { name: 'word/document.xml', data: wrapDoc(p('A: Hi')), method: 0, crcOverride: 0xdeadbeef },
    ]);
    expect(await extractDocxText(badCrc)).toMatchObject({ ok: false, reason: 'invalid-docx' });

    const invalidUtf8 = buildZip([
      {
        name: 'word/document.xml',
        data: new Uint8Array([0x3c, 0x77, 0x3a, 0xff, 0xfe, 0x3e]),
        method: 0,
      },
    ]);
    expect(await extractDocxText(invalidUtf8)).toMatchObject({ ok: false, reason: 'invalid-docx' });
  });

  it.each([
    '<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' + wrapDoc(p('&xxe;')),
    '<!dOcTyPe w:document>' + wrapDoc(p('A: Hi')),
    wrapDoc('<!-- <!ENTITY boom "x"> -->' + p('A: Hi')),
    wrapDoc(p('A: &unknown;')),
    wrapDoc(p('A: &#0;')),
    wrapDoc(p('A: &#xD800;')),
    wrapDoc(p('A: &#57343;')),
    wrapDoc(p('A: &#x110000;')),
    wrapDoc(p('A: broken')).replace('</w:r>', '</w:p>'),
    wrapDoc('<w:p><w:r><w:t>unclosed'),
    wrapDoc('<w:p><w:r><w:t a="1" a="2">dup</w:t></w:r></w:p>'),
    wrapDoc('<!-- bad -- comment -->' + p('A: Hi')),
    wrapDoc('<w:r>'.repeat(130) + '</w:r>'.repeat(130)),
    wrapDoc(p('A: Hi')) + 'trailing',
  ])('rejects unsafe or malformed XML (%#)', async (xml) => {
    const result = await extractDocxText(makeDocx(xml, { method: 0 }));
    expect(result).toMatchObject({ ok: false, reason: 'invalid-docx' });
  });

  it('returns invalid-format from parseDocxTranscript when extracted Word text has no speaker labels', async () => {
    const prose = makeDocx(wrapDoc(p('Just a narrative research memo without speakers.')));
    const extracted = await extractDocxText(prose);
    expect(extracted).toEqual({
      ok: true,
      text: 'Just a narrative research memo without speakers.',
    });

    const parsed = await parseDocxTranscript(prose);
    expect(parsed).toMatchObject({ ok: false, reason: 'invalid-format' });
  });

  it('zero-pads single-digit minute fractional timestamps and normalizes >=60m fractional timestamps (#1)', async () => {
    const docx = makeDocx(
      wrapDoc(
        tbl([
          ['Time', 'Speaker', 'Transcript'],
          ['1:05.250', 'Interviewer', 'What happened first?'],
          ['1:12.500', 'Participant', 'The form timed out.'],
          ['75:05.250', 'Participant', 'An hour later it recovered.'],
        ])
      )
    );

    const extracted = await extractDocxTranscript(docx);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.text).toBe(
      '[00:01:05.250] Interviewer: What happened first?\n\n' +
        '[00:01:12.500] Participant: The form timed out.\n\n' +
        '[01:15:05.250] Participant: An hour later it recovered.'
    );
    expect(extracted.parsed).toMatchObject({
      ok: true,
      speakers: ['Interviewer', 'Participant'],
      segments: [
        { speaker: 'Interviewer', text: 'What happened first?', offsetMs: 65_250 },
        { speaker: 'Participant', text: 'The form timed out.', offsetMs: 72_500 },
        { speaker: 'Participant', text: 'An hour later it recovered.', offsetMs: 4_505_250 },
      ],
    });
    expect(extracted.xmlByteLength).toBeGreaterThan(0);

    // Confirm re-parsing the flattened text also preserves every turn boundary and offsetMs.
    const reparsed = await parseDocxTranscript(docx);
    expect(reparsed).toEqual(extracted.parsed);
  });

  it('handles adversarial trailing colon runs in linear time without ReDoS (#2)', async () => {
    const colons = ':'.repeat(40_000);
    const docx = makeDocx(
      wrapDoc(
        tbl([
          [`Speaker${colons}`, 'Transcript'],
          ['Interviewer', 'First question?'],
          ['Participant', 'Clear answer.'],
        ])
      ),
      { method: 0 }
    );
    const startedAt = Date.now();
    const parsed = await parseDocxTranscript(docx);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(parsed).toMatchObject({
      ok: true,
      segments: [
        { speaker: 'Interviewer', text: 'First question?' },
        { speaker: 'Participant', text: 'Clear answer.' },
      ],
    });
  });

  it('uses O(1) linked namespace scopes and caps excessive xmlns declarations (#3)', async () => {
    // 500 root namespaces + 500 descendant elements each adding 1 namespace stays well under the 4096 cap
    // and runs in linear time rather than O(elements * prefixes).
    const rootNs = Array.from({ length: 500 }, (_, i) => ` xmlns:p${i}="urn:ns:${i}"`).join('');
    const runs = Array.from(
      { length: 500 },
      (_, i) => `<w:r xmlns:c${i}="urn:child:${i}"><w:t>x</w:t></w:r>`
    ).join('');
    const scopedDocx = makeDocx(
      wrapDoc(`<w:p><w:r><w:t>Interviewer: </w:t></w:r>${runs}</w:p>` + p('Participant: Done.'), rootNs),
      { method: 0 }
    );
    const startedAt = Date.now();
    const parsed = await parseDocxTranscript(scopedDocx);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(parsed).toMatchObject({
      ok: true,
      speakers: ['Interviewer', 'Participant'],
    });

    // Exceeding the 4,096 document-wide xmlns declaration limit is rejected cleanly.
    const tooManyNs = Array.from({ length: 4_100 }, (_, i) => ` xmlns:z${i}="urn:over:${i}"`).join('');
    const excessiveDocx = makeDocx(wrapDoc(p('Interviewer: Hi'), tooManyNs), { method: 0 });
    expect(await extractDocxText(excessiveDocx)).toMatchObject({
      ok: false,
      reason: 'invalid-docx',
      error: expect.stringContaining('namespace'),
    });
  });

  it('skips Track Changes deleted table rows (<w:trPr><w:del/></w:trPr>) so redacted turns never leak (#4)', async () => {
    const tableXml =
      '<w:tbl>' +
      tr(['Speaker', 'Transcript']) +
      tr(['Interviewer', 'Keep this question.']) +
      '<w:tr><w:trPr><w:del w:id="7" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"/></w:trPr>' +
      tc('Participant') +
      tc('Redacted private answer.') +
      '</w:tr>' +
      tr(['Participant', 'Keep this answer.']) +
      '</w:tbl>';
    const docx = makeDocx(wrapDoc(tableXml));

    const extracted = await extractDocxTranscript(docx);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.text).not.toContain('Redacted');
    expect(extracted.parsed).toMatchObject({
      ok: true,
      segments: [
        { speaker: 'Interviewer', text: 'Keep this question.' },
        { speaker: 'Participant', text: 'Keep this answer.' },
      ],
    });
  });

  it('respects <w:gridSpan> and skips header rows preceded by merged banner/title rows (#5)', async () => {
    const mergedBanner = (text: string, span: number) =>
      `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr>${p(text)}</w:tc></w:tr>`;
    const mergedTwoOfThree =
      '<w:tr>' +
      `<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('Note: Audio paused')}</w:tc>` +
      tc('Resumed after 30s') +
      '</w:tr>';
    const tableXml =
      '<w:tbl>' +
      mergedBanner('Interview Transcript: Site A', 2) +
      tr(['受访者', '内容']) +
      tr(['Interviewer', 'How did that go?']) +
      mergedBanner('Section 2: Follow-up', 2) +
      tr(['Participant', 'Very smoothly.']) +
      mergedTwoOfThree +
      '</w:tbl>';
    const docx = makeDocx(wrapDoc(tableXml));

    const extracted = await extractDocxTranscript(docx);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.text).not.toContain('受访者');
    expect(extracted.text).not.toContain('Section 2');
    expect(extracted.text).not.toContain('Audio paused');
    expect(extracted.parsed).toMatchObject({
      ok: true,
      speakers: ['Interviewer', 'Participant'],
      segments: [
        { speaker: 'Interviewer', text: 'How did that go?' },
        { speaker: 'Participant', text: 'Very smoothly.' },
      ],
    });
  });

  it('preserves authoritative table speaker boundaries when a cell quotes a speaker-like line (#6)', async () => {
    const docx = makeDocx(
      wrapDoc(
        tbl([
          ['Time', 'Speaker', 'Transcript'],
          ['00:00:05', 'Interviewer', 'What did you write down?'],
          ['00:00:12', 'Participant', ['I wrote this down:', 'Interviewer: The exact wording.']],
        ])
      )
    );

    const extracted = await extractDocxTranscript(docx);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.parsed).toMatchObject({
      ok: true,
      speakers: ['Interviewer', 'Participant'],
      segments: [
        { speaker: 'Interviewer', text: 'What did you write down?', offsetMs: 5_000 },
        {
          speaker: 'Participant',
          text: 'I wrote this down:\nInterviewer: The exact wording.',
          offsetMs: 12_000,
        },
      ],
    });
    expect(await parseDocxTranscript(docx)).toEqual(extracted.parsed);
  });

  it('rejects ZIP data-descriptor flag mismatches between central directory and local header (#16)', async () => {
    const valid = buildZip([{ name: 'word/document.xml', data: wrapDoc(p('Interviewer: Hi')), method: 0 }]);
    const mismatched = valid.slice();
    const view = new DataView(mismatched.buffer);
    // Locate EOCD -> central directory entry -> set GP bit 3 (0x0008) on CD flags only while local flags leave it clear.
    const cdOffset = view.getUint32(mismatched.byteLength - 6, true);
    const cdFlags = view.getUint16(cdOffset + 8, true);
    view.setUint16(cdOffset + 8, cdFlags | 0x0008, true);

    expect(await extractDocxText(mismatched)).toMatchObject({
      ok: false,
      reason: 'invalid-docx',
      error: expect.stringContaining('flags'),
    });
  });

  it('exports hasOle2Magic and enforces custom maxXmlBytes budgets in streaming decompression (#17)', async () => {
    expect(hasOle2Magic(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1]))).toBe(true);
    expect(hasOle2Magic(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(hasOle2Magic(new Uint8Array([0xd0, 0xcf]))).toBe(false);

    const docx = makeDocx(
      wrapDoc(p('Interviewer: ' + 'a'.repeat(4_000)) + p('Participant: Done.')),
      { method: 8 }
    );
    const full = await extractDocxTranscript(docx);
    expect(full.ok).toBe(true);
    if (!full.ok) return;
    expect(full.xmlByteLength).toBeGreaterThan(4_000);

    const capped = await extractDocxTranscript(docx, { maxXmlBytes: 1_000 });
    expect(capped).toMatchObject({
      ok: false,
      reason: 'too-large',
      error: expect.stringContaining('remaining uncompressed size limit'),
    });
    expect(await parseDocxTranscript(docx, { maxXmlBytes: 1_000 })).toMatchObject({
      ok: false,
      reason: 'invalid-format',
    });
  });
});
