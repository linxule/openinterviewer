import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runDurableObjectAlarm } from 'cloudflare:test';
import {
  BackupWriter,
  encodeBackupRecord,
  importManifestOf,
  validateBackupLines,
  type BackupChunkRecord,
  type BackupWatermark,
} from '../../src/lib/backup/format';
import { MAX_ANSWER_CHARS, MAX_IMPORTED_TRANSCRIPT_CHARS } from '../../src/lib/conversation/types';
import { applySpeakerMapping, parseTranscriptSource } from '../../src/lib/import/parseTranscript';
import { researcherBridge } from '../../src/lib/mcp/bridge';
import { executeSandbox } from '../../src/lib/mcp/sandbox';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import type { BackupPageOutcome } from '../../cloudflare/workspace/rpcTypes';
import { clearInvocation, installInvocation, stubEnv } from '../fixtures/workerRuntime';
import { budget, finished, installProvider, protocol, restoreRefuses, sweep } from './conversationFixtures';
import { sql, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { captureQueue, deliver, installProviderFixture } from './jobFixtures';
import { CODE, seedWorkspace, STUDY } from './marksFixtures';
import { EDITOR, NOBODY, OPERATOR, OUTSIDER, OWNER, READER, idOf } from './peopleFixtures';

function methodsClient() {
  return createDurableWorkspaceMethods({
    namespace: testEnv.WORKSPACE_STORE,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
  });
}

describe('Human/field interview imports (Schema 7, importInterview & oi.interviews.import)', () => {
  beforeEach(async () => {
    await seedWorkspace();
  });

  afterEach(() => {
    clearInvocation();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('enforces project roles, validates input bounds, replays idempotently, and rejects key reuse with altered turns', async () => {
    const stub = workspaceStub();
    const baseInput = {
      studyId: STUDY,
      idempotencyKey: 'field-import-key-1',
      language: 'en' as const,
      conductedAt: T0 - 3_600_000,
      sourceLabel: 'Field notebook #4',
      turns: [
        { role: 'interviewer' as const, speaker: 'Researcher A', text: 'How did the ward handle the power cut?' },
        { role: 'participant' as const, speaker: 'Nurse B', text: 'We switched to paper medication charts within five minutes.' },
      ],
      now: T0 + 10,
    };

    // Access control: Can read, outsiders, non-members, and operators cannot import.
    expect(await stub.importInterview({ ...baseInput, actor: READER })).toEqual({ status: 'forbidden' });
    expect(await stub.importInterview({ ...baseInput, actor: OPERATOR })).toEqual({ status: 'forbidden' });
    expect(await stub.importInterview({ ...baseInput, actor: OUTSIDER })).toEqual({ status: 'not-found' });
    expect(await stub.importInterview({ ...baseInput, actor: NOBODY })).toEqual({ status: 'not-found' });

    // Validation bounds: blank idempotencyKey, invalid language, zero participant turns, blank turn, > MAX_ANSWER_CHARS, > 400k total chars.
    expect(await stub.importInterview({ ...baseInput, actor: EDITOR, idempotencyKey: '   ' })).toEqual({ status: 'invalid' });
    expect(await stub.importInterview({ ...baseInput, actor: EDITOR, language: 'de' as never })).toEqual({ status: 'invalid' });
    expect(
      await stub.importInterview({
        ...baseInput,
        actor: EDITOR,
        turns: [{ role: 'interviewer', text: 'Only questions, no participant answer.' }],
      }),
    ).toEqual({ status: 'invalid' });
    expect(
      await stub.importInterview({
        ...baseInput,
        actor: EDITOR,
        turns: [{ role: 'participant', text: '   \n\t  ' }],
      }),
    ).toEqual({ status: 'invalid' });
    expect(
      await stub.importInterview({
        ...baseInput,
        actor: EDITOR,
        turns: [{ role: 'participant', text: 'x'.repeat(MAX_ANSWER_CHARS + 1) }],
      }),
    ).toEqual({ status: 'invalid' });

    const chunk20k = 'a'.repeat(MAX_ANSWER_CHARS);
    const overTotalTurns = Array.from(
      { length: Math.floor(MAX_IMPORTED_TRANSCRIPT_CHARS / MAX_ANSWER_CHARS) + 1 },
      () => ({ role: 'participant' as const, text: chunk20k }),
    );
    expect(
      await stub.importInterview({
        ...baseInput,
        actor: EDITOR,
        turns: overTotalTurns,
      }),
    ).toEqual({ status: 'invalid' });

    // Wave 1 parseTranscriptSource + applySpeakerMapping output feeds cleanly into importInterview.
    const parsed = parseTranscriptSource('Interviewer: What changed first?\nParticipant: The triage whiteboard.');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('expected parsed');
    const mapped = applySpeakerMapping(parsed.segments, { Interviewer: 'interviewer', Participant: 'participant' });
    expect(mapped.ok).toBe(true);

    const first = await stub.importInterview({ ...baseInput, actor: EDITOR });
    expect(first.status).toBe('imported');
    if (first.status !== 'imported') throw new Error('expected imported');
    expect(first.replayed).toBe(false);
    expect(first.interview).toMatchObject({
      studyId: STUDY,
      number: 1,
      ended: null,
      completedAt: T0 - 3_600_000,
      imported: {
        at: T0 + 10,
        by: idOf(EDITOR),
        conductedAt: T0 - 3_600_000,
        sourceLabel: 'Field notebook #4',
      },
    });

    // Exact replay returns replayed: true with the same interview number and id without bumping interview count.
    const replay = await stub.importInterview({ ...baseInput, actor: OWNER, now: T0 + 99 });
    expect(replay).toEqual({
      status: 'imported',
      interview: first.interview,
      replayed: true,
    });

    // Same idempotencyKey with different payload returns key-reused.
    const reused = await stub.importInterview({
      ...baseInput,
      actor: EDITOR,
      turns: [{ role: 'participant', text: 'Altered transcript text.' }],
    });
    expect(reused).toEqual({ status: 'key-reused' });

    // readInterview resolves importedBy in `people` and preserves speaker labels.
    const client = methodsClient();
    const read = await client.readInterview({ actor: READER, studyId: STUDY, number: 1 });
    expect(read.status).toBe('found');
    if (read.status !== 'found') throw new Error('expected found');
    expect(read.people).toEqual([expect.objectContaining({ id: idOf(EDITOR), email: EDITOR.email })]);
    expect(read.transcript).toEqual({
      kind: 'imported',
      language: 'en',
      importedAt: T0 + 10,
      importedBy: idOf(EDITOR),
      conductedAt: T0 - 3_600_000,
      sourceLabel: 'Field notebook #4',
      turns: [
        { seq: 1, role: 'interviewer', speaker: 'Researcher A', text: 'How did the ward handle the power cut?' },
        { seq: 2, role: 'participant', speaker: 'Nurse B', text: 'We switched to paper medication charts within five minutes.' },
      ],
    });
  });

  it('shares permanent sequential numbering, search, UTF-16 passages, readings, cross-case comparisons, and cascades alongside AI interviews', async () => {
    const stub = workspaceStub();
    const client = methodsClient();

    // Save revision 2 using the OpenAI synthetic fixture model so `installProvider()` handles live turns and Queue runs.
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'save-openai-rev-2',
        protocol: protocol({ reading: { focus: 'Read for how they decide.', codebook: [CODE], language: 'en' } }),
        now: T0 + 2,
      }),
    ).toEqual({ status: 'saved', revision: 2 });

    // Interview 1: 6.0 AI-conducted participant session under revision 2.
    const liveProvider = installProvider();
    await finished(liveProvider, STUDY, { revision: 2, now: T0 + 5 });
    vi.restoreAllMocks();

    // Interview 2: imported human interview with emoji to verify UTF-16 passage span slicing.
    const answerWithEmoji = 'We taped 🧪 backup labels onto every syringe pump.';
    const imp2 = await client.importInterview({
      actor: OWNER,
      studyId: STUDY,
      idempotencyKey: 'imp-seq-2',
      language: 'en',
      turns: [
        { role: 'interviewer', speaker: 'Lead', text: 'How did you track infusions?' },
        { role: 'participant', speaker: 'P2', text: answerWithEmoji },
      ],
      now: T0 + 15,
    });
    expect(imp2.status).toBe('imported');
    if (imp2.status !== 'imported') throw new Error('expected imported');
    expect(imp2.interview.number).toBe(2);

    // Interview 3: another imported interview that we then delete; Interview 4 must get number 4 (never reusing 3).
    const imp3 = await client.importInterview({
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'imp-seq-3',
      language: 'en',
      turns: [{ role: 'participant', text: 'Temporary duplicate import.' }],
      now: T0 + 18,
    });
    expect(imp3.status).toBe('imported');
    if (imp3.status !== 'imported') throw new Error('expected imported');
    expect(imp3.interview.number).toBe(3);
    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: imp3.interview.id, now: T0 + 20 })).toEqual({ status: 'deleted' });
    expect(await restoreRefuses()).toEqual({});

    const imp4 = await client.importInterview({
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'imp-seq-4',
      language: 'en',
      turns: [{ role: 'participant', text: 'We double-checked dosages aloud in pairs.' }],
      now: T0 + 22,
    });
    expect(imp4.status).toBe('imported');
    if (imp4.status !== 'imported') throw new Error('expected imported');
    expect(imp4.interview.number).toBe(4);

    // searchInterviews finds phrases inside imported interviews alongside AI interviews.
    const matches = await client.searchInterviews({ actor: READER, studyId: STUDY, words: 'syringe pump' });
    expect(matches).toMatchObject({
      status: 'matches',
      matches: [{ number: 2, turn: 2, role: 'participant' }],
    });

    // addPassage slices exact UTF-16 offsets after a surrogate-pair emoji on an imported turn.
    const targetPhrase = 'backup labels';
    const start = answerWithEmoji.indexOf(targetPhrase);
    const end = start + targetPhrase.length;
    const markedImp = await stub.addPassage({
      actor: EDITOR,
      interviewId: imp2.interview.id,
      span: { turn: 2, start, end },
      code: { codeId: CODE.id },
      now: T0 + 30,
    });
    expect(markedImp).toMatchObject({
      status: 'added',
      passage: { text: 'backup labels', span: { turn: 2, start, end } },
    });

    // Mark a passage on Interview 1 (AI interview) as well so cross-case comparison spans both AI and imported interviews.
    const list1 = await client.listInterviews({ actor: READER, studyId: STUDY });
    if (list1.status !== 'interviews') throw new Error('expected interviews');
    const aiInterviewId = list1.interviews.find((i) => i.number === 1)!.id;
    expect((await stub.addPassage({
      actor: EDITOR,
      interviewId: aiInterviewId,
      span: { turn: 2, start: 0, end: 7 },
      code: { codeId: CODE.id },
      now: T0 + 31,
    })).status).toBe('added');

    // Queue and settle a model reading on the imported interview (collection_revision is NULL).
    let queue = captureQueue();
    const readingProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        summary: 'Staff used physical backup labels on syringe pumps.',
        passages: [
          {
            turn: 2,
            quote: 'taped 🧪 backup labels onto every syringe pump',
            codeId: CODE.id,
            proposedCode: null,
            reason: 'Physical fallback artifact.',
          },
        ],
      },
    });
    const reqReading = await stub.requestReading({
      actor: EDITOR,
      interviewId: imp2.interview.id,
      expectedGeneration: 0,
      idempotencyKey: 'read-imported-interview-2',
      budget: budget(),
      now: Date.now() - 10,
    });
    expect(reqReading).toMatchObject({ status: 'accepted', generation: 1 });
    if (reqReading.status !== 'accepted') throw new Error('expected accepted');
    const [runRow] = await sql<{ collection_revision: number | null }>(
      `SELECT collection_revision FROM analysis_runs WHERE id = ?`,
      reqReading.runId,
    );
    expect(runRow.collection_revision).toBeNull();

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const imp2Msg = queue.messages.find((m) => (m as { runId?: string }).runId === reqReading.runId);
    expect(imp2Msg).toBeTruthy();
    expect((await deliver([imp2Msg])).explicitAcks).toHaveLength(1);
    expect(readingProvider.requests).toHaveLength(1);

    const readingsReply = await client.listReadings({ actor: READER, interviewId: imp2.interview.id });
    expect(readingsReply.status).toBe('readings');
    if (readingsReply.status !== 'readings') throw new Error('expected readings');
    expect(readingsReply.readings[0]).toMatchObject({
      generation: 1,
      state: 'complete',
      summary: 'Staff used physical backup labels on syringe pumps.',
    });
    expect(readingsReply.passages.find((p) => p.source === 'reading')).toMatchObject({
      span: { turn: 2 },
      text: 'taped 🧪 backup labels onto every syringe pump',
    });

    // Queue and settle a cross-case comparison combining AI Interview 1 and Imported Interview 2.
    vi.restoreAllMocks();
    queue = captureQueue();
    const ccProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        patterns: [
          {
            heading: 'Improvised artifacts under pressure',
            centralIdea: 'Both AI and field interviews show manual artifacts bridging overload.',
            supporting: ['1.1', '2.1'],
            challenging: [],
          },
        ],
        divergences: [],
        limitations: ['Small sample.'],
      },
    });
    const ccReq = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: [aiInterviewId, imp2.interview.id],
      idempotencyKey: 'cc-ai-plus-imported',
      budget: budget(),
      now: Date.now() - 10,
    });
    expect(ccReq.status).toBe('accepted');
    if (ccReq.status !== 'accepted') throw new Error('expected accepted');
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const ccMsg = queue.messages.find((m) => (m as { runId?: string }).runId === ccReq.runId);
    expect(ccMsg).toBeTruthy();
    expect((await deliver([ccMsg])).explicitAcks).toHaveLength(1);
    expect(ccProvider.requests).toHaveLength(1);

    const ccList = await client.listCrossCaseReadings({ actor: READER, studyId: STUDY });
    expect(ccList).toMatchObject({
      status: 'cross-case-readings',
      readings: [{ reading: { patterns: [{ heading: 'Improvised artifacts under pressure' }] } }],
    });

    // Deleting the imported interview cleans up its imported_interviews, imported_turns, readings, passages, and run_sources.
    expect(await stub.deleteInterview({ actor: OWNER, interviewId: imp2.interview.id, now: T0 + 70 })).toEqual({ status: 'deleted' });
    await sweep();
    expect(await restoreRefuses()).toEqual({});
  });

  it('batch-imports >2 transcripts via MCP oi.interviews.import without consuming paid-call quota, supports askStudy, and round-trips through Format 7 backups', async () => {
    installInvocation(testEnv, null);
    stubEnv(Object.fromEntries(Object.entries(testEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string')));

    const editor = researcherBridge(EDITOR, testEnv);
    // Code Mode caps paid calls at maxPaidCalls: 2. Importing 4 interviews in one sandbox execution must succeed (paid: false).
    const batch = await executeSandbox(
      `
      const numbers = [];
      for (let i = 1; i <= 4; i++) {
        const res = await oi.interviews.import({
          studyId: args.studyId,
          idempotencyKey: "mcp-batch-" + i,
          language: "en",
          sourceLabel: "Batch #" + i,
          turns: [
            { role: "interviewer", speaker: "Interviewer", text: "Question " + i },
            { role: "participant", speaker: "P" + i, text: "Field answer number " + i + " about checklists." }
          ]
        });
        if (res.status !== "imported") return res;
        numbers.push(res.interview.number);
      }
      return numbers;
    `,
      { studyId: STUDY },
      editor,
    );
    expect(batch.result).toEqual([1, 2, 3, 4]);
    expect(batch.stats).toMatchObject({ oiCalls: 4, paidCalls: 0 });

    // askStudy (whole-transcript exploration) succeeds over imported interviews (studyRevision: null in sourcesLive).
    const askProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        answer: 'All four field interviews rely on checklists.',
        findings: [],
        limitations: [],
      },
    });
    const asked = await editor('askStudy', {
      studyId: STUDY,
      question: 'What role do checklists play across the imported interviews?',
      idempotencyKey: 'ask-over-imported-1234',
    });
    expect(asked).toMatchObject({
      status: 'answered',
      answer: { status: 'complete', scope: { selectedCount: 4 } },
    });
    expect(JSON.stringify(askProvider.requests[0].body)).toContain('Field answer number 4 about checklists.');

    // Drain -> Freeze and export Format 7 backup (from a prior recovery epoch), then restore into a clean recovery WorkspaceStore.
    const stub = workspaceStub();
    const [meta] = await sql<{ maintenance_version: number }>(`SELECT maintenance_version FROM workspace_meta`);
    const drained = await stub.transitionMaintenance({
      expectedState: 'open',
      expectedVersion: meta.maintenance_version,
      nextState: 'draining',
      now: T0 + 99,
    });
    expect(drained).toMatchObject({ status: 'transitioned', state: 'draining' });
    expect(
      await stub.transitionMaintenance({
        expectedState: 'draining',
        expectedVersion: meta.maintenance_version + 1,
        nextState: 'frozen',
        now: T0 + 100,
      }),
    ).toMatchObject({ status: 'transitioned', state: 'frozen' });
    await sql(`UPDATE workspace_meta SET activated_epoch = ?`, `ep_${'0'.repeat(32)}`);

    const firstPage = (await stub.exportBackupPage({
      watermark: null,
      family: 'workspace_meta',
      cursor: null,
      pageSize: 100,
    })) as BackupPageOutcome;
    expect(firstPage.status).toBe('ok');
    if (firstPage.status !== 'ok') throw new Error('expected ok');

    const watermark: BackupWatermark = firstPage.watermark;
    const writer = new BackupWriter({
      schemaVersion: firstPage.schemaVersion,
      sourceWorkspaceId: firstPage.workspaceId,
      exportedAt: T0 + 101,
      watermark,
    });
    const chunks: BackupChunkRecord[] = [];
    for (const family of firstPage.families) {
      let cursor: string | null = null;
      do {
        const page = (await stub.exportBackupPage({ watermark, family, cursor, pageSize: 100 })) as BackupPageOutcome;
        if (page.status !== 'ok') throw new Error('expected ok');
        if (page.rows.length > 0) chunks.push(await writer.chunk(family, page.rows, watermark));
        cursor = page.nextCursor;
      } while (cursor !== null);
    }
    const { manifest: manifestRec, trailer } = await writer.finish();
    expect(manifestRec.manifest.formatVersion).toBe(7);
    const validated = await validateBackupLines([...chunks, manifestRec, trailer].map(encodeBackupRecord));
    expect(validated.status).toBe('valid');
    if (validated.status !== 'valid') throw new Error('expected valid');
    expect(validated.counts.imported_interviews).toBe(4);
    expect(validated.counts.imported_turns).toBe(8);

    // Full Format 7 import round-trip into a brand-new empty WorkspaceStore!
    await reset();
    const targetStub = workspaceStub();
    const [targetMeta] = await sql<{ maintenance_version: number }>(`SELECT maintenance_version FROM workspace_meta`);
    expect(
      await targetStub.transitionMaintenance({
        expectedState: 'open',
        expectedVersion: targetMeta.maintenance_version,
        nextState: 'recovery',
        now: T0 + 110,
      }),
    ).toMatchObject({ status: 'transitioned', state: 'recovery' });

    const importManifest = importManifestOf(validated.manifest);
    for (const chunk of chunks) {
      expect(await targetStub.importBackupChunk({ manifest: importManifest, chunk, now: T0 + 111 })).toMatchObject({
        status: 'accepted',
      });
    }
    expect(await targetStub.importBackupChunk({ manifest: importManifest, chunk: null, finalize: true, now: T0 + 112 })).toMatchObject({
      status: 'finalized',
    });
    expect(await restoreRefuses()).toEqual({});
    expect(await targetStub.activateRecoveryEpoch({ expectedActivatedEpoch: `ep_${'0'.repeat(32)}`, now: T0 + 113 })).toMatchObject({
      status: 'activated',
    });
    expect(
      await targetStub.transitionMaintenance({
        expectedState: 'recovery',
        expectedVersion: targetMeta.maintenance_version + 1,
        nextState: 'open',
        now: T0 + 114,
      }),
    ).toMatchObject({ status: 'transitioned', state: 'open' });
    expect(await targetStub.readInterview({ actor: READER, studyId: STUDY, number: 4 })).toMatchObject({
      status: 'found',
      transcript: { kind: 'imported', sourceLabel: 'Batch #4' },
    });
  });

  it('prevents replay resurrection after deleteInterview and validates JavaScript Date timestamp bounds on conductedAt and now', async () => {
    const stub = workspaceStub();
    const client = methodsClient();
    const MAX_DATE_MS = 8_640_000_000_000_000;

    // 1. Out-of-range JS Date timestamps (> 8_640_000_000_000_000) return `invalid` rather than crashing Export v2 `toISOString()`.
    const basePayload = {
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'date-range-check-1',
      language: 'en' as const,
      turns: [{ role: 'participant' as const, text: 'Valid turn text.' }],
      now: T0 + 10,
    };
    expect(await stub.importInterview({ ...basePayload, conductedAt: MAX_DATE_MS + 1 })).toEqual({ status: 'invalid' });
    expect(await stub.importInterview({ ...basePayload, conductedAt: Number.MAX_SAFE_INTEGER })).toEqual({
      status: 'invalid',
    });
    expect(await stub.importInterview({ ...basePayload, now: MAX_DATE_MS + 1 })).toEqual({ status: 'invalid' });

    // Exact MAX_DATE_MS is representable in JS Date (`+275760-09-13T00:00:00.000Z`) and imports cleanly.
    const atMax = await client.importInterview({
      ...basePayload,
      idempotencyKey: 'import-to-delete-1',
      conductedAt: MAX_DATE_MS,
    });
    expect(atMax).toMatchObject({
      status: 'imported',
      replayed: false,
      interview: { number: 1, completedAt: MAX_DATE_MS },
    });
    if (atMax.status !== 'imported') throw new Error('expected imported');

    // 2. import -> replay -> deleteInterview -> delayed replay refuses with `key-reused`, creating nothing and advancing no number!
    const liveReplay = await client.importInterview({
      ...basePayload,
      idempotencyKey: 'import-to-delete-1',
      conductedAt: MAX_DATE_MS,
      now: T0 + 20,
    });
    expect(liveReplay).toEqual({
      status: 'imported',
      interview: atMax.interview,
      replayed: true,
    });

    expect(await client.deleteInterview({ actor: EDITOR, interviewId: atMax.interview.id, now: T0 + 30 })).toEqual({
      status: 'deleted',
    });

    const postDeleteReplay = await client.importInterview({
      ...basePayload,
      idempotencyKey: 'import-to-delete-1',
      conductedAt: MAX_DATE_MS,
      now: T0 + 40,
    });
    expect(postDeleteReplay).toEqual({ status: 'key-reused' });

    const listedAfterBlockedReplay = await client.listInterviews({ actor: READER, studyId: STUDY });
    expect(listedAfterBlockedReplay).toEqual({ status: 'interviews', interviews: [] });

    // Next fresh import gets Interview 2 (proving the blocked replay allocated no number!).
    const freshNext = await client.importInterview({
      ...basePayload,
      idempotencyKey: 'import-fresh-2',
      now: T0 + 50,
    });
    expect(freshNext).toMatchObject({
      status: 'imported',
      replayed: false,
      interview: { number: 2 },
    });
    expect(await restoreRefuses()).toEqual({});
  });
});
