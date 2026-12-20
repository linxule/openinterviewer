// @vitest-environment node
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/mcp/route';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { MAX_ANSWER_CHARS, MAX_IMPORTED_TRANSCRIPT_CHARS } from '@/lib/conversation/types';
import { importInterviewBatch, MAX_BATCH_IMPORT_ITEMS } from '@/lib/mcp/importBatch';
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
  expect(found.$defs).toHaveProperty('ImportBatchItemInput');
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
