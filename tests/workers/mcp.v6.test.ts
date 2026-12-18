import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FollowupDraftPayload } from '../../src/lib/exploration/types';
import { researcherBridge } from '../../src/lib/mcp/bridge';
import { MAX_RESULT_BYTES } from '../../src/lib/mcp/limits';
import { executeSandbox } from '../../src/lib/mcp/sandbox';
import { hasLoneSurrogate } from '../../src/lib/stimulus/bridge';
import { clearInvocation, installInvocation, stubEnv } from '../fixtures/workerRuntime';
import { seedComparison, seedInterview, seedWorkspace, STUDY } from './marksFixtures';
import { installProviderFixture, studyProtocol } from './jobFixtures';
import { EDITOR, NOBODY, READER } from './peopleFixtures';
import { setMaintenance, sql } from './fixtures';
import { testEnv, workspaceStub } from './helpers';

beforeEach(async () => {
  await seedWorkspace();
  await seedInterview('interview-a', [{ i: 'What did you keep?' }, { p: 'The handwritten field notes.' }]);
  installInvocation(testEnv, null);
  stubEnv(Object.fromEntries(Object.entries(testEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string')));
});
afterEach(() => { clearInvocation(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('composes a real transcript, marking and memos under exactly the project role of the caller', async () => {
  const args = { studyId: STUDY, number: 1 };
  const editor = researcherBridge(EDITOR, testEnv), reader = researcherBridge(READER, testEnv);
  const words = await executeSandbox(`
    const {transcript, interview} = await oi.interviews.read(args);
    const turn = transcript.turns.find(t => t.role === "participant");
    const marked = await oi.passages.add({interviewId: interview.id, span:{turn:turn.seq,start:4,end:15},code:null});
    if (marked.status !== "added") return marked;
    const target = {kind: "passage", passageId: marked.passage.id};
    const memo = await oi.memos.add({studyId: args.studyId, target, text: "Medium matters."});
    return {text: turn.text, quote: marked.passage.text, target, memo: memo.status};
  `, args, editor);
  expect(words).toMatchObject({ result: { text: 'The handwritten field notes.', quote: 'handwritten', memo: 'added' }, stats: { oiCalls: 3 } });
  const { target } = words.result as { target: { kind: 'passage'; passageId: string } };
  expect(await reader('listMemos', { studyId: STUDY, target })).toMatchObject({ status: 'memos', memos: [{ text: 'Medium matters.' }] });
  expect(await reader('addMemo', { actor: EDITOR, studyId: STUDY, target, text: 'Not an editor' })).toMatchObject({ status: 'forbidden' });
  const outsider = researcherBridge(NOBODY, testEnv);
  expect(await outsider('readInterview', args)).toMatchObject({ status: 'not-found' });
  expect(await outsider('readStudyExport', { studyId: STUDY, artifact: 'protocol' })).toMatchObject({ status: 'not-found' });
  await expect(executeSandbox('return args[args.hidden]', { hidden: 'constructor' }, reader)).rejects.toThrow(/security/i);
  await expect(executeSandbox('while(true) {}', {}, reader)).rejects.toThrow('maxSteps');
});

it('reads actual Export v2 artifacts; a changed snapshot never supplies a continuation', async () => {
  const reader = researcherBridge(READER, testEnv);
  const read = (artifact: string, extra = {}) => reader('readStudyExport', { studyId: STUDY, artifact, ...extra });
  expect(await read('manifest')).toMatchObject({ status: 'artifact', manifest: { schema: 'openinterviewer.export-manifest.v2', complete: true, counts: { interviews: 1 }, files: expect.arrayContaining([expect.objectContaining({ name: 'transcripts.md', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })]) } });
  expect(await read('codebook')).toMatchObject({ codes: [expect.objectContaining({ label: 'Letting go' })] });
  expect(await read('protocol')).toMatchObject({ version: { revision: 1 } });
  expect(await read('comparisons')).toMatchObject({ comparisons: [] });
  expect(await read('readings')).toMatchObject({ readings: [], number: 1 });
  const slice = await read('interview', { limit: 12 });
  expect(slice).toMatchObject({ status: 'artifact', nextOffset: 12, number: 1 });
  const { snapshot, markdown } = slice as { snapshot: string; markdown: string };
  const next = await read('interview', { expectedSnapshot: snapshot, offset: 12 });
  expect(next).toMatchObject({ status: 'artifact', snapshot, nextOffset: null });
  expect(markdown + (next as {markdown: string}).markdown).toContain('The handwritten field notes.');
  const editor = researcherBridge(EDITOR, testEnv);
  expect(await editor('addMemo', { studyId: STUDY, target: { kind: 'study' }, text: 'Changes the snapshot' })).toMatchObject({ status: 'added' });
  expect(await read('interview', { expectedSnapshot: snapshot, offset: 12 })).toMatchObject({ status: 'changed' });
});

it('distinguishes open-only operations from paid operations allowed to drain, and refuses a frozen store', async () => {
  const call = researcherBridge(EDITOR, testEnv);
  const input = { studyId: STUDY, question: 'What mattered?', crossCaseId: 'missing', patternId: 'missing', idempotencyKey: 'key-0123456789abcdef' };
  await setMaintenance('draining');
  expect(await call('askStudy', input)).toMatchObject({ status: 'held' });
  expect(await call('setCollecting', { studyId: STUDY, collecting: 'paused' })).toMatchObject({ status: 'held' });
  expect(await call('draftFollowupStudy', input)).toMatchObject({ status: 'not-found' });
  await setMaintenance('frozen');
  expect(await call('draftFollowupStudy', input)).toMatchObject({ status: 'held' });
  expect(await call('requestReading', { interviewId: 'interview-a', expectedGeneration: 0, idempotencyKey: input.idempotencyKey })).toMatchObject({ status: 'held' });
  expect(await call('readInterview', { studyId: STUDY, number: 1 })).toMatchObject({ status: 'found' });
});

it('asks across full transcripts, replays a paid key, and reads or saves the answer without another provider request', async () => {
  const provider = installProviderFixture({ kind: 'success', synthesis: {
    answer: 'They kept the field notes.', findings: [], limitations: ['One interview.'],
  } });
  const editor = researcherBridge(EDITOR, testEnv), reader = researcherBridge(READER, testEnv);
  const input = { studyId: STUDY, interviewIds: ['interview-a'], question: 'What did they keep?', idempotencyKey: 'mcp-ask-1234567890' };
  expect(await reader('askStudy', input)).toMatchObject({ status: 'forbidden' });
  expect(provider.requests).toHaveLength(0);
  await sql(`CREATE TRIGGER pause_answer_save BEFORE UPDATE ON exploration_answers BEGIN SELECT RAISE(ABORT, 'temporarily unavailable'); END`);
  const unsaved = await editor('askStudy', input) as { answer: { id: string }; saveReceipt: string };
  expect(unsaved).toMatchObject({ status: 'answered', unsaved: true, saveReceipt: expect.any(String) });
  await sql('DROP TRIGGER pause_answer_save');
  expect(await editor('saveAskReceipt', { studyId: STUDY, answer: unsaved.answer })).toMatchObject({ status: 'invalid' });
  expect(await editor('saveAskReceipt', { studyId: STUDY, answer: unsaved.answer, saveReceipt: unsaved.saveReceipt }))
    .toMatchObject({ status: 'saved' });
  const asked = await editor('askStudy', input);
  expect(asked).toMatchObject({ status: 'answered', answer: { status: 'complete' } });
  const { answer } = asked as { answer: {id: string} };
  expect(await editor('askStudy', input)).toEqual(asked);
  expect(await reader('listExplorations', {studyId: STUDY})).toMatchObject({ answers: [answer] });
  expect(await reader('getExploration', {studyId: STUDY, answerId: answer.id})).toEqual({status: 'found', answer});
  expect(JSON.stringify(provider.requests[0].body)).toContain('The handwritten field notes.');
  expect(provider.requests).toHaveLength(1);
  expect(provider.unexpected).toEqual([]);
});

it('drafts a follow-up from the saved finding and uses its receipt instead of paying again', async () => {
  await seedComparison('comparison-a', STUDY, 'pattern-a');
  const provider = installProviderFixture({ kind: 'success', synthesis: {
    name: 'Following the notes', researchQuestion: 'Where do field notes go?',
    coreQuestions: ['Who keeps the notes?', 'What happens next?', 'When do they return to them?'],
  } });
  const editor = researcherBridge(EDITOR, testEnv);
  const input = {studyId: STUDY, crossCaseId: 'comparison-a', patternId: 'pattern-a', idempotencyKey: 'mcp-followup-1234567890'};
  await setMaintenance('draining');
  const draft = await editor('draftFollowupStudy', input);
  expect(draft).toMatchObject({ status: 'generated', protocol: { name: 'Following the notes', parentStudyId: STUDY } });
  expect(await editor('draftFollowupStudy', input)).toEqual(draft);
  const [receipt] = await sql<{ key_digest: string; fingerprint: string; result_json: string }>(
    "SELECT key_digest, fingerprint, result_json FROM idempotency_receipts WHERE operation_family = 'followup-draft'");
  const payload = JSON.parse(receipt.result_json) as FollowupDraftPayload;
  const completion = { actor: EDITOR, input: {
    studyId: STUDY, keyDigest: receipt.key_digest, fingerprint: receipt.fingerprint, now: Date.now(),
    outcome: { kind: 'complete' as const, ...payload },
  } };
  expect(await workspaceStub().settleFollowupDraft(completion)).toEqual({ status: 'settled' });
  await sql("DELETE FROM idempotency_receipts WHERE operation_family = 'followup-draft'");
  expect(await workspaceStub().settleFollowupDraft(completion)).toEqual({ status: 'unavailable' });
  expect(provider.requests).toHaveLength(1);
  expect(provider.unexpected).toEqual([]);
});


it('stores, slices and exports a revision-referenced stimulus on the real object while refusing unreferenced uploads as artifacts', async () => {
  const editor = researcherBridge(EDITOR, testEnv);
  const reader = researcherBridge(READER, testEnv);
  const encoder = new TextEncoder();

  expect(await editor('putStudyStimulus', { studyId: STUDY, html: '<p>a\0b</p>' })).toEqual({ status: 'invalid' });
  expect(await editor('putStudyStimulus', { studyId: STUDY, html: '<p>\udc00</p>' })).toEqual({ status: 'invalid' });
  expect(await editor('putStudyStimulus', { studyId: STUDY, html: 'x'.repeat(1_048_577) })).toEqual({ status: 'too-large' });
  expect(await editor('putStudyStimulus', { studyId: STUDY, stimulusId: 'bad id!', html: '<p>ok</p>' })).toEqual({ status: 'invalid' });

  const orphanHtml = '<p>uploaded but never referenced 🧪</p>';
  const orphanPut = await editor('putStudyStimulus', { studyId: STUDY, html: orphanHtml }) as { status: string; stimulusId: string };
  expect(orphanPut.status).toBe('stored');
  expect(await reader('readStudyStimulus', { studyId: STUDY, stimulusId: orphanPut.stimulusId })).toMatchObject({ status: 'found' });
  expect(await reader('readStudyExport', { studyId: STUDY, artifact: 'stimulus', stimulusId: orphanPut.stimulusId }))
    .toEqual({ status: 'not-found' });

  expect(await reader('putStudyStimulus', { studyId: STUDY, html: '<p>reader</p>' })).toEqual({ status: 'forbidden' });

  const html = '<!doctype html><html><body>' + ('🧪猫"\\\n').repeat(75_000) + '</body></html>';
  const put = await editor('putStudyStimulus', { studyId: STUDY, html }) as {
    status: string; stimulusId: string; sha256: string; byteLength: number;
  };
  expect(put).toMatchObject({ status: 'stored', byteLength: encoder.encode(html).byteLength, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });

  // Slices via oi.stimuli.read inside execute too (namespace alias), reassembled exactly.
  const viaAlias = await executeSandbox(`
    const first = await oi.stimuli.read({ studyId: args.studyId, stimulusId: args.stimulusId });
    if (first.status !== "found") return first;
    return { status: first.status, stimulusId: first.stimulusId, head: first.html.slice(0, 16), nextOffset: first.nextOffset };
  `, { studyId: STUDY, stimulusId: put.stimulusId }, editor);
  expect(viaAlias.result).toMatchObject({ status: 'found', stimulusId: put.stimulusId, head: html.slice(0, 16) });

  let offset = 0;
  let directJoined = '';
  for (;;) {
    const page = await reader('readStudyStimulus', { studyId: STUDY, stimulusId: put.stimulusId, offset }) as {
      status: string; html: string; nextOffset: number | null; sha256: string;
    };
    expect(page.status).toBe('found');
    expect(encoder.encode(JSON.stringify(page)).byteLength).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    expect(hasLoneSurrogate(page.html)).toBe(false);
    directJoined += page.html;
    if (page.nextOffset === null) break;
    offset = page.nextOffset;
  }
  expect(directJoined).toBe(html);

  // Unreferenced uploads stay hidden from export even after another stimulus is referenced.
  const current = await editor('readStudy', { studyId: STUDY }) as { study: { revision: number }; current: { protocol: Record<string, unknown> } };
  const protocol = {
    ...current.current.protocol,
    stimulus: { title: 'Prototype', task: 'Try it', source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256 } },
  };
  expect(await editor('saveRevision', {
    studyId: STUDY, protocol, expectedRevision: current.study.revision, idempotencyKey: 'mcp-stim-rev-0123456789',
  })).toMatchObject({ status: 'saved', revision: 2 });
  expect(await reader('readStudyExport', { studyId: STUDY, artifact: 'stimulus', stimulusId: orphanPut.stimulusId }))
    .toEqual({ status: 'not-found' });

  let exportOffset = 0;
  let exportSnapshot: string | undefined;
  let exportedHtml = '';
  for (;;) {
    const part = await reader('readStudyExport', {
      studyId: STUDY, artifact: 'stimulus', stimulusId: put.stimulusId, offset: exportOffset,
      ...(exportSnapshot ? { expectedSnapshot: exportSnapshot } : {}),
    }) as {
      status: string; snapshot?: string; html?: string; nextOffset?: number | null;
      stimulusId?: string; sha256?: string; totalChars?: number;
    };
    expect(part.status).toBe('artifact');
    expect(part.stimulusId).toBe(put.stimulusId);
    expect(part.sha256).toBe(put.sha256);
    expect(part.totalChars).toBe(html.length);
    expect(hasLoneSurrogate(part.html!)).toBe(false);
    exportSnapshot = part.snapshot!;
    exportedHtml += part.html!;
    if (part.nextOffset == null) break;
    exportOffset = part.nextOffset;
  }
  expect(exportedHtml).toBe(html);
  expect(await researcherBridge(NOBODY, testEnv)('readStudyExport', {
    studyId: STUDY, artifact: 'stimulus', stimulusId: put.stimulusId,
  })).toMatchObject({ status: 'not-found' });
});

it('runs tryStudy on the real store and budget with zero interview rows, role/maintenance rules and provider abort at deadlineMs', async () => {
  const count = async (table: string) =>
    Number((await sql<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);
  const interviewsBefore = await count('interviews');
  const sessionsBefore = await count('sessions');

  const provider = installProviderFixture({ kind: 'success', synthesis: {
    next: 'continue', text: 'Pilot: what did you keep?', asks: 'set-aside', covered: [], revisit: [], profile: [],
  } });
  const editor = researcherBridge(EDITOR, testEnv);
  const protocol = studyProtocol('gemini');
  const input = { protocol, language: 'en', turns: [], minutesSinceStart: 0 };

  expect(await researcherBridge(READER, testEnv)('tryStudy', { ...input, studyId: STUDY }))
    .toMatchObject({ status: 'forbidden' });
  expect(await editor('tryStudy', { ...input, protocol: { ...protocol, guide: [...protocol.guide, protocol.guide[0]] } }))
    .toMatchObject({ status: 'invalid' });
  expect(provider.requests).toHaveLength(0);

  expect(await editor('tryStudy', { ...input, studyId: STUDY }))
    .toMatchObject({ status: 'reply', reply: { text: 'Pilot: what did you keep?' } });
  expect(await editor('tryStudy', input)).toMatchObject({ status: 'reply' });
  expect(provider.requests).toHaveLength(2);

  await setMaintenance('draining');
  expect(await editor('tryStudy', { ...input, studyId: STUDY })).toMatchObject({ status: 'reply' });
  await setMaintenance('frozen');
  expect(await editor('tryStudy', { ...input, studyId: STUDY })).toMatchObject({ status: 'held' });
  expect(provider.requests).toHaveLength(3);

  expect(await count('interviews')).toBe(interviewsBefore);
  expect(await count('sessions')).toBe(sessionsBefore);
  expect(await count('budget_windows')).toBeGreaterThan(0);
  expect(provider.unexpected).toEqual([]);

  await setMaintenance('open');
  vi.restoreAllMocks();
  const hung = installProviderFixture({ kind: 'hang' });
  const startedAt = Date.now();
  expect(await editor('tryStudy', { ...input, studyId: STUDY }, { deadlineMs: 150 })).toEqual({ status: 'timeout' });
  expect(Date.now() - startedAt).toBeLessThan(5_000);
  expect(hung.requests).toHaveLength(1);
  expect(hung.unexpected).toEqual([]);
});
