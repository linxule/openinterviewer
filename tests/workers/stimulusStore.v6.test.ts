import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { MAX_STIMULUS_HTML_BYTES, type Protocol } from '../../src/lib/protocol/types';
import { MAX_STIMULUS_EVENTS_PER_TURN } from '../../src/lib/stimulus/bridge';
import { MAX_STIMULUS_IMAGE_BYTES, validateStimulusImage } from '../../src/lib/stimulus/image';
import { RELEASE } from '../../src/lib/release';
import type { StructuredRequest } from '../../src/lib/ai';
import { OpenAIProvider } from '../../src/lib/providers/openai';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import { makeProtocol } from '../fixtures/protocol';
import { interviewerReplyText } from '../fixtures/syntheticProvider';
import { budget, installProvider, opened, protocol, restoreRefuses, sit, state, sweep, turn } from './conversationFixtures';
import { count, randomHex64, sql, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { OTHER_STUDY, seedWorkspace, STUDY } from './marksFixtures';
import { EDITOR, NIGHT, NOBODY, OPERATOR, OTHER, OUTSIDER, OWNER, READER } from './peopleFixtures';

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function methodsClient() {
  return createDurableWorkspaceMethods({
    namespace: testEnv.WORKSPACE_STORE,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
  });
}

describe('Prototype stimuli & participant milestone events (Schema 7)', () => {
  beforeEach(async () => {
    await seedWorkspace();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stores, deduplicates, and authorizes HTML stimuli up to 1 MiB, and validates URL vs HTML stimuli in saveRevision', async () => {
    const stub = workspaceStub();
    const client = methodsClient();
    const html = '<!doctype html><html><body><button id="go">Try prototype</button></body></html>';
    const expectedHash = sha256Hex(html);

    // Authorization: Can read, outsiders, non-members, and operators cannot upload stimuli.
    expect(await stub.putStudyStimulus({ actor: READER, studyId: STUDY, html, now: T0 })).toEqual({ status: 'forbidden' });
    expect(await stub.putStudyStimulus({ actor: OPERATOR, studyId: STUDY, html, now: T0 })).toEqual({ status: 'forbidden' });
    expect(await stub.putStudyStimulus({ actor: OUTSIDER, studyId: STUDY, html, now: T0 })).toEqual({ status: 'not-found' });
    expect(await stub.putStudyStimulus({ actor: NOBODY, studyId: STUDY, html, now: T0 })).toEqual({ status: 'not-found' });

    // Size bounds: empty HTML rejected as invalid; exact 1 MiB accepted; 1 MiB + 1 UTF-8 byte rejected as too-large.
    expect(await stub.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: '   ', now: T0 })).toEqual({ status: 'invalid' });
    expect(
      await stub.putStudyStimulus({
        actor: EDITOR,
        studyId: STUDY,
        html: 'a'.repeat(MAX_STIMULUS_HTML_BYTES + 1),
        now: T0,
      }),
    ).toEqual({ status: 'too-large' });

    const exact1MiB = 'a'.repeat(MAX_STIMULUS_HTML_BYTES);
    const maxStored = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: exact1MiB, now: T0 + 1 });
    expect(maxStored).toMatchObject({
      status: 'stored',
      byteLength: MAX_STIMULUS_HTML_BYTES,
      sha256: sha256Hex(exact1MiB),
    });

    // Store normal HTML and verify deduplication by (studyId, sha256).
    const first = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html, now: T0 + 2 });
    expect(first.status).toBe('stored');
    if (first.status !== 'stored') throw new Error('expected stored');
    expect(first.sha256).toBe(expectedHash);

    const dup = await client.putStudyStimulus({ actor: OWNER, studyId: STUDY, html, now: T0 + 3 });
    expect(dup).toEqual({
      status: 'stored',
      stimulusId: first.stimulusId,
      sha256: first.sha256,
      byteLength: first.byteLength,
    });

    // readStudyStimulus allows project readers/editors/owners and refuses outsiders or unknown stimulusId.
    expect(await client.readStudyStimulus({ actor: READER, studyId: STUDY, stimulusId: first.stimulusId })).toMatchObject({
      status: 'found',
      stimulusId: first.stimulusId,
      html,
      sha256: expectedHash,
    });
    expect(await client.readStudyStimulus({ actor: OUTSIDER, studyId: STUDY, stimulusId: first.stimulusId })).toEqual({
      status: 'not-found',
    });
    expect(await client.readStudyStimulus({ actor: READER, studyId: STUDY, stimulusId: 'stim-does-not-exist' })).toEqual({
      status: 'not-found',
    });

    // saveRevision rejects same-origin external URLs against APP_BASE_URL to prevent same-origin iframe injection.
    await runInDurableObject(stub, async (instance) => {
      const object = instance as unknown as { env: Record<string, unknown> };
      const originalEnv = object.env;
      object.env = { ...originalEnv, APP_BASE_URL: 'https://interviews.uni.edu' };
      try {
        const sameOriginAttempt = await instance.saveRevision({
          actor: EDITOR,
          studyId: STUDY,
          expectedRevision: 1,
          idempotencyKey: 'same-origin-url-attempt',
          protocol: protocol({
            stimulus: {
              title: 'Sneaky same-origin frame',
              task: 'Open admin',
              source: { kind: 'url', url: 'https://interviews.uni.edu/studies' },
            },
          }),
          now: T0 + 5,
        });
        expect(sameOriginAttempt).toEqual({ status: 'invalid' });
      } finally {
        object.env = originalEnv;
      }
    });

    // saveRevision rejects HTML stimulus with missing stimulusId or mismatched sha256, and accepts valid matching (studyId, stimulusId, sha256).
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'missing-html-stimulus-key',
        protocol: protocol({
          stimulus: {
            title: 'Missing',
            task: 'Try',
            source: { kind: 'html', stimulusId: 'stim_missing', sha256: expectedHash },
          },
        }),
        now: T0 + 6,
      }),
    ).toEqual({ status: 'invalid' });

    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'wrong-sha-stimulus-key-1',
        protocol: protocol({
          stimulus: {
            title: 'Tampered',
            task: 'Try',
            source: { kind: 'html', stimulusId: first.stimulusId, sha256: '0'.repeat(64) },
          },
        }),
        now: T0 + 7,
      }),
    ).toEqual({ status: 'invalid' });

    const saved = await stub.saveRevision({
      actor: EDITOR,
      studyId: STUDY,
      expectedRevision: 1,
      idempotencyKey: 'valid-html-stimulus-key-1',
      protocol: protocol({
        stimulus: {
          title: 'Checkout flow',
          task: 'Try completing step 1.',
          source: { kind: 'html', stimulusId: first.stimulusId, sha256: expectedHash },
        },
      }),
      now: T0 + 8,
    });
    expect(saved).toEqual({ status: 'saved', revision: 2 });
    expect(await restoreRefuses()).toEqual({});
  });

  it('copies study_stimuli atomically on saveRevision(expectedRevision: 0) only when the actor has see access to the source study', async () => {
    const stub = workspaceStub();
    const html = '<!doctype html><html><body>Shared prototype</body></html>';
    const put = await stub.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html, now: T0 });
    expect(put.status).toBe('stored');
    if (put.status !== 'stored') throw new Error('expected stored');

    const copiedProtocol: Protocol = makeProtocol({
      name: 'Follow-up study copy',
      stimulus: {
        title: 'Shared prototype',
        task: 'Try the copied prototype.',
        source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256 },
      },
    });

    // OUTSIDER has no membership in NIGHT (which owns STUDY), so OUTSIDER cannot copy STUDY's HTML stimulus into OTHER.
    const outsiderStudyId = 'study-outsider-copy';
    expect(
      await stub.saveRevision({
        actor: OUTSIDER,
        projectId: OTHER,
        studyId: outsiderStudyId,
        expectedRevision: 0,
        idempotencyKey: 'outsider-steal-stimulus',
        protocol: copiedProtocol,
        now: T0 + 10,
      }),
    ).toEqual({ status: 'invalid' });

    // EDITOR has see+write access to STUDY, so copying into a new study in NIGHT atomically copies the study_stimuli row!
    const copiedStudyId = 'study-legit-copy';
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        projectId: NIGHT,
        studyId: copiedStudyId,
        expectedRevision: 0,
        idempotencyKey: 'editor-copy-stimulus',
        protocol: copiedProtocol,
        now: T0 + 11,
      }),
    ).toEqual({ status: 'saved', revision: 1 });

    expect(await stub.readStudyStimulus({ actor: READER, studyId: copiedStudyId, stimulusId: put.stimulusId })).toMatchObject({
      status: 'found',
      html,
    });
    expect(await restoreRefuses()).toEqual({});

    // Also verify REFERENCE_CHECKS catches a directly tampered study_revisions row pointing at a non-existent stimulus.
    await sql(`DELETE FROM study_stimuli WHERE study_id = ? AND id = ?`, copiedStudyId, put.stimulusId);
    expect(await restoreRefuses()).toEqual({ 'study_revisions.stimulus': 1 });
    await sql(
      `INSERT INTO study_stimuli (study_id, id, sha256, html, byte_length, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      copiedStudyId,
      put.stimulusId,
      put.sha256,
      html,
      Buffer.byteLength(html, 'utf8'),
      T0 + 11,
      'person-editor',
    );
    expect(await restoreRefuses()).toEqual({});
  });

  it('serves lightweight SessionPage.stimulus, pins readParticipantStimulus to the consented revision, records session_stimulus_events without mutating turns.text, and cascades cleanly', async () => {
    const stub = workspaceStub();
    const client = methodsClient();

    const htmlV2 = '<!doctype html><html><body>Prototype v2</body></html>';
    const putV2 = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: htmlV2, now: T0 + 1 });
    if (putV2.status !== 'stored') throw new Error('expected stored');

    const htmlUnref = '<!doctype html><html><body>Other unreferenced stimulus</body></html>';
    const putUnref = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: htmlUnref, now: T0 + 2 });
    if (putUnref.status !== 'stored') throw new Error('expected stored');

    const htmlOtherStudy = '<!doctype html><html><body>Other study stimulus</body></html>';
    const putOther = await stub.putStudyStimulus({ actor: OUTSIDER, studyId: OTHER_STUDY, html: htmlOtherStudy, now: T0 + 3 });
    if (putOther.status !== 'stored') throw new Error('expected stored');

    const stimulusSpec = {
      title: 'Triage board v2',
      task: 'Assign two incoming patients.',
      source: { kind: 'html' as const, stimulusId: putV2.stimulusId, sha256: putV2.sha256 },
    };
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'save-v2-stimulus',
        protocol: protocol({ stimulus: stimulusSpec }),
        now: T0 + 5,
      }),
    ).toEqual({ status: 'saved', revision: 2 });

    // Start participant session pinned to revision 2.
    const provider = installProvider();
    const sitting = await opened(provider, STUDY, { revision: 2, now: T0 + 10 });

    // Save revision 3 WITHOUT a stimulus while the participant session is open; the participant stays pinned to revision 2!
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 2,
        idempotencyKey: 'save-v3-no-stimulus',
        protocol: protocol({ stimulus: null }),
        now: T0 + 12,
      }),
    ).toEqual({ status: 'saved', revision: 3 });

    // sessionState carries lightweight stimulus metadata (never HTML).
    const sState = await state(sitting, T0 + 15);
    expect(sState.status).toBe('open');
    if (sState.status !== 'open') throw new Error('expected open');
    expect(sState.page.stimulus).toEqual(stimulusSpec);
    expect('html' in (sState.page.stimulus?.source ?? {})).toBe(false);

    // readParticipantStimulus serves the pinned stimulus HTML and refuses unreferenced, cross-study, or unknown session stimuli.
    expect(
      await client.readParticipantStimulus({
        sessionDigest: sitting.sessionDigest,
        stimulusId: putV2.stimulusId,
        now: T0 + 16,
      }),
    ).toEqual({
      status: 'found',
      html: htmlV2,
      sha256: putV2.sha256,
    });
    expect(
      await client.readParticipantStimulus({
        sessionDigest: sitting.sessionDigest,
        stimulusId: putUnref.stimulusId,
        now: T0 + 16,
      }),
    ).toEqual({ status: 'not-found' });
    expect(
      await client.readParticipantStimulus({
        sessionDigest: sitting.sessionDigest,
        stimulusId: putOther.stimulusId,
        now: T0 + 16,
      }),
    ).toEqual({ status: 'not-found' });
    expect(
      await client.readParticipantStimulus({
        sessionDigest: randomHex64(),
        stimulusId: putV2.stimulusId,
        now: T0 + 16,
      }),
    ).toEqual({ status: 'not-found' });

    // Over-limit stimulusEvents (> 50 events) fails closed as invalid before calling the provider.
    const tooManyEvents = Array.from({ length: MAX_STIMULUS_EVENTS_PER_TURN + 1 }, (_, i) => ({
      kind: 'step' as const,
      label: `Step ${i}`,
      detail: null,
      atMs: i * 100,
    }));
    expect(
      await turn(
        sitting,
        { kind: 'answer', messageId: 'msg-over-limit', text: 'Tried it.', stimulusEvents: tooManyEvents },
        T0 + 20,
      ),
    ).toEqual({ status: 'invalid' });
    expect(provider.requests).toHaveLength(1); // Only the opening call so far!

    // Valid answer with stimulusEvents stores events in session_stimulus_events, leaves turns.text untouched, and injects STIMULUS OBSERVATIONS into NOW.
    const exactAnswerText = 'I assigned Patient A, then got stuck on Patient B’s allergy alert.';
    const messageId = 'msg-stim-turn-2';
    const events = [
      { kind: 'ready' as const, label: 'Triage board ready', detail: null, atMs: 800 },
      { kind: 'action' as const, label: 'Assigned Patient A', detail: 'Bay 3', atMs: 6_400 },
      { kind: 'stuck' as const, label: 'Allergy override modal', detail: 'closed twice', atMs: 18_900 },
    ];
    provider.say('What made the allergy alert confusing?');
    const recorded = await turn(
      sitting,
      { kind: 'answer', messageId, text: exactAnswerText, stimulusEvents: events },
      T0 + 25,
    );
    expect(recorded.status).toBe('recorded');
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1].body.input).toContain('STIMULUS OBSERVATIONS');
    expect(provider.requests[1].body.input).toContain('- (action) Assigned Patient A: Bay 3');
    expect(provider.requests[1].body.input).toContain('- (stuck) Allergy override modal: closed twice');

    // Idempotent retry of the same messageId replays without duplicating session_stimulus_events or calling the provider again.
    const replayed = await turn(
      sitting,
      { kind: 'answer', messageId, text: exactAnswerText, stimulusEvents: events },
      T0 + 26,
    );
    expect(replayed).toMatchObject({
      status: 'replay',
      turns: (recorded as Extract<typeof recorded, { status: 'recorded' }>).turns,
    });
    expect(provider.requests).toHaveLength(2);

    const storedEventRows = await sql<{ for_seq: number; ord: number; kind: string; label: string }>(
      `SELECT for_seq, ord, kind, label FROM session_stimulus_events WHERE session_digest = ? ORDER BY ord`,
      sitting.sessionDigest,
    );
    expect(storedEventRows).toEqual([
      { for_seq: 2, ord: 0, kind: 'ready', label: 'Triage board ready' },
      { for_seq: 2, ord: 1, kind: 'action', label: 'Assigned Patient A' },
      { for_seq: 2, ord: 2, kind: 'stuck', label: 'Allergy override modal' },
    ]);

    // Finish session -> kept interview: turns.text is strictly exactAnswerText (UTF-16 passage spans work identically!).
    expect(await stub.finishSession({ sessionDigest: sitting.sessionDigest, now: T0 + 30 })).toEqual({ status: 'finished' });
    const readKept = await client.readInterview({ actor: READER, studyId: STUDY, number: 1 });
    expect(readKept.status).toBe('found');
    if (readKept.status !== 'found' || readKept.transcript.kind !== 'turns') throw new Error('expected turns');
    expect(readKept.transcript.turns[1].text).toBe(exactAnswerText);

    const allergyPhrase = 'allergy alert';
    const start = exactAnswerText.indexOf(allergyPhrase);
    const passageReply = await stub.addPassage({
      actor: EDITOR,
      interviewId: readKept.interview.id,
      span: { turn: 2, start, end: start + allergyPhrase.length },
      code: null,
      now: T0 + 35,
    });
    expect(passageReply).toMatchObject({
      status: 'added',
      passage: { text: 'allergy alert' },
    });

    // Also verify leaveSession ("Leave and delete") removes session_stimulus_events via removeTurns cleanly!
    const withdrawn = await opened(provider, STUDY, { revision: 2, now: T0 + 40 });
    provider.say('Tell me more.');
    expect(
      (
        await turn(
          withdrawn,
          {
            kind: 'answer',
            messageId: 'msg-withdraw',
            text: 'Testing withdrawal.',
            stimulusEvents: [{ kind: 'ready', label: 'Loaded', detail: null, atMs: 500 }],
          },
          T0 + 41,
        )
      ).status,
    ).toBe('recorded');
    expect(await stub.leaveSession({ sessionDigest: withdrawn.sessionDigest, now: T0 + 42 })).toEqual({ status: 'deleted' });
    expect(
      await sql(`SELECT 1 FROM session_stimulus_events WHERE session_digest = ?`, withdrawn.sessionDigest),
    ).toEqual([]);
    expect(
      await client.readParticipantStimulus({
        sessionDigest: withdrawn.sessionDigest,
        stimulusId: putV2.stimulusId,
        now: T0 + 43,
      }),
    ).toEqual({ status: 'not-found' });
    expect(await restoreRefuses()).toEqual({});

    // Deleting the kept interview removes its turns and session_stimulus_events with zero dangling references.
    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: readKept.interview.id, now: T0 + 50 })).toEqual({
      status: 'deleted',
    });
    expect(await restoreRefuses()).toEqual({});

    // Deleting the study removes study_stimuli with zero dangling references.
    expect(await stub.deleteStudy({ actor: OWNER, studyId: STUDY, now: T0 + 60 })).toEqual({ status: 'deleted' });
    await sweep();
    expect(await restoreRefuses()).toEqual({});
    await reset();
  });

  it('ignores stimulusEvents on stimulus-free protocols, refuses readParticipantStimulus once concluded, and guards New Worker -> Old 6.3 DO saves via saveRevisionV7', async () => {
    const stub = workspaceStub();
    const client = methodsClient();
    const provider = installProvider();

    // 1. Stimulus-free protocol (revision 2 saved with `protocol()`, no stimulus): passing stimulusEvents in beginTurn stores 0 rows and sends no observations.
    expect(
      await client.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'plain-rev-2-no-stimulus',
        protocol: protocol(),
        now: T0 + 2,
      }),
    ).toEqual({ status: 'saved', revision: 2 });
    const plainSitting = await opened(provider, STUDY, { revision: 2, now: T0 + 5 });
    provider.say('Tell me more about that.');
    const plainTurn = await turn(
      plainSitting,
      {
        kind: 'answer',
        messageId: 'msg-plain-no-stimulus',
        text: 'We use a paper roster.',
        stimulusEvents: [{ kind: 'action', label: 'Fabricated milestone', detail: 'injected', atMs: 400 }],
      },
      T0 + 6,
    );
    expect(plainTurn.status).toBe('recorded');
    expect(
      await sql(`SELECT 1 FROM session_stimulus_events WHERE session_digest = ?`, plainSitting.sessionDigest),
    ).toEqual([]);
    expect(provider.requests.at(-1)?.body.input).not.toContain('STIMULUS OBSERVATIONS');
    expect(provider.requests.at(-1)?.body.input).not.toContain('Fabricated milestone');

    // 2. Concluded session (interviewer farewell with concludes: true) immediately refuses readParticipantStimulus.
    const html = '<!doctype html><html><body>Conclude check</body></html>';
    const put = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html, now: T0 + 10 });
    if (put.status !== 'stored') throw new Error('expected stored');
    const stimProto = protocol({
      stimulus: {
        title: 'Conclude board',
        task: 'Finish task.',
        source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256 },
      },
    });
    // Real 6.4 client routes non-null stimulus saves through saveRevisionV7 on WorkspaceStore.
    expect(
      await client.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 2,
        idempotencyKey: 'client-save-v7-rev-3-key',
        protocol: stimProto,
        now: T0 + 11,
      }),
    ).toEqual({ status: 'saved', revision: 3 });

    const concludingSitting = await opened(provider, STUDY, { revision: 3, now: T0 + 15 });
    expect(
      (
        await client.readParticipantStimulus({
          sessionDigest: concludingSitting.sessionDigest,
          stimulusId: put.stimulusId,
          now: T0 + 16,
        })
      ).status,
    ).toBe('found');
    provider.farewell('Thank you for testing the prototype.');
    expect(
      await turn(concludingSitting, { kind: 'answer', messageId: 'msg-end', text: 'All done.' }, T0 + 17),
    ).toMatchObject({ status: 'recorded', ended: { how: 'concluded' } });
    expect(
      await client.readParticipantStimulus({
        sessionDigest: concludingSitting.sessionDigest,
        stimulusId: put.stimulusId,
        now: T0 + 18,
      }),
    ).toEqual({ status: 'not-found' });

    // 3. Deploy skew (New Worker -> Old 6.3 DO): capture the real workerd missing-method TypeError shape,
    //    then verify createDurableWorkspaceMethods refuses non-null stimulus saves as `unavailable` (0 stripped writes!)
    //    while allowing stimulus-free saves via `saveRevision` and mapping real transport errors to `ambiguous`.
    let realWorkerdMissingError: unknown;
    try {
      await (stub as unknown as Record<string, (arg: unknown) => Promise<unknown>>).nonExistentMethodOn63Do({});
    } catch (err) {
      realWorkerdMissingError = err;
    }
    expect(realWorkerdMissingError).toBeInstanceOf(TypeError);

    const oldDoCalls: string[] = [];
    let failTransport = false;
    const old63Namespace = {
      getByName() {
        return new Proxy(
          {},
          {
            get(_target, method: string) {
              return async () => {
                oldDoCalls.push(method);
                if (method === 'saveRevisionV7') {
                  if (failTransport) throw new Error('network connection lost');
                  throw new TypeError(
                    String((realWorkerdMissingError as Error).message).replace(
                      'nonExistentMethodOn63Do',
                      'saveRevisionV7',
                    ),
                  );
                }
                if (method === 'saveRevision') return { status: 'saved', revision: 3 };
                throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
              };
            },
          },
        );
      },
    };
    const skewedClient = createDurableWorkspaceMethods({
      namespace: old63Namespace,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '',
      rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    });

    // Stimulus save on old 6.3 DO -> tries saveRevisionV9 (missing) -> saveRevisionV8 (missing) -> saveRevisionV7 (missing) -> `unavailable` without ever calling `saveRevision`!
    expect(
      await skewedClient.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 2,
        idempotencyKey: 'skew-stim-save-0001',
        protocol: stimProto,
        now: T0 + 20,
      }),
    ).toEqual({ status: 'unavailable' });
    expect(oldDoCalls).toEqual(['saveRevisionV9', 'saveRevisionV8', 'saveRevisionV7']);

    // Stimulus-free saves (`undefined` or `null`) try saveRevisionV9 -> saveRevisionV8 (missing), fall back to `saveRevision` and succeed on 6.3 DO!
    oldDoCalls.length = 0;
    expect(
      await skewedClient.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 2,
        idempotencyKey: 'skew-plain-save-0002',
        protocol: protocol({ stimulus: null }),
        now: T0 + 21,
      }),
    ).toEqual({ status: 'saved', revision: 3 });
    expect(oldDoCalls).toEqual(['saveRevisionV9', 'saveRevisionV8', 'saveRevision']);

    // Transport error on `saveRevisionV7` -> `ambiguous` (write may have committed on a 6.4 DO).
    failTransport = true;
    expect(
      await skewedClient.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 2,
        idempotencyKey: 'skew-transport-drop-0003',
        protocol: stimProto,
        now: T0 + 22,
      }),
    ).toEqual({ status: 'ambiguous' });

    expect(await restoreRefuses()).toEqual({});
  });
});

describe('v6.6 observed stimuli, ephemeral stimulusImage turns, and saveRevisionV8 skew', () => {
  beforeEach(async () => {
    await seedWorkspace();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('projects observeInteractions on SessionPage stimulus source, pins sessions to their revision, and clears it through saveRevision with V8 fields', async () => {
    const client = methodsClient();
    const html = '<!doctype html><html><body><button>Observe me</button></body></html>';
    const put = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html, now: T0 + 1 });
    if (put.status !== 'stored') throw new Error('expected stored');

    const observedSource = { kind: 'html' as const, stimulusId: put.stimulusId, sha256: put.sha256, observeInteractions: true };
    // HTML stimulus plus observeInteractions routes through saveRevisionV8 on the real client and object.
    expect(await client.saveRevision({
      actor: EDITOR,
      studyId: STUDY,
      expectedRevision: 1,
      idempotencyKey: 'save-observed-stim-rev2',
      protocol: protocol({ interviewerVoice: 'provider', stimulus: { title: 'Observed board', task: 'Try it', source: observedSource } }),
      now: T0 + 2,
    })).toEqual({ status: 'saved', revision: 2 });

    const provider = installProvider();
    const rev2Sitting = await opened(provider, STUDY, { revision: 2, now: T0 + 10 });
    const rev2State = await state(rev2Sitting, T0 + 11);
    if (rev2State.status !== 'open') throw new Error('expected open');
    expect(rev2State.page.stimulus).toEqual({
      title: 'Observed board',
      task: 'Try it',
      source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256, observeInteractions: true },
    });
    expect(JSON.stringify(rev2State.page.stimulus)).not.toContain('Observe me');
    expect(rev2State.page.interviewerVoice).toBe('provider');

    // Keep interviewerVoice (a V8 field) while turning observeInteractions off on revision 3.
    expect(await client.saveRevision({
      actor: EDITOR,
      studyId: STUDY,
      expectedRevision: 2,
      idempotencyKey: 'save-observed-stim-rev3-off',
      protocol: protocol({
        interviewerVoice: 'provider',
        stimulus: { title: 'Observed board', task: 'Try it', source: { ...observedSource, observeInteractions: false } },
      }),
      now: T0 + 12,
    })).toEqual({ status: 'saved', revision: 3 });

    const rev3Sitting = await opened(provider, STUDY, { revision: 3, now: T0 + 13 });
    const rev3State = await state(rev3Sitting, T0 + 14);
    if (rev3State.status !== 'open' || rev2State.status !== 'open') throw new Error('expected open');
    expect(rev3State.page.stimulus?.source).toEqual({ kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256 });
    expect('observeInteractions' in (rev3State.page.stimulus?.source ?? {})).toBe(false);
    expect(rev2State.page.stimulus?.source).toHaveProperty('observeInteractions', true);
    expect(await restoreRefuses()).toEqual({});
  });

  it('passes a valid stimulusImage only to that turn model call, never stores its bytes, replays without a call, and refuses invalid images before writes', async () => {
    const client = methodsClient();
    const html = '<!doctype html><html><body>Snapshot prototype</body></html>';
    const put = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html, now: T0 + 1 });
    if (put.status !== 'stored') throw new Error('expected stored');
    expect(await client.saveRevision({
      actor: EDITOR,
      studyId: STUDY,
      expectedRevision: 1,
      idempotencyKey: 'save-snapshot-stim-rev2',
      protocol: protocol({
        stimulus: {
          title: 'Snapshot board',
          task: 'Use the board',
          source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256, observeInteractions: true },
        },
      }),
      now: T0 + 2,
    })).toEqual({ status: 'saved', revision: 2 });

    const provider = installProvider();
    const sitting = await sit(STUDY, { revision: 2, now: T0 + 5 });

    const structuredRequests: StructuredRequest[] = [];
    vi.spyOn(OpenAIProvider.prototype, 'structured').mockImplementation(async (request, validate) => {
      structuredRequests.push(request);
      return {
        value: validate(JSON.parse(interviewerReplyText('I see the view you shared. What did you press?', { asks: 'set-aside' }))),
        execution: { release: RELEASE, model: 'gpt-6.1-sol-2031-01-01', routedProvider: null },
      };
    });

    expect((await turn(sitting, { kind: 'opening' }, T0 + 6)).status).toBe('recorded');
    expect(structuredRequests).toHaveLength(1);
    expect(structuredRequests[0].images).toBeUndefined();

    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('synthetic-prototype-view-unique-payload-0123456789'),
    ]);
    const pngBase64 = pngBytes.toString('base64');
    const normalizedImage = { mediaType: 'image/png' as const, data: pngBase64 };
    expect(validateStimulusImage({ mediaType: 'image/png', data: `data:image/png;base64,${pngBase64}` })).toEqual(normalizedImage);

    const answerText = 'I pressed the blue button and it froze.';
    const recorded = await turn(
      sitting,
      {
        kind: 'answer',
        messageId: 'msg-image-turn-1',
        text: answerText,
        stimulusImage: { mediaType: 'image/png', data: `data:image/png;base64,${pngBase64}` },
        stimulusEvents: [{ kind: 'action', label: 'Pressed blue button', detail: null, atMs: 1_500 }],
      },
      T0 + 7,
    );
    expect(recorded.status).toBe('recorded');
    expect(structuredRequests).toHaveLength(2);
    expect(structuredRequests[1].images).toEqual([normalizedImage]);
    expect(structuredRequests[1].input).toContain('STIMULUS SNAPSHOT');

    // Image bytes appear in no conversation, stimulus-event, attempt, or session row.
    const storedJson = (
      await Promise.all([
        sql('SELECT * FROM turns WHERE session_digest = ?', sitting.sessionDigest),
        sql('SELECT * FROM session_stimulus_events WHERE session_digest = ?', sitting.sessionDigest),
        sql('SELECT * FROM turn_attempts WHERE session_digest = ?', sitting.sessionDigest),
        sql('SELECT * FROM sessions WHERE id_digest = ?', sitting.sessionDigest),
      ])
    ).map((rows) => JSON.stringify(rows)).join('');
    expect(storedJson).not.toContain(pngBase64);
    expect(storedJson).not.toContain(pngBase64.slice(-32));
    expect(storedJson).not.toContain('data:image/png');
    expect(await sql('SELECT text FROM turns WHERE session_digest = ? AND message_id = ?', sitting.sessionDigest, 'msg-image-turn-1'))
      .toEqual([{ text: answerText }]);
    expect(await count('session_stimulus_events', 'session_digest = ?', sitting.sessionDigest)).toBe(1);

    // Replay of the answered messageId replays stored turns and makes no second model call even with another image.
    const replayImage = { mediaType: 'image/png' as const, data: pngBase64 };
    const replayed = await turn(
      sitting,
      { kind: 'answer', messageId: 'msg-image-turn-1', text: answerText, stimulusImage: replayImage },
      T0 + 8,
    );
    expect(replayed).toEqual({ status: 'replay', turns: (recorded as Extract<typeof recorded, { status: 'recorded' }>).turns });
    expect(structuredRequests).toHaveLength(2);

    const overLimitBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(MAX_STIMULUS_IMAGE_BYTES),
    ]);
    const badImages: unknown[] = [
      { mediaType: 'image/png', data: 'not valid base64!!!' },
      { mediaType: 'image/png', data: Buffer.from('these bytes are not a png image').toString('base64') },
      { mediaType: 'image/gif', data: pngBase64 },
      { mediaType: 'image/png', data: 'iVBORw0KGgo' },
      { mediaType: 'image/png', data: overLimitBytes.toString('base64') },
      null,
      'image',
      {},
    ];
    const badBudget = budget();
    for (const badImage of badImages) {
      expect(await turn(
        sitting,
        {
          kind: 'answer',
          messageId: 'msg-bad-image',
          text: 'Must never be stored with a malformed image.',
          stimulusImage: badImage as never,
          stimulusEvents: [{ kind: 'action', label: 'Must not persist this event', detail: null, atMs: 10 }],
        },
        T0 + 9,
      )).toEqual({ status: 'invalid' });
      // Even a budget with room is untouched because invalid image fails before budget and storage.
      expect(await workspaceStub().beginTurn({
        sessionDigest: sitting.sessionDigest,
        request: { kind: 'answer', messageId: 'msg-bad-image', text: 'Must never be stored.', stimulusImage: badImage as never },
        budget: badBudget,
        now: T0 + 9,
      })).toEqual({ status: 'invalid' });
    }
    expect(await count('turns', 'message_id = ?', 'msg-bad-image')).toBe(0);
    expect(await count('session_stimulus_events', 'label = ?', 'Must not persist this event')).toBe(0);
    expect(await sql('SELECT 1 FROM budget_windows WHERE scope_key = ?', badBudget.counters[0].key)).toEqual([]);
    expect(structuredRequests).toHaveLength(2);

    // Non-HTML studies (text-only or external URL) drop stimulusImage before calling the provider.
    for (const [revIndex, nonHtmlStimulus] of [
      [3, null],
      [4, { title: 'External', task: 'Look', source: { kind: 'url' as const, url: 'https://proto.example/app' } }],
    ] as const) {
      expect(await client.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: revIndex - 1,
        idempotencyKey: `save-non-html-study-rev-${revIndex}`,
        protocol: protocol({ stimulus: nonHtmlStimulus }),
        now: T0 + 10 + revIndex,
      })).toEqual({ status: 'saved', revision: revIndex });
      const nonHtmlSitting = await opened(provider, STUDY, { revision: revIndex, now: T0 + 20 + revIndex });
      const countBefore = structuredRequests.length;
      expect((await turn(
        nonHtmlSitting,
        {
          kind: 'answer',
          messageId: `msg-drop-image-${revIndex}`,
          text: 'Text or URL answer.',
          stimulusImage: normalizedImage,
        },
        T0 + 30 + revIndex,
      )).status).toBe('recorded');
      expect(structuredRequests).toHaveLength(countBefore + 1);
      expect(structuredRequests.at(-1)?.images).toBeUndefined();
      expect(structuredRequests.at(-1)?.input).not.toContain('STIMULUS SNAPSHOT');
    }

    expect(await restoreRefuses()).toEqual({});
  });

  it('holds legacy saveRevision and saveRevisionV7 over each current V8 field while saveRevisionV8 sets or clears them', async () => {
    const stub = workspaceStub();
    const client = methodsClient();
    const html = '<!doctype html><html><body>Skew board</body></html>';
    const caseNames = [
      'provider voice input only',
      'provider interviewer voice only',
      'device interviewer voice only',
      'observeInteractions only',
      'non-legacy interview effort',
      'non-legacy analysis effort',
    ];

    for (const [index, name] of caseNames.entries()) {
      const studyId = crypto.randomUUID();
      expect(await stub.saveRevision({
        actor: EDITOR, studyId, projectId: NIGHT, expectedRevision: 0, protocol: protocol(), idempotencyKey: `skew-create-${index}-key`, now: T0,
      })).toEqual({ status: 'saved', revision: 1 });
      const put = await stub.putStudyStimulus({ actor: EDITOR, studyId, html, now: T0 + 1 });
      if (put.status !== 'stored') throw new Error('expected stored');
      const overrides: Partial<Protocol> =
        index === 0
          ? { voice: 'provider' }
          : index === 1
            ? { interviewerVoice: 'provider' }
            : index === 2
              ? { interviewerVoice: 'device' }
              : index === 3
                ? { stimulus: { title: 'Observed', task: 'Try', source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256, observeInteractions: true } } }
                : index === 4
                  ? { conversationReasoning: 'high', models: { ...protocol().models, interview: { ...protocol().models.interview, effort: 'high' } } }
                  : { models: { ...protocol().models, reading: { ...protocol().models.reading, effort: 'xhigh' } } };

      const isV9Case = index >= 4;
      const saveInput = {
        actor: EDITOR,
        studyId,
        expectedRevision: 1,
        protocol: protocol(overrides),
        idempotencyKey: `skew-v8-add-${index}-key`,
        now: T0 + 1,
      };
      expect(await (isV9Case ? stub.saveRevisionV9(saveInput) : stub.saveRevisionV8(saveInput))).toEqual({
        status: 'saved',
        revision: 2,
      });

      // Old 6.5 writer calls saveRevision (or saveRevisionV7 for a stimulus study): held as unavailable, nothing written.
      expect(await stub.saveRevision({
        actor: EDITOR, studyId, expectedRevision: 2, protocol: protocol(), idempotencyKey: `skew-old-save-${index}-key`, now: T0 + 2,
      })).toEqual({ status: 'unavailable' });
      expect(await stub.saveRevision({
        actor: EDITOR, studyId, expectedRevision: 2, protocol: protocol(overrides), idempotencyKey: `skew-legacy-v8-fields-${index}`, now: T0 + 2,
      })).toEqual({ status: 'unavailable' });
      expect(await stub.saveRevisionV7({
        actor: EDITOR, studyId, expectedRevision: 2, protocol: protocol(), idempotencyKey: `skew-old-v7-${index}-key`, now: T0 + 2,
      })).toEqual({ status: 'unavailable' });
      // For V9 non-legacy thinking efforts (cases 4 & 5), an old 6.6-6.9 writer calling saveRevisionV8 is ALSO held as unavailable!
      if (isV9Case) {
        expect(await stub.saveRevisionV8({
          actor: EDITOR, studyId, expectedRevision: 2, protocol: protocol(), idempotencyKey: `skew-old-v8-${index}-key`, now: T0 + 2,
        })).toEqual({ status: 'unavailable' });
      }
      expect(await stub.readStudy({ actor: EDITOR, studyId })).toMatchObject({ status: 'found', study: { revision: 2 } });

      // New client routes to saveRevisionV9 and writes revision 3.
      expect(await client.saveRevision({
        actor: EDITOR, studyId, expectedRevision: 2, protocol: protocol(overrides), idempotencyKey: `skew-client-v8-${index}-key`, now: T0 + 3,
      })).toEqual({ status: 'saved', revision: 3 });

      // Intentional full replacement through the New 6.6 client (routing through saveRevisionV8) turns every V8 field off.
      const cleared = await client.saveRevision({
        actor: EDITOR,
        studyId,
        expectedRevision: 3,
        protocol: protocol({ voice: 'off', interviewerVoice: 'off', stimulus: null }),
        idempotencyKey: `skew-v8-clear-${index}-key`,
        now: T0 + 4,
      });
      expect(cleared).toEqual({ status: 'saved', revision: 4 });
      const afterClear = await stub.readStudy({ actor: EDITOR, studyId });
      if (afterClear.status !== 'found') throw new Error('expected study');
      expect(afterClear.current.protocol.voice).toBe('off');
      expect('interviewerVoice' in afterClear.current.protocol).toBe(false);
      expect(afterClear.current.protocol.stimulus).toBeUndefined();

      // Once current revision carries no V8 fields, a legacy saveRevision is accepted again.
      expect(await stub.saveRevision({
        actor: EDITOR, studyId, expectedRevision: 4, protocol: protocol({ name: `Legacy writer ${name}` }),
        idempotencyKey: `skew-legacy-after-clear-${index}`, now: T0 + 5,
      })).toEqual({ status: 'saved', revision: 5 });
    }

    // Explicit round-trip through createDurableWorkspaceMethods: turn interviewerVoice: 'provider' ON in v2, then BACK OFF in v3.
    const roundTripStudy = crypto.randomUUID();
    expect(await client.saveRevision({
      actor: EDITOR,
      studyId: roundTripStudy,
      projectId: NIGHT,
      expectedRevision: 0,
      protocol: protocol(),
      idempotencyKey: 'v8-roundtrip-rev1',
      now: T0 + 10,
    })).toEqual({ status: 'saved', revision: 1 });
    expect(await client.saveRevision({
      actor: EDITOR,
      studyId: roundTripStudy,
      expectedRevision: 1,
      protocol: protocol({ interviewerVoice: 'provider' }),
      idempotencyKey: 'v8-roundtrip-rev2-on',
      now: T0 + 11,
    })).toEqual({ status: 'saved', revision: 2 });
    expect(await client.saveRevision({
      actor: EDITOR,
      studyId: roundTripStudy,
      expectedRevision: 2,
      protocol: protocol({ interviewerVoice: 'off' }),
      idempotencyKey: 'v8-roundtrip-rev3-off',
      now: T0 + 12,
    })).toEqual({ status: 'saved', revision: 3 });
    const roundTripRead = await client.readStudy({ actor: EDITOR, studyId: roundTripStudy });
    if (roundTripRead.status !== 'found') throw new Error('expected found');
    expect('interviewerVoice' in roundTripRead.current.protocol).toBe(false);

    expect(await restoreRefuses()).toEqual({});
  });
});
