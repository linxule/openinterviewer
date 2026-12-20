// @vitest-environment node
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/mcp/route';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { MAX_ANSWER_CHARS, MAX_IMPORTED_TRANSCRIPT_CHARS } from '@/lib/conversation/types';
import { createZipStream } from '@/lib/export/zipStream';
import { MAX_DOCX_BYTES } from '@/lib/import/docx';
import { importInterviewBatch, MAX_BATCH_DOCX_XML_BYTES, MAX_BATCH_IMPORT_ITEMS } from '@/lib/mcp/importBatch';
import { MAX_RESULT_BYTES } from '@/lib/mcp/limits';
import { resolveResearcherActor } from '@/lib/researcherActor';
import { hasLoneSurrogate } from '@/lib/stimulus/bridge';
import type { ImportInterviewInput, ImportInterviewReply, InterviewListItem } from '@/lib/storage/methods';
import {
  ADA,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  ORIGIN,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';

const ws = scriptedWorkspace();
let jwks: Awaited<ReturnType<typeof createDevAccessJwks>>;
let bearer: string;

beforeAll(async () => {
  jwks = await createDevAccessJwks();
  bearer = 'Bearer ' + await jwks.mintEmailAssertion(ADA.email);
});

function install(overrides: Record<string, string | undefined> = {}) {
  stubEnv({ ...cloudflareEnv(), ...overrides });
  const clean = { ...cloudflareEnv({ ...jwks.env, ...overrides }), WORKSPACE_STORE: ws.namespace, ANALYSIS_QUEUE: analysisQueue };
  installInvocation(
    withActorVerifier(clean, (request, _env, options) =>
      resolveResearcherActor(request, clean, { ...options, keySetFor: () => jwks.keySet })),
    null,
  );
}

beforeEach(() => {
  ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
  install();
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function req(value: unknown) {
  return new Request(ORIGIN + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: bearer },
    body: JSON.stringify(value),
  });
}

const rpc = (method: string, params = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });

async function tool(name: string, args = {}) {
  const res = await POST(req(rpc('tools/call', { name, arguments: args })));
  const { result } = await res.json();
  expect(result.isError).toBeUndefined();
  return result.content[0].text as string;
}

const call = async (operation: string, input = {}) => JSON.parse(await tool('call_operation', { operation, input }));

function makeInterviewItem(studyId: string, num: number, sourceLabel: string | null): InterviewListItem {
  return {
    id: `iv-${num}`,
    studyId,
    number: num,
    ended: null,
    imported: { at: 1_700_000_000_000, by: 'person-1', conductedAt: null, sourceLabel },
    completedAt: 1_700_000_000_000,
  };
}

const SAMPLE_VTT = [
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:04.000',
  '<v Alice>Welcome, thanks for joining.</v>',
  '',
  '00:00:05.500 --> 00:00:10.000',
  '<v Bob>Happy to be here.</v>',
  '',
  '00:00:10.500 --> 00:00:14.000',
  '<v Bob>We keep field notes in paper binders.</v>',
].join('\n');

const SAMPLE_MD_RECOGNIZED = [
  'Interviewer: How do you organize interviews?',
  '',
  'Participant: We tag every transcript by site and date.',
].join('\n');

const SAMPLE_JSON_DIARIZED = JSON.stringify({
  sourceLabel: 'Zoom recording P04',
  turns: [
    { speaker: 'Moderator', text: 'What broke first?', offsetMs: 1200 },
    { speaker: 'Respondent', text: 'The manual export step.', offsetMs: 5400 },
  ],
});

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function wordParagraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function wordTable(rows: string[][]): string {
  return `<w:tbl>${rows
    .map((cells) => `<w:tr>${cells.map((cell) => `<w:tc>${wordParagraph(cell)}</w:tc>`).join('')}</w:tr>`)
    .join('')}</w:tbl>`;
}

async function buildDocxBase64(bodyXml: string): Promise<string> {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="${WORD_NS}"><w:body>${bodyXml}</w:body></w:document>`;
  const zip = createZipStream();
  const bytesPromise = (async () => {
    const chunks: Uint8Array[] = [];
    const reader = zip.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    let total = 0;
    for (const chunk of chunks) total += chunk.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  })();
  await zip.addFile('word/document.xml', xml);
  await zip.finish();
  return Buffer.from(await bytesPromise).toString('base64');
}

it('discovers importInterviews via search({ query: "importBatch" }) with storage-only metadata and resolved schemas', async () => {
  const found = JSON.parse(await tool('search', { query: 'importBatch' }));
  expect(found.operations).toHaveLength(1);
  const [op] = found.operations;
  expect(op).toMatchObject({
    name: 'importInterviews',
    alias: 'oi.interviews.importBatch',
    category: 'interviews',
    method: 'importBatch',
    requiredRole: 'write',
    writes: true,
    paid: false,
  });
  expect(op.inputSchema.required).toEqual(expect.arrayContaining(['studyId', 'items']));
  expect(op.description).toContain('docxBase64');
  expect(found.$defs).toHaveProperty('ImportBatchItemInput');
  expect(found.$defs.ImportBatchItemInput.properties).toHaveProperty('docxBase64', { type: 'string' });
  expect(found.$defs).toHaveProperty('ImportBatchItemError');
  expect(found.$defs).toHaveProperty('ImportBatchItemResult');
});

it('imports raw VTT, recognized-role Markdown (no speakerMapping), diarized JSON (inherited sourceLabel), and structured turns', async () => {
  const seen = new Map<string, InterviewListItem>();
  const recorded: ImportInterviewInput[] = [];
  let nextNum = 1;
  const handleImport = (input: ImportInterviewInput): ImportInterviewReply => {
    recorded.push(input);
    const existing = seen.get(input.idempotencyKey);
    if (existing) return { status: 'imported', interview: existing, replayed: true };
    const created = makeInterviewItem(input.studyId, nextNum++, input.sourceLabel ?? null);
    seen.set(input.idempotencyKey, created);
    return { status: 'imported', interview: created, replayed: false };
  };
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    importInterview: handleImport,
    importInterviewV8: handleImport,
  });

  const batchInput = {
    studyId: 'study-1',
    language: 'en',
    items: [
      {
        idempotencyKey: 'batch-vtt-1',
        sourceLabel: 'zoom-01.vtt',
        conductedAt: 1_700_000_000_000,
        text: SAMPLE_VTT,
        speakerMapping: { Alice: 'interviewer', Bob: 'participant' },
      },
      {
        idempotencyKey: 'batch-md-2',
        text: SAMPLE_MD_RECOGNIZED,
      },
      {
        idempotencyKey: 'batch-json-3',
        text: SAMPLE_JSON_DIARIZED,
      },
      {
        idempotencyKey: 'batch-turns-4',
        language: 'fr',
        sourceLabel: 'field-04',
        turns: [
          { role: 'interviewer', text: 'Bonjour ?', speaker: 'Enquêteur' },
          { role: 'participant', text: 'Merci beaucoup.', speaker: 'Participant', offsetMs: 2500 },
        ],
      },
    ],
  };

  const first = await call('importInterviews', batchInput);
  expect(first).toMatchObject({
    status: 'completed',
    importedCount: 4,
    replayedCount: 0,
    failedCount: 0,
  });
  expect(first.results).toHaveLength(4);
  expect(first.results.map((r: { status: string; replayed: boolean }) => [r.status, r.replayed])).toEqual([
    ['imported', false],
    ['imported', false],
    ['imported', false],
    ['imported', false],
  ]);

  expect(recorded).toHaveLength(4);
  expect(ws.methods()).toEqual(['readiness', 'importInterviewV8', 'importInterview', 'importInterviewV8', 'importInterviewV8']);
  expect(recorded[0]).toMatchObject({
    actor: ADA,
    studyId: 'study-1',
    idempotencyKey: 'batch-vtt-1',
    language: 'en',
    conductedAt: 1_700_000_000_000,
    sourceLabel: 'zoom-01.vtt',
    turns: [
      { role: 'interviewer', speaker: 'Alice', text: 'Welcome, thanks for joining.', offsetMs: 1000 },
      { role: 'participant', speaker: 'Bob', text: 'Happy to be here. We keep field notes in paper binders.', offsetMs: 5500 },
    ],
  });
  expect(recorded[1]).toMatchObject({
    idempotencyKey: 'batch-md-2',
    language: 'en',
    sourceLabel: null,
    turns: [
      { role: 'interviewer', speaker: 'Interviewer', text: 'How do you organize interviews?' },
      { role: 'participant', speaker: 'Participant', text: 'We tag every transcript by site and date.' },
    ],
  });
  expect(recorded[2]).toMatchObject({
    idempotencyKey: 'batch-json-3',
    sourceLabel: 'Zoom recording P04',
    turns: [
      { role: 'interviewer', speaker: 'Moderator', text: 'What broke first?', offsetMs: 1200 },
      { role: 'participant', speaker: 'Respondent', text: 'The manual export step.', offsetMs: 5400 },
    ],
  });
  expect(recorded[3]).toMatchObject({
    idempotencyKey: 'batch-turns-4',
    language: 'fr',
    sourceLabel: 'field-04',
    turns: [
      { role: 'interviewer', speaker: 'Enquêteur', text: 'Bonjour ?' },
      { role: 'participant', speaker: 'Participant', text: 'Merci beaucoup.', offsetMs: 2500 },
    ],
  });

  // Replay idempotency reports replayedCount accurately.
  const replay = await call('importInterviews', batchInput);
  expect(replay).toMatchObject({
    status: 'completed',
    importedCount: 4,
    replayedCount: 4,
    failedCount: 0,
  });
});

it('validates the whole batch upfront with zero DO writes on unmapped speakers, duplicates, and malformed items', async () => {
  scriptMethod(ws, 'importInterview', () => {
    throw new Error('Must not write when upfront validation fails');
  });

  // Item 0 is valid; item 1 has opaque "Speaker 2" -> 0 writes, returns detectedSpeakers + unmappedSpeakers.
  const unmapped = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'ok-1', text: SAMPLE_MD_RECOGNIZED },
      {
        idempotencyKey: 'opaque-2',
        sourceLabel: 'interview-2.md',
        text: 'Interviewer: Ready?\n\nSpeaker 2: Yes, ready.',
      },
    ],
  });
  expect(unmapped).toEqual({
    status: 'invalid-items',
    errors: [
      {
        index: 1,
        idempotencyKey: 'opaque-2',
        sourceLabel: 'interview-2.md',
        reason: 'unmapped-speaker',
        error: expect.stringContaining('Speaker 2'),
        detectedSpeakers: ['Interviewer', 'Speaker 2'],
        unmappedSpeakers: ['Speaker 2'],
      },
    ],
  });

  // Duplicate keys within one batch (after trimming) and multiple distinct errors collected together.
  const multiError = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'dup-key', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: ' dup-key ', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'empty-text', text: '   ' },
      { idempotencyKey: 'both-modes', text: SAMPLE_MD_RECOGNIZED, turns: [{ role: 'participant', text: 'Hi' }] },
      { idempotencyKey: 'no-participant', turns: [{ role: 'interviewer', text: 'Only interviewer' }] },
      { idempotencyKey: 'turn-long', turns: [{ role: 'participant', text: 'a'.repeat(MAX_ANSWER_CHARS + 1) }] },
      {
        idempotencyKey: 'transcript-long',
        turns: Array.from({ length: Math.floor(MAX_IMPORTED_TRANSCRIPT_CHARS / MAX_ANSWER_CHARS) + 1 }, () => ({
          role: 'participant',
          text: 'a'.repeat(MAX_ANSWER_CHARS),
        })),
      },
      { idempotencyKey: 'bad-lang', language: 'xx', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'json-surrogate', text: '{"turns":[{"role":"participant","text":"bad \\uD800 surrogate"}]}' },
    ],
  });
  expect(multiError.status).toBe('invalid-items');
  expect(multiError.errors.map((e: { index: number; reason: string }) => [e.index, e.reason])).toEqual([
    [1, 'duplicate-key'],
    [2, 'empty'],
    [3, 'invalid-item'],
    [4, 'no-participant-turns'],
    [5, 'turn-too-long'],
    [6, 'transcript-too-long'],
    [7, 'invalid-item'],
    [8, 'invalid-item'],
  ]);

  // Top-level structural errors return { status: 'invalid' }.
  expect(await call('importInterviews', { studyId: '', items: [{ idempotencyKey: 'k', text: SAMPLE_MD_RECOGNIZED }] })).toEqual({ status: 'invalid' });
  expect(await call('importInterviews', { studyId: 'study-1', items: [] })).toEqual({ status: 'invalid' });
  expect(
    await call('importInterviews', {
      studyId: 'study-1',
      language: 'en',
      items: Array.from({ length: MAX_BATCH_IMPORT_ITEMS + 1 }, (_, i) => ({
        idempotencyKey: `k-${i}`,
        text: SAMPLE_MD_RECOGNIZED,
      })),
    }),
  ).toEqual({ status: 'invalid' });

  expect(ws.methods()).not.toContain('importInterview');
});

it('runs via execute alias oi.interviews.importBatch with paidCalls === 0 and never triggers requestReading', async () => {
  scriptMethod(ws, 'importInterview', (input: ImportInterviewInput) => ({
    status: 'imported',
    interview: makeInterviewItem(input.studyId, 1, input.sourceLabel ?? null),
    replayed: false,
  }));

  const exec = JSON.parse(
    await tool('execute', {
      code: 'return await oi.interviews.importBatch(args);',
      args: {
        studyId: 'study-1',
        language: 'en',
        items: [{ idempotencyKey: 'exec-batch-1', text: SAMPLE_MD_RECOGNIZED }],
      },
    }),
  );
  expect(exec.result).toMatchObject({ status: 'completed', importedCount: 1, replayedCount: 0, failedCount: 0 });
  expect(exec.stats).toMatchObject({ oiCalls: 1, paidCalls: 0 });
  expect(ws.methods()).toEqual(['readiness', 'importInterview']);
});

it('returns index-0 refusals directly, continues past mid-batch key-reused, and stops on mid-batch store failure or abort', async () => {
  // Index-0 refusal returns directly without attempting item 1.
  for (const refusal of [
    { status: 'forbidden' as const },
    { status: 'not-found' as const },
    { status: 'held' as const, reason: 'maintenance' as const },
    { status: 'unavailable' as const },
  ]) {
    ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
    scriptMethod(ws, 'importInterview', () => refusal);
    expect(
      await call('importInterviews', {
        studyId: 'study-1',
        language: 'en',
        items: [
          { idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED },
          { idempotencyKey: 'k1', text: SAMPLE_MD_RECOGNIZED },
        ],
      }),
    ).toEqual(refusal);
    expect(ws.inputs('importInterview')).toHaveLength(1);
  }

  // Mid-batch key-reused continues to item 2.
  ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
  let step = 0;
  scriptMethod(ws, 'importInterview', (input: ImportInterviewInput): ImportInterviewReply => {
    step += 1;
    if (step === 2) return { status: 'key-reused' };
    return { status: 'imported', interview: makeInterviewItem(input.studyId, step, null), replayed: false };
  });
  const reused = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'k1', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'k2', text: SAMPLE_MD_RECOGNIZED },
    ],
  });
  expect(reused).toMatchObject({
    status: 'completed',
    importedCount: 2,
    replayedCount: 0,
    failedCount: 1,
    results: [
      { index: 0, idempotencyKey: 'k0', status: 'imported' },
      { index: 1, idempotencyKey: 'k1', status: 'key-reused' },
      { index: 2, idempotencyKey: 'k2', status: 'imported' },
    ],
  });

  // Mid-batch unavailable records failure and marks remaining items skipped without further DO calls.
  ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
  let callNum = 0;
  scriptMethod(ws, 'importInterview', (input: ImportInterviewInput): ImportInterviewReply => {
    callNum += 1;
    if (callNum === 2) return { status: 'unavailable' };
    return { status: 'imported', interview: makeInterviewItem(input.studyId, callNum, null), replayed: false };
  });
  const halted = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'k1', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'k2', text: SAMPLE_MD_RECOGNIZED },
    ],
  });
  expect(halted).toMatchObject({
    status: 'completed',
    importedCount: 1,
    replayedCount: 0,
    failedCount: 2,
    results: [
      { index: 0, idempotencyKey: 'k0', status: 'imported' },
      { index: 1, idempotencyKey: 'k1', status: 'unavailable' },
      { index: 2, idempotencyKey: 'k2', status: 'skipped' },
    ],
  });
  expect(ws.inputs('importInterview')).toHaveLength(2);

  // Mid-batch abort after item 0 marks remaining items skipped.
  const controller = new AbortController();
  const seenKeys: string[] = [];
  const abortedReply = await importInterviewBatch(
    {
      importInterview: async (input) => {
        seenKeys.push(input.idempotencyKey);
        controller.abort();
        return { status: 'imported', interview: makeInterviewItem(input.studyId, 1, null), replayed: false };
      },
    },
    ADA,
    {
      studyId: 'study-1',
      language: 'en',
      items: [
        { idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED },
        { idempotencyKey: 'k1', text: SAMPLE_MD_RECOGNIZED },
      ],
    },
    { signal: controller.signal },
  );
  expect(seenKeys).toEqual(['k0']);
  expect(abortedReply).toMatchObject({
    status: 'completed',
    importedCount: 1,
    replayedCount: 0,
    failedCount: 1,
    results: [
      { index: 0, idempotencyKey: 'k0', status: 'imported' },
      { index: 1, idempotencyKey: 'k1', status: 'skipped' },
    ],
  });
});

it('enforces deployment readiness and maintenance open-only gating on importInterviews', async () => {
  ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'draining' }) });
  expect(
    await call('importInterviews', {
      studyId: 'study-1',
      language: 'en',
      items: [{ idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED }],
    }),
  ).toEqual({ status: 'held', reason: 'maintenance' });
  expect(ws.methods()).toEqual(['readiness']);

  install({ CF_AI_GATEWAY_TOKEN: undefined });
  ws.reset();
  expect(
    await call('importInterviews', {
      studyId: 'study-1',
      language: 'en',
      items: [{ idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED }],
    }),
  ).toEqual({ status: 'unavailable', code: 'DEPLOYMENT_NOT_READY' });
  expect(ws.calls).toHaveLength(0);
});

it('skips item 0 without writing when signal is already aborted or deadline has already expired', async () => {
  const writes: string[] = [];
  const methods = {
    importInterview: async (input: ImportInterviewInput) => {
      writes.push(input.idempotencyKey);
      return { status: 'imported' as const, interview: makeInterviewItem(input.studyId, 1, null), replayed: false };
    },
  };
  const payload = {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'k0', text: SAMPLE_MD_RECOGNIZED },
      { idempotencyKey: 'k1', text: SAMPLE_MD_RECOGNIZED },
    ],
  };

  const aborted = new AbortController();
  aborted.abort();
  expect(await importInterviewBatch(methods, ADA, payload, { signal: aborted.signal })).toEqual({
    status: 'completed',
    importedCount: 0,
    replayedCount: 0,
    failedCount: 2,
    results: [
      { index: 0, idempotencyKey: 'k0', status: 'skipped' },
      { index: 1, idempotencyKey: 'k1', status: 'skipped' },
    ],
  });

  expect(await importInterviewBatch(methods, ADA, payload, { deadlineAt: Date.now() })).toEqual({
    status: 'completed',
    importedCount: 0,
    replayedCount: 0,
    failedCount: 2,
    results: [
      { index: 0, idempotencyKey: 'k0', status: 'skipped' },
      { index: 1, idempotencyKey: 'k1', status: 'skipped' },
    ],
  });
  expect(writes).toEqual([]);
});

it('bounds invalid-items speaker diagnostics surrogate-safely so adversarial batches stay within MAX_RESULT_BYTES', async () => {
  scriptMethod(ws, 'importInterview', () => {
    throw new Error('Must not write');
  });

  // Single item with a 90 KiB speaker label containing an emoji across code unit 200.
  const hugeSpeaker = 'x'.repeat(199) + '🧪' + 'z'.repeat(90_000);
  const singleText = await tool('call_operation', {
    operation: 'importInterviews',
    input: {
      studyId: 'study-1',
      language: 'en',
      items: [
        {
          idempotencyKey: 'huge-speaker',
          text: JSON.stringify({ turns: [{ speaker: hugeSpeaker, text: 'hello' }] }),
        },
      ],
    },
  });
  expect(Buffer.byteLength(singleText, 'utf8')).toBeLessThanOrEqual(MAX_RESULT_BYTES);
  const singleParsed = JSON.parse(singleText);
  expect(singleParsed.status).toBe('invalid-items');
  expect(singleParsed.errors[0].unmappedSpeakers[0]).toBe('x'.repeat(199));
  expect(hasLoneSurrogate(singleParsed.errors[0].unmappedSpeakers[0])).toBe(false);

  // 50 items each with 40 distinct 200-char CJK speaker labels (unbounded would be >2 MiB).
  const manySpeakersText = JSON.stringify({
    turns: Array.from({ length: 40 }, (_, s) => ({
      speaker: `猫${String(s).padStart(2, '0')}${'语'.repeat(197)}`,
      text: 'ok',
    })),
  });
  const batchText = await tool('call_operation', {
    operation: 'importInterviews',
    input: {
      studyId: 'study-1',
      language: 'en',
      items: Array.from({ length: MAX_BATCH_IMPORT_ITEMS }, (_, i) => ({
        idempotencyKey: `many-${i}`,
        text: manySpeakersText,
      })),
    },
  });
  expect(Buffer.byteLength(batchText, 'utf8')).toBeLessThanOrEqual(MAX_RESULT_BYTES);
  const batchParsed = JSON.parse(batchText);
  expect(batchParsed.status).toBe('invalid-items');
  expect(batchParsed.errors).toHaveLength(MAX_BATCH_IMPORT_ITEMS);
  for (const entry of batchParsed.errors) {
    expect(entry.reason).toBe('unmapped-speaker');
    if (entry.detectedSpeakers) expect(entry.detectedSpeakers.length).toBeLessThanOrEqual(32);
    if (entry.unmappedSpeakers) expect(entry.unmappedSpeakers.length).toBeLessThanOrEqual(32);
  }
  expect(ws.methods()).not.toContain('importInterview');
});

it('imports docxBase64 batches including timed 3-column Word speaker tables (routing offsets via importInterviewV8) and replays cleanly', async () => {
  const seen = new Map<string, InterviewListItem>();
  const recorded: ImportInterviewInput[] = [];
  let nextNum = 1;
  const handleImport = (input: ImportInterviewInput): ImportInterviewReply => {
    recorded.push(input);
    const existing = seen.get(input.idempotencyKey);
    if (existing) return { status: 'imported', interview: existing, replayed: true };
    const created = makeInterviewItem(input.studyId, nextNum++, input.sourceLabel ?? null);
    seen.set(input.idempotencyKey, created);
    return { status: 'imported', interview: created, replayed: false };
  };
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    importInterview: handleImport,
    importInterviewV8: handleImport,
  });

  const timedTableDocx = await buildDocxBase64(
    wordTable([
      ['Time', 'Speaker', 'Transcript'],
      ['00:00:03', 'Dr. Lin', 'Walk me through your filing routine.'],
      ['00:00:11', 'Jordan', 'I keep dated binders beside my monitor.'],
      ['00:00:15', 'Jordan', 'Digital folders are harder to scan at a glance.'],
    ]),
  );
  const paragraphDocx = await buildDocxBase64(
    wordParagraph('Interviewer: What stays on paper?')
    + wordParagraph('Participant: Anything I need during live calls.'),
  );

  const batchInput = {
    studyId: 'study-1',
    language: 'en',
    items: [
      {
        idempotencyKey: 'docx-table-1',
        sourceLabel: 'interview-jordan.docx',
        conductedAt: 1_700_000_123_000,
        docxBase64: timedTableDocx,
        speakerMapping: { 'Dr. Lin': 'interviewer', Jordan: 'participant' },
      },
      {
        idempotencyKey: 'docx-para-2',
        sourceLabel: 'interview-para.docx',
        docxBase64: paragraphDocx,
      },
    ],
  };

  const first = await call('importInterviews', batchInput);
  expect(first).toMatchObject({
    status: 'completed',
    importedCount: 2,
    replayedCount: 0,
    failedCount: 0,
  });
  expect(ws.methods()).toEqual(['readiness', 'importInterviewV8', 'importInterview']);
  expect(recorded[0]).toMatchObject({
    actor: ADA,
    studyId: 'study-1',
    idempotencyKey: 'docx-table-1',
    language: 'en',
    conductedAt: 1_700_000_123_000,
    sourceLabel: 'interview-jordan.docx',
    turns: [
      { role: 'interviewer', speaker: 'Dr. Lin', text: 'Walk me through your filing routine.', offsetMs: 3000 },
      {
        role: 'participant',
        speaker: 'Jordan',
        text: 'I keep dated binders beside my monitor.\n\nDigital folders are harder to scan at a glance.',
        offsetMs: 11000,
      },
    ],
  });
  expect(recorded[1]).toMatchObject({
    idempotencyKey: 'docx-para-2',
    sourceLabel: 'interview-para.docx',
    turns: [
      { role: 'interviewer', speaker: 'Interviewer', text: 'What stays on paper?' },
      { role: 'participant', speaker: 'Participant', text: 'Anything I need during live calls.' },
    ],
  });

  const replay = await call('importInterviews', batchInput);
  expect(replay).toMatchObject({
    status: 'completed',
    importedCount: 2,
    replayedCount: 2,
    failedCount: 0,
  });
});

it('rejects opaque docxBase64 speakers, bad base64, corrupt docx, oversize docx, and conflicting fields upfront with zero DO writes', async () => {
  const mustNotWrite = () => {
    throw new Error('Must not write when docx upfront validation fails');
  };
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    importInterview: mustNotWrite,
    importInterviewV8: mustNotWrite,
  });

  const validDocx = await buildDocxBase64(
    wordParagraph('Interviewer: Ready?') + wordParagraph('Participant: Ready.'),
  );
  const opaqueDocx = await buildDocxBase64(
    wordTable([
      ['Speaker', 'Transcript'],
      ['Interviewer', 'What changed last quarter?'],
      ['Speaker 2', 'We switched to weekly debriefs.'],
    ]),
  );

  // Opaque speaker in .docx fails upfront with detectedSpeakers + unmappedSpeakers and zero DO writes.
  const unmapped = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'docx-ok-0', docxBase64: validDocx },
      { idempotencyKey: 'docx-opaque-1', sourceLabel: 'site-b.docx', docxBase64: opaqueDocx },
    ],
  });
  expect(unmapped).toEqual({
    status: 'invalid-items',
    errors: [
      {
        index: 1,
        idempotencyKey: 'docx-opaque-1',
        sourceLabel: 'site-b.docx',
        reason: 'unmapped-speaker',
        error: expect.stringContaining('Speaker 2'),
        detectedSpeakers: ['Interviewer', 'Speaker 2'],
        unmappedSpeakers: ['Speaker 2'],
      },
    ],
  });

  // Invalid base64, corrupt .docx, empty .docx, mutually exclusive payload combos, and formatHint on docxBase64.
  const corruptZipBase64 = Buffer.from('not a real zip archive at all', 'utf8').toString('base64');
  const invalidBatch = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'b64-space', docxBase64: 'Zm9v YmFy' },
      { idempotencyKey: 'b64-newline', docxBase64: 'Zm9v\n' },
      { idempotencyKey: 'b64-bad-char', docxBase64: 'Zm9!' },
      { idempotencyKey: 'b64-bad-len', docxBase64: 'Zm9' },
      { idempotencyKey: 'b64-noncanonical-pad2', docxBase64: 'Zh==' },
      { idempotencyKey: 'b64-noncanonical-pad1', docxBase64: 'Zm9=' },
      { idempotencyKey: 'b64-mid-pad', docxBase64: 'A=A=' },
      { idempotencyKey: 'b64-empty', docxBase64: '' },
      { idempotencyKey: 'corrupt-docx', docxBase64: corruptZipBase64 },
      { idempotencyKey: 'text-and-docx', text: SAMPLE_MD_RECOGNIZED, docxBase64: validDocx },
      { idempotencyKey: 'turns-and-docx', turns: [{ role: 'participant', text: 'Hi' }], docxBase64: validDocx },
      { idempotencyKey: 'none-provided' },
      { idempotencyKey: 'docx-with-hint', docxBase64: validDocx, formatHint: 'markdown' },
    ],
  });
  expect(invalidBatch.status).toBe('invalid-items');
  expect(invalidBatch.errors.map((e: { index: number; reason: string }) => [e.index, e.reason])).toEqual([
    [0, 'invalid-item'],
    [1, 'invalid-item'],
    [2, 'invalid-item'],
    [3, 'invalid-item'],
    [4, 'invalid-item'],
    [5, 'invalid-item'],
    [6, 'invalid-item'],
    [7, 'empty'],
    [8, 'invalid-format'],
    [9, 'invalid-item'],
    [10, 'invalid-item'],
    [11, 'invalid-item'],
    [12, 'invalid-item'],
  ]);

  // Direct call verifies MAX_DOCX_BYTES pre-check fails fast without allocating oversized buffers
  // (both string lengths above MAX_DOCX_BASE64_CHARS and exact-length strings decoding to MAX_DOCX_BYTES + 1).
  const maxBase64Chars = Math.ceil(MAX_DOCX_BYTES / 3) * 4;
  const writes: string[] = [];
  const oversize = await importInterviewBatch(
    {
      importInterview: async (input) => {
        writes.push(input.idempotencyKey);
        return { status: 'imported', interview: makeInterviewItem(input.studyId, 1, null), replayed: false };
      },
    },
    ADA,
    {
      studyId: 'study-1',
      language: 'en',
      items: [
        { idempotencyKey: 'too-long-str', docxBase64: 'A'.repeat(maxBase64Chars + 4) },
        { idempotencyKey: 'too-many-bytes-pad1', docxBase64: 'A'.repeat(maxBase64Chars - 1) + '=' },
        { idempotencyKey: 'too-many-bytes-pad0', docxBase64: 'A'.repeat(maxBase64Chars) },
      ],
    },
  );
  expect(oversize).toEqual({
    status: 'invalid-items',
    errors: [
      {
        index: 0,
        idempotencyKey: 'too-long-str',
        sourceLabel: null,
        reason: 'invalid-format',
        error: expect.stringContaining('4 MiB'),
      },
      {
        index: 1,
        idempotencyKey: 'too-many-bytes-pad1',
        sourceLabel: null,
        reason: 'invalid-format',
        error: expect.stringContaining('4 MiB'),
      },
      {
        index: 2,
        idempotencyKey: 'too-many-bytes-pad0',
        sourceLabel: null,
        reason: 'invalid-format',
        error: expect.stringContaining('4 MiB'),
      },
    ],
  });
  expect(writes).toEqual([]);
  expect(ws.methods()).not.toContain('importInterview');
  expect(ws.methods()).not.toContain('importInterviewV8');
});

it('enforces the aggregate 16 MiB batch docx XML cap and stops upfront validation when aborted or past deadline (#13)', async () => {
  const writes: string[] = [];
  const methods = {
    importInterview: async (input: ImportInterviewInput): Promise<ImportInterviewReply> => {
      writes.push(input.idempotencyKey);
      return { status: 'imported', interview: makeInterviewItem(input.studyId, 1, null), replayed: false };
    },
  };

  // Three highly-compressible deflated .docx files (~6 MiB uncompressed XML each -> 18 MiB > 16 MiB batch budget).
  // Each file is under the 8 MiB single-file limit, so item 2 must fail on the aggregate batch budget.
  expect(MAX_BATCH_DOCX_XML_BYTES).toBe(16 * 1024 * 1024);
  const sixMibPadding = ' '.repeat(6 * 1024 * 1024);
  const sixMibDocxBase64 = await buildDocxBase64(
    wordParagraph('Interviewer: Short question?')
    + wordParagraph('Participant: Short answer.')
    + `<!--${sixMibPadding}-->`,
  );

  const overBudget = await importInterviewBatch(methods, ADA, {
    studyId: 'study-1',
    language: 'en',
    items: [
      { idempotencyKey: 'xml-budget-0', docxBase64: sixMibDocxBase64 },
      { idempotencyKey: 'xml-budget-1', docxBase64: sixMibDocxBase64 },
      { idempotencyKey: 'xml-budget-2', docxBase64: sixMibDocxBase64 },
    ],
  });
  expect(overBudget).toEqual({
    status: 'invalid-items',
    errors: [
      {
        index: 2,
        idempotencyKey: 'xml-budget-2',
        sourceLabel: null,
        reason: 'invalid-format',
        error: expect.stringContaining('uncompressed size limit'),
      },
    ],
  });
  expect(writes).toEqual([]);

  // Already-aborted signal skips upfront docx decompression/validation immediately without returning invalid-items
  // even when later items contain corrupt base64.
  const aborted = new AbortController();
  aborted.abort();
  const skippedCorrupt = await importInterviewBatch(
    methods,
    ADA,
    {
      studyId: 'study-1',
      language: 'en',
      items: [
        { idempotencyKey: 'aborted-0', docxBase64: 'not valid base64!!!' },
        { idempotencyKey: 'aborted-1', docxBase64: 'also invalid!!!' },
      ],
    },
    { signal: aborted.signal },
  );
  expect(skippedCorrupt).toEqual({
    status: 'completed',
    importedCount: 0,
    replayedCount: 0,
    failedCount: 2,
    results: [
      { index: 0, idempotencyKey: 'aborted-0', status: 'skipped' },
      { index: 1, idempotencyKey: 'aborted-1', status: 'skipped' },
    ],
  });
  expect(writes).toEqual([]);
});

it('preserves authoritative table speaker boundaries when a docxBase64 cell quotes a speaker-like line (#6)', async () => {
  const recorded: ImportInterviewInput[] = [];
  const handleImport = (input: ImportInterviewInput): ImportInterviewReply => {
    recorded.push(input);
    return { status: 'imported', interview: makeInterviewItem(input.studyId, 1, input.sourceLabel ?? null), replayed: false };
  };
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    importInterview: handleImport,
    importInterviewV8: handleImport,
  });

  const quotedLineDocx = await buildDocxBase64(
    '<w:tbl>'
    + '<w:tr><w:tc>' + wordParagraph('Time') + '</w:tc><w:tc>' + wordParagraph('Speaker') + '</w:tc><w:tc>' + wordParagraph('Transcript') + '</w:tc></w:tr>'
    + '<w:tr><w:tc>' + wordParagraph('1:05.250') + '</w:tc><w:tc>' + wordParagraph('Interviewer') + '</w:tc><w:tc>' + wordParagraph('What did you write?') + '</w:tc></w:tr>'
    + '<w:tr><w:tc>' + wordParagraph('1:12.500') + '</w:tc><w:tc>' + wordParagraph('Participant') + '</w:tc><w:tc>' + wordParagraph('I wrote this down:') + wordParagraph('Interviewer: The exact wording.') + '</w:tc></w:tr>'
    + '</w:tbl>',
  );

  const reply = await call('importInterviews', {
    studyId: 'study-1',
    language: 'en',
    items: [{ idempotencyKey: 'docx-quoted-speaker', docxBase64: quotedLineDocx }],
  });
  expect(reply).toMatchObject({ status: 'completed', importedCount: 1, failedCount: 0 });
  expect(recorded[0].turns).toEqual([
    { role: 'interviewer', speaker: 'Interviewer', text: 'What did you write?', offsetMs: 65_250 },
    {
      role: 'participant',
      speaker: 'Participant',
      text: 'I wrote this down:\nInterviewer: The exact wording.',
      offsetMs: 72_500,
    },
  ]);
});
