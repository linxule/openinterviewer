import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset } from 'cloudflare:test';
import { GET as studyStimuliGET, POST as studyStimuliPOST } from '@/app/api/studies/[id]/stimuli/route';
import { POST as tryPOST } from '@/app/api/studies/[id]/try/route';
import { POST as consentPOST } from '@/app/p/api/consent/route';
import { POST as enterPOST } from '@/app/p/api/enter/route';
import { POST as finishPOST } from '@/app/p/api/finish/route';
import { GET as participantStimulusGET } from '@/app/p/api/stimulus/route';
import { POST as turnPOST } from '@/app/p/api/turn/route';
import type { PersonActor } from '@/lib/researcherActor';
import { MAX_STIMULUS_HTML_BYTES } from '@/lib/protocol/types';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import { PARTICIPANT_SESSION_HEADER } from '@/services/participantHeaders';
import { SESSION_IDLE_MS } from '../../cloudflare/workspace/conversation';
import {
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  ORIGIN,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';
import { installProvider, protocol, restoreRefuses } from './conversationFixtures';
import { sql, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { OTHER_STUDY, seedWorkspace, STUDY } from './marksFixtures';
import { EDITOR, OUTSIDER, OWNER, READER } from './peopleFixtures';

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const WORKER_ENV = cloudflareEnv();

function installAs(
  actor: PersonActor | 'unauthenticated' | 'service-token',
  client: { kind: 'address'; address: string } | { kind: 'subrequest' } = { kind: 'address', address: '203.0.113.55' },
) {
  const merged = {
    ...WORKER_ENV,
    ...testEnv,
    APP_BASE_URL: ORIGIN,
    PARTICIPANT_TOKEN_SECRET: WORKER_ENV.PARTICIPANT_TOKEN_SECRET,
    RATE_LIMIT_SALT: String(testEnv.RATE_LIMIT_SALT ?? WORKER_ENV.RATE_LIMIT_SALT),
  };
  stubEnv(WORKER_ENV);
  installInvocation(
    withActorVerifier(merged, () => {
      if (actor === 'unauthenticated') return { status: 'unauthenticated' };
      if (actor === 'service-token') return { status: 'service-token' };
      return { status: 'person', actor };
    }),
    client,
  );
}

describe('Stimulus HTTP routes against real WorkspaceStore in workerd', () => {
  beforeEach(async () => {
    await seedWorkspace();
    installAs(EDITOR);
  });

  afterEach(async () => {
    clearInvocation();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await reset();
  });

  it('POST & GET /api/studies/[id]/stimuli enforces auth, Can read 403, > 1 MiB 413, stores valid HTML without logging HTML content, and serves saved HTML', async () => {
    const secretMarker = 'UNIQUE_PROTOTYPE_MARKER_DO_NOT_LOG_98765';
    const html = `<!doctype html><html><body><main>${secretMarker}</main></body></html>`;
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const postJson = (studyId: string, body: unknown, headers: Record<string, string> = {}) =>
      studyStimuliPOST(
        new Request(`${ORIGIN}/api/studies/${studyId}/stimuli`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
      );

    // Cross-origin and unsupported Content-Type checks precede auth/storage.
    expect((await postJson(STUDY, { html }, { Origin: 'https://evil.example.org' })).status).toBe(403);
    expect(
      (
        await studyStimuliPOST(
          new Request(`${ORIGIN}/api/studies/${STUDY}/stimuli`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: html,
          }),
        )
      ).status,
    ).toBe(415);

    // Auth checks: unauthenticated -> 401, service-token -> 403.
    installAs('unauthenticated');
    expect((await postJson(STUDY, { html })).status).toBe(401);

    installAs('service-token');
    expect((await postJson(STUDY, { html })).status).toBe(403);

    // Role checks: Can read -> 403, non-member outsider -> 404.
    installAs(READER);
    const readerDenied = await postJson(STUDY, { html });
    expect(readerDenied.status).toBe(403);
    expect(await readerDenied.json()).toMatchObject({ status: 'forbidden' });

    installAs(OUTSIDER);
    expect((await postJson(STUDY, { html })).status).toBe(404);

    // Size bounds: > 1 MiB HTML rejected with 413 too-large; > 1_250_000 JSON body rejected with 413.
    installAs(EDITOR);
    const over1MiB = await postJson(STUDY, { html: 'a'.repeat(MAX_STIMULUS_HTML_BYTES + 1) });
    expect(over1MiB.status).toBe(413);
    expect(await over1MiB.json()).toMatchObject({ status: 'too-large' });

    const hugeEnvelope = await postJson(
      STUDY,
      JSON.stringify({ html: 'b'.repeat(MAX_STIMULUS_HTML_BYTES), pad: 'x'.repeat(250_000) }),
    );
    expect(hugeEnvelope.status).toBe(413);

    // Valid store via JSON and deduplicated store via text/html.
    const storedRes = await postJson(STUDY, { html });
    expect(storedRes.status).toBe(200);
    const storedBody = (await storedRes.json()) as {
      status: string;
      stimulusId: string;
      sha256: string;
      byteLength: number;
    };
    expect(storedBody).toEqual({
      status: 'stored',
      stimulusId: expect.stringMatching(/^stim-/),
      sha256: sha256Hex(html),
      byteLength: Buffer.byteLength(html, 'utf8'),
    });

    const rawHtmlRes = await studyStimuliPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY}/stimuli`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: html,
      }),
    );
    expect(rawHtmlRes.status).toBe(200);
    expect(await rawHtmlRes.json()).toEqual(storedBody);

    // Can read viewer CAN read stored HTML via GET; outsider gets 404.
    installAs(READER);
    const readRes = await studyStimuliGET(
      new Request(`${ORIGIN}/api/studies/${STUDY}/stimuli?id=${encodeURIComponent(storedBody.stimulusId)}`),
    );
    expect(readRes.status).toBe(200);
    expect(await readRes.json()).toMatchObject({
      status: 'found',
      stimulusId: storedBody.stimulusId,
      html,
      sha256: storedBody.sha256,
    });

    installAs(OUTSIDER);
    const outsiderRead = await studyStimuliGET(
      new Request(`${ORIGIN}/api/studies/${STUDY}/stimuli?id=${encodeURIComponent(storedBody.stimulusId)}`),
    );
    expect(outsiderRead.status).toBe(404);

    // Never log HTML content.
    const loggedLines = logSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(loggedLines).not.toContain(secretMarker);
    expect(await restoreRefuses()).toEqual({});
  });

  it('GET /p/api/stimulus enforces subrequest 403, session authority, revision pinning, and parallel-tab session selector isolation, plus turn & try stimulusEvents', async () => {
    const stub = workspaceStub();
    const client = createDurableWorkspaceMethods({
      namespace: testEnv.WORKSPACE_STORE,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '',
      rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    });
    const provider = installProvider();

    const htmlA = '<!doctype html><html><body>Prototype Revision 2 (Tab A)</body></html>';
    const htmlB = '<!doctype html><html><body>Prototype Revision 3 (Tab B)</body></html>';
    const htmlOther = '<!doctype html><html><body>Other study prototype</body></html>';

    const putA = await stub.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: htmlA, now: T0 + 1 });
    const putB = await stub.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: htmlB, now: T0 + 2 });
    const putOther = await stub.putStudyStimulus({ actor: OUTSIDER, studyId: OTHER_STUDY, html: htmlOther, now: T0 + 3 });
    if (putA.status !== 'stored' || putB.status !== 'stored' || putOther.status !== 'stored') {
      throw new Error('expected stored stimuli');
    }

    // Save revision 2 with stimA and create a participant link.
    const protoRev2 = protocol({
      stimulus: {
        title: 'Flow A',
        task: 'Complete Flow A.',
        source: { kind: 'html', stimulusId: putA.stimulusId, sha256: putA.sha256 },
      },
    });
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'save-revision-2-stim-a',
        protocol: protoRev2,
        now: T0 + 5,
      }),
    ).toEqual({ status: 'saved', revision: 2 });

    const createdLink = await client.createLink({
      actor: OWNER,
      studyId: STUDY,
      label: 'Workshop cohort',
      expiresAt: null,
      now: T0 + 6,
    });
    if (createdLink.status !== 'created') throw new Error('expected link');

    const startTabSession = async () => {
      const entered = await enterPOST(
        new Request(`${ORIGIN}/p/api/enter`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: createdLink.code }),
        }),
      );
      expect(entered.status).toBe(200);
      const { offer } = (await entered.json()) as { offer: string };
      const consented = await consentPOST(
        new Request(`${ORIGIN}/p/api/consent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ offer, language: 'en' }),
        }),
      );
      expect(consented.status).toBe(200);
      const { handle } = (await consented.json()) as { handle: string };
      const cookiePair = consented.headers.get('set-cookie')!.split(';')[0];
      return { handle, cookiePair };
    };

    // Tab A enters and consents under revision 2 (stimA).
    const tabA = await startTabSession();

    // Study advances to revision 3 with stimB!
    const protoRev3 = protocol({
      stimulus: {
        title: 'Flow B',
        task: 'Complete Flow B.',
        source: { kind: 'html', stimulusId: putB.stimulusId, sha256: putB.sha256 },
      },
    });
    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 2,
        idempotencyKey: 'save-revision-3-stim-b',
        protocol: protoRev3,
        now: T0 + 10,
      }),
    ).toEqual({ status: 'saved', revision: 3 });

    // Tab B enters and consents under revision 3 (stimB) in the SAME browser cookie jar!
    const tabB = await startTabSession();
    const sharedBrowserCookieHeader = `${tabA.cookiePair}; ${tabB.cookiePair}`;

    // 1. Workers subrequest is refused with 403 before touching storage.
    installAs(EDITOR, { kind: 'subrequest' });
    const subreqRes = await participantStimulusGET(
      new Request(`${ORIGIN}/p/api/stimulus?id=${encodeURIComponent(putA.stimulusId)}`, {
        headers: {
          Cookie: sharedBrowserCookieHeader,
          [PARTICIPANT_SESSION_HEADER]: tabA.handle,
        },
      }),
    );
    expect(subreqRes.status).toBe(403);

    // Restore normal client invocation.
    installAs(EDITOR);

    // 2. Session authority: missing cookie -> 401; missing selector header -> 401; unknown handle -> 401.
    expect(
      (
        await participantStimulusGET(
          new Request(`${ORIGIN}/p/api/stimulus?id=${encodeURIComponent(putA.stimulusId)}`, {
            headers: { [PARTICIPANT_SESSION_HEADER]: tabA.handle },
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await participantStimulusGET(
          new Request(`${ORIGIN}/p/api/stimulus?id=${encodeURIComponent(putA.stimulusId)}`, {
            headers: { Cookie: sharedBrowserCookieHeader },
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await participantStimulusGET(
          new Request(`${ORIGIN}/p/api/stimulus?id=${encodeURIComponent(putA.stimulusId)}`, {
            headers: {
              Cookie: sharedBrowserCookieHeader,
              [PARTICIPANT_SESSION_HEADER]: '00000000-0000-4000-8000-000000000000',
            },
          }),
        )
      ).status,
    ).toBe(401);

    // 3. Parallel-tab isolation + revision pinning:
    // Tab A (pinned to revision 2) reads stimA (200) and gets 404 on stimB and putOther!
    const getStimulus = (handle: string, stimulusId: string) =>
      participantStimulusGET(
        new Request(`${ORIGIN}/p/api/stimulus?id=${encodeURIComponent(stimulusId)}`, {
          headers: {
            Cookie: sharedBrowserCookieHeader,
            [PARTICIPANT_SESSION_HEADER]: handle,
          },
        }),
      );

    const tabAReadA = await getStimulus(tabA.handle, putA.stimulusId);
    expect(tabAReadA.status).toBe(200);
    expect(await tabAReadA.json()).toEqual({ status: 'found', html: htmlA, sha256: putA.sha256 });

    expect((await getStimulus(tabA.handle, putB.stimulusId)).status).toBe(404);
    expect((await getStimulus(tabA.handle, putOther.stimulusId)).status).toBe(404);

    // Tab B (pinned to revision 3) reads stimB (200) and gets 404 on stimA!
    const tabBReadB = await getStimulus(tabB.handle, putB.stimulusId);
    expect(tabBReadB.status).toBe(200);
    expect(await tabBReadB.json()).toEqual({ status: 'found', html: htmlB, sha256: putB.sha256 });
    expect((await getStimulus(tabB.handle, putA.stimulusId)).status).toBe(404);

    // 4. POST /p/api/turn forwards stimulusEvents, rejects malformed events with 400, and keeps turns.text clean.
    provider.say('Welcome. Try Flow A.');
    const openRes = await turnPOST(
      new Request(`${ORIGIN}/p/api/turn`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sharedBrowserCookieHeader,
          [PARTICIPANT_SESSION_HEADER]: tabA.handle,
        },
        body: JSON.stringify({ kind: 'opening' }),
      }),
    );
    expect(openRes.status).toBe(200);

    const malformedTurn = await turnPOST(
      new Request(`${ORIGIN}/p/api/turn`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sharedBrowserCookieHeader,
          [PARTICIPANT_SESSION_HEADER]: tabA.handle,
        },
        body: JSON.stringify({
          kind: 'answer',
          messageId: 'msg-bad-events-01',
          text: 'Hello',
          stimulusEvents: [{ kind: 'not-a-valid-kind', label: 'Bad', atMs: 100 }],
        }),
      }),
    );
    expect(malformedTurn.status).toBe(400);

    provider.say('What happened when you reached Step 2?');
    const validTurn = await turnPOST(
      new Request(`${ORIGIN}/p/api/turn`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sharedBrowserCookieHeader,
          [PARTICIPANT_SESSION_HEADER]: tabA.handle,
        },
        body: JSON.stringify({
          kind: 'answer',
          messageId: 'msg-good-events-01',
          text: 'I got through Step 2.',
          stimulusEvents: [
            { kind: 'step', label: 'Reached Step 2', detail: 'confirmed', atMs: 2_500 },
          ],
        }),
      }),
    );
    expect(validTurn.status).toBe(200);
    expect(provider.requests.at(-1)?.body.input).toContain('STIMULUS OBSERVATIONS');
    expect(provider.requests.at(-1)?.body.input).toContain('- (step) Reached Step 2: confirmed');

    const storedTurns = await sql<{ seq: number; text: string }>(`SELECT seq, text FROM turns WHERE role = 'participant'`);
    expect(storedTurns).toEqual([{ seq: 2, text: 'I got through Step 2.' }]);

    // 5. POST /api/studies/[id]/try forwards stimulusEvents into interviewerTurn and rejects malformed events.
    const badTry = await tryPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY}/try`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocol: protoRev2,
          language: 'en',
          minutesSinceStart: 1,
          turns: [
            { role: 'interviewer', text: 'Try it.', covered: [], revisit: [], profile: [] },
            { role: 'participant', text: 'Done.' },
          ],
          stimulusEvents: [{ kind: 'bogus', label: 'x', atMs: 1 }],
        }),
      }),
    );
    expect(badTry.status).toBe(400);

    provider.say('Tell me about clicking Submit in the preview.');
    const goodTry = await tryPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY}/try`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocol: protoRev2,
          language: 'en',
          minutesSinceStart: 1,
          turns: [
            { role: 'interviewer', text: 'Try it.', covered: [], revisit: [], profile: [] },
            { role: 'participant', text: 'I pressed Submit.' },
          ],
          stimulusEvents: [{ kind: 'action', label: 'Clicked Submit', detail: null, atMs: 1_200 }],
        }),
      }),
    );
    expect(goodTry.status).toBe(200);
    expect(provider.requests.at(-1)?.body.input).toContain('STIMULUS OBSERVATIONS');
    expect(provider.requests.at(-1)?.body.input).toContain('- (action) Clicked Submit');

    // On a stimulus-free draft protocol, stimulusEvents are ignored rather than prompting fabricated observations.
    provider.say('Tell me about your shift.');
    const noStimulusTry = await tryPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY}/try`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocol: protocol(),
          language: 'en',
          minutesSinceStart: 1,
          turns: [
            { role: 'interviewer', text: 'Tell me about your work.', covered: [], revisit: [], profile: [] },
            { role: 'participant', text: 'Busy morning.' },
          ],
          stimulusEvents: [{ kind: 'action', label: 'Fabricated click', detail: null, atMs: 900 }],
        }),
      }),
    );
    expect(noStimulusTry.status).toBe(200);
    expect(provider.requests.at(-1)?.body.input).not.toContain('STIMULUS OBSERVATIONS');
    expect(provider.requests.at(-1)?.body.input).not.toContain('Fabricated click');

    expect(await restoreRefuses()).toEqual({});
  });

  it('GET /p/api/stimulus returns 404 immediately after finishSession, endInProgress, revokeLink, and idle lapse (SESSION_IDLE_MS)', async () => {
    const stub = workspaceStub();
    const client = createDurableWorkspaceMethods({
      namespace: testEnv.WORKSPACE_STORE,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '',
      rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    });
    const html = '<!doctype html><html><body>Confidential prototype</body></html>';
    const put = await stub.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html, now: T0 + 1 });
    if (put.status !== 'stored') throw new Error('expected stored');

    expect(
      await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: 'save-rev-2-confidential-stim',
        protocol: protocol({
          stimulus: {
            title: 'Confidential flow',
            task: 'Walk through step 1.',
            source: { kind: 'html', stimulusId: put.stimulusId, sha256: put.sha256 },
          },
        }),
        now: T0 + 2,
      }),
    ).toEqual({ status: 'saved', revision: 2 });

    const makeLinkAndStartSession = async (label: string) => {
      const link = await client.createLink({
        actor: OWNER,
        studyId: STUDY,
        label,
        expiresAt: null,
        now: Date.now(),
      });
      if (link.status !== 'created') throw new Error('expected link');
      const entered = await enterPOST(
        new Request(`${ORIGIN}/p/api/enter`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: link.code }),
        }),
      );
      const { offer } = (await entered.json()) as { offer: string };
      const consented = await consentPOST(
        new Request(`${ORIGIN}/p/api/consent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ offer, language: 'en' }),
        }),
      );
      expect(consented.status).toBe(200);
      const { handle } = (await consented.json()) as { handle: string };
      const cookiePair = consented.headers.get('set-cookie')!.split(';')[0];
      return { linkId: link.link.id, handle, cookiePair };
    };

    const getStim = (tab: { handle: string; cookiePair: string }) =>
      participantStimulusGET(
        new Request(`${ORIGIN}/p/api/stimulus?id=${encodeURIComponent(put.stimulusId)}`, {
          headers: {
            Cookie: tab.cookiePair,
            [PARTICIPANT_SESSION_HEADER]: tab.handle,
          },
        }),
      );

    // 1. finishSession -> 404
    const finishedTab = await makeLinkAndStartSession('Finish link');
    expect((await getStim(finishedTab)).status).toBe(200);
    const finRes = await finishPOST(
      new Request(`${ORIGIN}/p/api/finish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: finishedTab.cookiePair,
          [PARTICIPANT_SESSION_HEADER]: finishedTab.handle,
        },
        body: '{}',
      }),
    );
    expect(finRes.status).toBe(200);
    expect((await getStim(finishedTab)).status).toBe(404);

    // 2. endInProgress -> 404
    const researcherEndedTab = await makeLinkAndStartSession('End-in-progress link');
    expect((await getStim(researcherEndedTab)).status).toBe(200);
    expect(await client.endInProgress({ actor: EDITOR, studyId: STUDY, now: Date.now() })).toMatchObject({
      status: 'ended',
      ended: 1,
    });
    expect((await getStim(researcherEndedTab)).status).toBe(404);

    // 3. revokeLink -> 404
    const revokedTab = await makeLinkAndStartSession('Revoke link');
    expect((await getStim(revokedTab)).status).toBe(200);
    expect(await client.revokeLink({ actor: OWNER, linkId: revokedTab.linkId, now: Date.now() })).toMatchObject({
      status: 'revoked',
      ended: 1,
    });
    expect((await getStim(revokedTab)).status).toBe(404);

    // 4. Idle lapse (SESSION_IDLE_MS) before any alarm sweep -> 404 without mutating storage
    const startedAt = Date.now();
    const lapsedTab = await makeLinkAndStartSession('Idle lapse link');
    expect((await getStim(lapsedTab)).status).toBe(200);
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + SESSION_IDLE_MS + 1_000);
    expect((await getStim(lapsedTab)).status).toBe(404);

    expect(await restoreRefuses()).toEqual({});
  });
});
