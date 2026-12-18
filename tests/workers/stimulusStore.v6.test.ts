import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { MAX_STIMULUS_HTML_BYTES, type Protocol } from '../../src/lib/protocol/types';
import { MAX_STIMULUS_EVENTS_PER_TURN } from '../../src/lib/stimulus/bridge';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import { makeProtocol } from '../fixtures/protocol';
import { installProvider, opened, protocol, restoreRefuses, state, sweep, turn } from './conversationFixtures';
import { randomHex64, sql, T0 } from './fixtures';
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

    // Stimulus save on old 6.3 DO -> `unavailable` without ever calling `saveRevision`!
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
    expect(oldDoCalls).toEqual(['saveRevisionV7']);

    // Stimulus-free saves (`undefined` or `null`) route to `saveRevision` and succeed on 6.3 DO!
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
    expect(oldDoCalls).toEqual(['saveRevision']);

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
