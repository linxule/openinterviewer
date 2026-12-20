// A 6.0 study in the object: versions that are only ever added, collecting,
// links, the interviews in progress and the kept ones, as the members of a
// synthetic installation's project reach them through the object's methods.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runDurableObjectAlarm } from 'cloudflare:test';
import { serializedBytes } from '../../src/lib/byteSize';
import { defaultLinkLabel } from '../../src/lib/storage/types';
import { PROTOCOL_LIMITS } from '../../src/lib/protocol/validate';
import type { Protocol } from '../../src/lib/protocol/types';
import { createHash } from 'node:crypto';
import {
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
  legacyCanonicalAnalysisProtocolJson,
  legacyCanonicalInterviewProtocolJson,
} from '../../src/lib/protocol/slices';
import { GROUNDS, studyGround } from '../../src/lib/protocol/ground';
import { targetKey } from '../../src/lib/reading/types';
import { alarmAt, count, DAY, HOUR, randomHex64, setMaintenance, sql, T0 } from './fixtures';
import { workspaceStub } from './helpers';
import { LINK_CLEANUP_GRACE_MS } from '../../cloudflare/workspace/scheduler';
import {
  answer,
  answered,
  budget,
  finished,
  installProvider,
  makeLink,
  MINUTE,
  opened,
  protocol,
  restoreRefuses,
  saveNext,
  saveStudy,
  sit,
  state,
  sweep,
  type Provider,
} from './conversationFixtures';
import { asPerson, EDITOR, idOf, NIGHT, OTHER, OUTSIDER, OWNER, READER, seedInstallation } from './peopleFixtures';

let provider: Provider;

beforeEach(async () => {
  await reset();
  await seedInstallation();
  provider = installProvider();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saving a version', () => {
  it('creates the study with its first version, and adds each later one beside it', async () => {
    const studyId = await saveStudy({ name: 'First words' });
    expect(await saveNext(studyId, 1, { name: 'Second words' }, OWNER, T0 + HOUR)).toEqual({ status: 'saved', revision: 2 });

    const read = await workspaceStub().readStudy({ actor: EDITOR, studyId });
    expect(read).toMatchObject({
      status: 'found',
      study: { id: studyId, projectId: NIGHT, revision: 2, collecting: 'open', createdAt: T0, updatedAt: T0 + HOUR },
      current: { studyId, revision: 2, createdAt: T0 + HOUR, createdBy: { by: idOf(OWNER) }, protocol: { name: 'Second words' } },
      people: [asPerson(OWNER)],
    });
    expect(await workspaceStub().readRevision({ actor: EDITOR, studyId, revision: 1 }))
      .toMatchObject({ status: 'found', revision: { revision: 1, createdBy: { by: idOf(EDITOR) }, protocol: { name: 'First words' } }, people: [asPerson(EDITOR)] });
    expect(await workspaceStub().readRevision({ actor: EDITOR, studyId, revision: 3 })).toEqual({ status: 'not-found' });
  });

  it('tells a second editor who saved first, and stores nothing of theirs', async () => {
    const studyId = await saveStudy();
    expect(await saveNext(studyId, 1, { name: 'The editor\'s words' }, EDITOR)).toEqual({ status: 'saved', revision: 2 });

    const late = await saveNext(studyId, 1, { name: 'The owner\'s words' }, OWNER);

    expect(late).toMatchObject({
      status: 'stale',
      current: { revision: 2, createdBy: { by: idOf(EDITOR) }, protocol: { name: 'The editor\'s words' } },
      people: [asPerson(EDITOR)],
    });
    expect(await count('study_revisions', 'study_id = ?', studyId)).toBe(2);
    // A new study under an id that is taken is the same collision.
    const again = await workspaceStub().saveRevision({
      actor: OWNER, studyId, projectId: NIGHT, expectedRevision: 0, protocol: protocol(), idempotencyKey: crypto.randomUUID(), now: T0,
    });
    expect(again).toMatchObject({ status: 'stale', current: { revision: 2 } });
  });

  it('says nothing of a study to someone outside its project who names its id in their own', async () => {
    const studyId = await saveStudy({ name: 'Night shifts, in confidence' });
    // The outsider owns the other project and is no member of this study's.
    const reply = await workspaceStub().saveRevision({
      actor: OUTSIDER, studyId, projectId: OTHER, expectedRevision: 0, protocol: protocol(), idempotencyKey: crypto.randomUUID(), now: T0,
    });
    expect(reply).toEqual({ status: 'not-found' });
    expect(await sql('SELECT project_id, revision FROM studies WHERE id = ?', studyId)).toEqual([{ project_id: NIGHT, revision: 1 }]);
    // Nor to someone who created a study that has since moved, repeating that save under its key.
    const moved = crypto.randomUUID();
    const create = () => workspaceStub().saveRevision({
      actor: OUTSIDER, studyId: moved, projectId: OTHER, expectedRevision: 0, protocol: protocol(), idempotencyKey: 'key-0000000000000009', now: T0,
    });
    expect(await create()).toEqual({ status: 'saved', revision: 1 });
    await sql('UPDATE studies SET project_id = ? WHERE id = ?', NIGHT, moved);
    expect(await create()).toEqual({ status: 'not-found' });
  });

  it('answers a repeated save from its record, and refuses its key for anything else', async () => {
    const studyId = await saveStudy();
    const save = (name: string, idempotencyKey: string) => workspaceStub().saveRevision({
      actor: EDITOR, studyId, expectedRevision: 1, protocol: protocol({ name }), idempotencyKey, now: T0,
    });

    expect(await save('Edited', 'key-0000000000000001')).toEqual({ status: 'saved', revision: 2 });
    expect(await save('Edited', 'key-0000000000000001')).toEqual({ status: 'saved', revision: 2 });
    expect(await save('Edited again', 'key-0000000000000001')).toEqual({ status: 'key-reused' });
    expect(await count('study_revisions', 'study_id = ?', studyId)).toBe(2);
  });

  it('lets two studies use the same save key independently', async () => {
    const first = await saveStudy();
    const second = await saveStudy();
    const key = 'key-0000000000000001';
    const save = (studyId: string) => workspaceStub().saveRevision({
      actor: EDITOR, studyId, expectedRevision: 1, protocol: protocol(), idempotencyKey: key, now: T0,
    });
    expect(await save(first)).toEqual({ status: 'saved', revision: 2 });
    // The earlier release stored an unqualified key. It still replays for its study only.
    await sql("UPDATE idempotency_receipts SET key_digest = ? WHERE operation_family = 'revision-save' AND key_digest = ?", key, `${first}:${key}`);
    expect(await save(second)).toEqual({ status: 'saved', revision: 2 });
    expect(await save(first)).toEqual({ status: 'saved', revision: 2 });
    expect(await save(second)).toEqual({ status: 'saved', revision: 2 });
  });

  it('stores no version of a protocol a participant could not read', async () => {
    const studyId = crypto.randomUUID();
    const reply = await workspaceStub().saveRevision({
      actor: EDITOR, studyId, projectId: NIGHT, expectedRevision: 0, idempotencyKey: crypto.randomUUID(), now: T0,
      protocol: protocol({ thankYou: { en: 'Thank you.' } }),
    });
    expect(reply).toEqual({ status: 'invalid' });
    expect(await count('studies', 'id = ?', studyId)).toBe(0);
  });

  it('is held while the workspace is frozen, and still reads', async () => {
    const studyId = await saveStudy();
    await setMaintenance('frozen');
    expect(await saveNext(studyId, 1)).toEqual({ status: 'held', reason: 'maintenance' });
    expect(await workspaceStub().readStudy({ actor: EDITOR, studyId })).toMatchObject({ status: 'found' });
  });
});

describe('a study\'s colour', () => {
  it('is the one its version holds wherever the study is shown, a change is a new version, and a session keeps the page it accepted', async () => {
    const studyId = await saveStudy({ ground: 'teal' });
    const link = await makeLink(studyId);
    const sitting = await opened(provider, studyId);
    const listed = async () => {
      const reply = await workspaceStub().listStudies({ actor: READER, projectId: NIGHT, now: T0 + HOUR });
      if (reply.status !== 'studies') throw new Error(reply.status);
      return reply.studies.find((study) => study.id === studyId)?.ground;
    };
    const offered = () => workspaceStub().enterLink({ linkId: link, now: T0, presentedSessions: [] });

    expect(await listed()).toBe('teal');
    expect(await offered()).toMatchObject({ status: 'offered', revision: 1, ground: 'teal' });
    expect(await state(sitting)).toMatchObject({ status: 'open', page: { ground: 'teal' } });

    expect(await saveNext(studyId, 1, { ground: 'plum' })).toEqual({ status: 'saved', revision: 2 });
    expect(await listed()).toBe('plum');
    expect(await offered()).toMatchObject({ revision: 2, ground: 'plum' });
    expect(await state(sitting)).toMatchObject({ status: 'open', page: { ground: 'teal' } });
  });

  it('is the one the id gives a study that holds none, or holds a colour this release does not offer', async () => {
    const studyId = await saveStudy();
    // A version a later release wrote, with a colour this one does not know.
    await sql(
      `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json)
       SELECT study_id, 2, created_at, created_by, json_set(protocol_json, '$.ground', 'chartreuse') FROM study_revisions WHERE study_id = ? AND revision = 1`,
      studyId,
    );
    await sql('UPDATE studies SET revision = 2 WHERE id = ?', studyId);
    const reply = await workspaceStub().listStudies({ actor: READER, projectId: NIGHT, now: T0 + HOUR });
    if (reply.status !== 'studies') throw new Error(reply.status);
    expect(reply.studies.find((study) => study.id === studyId)?.ground).toBe(studyGround(studyId));
    const read = await workspaceStub().readStudy({ actor: READER, studyId });
    if (read.status !== 'found') throw new Error(read.status);
    expect(read.current.protocol.ground).toBeUndefined();
  });

  it('refuses a colour that is not one of the palette\'s', async () => {
    expect(await workspaceStub().saveRevision({
      actor: EDITOR, studyId: crypto.randomUUID(), projectId: NIGHT, expectedRevision: 0,
      protocol: { ...protocol(), ground: 'chartreuse' as never }, idempotencyKey: crypto.randomUUID(), now: T0,
    })).toMatchObject({ status: 'invalid' });
  });
});

describe('adding a code', () => {
  it('does not append a revision past the code count or UTF-8 byte limit', async () => {
    const codebook = Array.from({ length: PROTOCOL_LIMITS.codes }, (_, i) => ({
      id: String(i), label: `Code ${i}`, addedBy: idOf(EDITOR),
    }));
    const fullBook = await saveStudy({ reading: { ...protocol().reading, codebook } });

    const large = protocol({ instructions: Array.from({ length: 10 }, () => ({ title: '', text: '' })) });
    // Each block stays within its own limit; together they leave less than one code's worth of bytes.
    const charsPerBlock = Math.floor((PROTOCOL_LIMITS.bytes - serializedBytes(large)) / (3 * large.instructions.length));
    for (const block of large.instructions) block.text = '字'.repeat(charsPerBlock);
    const fullProtocol = await saveStudy(large);

    for (const studyId of [fullBook, fullProtocol]) {
      expect(await workspaceStub().addCode({ actor: EDITOR, studyId, label: 'One more', now: T0 })).toEqual({ status: 'invalid' });
      expect(await count('study_revisions', 'study_id = ?', studyId)).toBe(1);
    }
  });

  it('validates the new code, not unrelated limits on a previously stored revision', async () => {
    const studyId = await saveStudy();
    const stored = protocol({ name: 's'.repeat(PROTOCOL_LIMITS.name + 1) });
    await sql('INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, 2, ?, ?, ?)',
      studyId, T0, idOf(EDITOR), JSON.stringify(stored));
    await sql('UPDATE studies SET revision = 2 WHERE id = ?', studyId);
    const add = (label: string) => workspaceStub().addCode({ actor: EDITOR, studyId, label, now: T0 });
    expect(await add('x'.repeat(PROTOCOL_LIMITS.codeLabel + 1))).toEqual({ status: 'invalid' });
    expect(await add('Coordination')).toMatchObject({ status: 'added', revision: 3 });
    const read = await workspaceStub().readStudy({ actor: EDITOR, studyId });
    expect(read).toMatchObject({ status: 'found', current: { protocol: { name: stored.name } } });
  });

  it('keeps both codes when two people add one from the same version', async () => {
    const studyId = await saveStudy();
    const add = (actor: typeof EDITOR, label: string, definition?: string) =>
      workspaceStub().addCode({ actor, studyId, label, definition, now: T0 + MINUTE });

    const first = await add(EDITOR, 'Letting go', 'Deciding what not to do');
    const second = await add(OWNER, 'Asking for help');

    expect(first).toMatchObject({ status: 'added', revision: 2, code: { label: 'Letting go', definition: 'Deciding what not to do', addedBy: idOf(EDITOR) }, people: [asPerson(EDITOR)] });
    expect(second).toMatchObject({ status: 'added', revision: 3, code: { label: 'Asking for help', addedBy: idOf(OWNER) } });
    const read = await workspaceStub().readStudy({ actor: EDITOR, studyId });
    if (read.status !== 'found') throw new Error(read.status);
    expect(read.current.createdBy).toEqual({ by: idOf(OWNER) });
    expect(read.current.protocol.reading.codebook.map((code) => code.label)).toEqual(['Letting go', 'Asking for help']);
    // Who added each code is named with the version, not only who saved it.
    expect(read.people).toEqual([asPerson(EDITOR), asPerson(OWNER)]);
    expect(read.current.protocol.name).toBe(protocol().name);

    // The same label again is the code that exists; no version is written for it.
    expect(await add(OWNER, ' Letting go ')).toEqual({ status: 'exists', code: (first as { code: unknown }).code, people: [asPerson(EDITOR)] });
    expect(await count('study_revisions', 'study_id = ?', studyId)).toBe(3);
  });
});

describe('links', () => {
  it('names a link as the researcher did, or by its date, and lists them newest first with the interviews each brought', async () => {
    const studyId = await saveStudy();
    const spring = await makeLink(studyId, { label: '  Spring cohort ', now: T0 });
    const unnamed = await makeLink(studyId, { now: T0 + DAY, expiresAt: T0 + 3 * DAY });
    await finished(provider, studyId, { linkId: spring });
    await opened(provider, studyId, { linkId: spring });

    const listed = await workspaceStub().listLinks({ actor: EDITOR, studyId, now: T0 + DAY });

    expect(listed).toEqual({
      status: 'links',
      links: [
        { id: unnamed, studyId, label: defaultLinkLabel(T0 + DAY), createdAt: T0 + DAY, expiresAt: T0 + 3 * DAY, revokedAt: null, interviews: 0 },
        { id: spring, studyId, label: 'Spring cohort', createdAt: T0, expiresAt: null, revokedAt: null, interviews: 1 },
      ],
    });
    // A name that cannot be shown as typed is refused, not stored in part.
    expect(await workspaceStub().createLink({ actor: EDITOR, studyId, label: '\u0000Autumn', expiresAt: null, now: T0, linkId: randomHex64() }))
      .toEqual({ status: 'invalid' });
  });

  it('offers the current version\'s page in each language, and says why a link does not open', async () => {
    const studyId = await saveStudy();
    await saveNext(studyId, 1, { name: 'Renamed' });
    const live = await makeLink(studyId);
    const expiring = await makeLink(studyId, { expiresAt: T0 + HOUR });
    const stub = workspaceStub();
    const enter = (linkId: string, now = T0) => stub.enterLink({ linkId, now, presentedSessions: [] });

    expect(await enter(live)).toEqual({
      status: 'offered', linkId: live, studyId, revision: 2, ground: studyGround(studyId), languages: ['en', 'fr'],
      page: [
        { language: 'en', label: 'Research consent', name: 'Renamed', blocks: ['You can stop at any time.'], acceptLabel: 'I agree' },
        { language: 'fr', label: 'Consentement', name: 'Renamed', blocks: ['Vous pouvez arrêter à tout moment.'], acceptLabel: "J'accepte" },
      ],
    });
    expect(await enter(randomHex64())).toEqual({ status: 'not-found' });
    expect(await enter(expiring, T0 + HOUR)).toEqual({ status: 'expired' });
  });

  it('pauses new participants and leaves the one in progress to finish', async () => {
    const studyId = await saveStudy();
    const sitting = await opened(provider, studyId);
    const stub = workspaceStub();

    expect(await workspaceStub().setCollecting({ actor: EDITOR, studyId, collecting: 'paused', now: T0 + HOUR }))
      .toEqual({ status: 'set' });

    expect(await stub.enterLink({ linkId: sitting.linkId, now: T0 + HOUR, presentedSessions: [] })).toEqual({ status: 'paused' });
    // Someone who opened the consent page before the pause is told the same at consent.
    expect(await stub.startSession({
      sessionDigest: randomHex64(), linkId: sitting.linkId, studyId, revision: 1, language: 'en', budget: budget(), now: T0 + HOUR,
    })).toEqual({ status: 'paused' });
    // A link made during the pause opens when the study does.
    const later = await makeLink(studyId, { label: 'Later', now: T0 + HOUR });
    expect(await stub.enterLink({ linkId: later, now: T0 + HOUR, presentedSessions: [] })).toEqual({ status: 'paused' });
    await stub.setCollecting({ actor: EDITOR, studyId, collecting: 'open', now: T0 + 2 * HOUR });
    expect(await stub.enterLink({ linkId: later, now: T0 + 2 * HOUR, presentedSessions: [] })).toMatchObject({ status: 'offered' });
    await stub.setCollecting({ actor: EDITOR, studyId, collecting: 'paused', now: T0 + 2 * HOUR });
    provider.say('And then?');
    expect((await answer(sitting, 'The reporting.', 'message-1', T0 + HOUR)).status).toBe('recorded');
    // Pausing is not an edit: the version is the same one.
    expect(await count('study_revisions', 'study_id = ?', studyId)).toBe(1);
  });

  it('offers the interview a returning browser has open on the link, through a pause and past the link\'s expiry', async () => {
    const studyId = await saveStudy();
    const linkId = await makeLink(studyId, { expiresAt: T0 + DAY });
    const sitting = await opened(provider, studyId, { linkId });
    const stub = workspaceStub();
    const enter = (now = T0 + HOUR) => stub.enterLink({ linkId, now, presentedSessions: [randomHex64(), sitting.sessionDigest] });
    const resumable = { sessionDigest: sitting.sessionDigest, startedAt: T0 };

    const offered = await enter();
    expect(offered).toMatchObject({ status: 'offered', resumable });
    expect(offered).not.toHaveProperty('closed');

    await stub.setCollecting({ actor: EDITOR, studyId, collecting: 'paused', now: T0 + HOUR });
    expect(await enter()).toMatchObject({ status: 'offered', resumable, closed: 'paused' });
    await stub.setCollecting({ actor: EDITOR, studyId, collecting: 'open', now: T0 + HOUR });
    provider.say('And then?');
    expect((await answer(sitting, 'The reporting.', 'message-1', T0 + 20 * HOUR)).status).toBe('recorded');
    expect(await enter(T0 + DAY + HOUR)).toMatchObject({ status: 'offered', resumable, closed: 'expired' });

    await stub.finishSession({ sessionDigest: sitting.sessionDigest, now: T0 + DAY + HOUR });
    expect(await enter(T0 + DAY + HOUR)).toEqual({ status: 'expired' });
  });

  it('revoking a link ends the interviews that came through it, each kept or not as its version says', async () => {
    const studyId = await saveStudy({ unfinished: 'discard' });
    await saveNext(studyId, 1, { unfinished: 'keep' });
    const linkId = await makeLink(studyId);
    const discarded = await answered(provider, studyId, { linkId, revision: 1 });
    const kept = await answered(provider, studyId, { linkId, revision: 2 });
    const elsewhere = await opened(provider, studyId, { revision: 2 });
    const revoke = () => workspaceStub().revokeLink({ actor: EDITOR, linkId, now: T0 + HOUR });

    expect(await revoke()).toEqual({ status: 'revoked', ended: 2, kept: 1 });

    expect(await state(discarded)).toMatchObject({ status: 'ended', how: 'link-revoked', interviewId: null });
    expect(await state(kept)).toMatchObject({ status: 'ended', how: 'link-revoked', interviewId: `session-${kept.sessionDigest}` });
    expect(await state(elsewhere)).toMatchObject({ status: 'open' });
    expect(await workspaceStub().enterLink({ linkId, now: T0 + HOUR, presentedSessions: [] })).toEqual({ status: 'revoked' });
    expect(await revoke()).toEqual({ status: 'revoked', ended: 0, kept: 0 });
  });
});

describe('interviews in progress', () => {
  it('counts them by version, and ends them all with a report of what was kept', async () => {
    const studyId = await saveStudy({ unfinished: 'discard' });
    await saveNext(studyId, 1, { unfinished: 'keep' });
    const first = await answered(provider, studyId, { revision: 1 });
    const second = await answered(provider, studyId, { revision: 2 });
    // Kept unfinished by its version, but nothing was said in it yet.
    const third = await opened(provider, studyId, { revision: 2 });
    await finished(provider, studyId, { revision: 2 });

    expect(await workspaceStub().countInProgress({ actor: EDITOR, studyId, now: T0 + HOUR }))
      .toEqual({
        status: 'counted', open: 3,
        byRevision: [{ revision: 2, open: 2, unfinished: 'keep' }, { revision: 1, open: 1, unfinished: 'discard' }],
      });
    expect(await workspaceStub().listRevisions({ actor: EDITOR, studyId, now: T0 + HOUR })).toEqual({
      status: 'revisions',
      revisions: [
        { revision: 2, createdAt: T0, createdBy: { by: idOf(EDITOR) }, interviews: 1, inProgress: 2, interviewChanged: true, consentChanged: false },
        { revision: 1, createdAt: T0, createdBy: { by: idOf(EDITOR) }, interviews: 0, inProgress: 1, interviewChanged: true, consentChanged: true },
      ],
      people: [asPerson(EDITOR)],
    });
    // The project's list says the same of the study, to a member who only reads.
    expect(await workspaceStub().listStudies({ actor: READER, projectId: NIGHT, now: T0 + HOUR })).toEqual({
      status: 'studies',
      studies: [{
        id: studyId, projectId: NIGHT, revision: 2, collecting: 'open', createdAt: T0, updatedAt: T0,
        name: protocol().name, ground: studyGround(studyId), interviews: 1, inProgress: 3,
      }],
    });
    expect(await workspaceStub().listStudies({ actor: READER, projectId: OTHER, now: T0 + HOUR })).toEqual({ status: 'studies', studies: [] });

    const ended = await workspaceStub().endInProgress({ actor: EDITOR, studyId, now: T0 + HOUR });

    expect(ended).toEqual({ status: 'ended', ended: 3, kept: 1, deleted: 2 });
    expect(await state(first)).toMatchObject({ status: 'ended', how: 'ended-by-researcher', interviewId: null });
    expect(await state(second)).toMatchObject({ status: 'ended', how: 'ended-by-researcher', interviewId: `session-${second.sessionDigest}` });
    expect(await state(third)).toMatchObject({ status: 'ended', how: 'ended-by-researcher', interviewId: null });
    expect(await count('turns', 'session_digest = ?', first.sessionDigest)).toBe(0);
    expect(await count('turns', 'session_digest = ?', second.sessionDigest)).toBe(3);
    expect(await sql('SELECT number, ending FROM interviews WHERE study_id = ? ORDER BY number', studyId)).toEqual([
      { number: 1, ending: 'finished' }, { number: 2, ending: 'ended-by-researcher' },
    ]);
    // An unfinished interview is read only when the researcher asks.
    expect(await count('analysis_runs')).toBe(1);
    expect(await workspaceStub().endInProgress({ actor: EDITOR, studyId, now: T0 + HOUR }))
      .toEqual({ status: 'ended', ended: 0, kept: 0, deleted: 0 });
  });

  it('reads one left for a day as lapsed before any sweep, and records it at the hour it lapsed', async () => {
    const studyId = await saveStudy({ unfinished: 'keep' });
    const idle = await answered(provider, studyId);
    const stub = workspaceStub();
    const [{ last_turn_at: lastTurnAt }] = await sql<{ last_turn_at: number }>('SELECT last_turn_at FROM sessions');

    expect(await state(idle, lastTurnAt + DAY - 1)).toMatchObject({ status: 'open', endsBy: lastTurnAt + DAY });
    // The reference the page shows for a lapse not yet recorded is the one the interview gets.
    expect(await state(idle, lastTurnAt + DAY)).toMatchObject({ status: 'ended', how: 'lapsed', interviewId: `session-${idle.sessionDigest}` });
    expect(await workspaceStub().countInProgress({ actor: EDITOR, studyId, now: lastTurnAt + DAY }))
      .toEqual({ status: 'counted', open: 0, byRevision: [] });
    // Every list says the same of it.
    expect(await workspaceStub().listStudies({ actor: EDITOR, projectId: NIGHT, now: lastTurnAt + DAY }))
      .toMatchObject({ studies: [{ id: studyId, inProgress: 0 }] });
    expect(await workspaceStub().listRevisions({ actor: EDITOR, studyId, now: lastTurnAt + DAY }))
      .toMatchObject({ revisions: [{ revision: 1, inProgress: 0 }] });
    expect(await count('sessions', 'ended_at IS NULL')).toBe(1);

    // The first write after its time records the lapse, and does not move it.
    expect(await stub.finishSession({ sessionDigest: idle.sessionDigest, now: lastTurnAt + 3 * DAY })).toEqual({ status: 'already-ended', how: 'lapsed', kept: true });
    expect(await sql('SELECT id, number, ending, completed_at FROM interviews WHERE study_id = ?', studyId))
      .toEqual([{ id: `session-${idle.sessionDigest}`, number: 1, ending: 'lapsed', completed_at: lastTurnAt + DAY }]);
  });

  it('lapses them when the alarm runs, and wakes again for the next one due', async () => {
    const now = Date.now();
    const studyId = await saveStudy({}, now);
    const idle = await opened(provider, studyId, { now });
    const active = await opened(provider, studyId, { now });
    // A day and more goes by for one of them.
    await sql('UPDATE sessions SET last_turn_at = ? WHERE id_digest = ?', now - 30 * HOUR, idle.sessionDigest);

    await runDurableObjectAlarm(workspaceStub());

    expect(await sql('SELECT ended_how, ended_at FROM sessions WHERE id_digest = ?', idle.sessionDigest))
      .toEqual([{ ended_how: 'lapsed', ended_at: now - 6 * HOUR }]);
    // Its version discards an unfinished interview: the turns went with the lapse.
    expect(await count('turns', 'session_digest = ?', idle.sessionDigest)).toBe(0);
    expect(await state(active, Date.now())).toMatchObject({ status: 'open' });
    const [{ last_turn_at: next }] = await sql<{ last_turn_at: number }>('SELECT last_turn_at FROM sessions WHERE id_digest = ?', active.sessionDigest);
    // Never later than that; sooner when cleanup is due first.
    expect(await alarmAt()).toBeLessThanOrEqual(next + DAY);
  });
});

describe('kept interviews', () => {
  it('lists and opens them by number, and a deleted number is never given again', async () => {
    const studyId = await saveStudy();
    const sittings = [];
    for (let index = 0; index < 4; index += 1) sittings.push(await finished(provider, studyId, { now: T0 + index * HOUR }));
    // The highest number: a next number taken from those that remain would give it again.
    const last = `session-${sittings[3].sessionDigest}`;
    await sql(`INSERT INTO passages (id, interview_id, added_by, span_turn, span_start, span_end, text) VALUES ('passage-1', ?, ?, 2, 0, 7, 'It grew')`, last, idOf(EDITOR));
    await sql(`INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, text) VALUES ('memo-1', ?, ?, ?, ?, ?, 'Follow up')`,
      studyId, targetKey({ kind: 'passage', passageId: 'passage-1' }), JSON.stringify({ kind: 'passage', passageId: 'passage-1' }), idOf(EDITOR), T0);
    await sql(`INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, text) VALUES ('memo-2', ?, ?, ?, ?, ?, 'On the study')`,
      studyId, targetKey({ kind: 'study' }), JSON.stringify({ kind: 'study' }), idOf(EDITOR), T0);
    await sql(`INSERT INTO researcher_decisions (target_key, target_json, change_json, version, author_id, at) VALUES (?, ?, ?, 1, ?, ?)`,
      targetKey({ kind: 'passage', passageId: 'passage-1' }), JSON.stringify({ kind: 'passage', passageId: 'passage-1' }), JSON.stringify({ kind: 'exclude' }), idOf(EDITOR), T0);

    const opened4 = await workspaceStub().readInterview({ actor: EDITOR, studyId, number: 4 });
    expect(opened4).toMatchObject({
      status: 'found',
      interview: { id: last, studyId, number: 4, completedAt: T0 + 3 * HOUR, ended: { sessionDigest: sittings[3].sessionDigest, how: 'finished', at: T0 + 3 * HOUR } },
      transcript: { kind: 'turns', revision: 1, language: 'en', turns: [{ seq: 1, role: 'interviewer' }, { seq: 2, role: 'participant' }, { seq: 3, role: 'interviewer' }] },
    });

    expect(await workspaceStub().deleteInterview({ actor: EDITOR, interviewId: last, now: T0 + DAY }))
      .toEqual({ status: 'deleted' });

    const fifth = await finished(provider, studyId, { now: T0 + DAY });
    const listed = await workspaceStub().listInterviews({ actor: EDITOR, studyId });
    if (listed.status !== 'interviews') throw new Error(listed.status);
    expect(listed.interviews.map((interview) => [interview.number, interview.id])).toEqual([
      [1, `session-${sittings[0].sessionDigest}`], [2, `session-${sittings[1].sessionDigest}`],
      [3, `session-${sittings[2].sessionDigest}`], [5, `session-${fifth.sessionDigest}`],
    ]);
    expect(await workspaceStub().readInterview({ actor: EDITOR, studyId, number: 4 })).toEqual({ status: 'not-found' });

    // Its words, marks, notes and queued reading are gone; the study's own memo stays.
    expect(await count('turns', 'session_digest = ?', sittings[3].sessionDigest)).toBe(0);
    expect(await count('passages')).toBe(0);
    expect(await count('researcher_decisions')).toBe(0);
    expect(await sql('SELECT id FROM memos')).toEqual([{ id: 'memo-2' }]);
    expect(await count('analysis_runs', 'interview_id = ?', last)).toBe(0);
    expect(await count('deletion_fences', `kind = 'interview' AND target_id = ?`, last)).toBe(1);
    expect(await state(sittings[3])).toMatchObject({ status: 'ended', how: 'finished', interviewId: null });
    expect(await restoreRefuses()).toEqual({});
  });

  it('keeps the link an interview came through while that interview is kept, so the store always restores', async () => {
    const now = Date.now();
    const studyId = await saveStudy({}, now);
    const linkId = await makeLink(studyId, { expiresAt: now + HOUR, now });
    const kept = await finished(provider, studyId, { linkId, now });
    const removed = await finished(provider, studyId, { linkId, now });
    expect(await workspaceStub().deleteInterview({ actor: EDITOR, interviewId: `session-${removed.sessionDigest}`, now }))
      .toEqual({ status: 'deleted' });
    // The link expired long ago, and both participants' cookies have run out.
    await sql('UPDATE participant_links SET expires_at = ? WHERE id = ?', now - LINK_CLEANUP_GRACE_MS - 1, linkId);
    await sql('UPDATE sessions SET ends_by = ?', now - 1);

    await sweep();

    expect(await restoreRefuses()).toEqual({});
    expect(await sql('SELECT id_digest FROM sessions')).toEqual([{ id_digest: kept.sessionDigest }]);
    expect(await count('participant_links', 'id = ?', linkId)).toBe(1);

    // Once nothing came through it, the expired link goes.
    expect(await workspaceStub().deleteInterview({ actor: EDITOR, interviewId: `session-${kept.sessionDigest}`, now }))
      .toEqual({ status: 'deleted' });
    await sweep();
    expect(await restoreRefuses()).toEqual({});
    expect(await count('sessions')).toBe(0);
    expect(await count('participant_links', 'id = ?', linkId)).toBe(0);
  });
});

describe('deleting a study', () => {
  it('removes everything collected and made under it, and leaves another study whole', async () => {
    const studyId = await saveStudy({ unfinished: 'keep' });
    const other = await saveStudy();
    await finished(provider, studyId);
    const inProgress = await opened(provider, studyId);
    const elsewhere = await finished(provider, other);

    // Deleting a study is its project owner's to do.
    expect(await workspaceStub().deleteStudy({ actor: EDITOR, studyId, now: T0 + DAY })).toEqual({ status: 'forbidden' });
    expect(await workspaceStub().deleteStudy({ actor: OWNER, studyId, now: T0 + DAY })).toEqual({ status: 'deleted' });

    for (const table of ['studies', 'study_revisions', 'participant_links', 'sessions', 'interviews', 'analysis_runs']) {
      expect({ table, rows: await count(table, table === 'studies' ? 'id = ?' : 'study_id = ?', studyId) }).toEqual({ table, rows: 0 });
    }
    expect(await count('turns', 'session_digest != ?', elsewhere.sessionDigest)).toBe(0);
    expect(await count('turns', 'session_digest = ?', elsewhere.sessionDigest)).toBe(3);
    expect(await count('deletion_fences', `kind = 'study' AND target_id = ?`, studyId)).toBe(1);
    expect(await state(inProgress)).toEqual({ status: 'not-found' });
    expect(await workspaceStub().readStudy({ actor: EDITOR, studyId })).toEqual({ status: 'not-found' });
    // The id stays fenced: a save cannot bring the study back.
    expect(await workspaceStub().saveRevision({
      actor: EDITOR, studyId, projectId: NIGHT, expectedRevision: 0, protocol: protocol(), idempotencyKey: crypto.randomUUID(), now: T0 + 2 * DAY,
    })).toEqual({ status: 'not-found' });
  });
});

describe('continuation cursors on unbounded lists', () => {
  it('pages listInterviews across boundaries with deleted-number gaps and refuses malformed cursors', async () => {
    const studyId = await saveStudy();
    const linkId = await makeLink(studyId, { now: T0 });
    // Insert 505 kept interviews directly (with number 500 skipped as deleted) to cross the 500-row page boundary.
    await runInSql(studyId, linkId, 505, 500);
    const stub = workspaceStub();

    const first = await stub.listInterviews({ actor: EDITOR, studyId });
    expect(first.status).toBe('interviews');
    if (first.status !== 'interviews') throw new Error(first.status);
    expect(first.interviews).toHaveLength(500);
    expect(first.interviews[0].number).toBe(1);
    expect(first.interviews[499].number).toBe(501);
    expect(first.nextCursor).toBeDefined();

    const second = await stub.listInterviews({ actor: EDITOR, studyId, cursor: first.nextCursor });
    expect(second.status).toBe('interviews');
    if (second.status !== 'interviews') throw new Error(second.status);
    expect(second.interviews.map((item) => item.number)).toEqual([502, 503, 504, 505, 506]);
    expect(second.nextCursor).toBeUndefined();

    expect(await stub.listInterviews({ actor: EDITOR, studyId, cursor: 'not-a-cursor' })).toEqual({ status: 'invalid' });
    expect(await stub.listInterviews({ actor: EDITOR, studyId, cursor: '0' })).toEqual({ status: 'invalid' });
  });

  it('pages listLinks newest first across timestamp ties and refuses malformed cursors', async () => {
    const studyId = await saveStudy();
    const expectedIds: string[] = [];
    // Insert 205 links, including a timestamp tie across the 200-row page boundary.
    const rows: Array<{ id: string; at: number }> = [];
    for (let i = 0; i < 205; i += 1) {
      const id = i.toString(16).padStart(64, '0');
      const at = i >= 198 && i <= 202 ? T0 + 100 : T0 + (300 - i);
      rows.push({ id, at });
      await sql(
        `INSERT INTO participant_links (id, study_id, created_at, expires_at, revoked_at, label) VALUES (?, ?, ?, NULL, NULL, ?)`,
        id, studyId, at, `Link ${i}`,
      );
    }
    rows.sort((a, b) => (b.at - a.at) || a.id.localeCompare(b.id));
    expectedIds.push(...rows.map((row) => row.id));

    const stub = workspaceStub();
    const collected: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const reply = await stub.listLinks({ actor: EDITOR, studyId, now: T0 + DAY, ...(cursor ? { cursor } : {}) });
      if (reply.status !== 'links') throw new Error(reply.status);
      collected.push(...reply.links.map((link) => link.id));
      cursor = reply.nextCursor;
      pages += 1;
    } while (cursor !== undefined);

    expect(pages).toBe(2);
    expect(collected).toEqual(expectedIds);
    expect(await stub.listLinks({ actor: EDITOR, studyId, now: T0 + DAY, cursor: 'bad-cursor' })).toEqual({ status: 'invalid' });
  });

  it('ends more than one page of open sessions without dropping timestamp ties or leaving dangling references', async () => {
    const studyId = await saveStudy({ unfinished: 'keep' });
    const linkId = await makeLink(studyId, { now: T0 });
    for (let i = 1; i <= 205; i += 1) {
      const digest = `b${i.toString(16).padStart(63, '0')}`;
      const at = i >= 198 && i <= 202 ? T0 + 50 : T0 + i;
      await sql(
        `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by)
         VALUES (?, ?, ?, 1, 'en', ?, ?, ?)`,
        digest, studyId, linkId, at, at, at + 7 * DAY,
      );
      await sql(
        `INSERT INTO turns (session_digest, seq, at, role, text, message_id) VALUES (?, 1, ?, 'participant', 'hello', ?)`,
        digest, at, `m-${i}`,
      );
    }

    const ended = await workspaceStub().endInProgress({ actor: EDITOR, studyId, now: T0 + 1_000 });
    expect(ended).toEqual({ status: 'ended', ended: 205, kept: 205, deleted: 0 });
    expect(await count('sessions', 'study_id = ? AND ended_at IS NULL', studyId)).toBe(0);
    expect(await restoreRefuses()).toEqual({});
  });
});

describe('createStudy, scoped protocol slice saves, and revision change flags', () => {
  it('creates a study paused at revision 1, picks unused palette grounds, and replays idempotently across later edits', async () => {
    const stub = workspaceStub();
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();

    const created1 = await stub.createStudy({
      actor: EDITOR,
      projectId: NIGHT,
      studyId: firstId,
      name: '  Ward Handovers  ',
      researchQuestion: 'How do nurses hand over night shifts?',
      idempotencyKey: 'create-key-000000000001',
      now: T0,
    });
    expect(created1).toEqual({ status: 'created', studyId: firstId, revision: 1 });

    const created2 = await stub.createStudy({
      actor: EDITOR,
      projectId: NIGHT,
      studyId: secondId,
      name: 'Day Ward Follow-up',
      idempotencyKey: 'create-key-000000000002',
      now: T0 + 1_000,
    });
    expect(created2).toEqual({ status: 'created', studyId: secondId, revision: 1 });

    const read1 = await stub.readStudy({ actor: READER, studyId: firstId });
    const read2 = await stub.readStudy({ actor: READER, studyId: secondId });
    if (read1.status !== 'found' || read2.status !== 'found') throw new Error('expected created studies');

    expect(read1.study.collecting).toBe('paused');
    expect(read1.current.protocol.name).toBe('Ward Handovers');
    expect(read1.current.protocol.ground).toBe(GROUNDS[0]);
    expect(read2.current.protocol.ground).toBe(GROUNDS[1]);

    // Advance study 1 to revision 2 via addCode, then replay the exact createStudy call: still returns created at revision 1.
    expect(await stub.addCode({ actor: OWNER, studyId: firstId, label: 'Escalation', now: T0 + 2_000 }))
      .toMatchObject({ status: 'added', revision: 2 });
    expect(await stub.createStudy({
      actor: EDITOR,
      projectId: NIGHT,
      studyId: firstId,
      name: 'Ward Handovers',
      researchQuestion: 'How do nurses hand over night shifts?',
      idempotencyKey: 'create-key-000000000001',
      now: T0 + 3_000,
    })).toEqual({ status: 'created', studyId: firstId, revision: 1 });

    // Reusing the same key with a different payload returns key-reused.
    expect(await stub.createStudy({
      actor: EDITOR,
      projectId: NIGHT,
      studyId: firstId,
      name: 'Different Name',
      idempotencyKey: 'create-key-000000000001',
      now: T0 + 4_000,
    })).toEqual({ status: 'key-reused' });

    // Outsider naming the existing studyId in another project learns nothing.
    expect(await stub.createStudy({
      actor: OUTSIDER,
      projectId: OTHER,
      studyId: firstId,
      name: 'Probe',
      idempotencyKey: 'create-key-000000000003',
      now: T0 + 5_000,
    })).toEqual({ status: 'not-found' });
  });

  it('commits concurrent saveInterviewProtocol, saveAnalysisProtocol, addCode, and saveStudyFraming without stale conflicts and reports interviewChanged/consentChanged', async () => {
    const stub = workspaceStub();
    const studyId = crypto.randomUUID();
    expect(await stub.createStudy({
      actor: OWNER,
      projectId: NIGHT,
      studyId,
      name: 'Concurrent Protocol Study',
      researchQuestion: 'Initial RQ?',
      idempotencyKey: 'create-conc-00000000001',
      now: T0,
    })).toEqual({ status: 'created', studyId, revision: 1 });

    const initial = await stub.readStudy({ actor: EDITOR, studyId });
    if (initial.status !== 'found') throw new Error(initial.status);

    // All three editors capture their base slice at revision 1.
    const baseFraming = extractStudyFraming(initial.current.protocol);
    const baseInterview = extractInterviewProtocol(initial.current.protocol);
    const baseAnalysis = extractAnalysisProtocol(initial.current.protocol);

    // 1. Editor saves interview guide change -> revision 2 (interviewChanged: true, consentChanged: false).
    const nextInterview = {
      ...baseInterview,
      guide: [
        ...baseInterview.guide.slice(0, 1),
        { id: 'q-shift', kind: 'question' as const, text: 'Walk me through your last handover.', probes: ['Who took over?'] },
        ...baseInterview.guide.slice(1),
      ],
    };
    const savedInterview = await stub.saveInterviewProtocol({
      actor: EDITOR,
      studyId,
      base: baseInterview,
      interview: nextInterview,
      idempotencyKey: 'slice-ip-key-0000000001',
      now: T0 + 1_000,
    });
    expect(savedInterview).toMatchObject({ status: 'saved', revision: 2 });

    // 2. Owner saves analysis protocol from rev-1 baseAnalysis -> revision 3 (succeeds without stale!).
    const nextAnalysis = {
      ...baseAnalysis,
      reading: {
        ...baseAnalysis.reading,
        focus: 'Focus on unspoken handover assumptions.',
        codebook: [{ id: 'code-handoff', label: 'Handoff gap', definition: 'Omitted detail', addedBy: idOf(OWNER) }],
      },
    };
    const savedAnalysis = await stub.saveAnalysisProtocol({
      actor: OWNER,
      studyId,
      base: baseAnalysis,
      analysis: nextAnalysis,
      idempotencyKey: 'slice-ap-key-0000000001',
      now: T0 + 2_000,
    });
    expect(savedAnalysis).toMatchObject({ status: 'saved', revision: 3 });

    // 3. Collaborator adds a code via addCode -> revision 4 (interviewChanged: false, consentChanged: false).
    expect(await stub.addCode({
      actor: EDITOR,
      studyId,
      label: 'Workaround',
      definition: 'Local note card',
      now: T0 + 3_000,
    })).toMatchObject({ status: 'added', revision: 4 });

    // 4. Owner saves study framing (renaming study + colour + parentStudyId) from rev-1 baseFraming -> revision 5 (interviewChanged: false, consentChanged: true because heading changed!).
    const nextFraming = {
      ...baseFraming,
      name: 'Renamed Handover Study',
      ground: 'teal' as const,
      parentStudyId: 'parent-study-001',
    };
    const savedFraming = await stub.saveStudyFraming({
      actor: OWNER,
      studyId,
      base: baseFraming,
      framing: nextFraming,
      idempotencyKey: 'slice-fr-key-0000000001',
      now: T0 + 4_000,
    });
    expect(savedFraming).toMatchObject({ status: 'saved', revision: 5 });
    if (savedFraming.status !== 'saved') throw new Error(savedFraming.status);

    // Every slice's concurrent work is preserved together in revision 5.
    expect(savedFraming.current.protocol.name).toBe('Renamed Handover Study');
    expect(savedFraming.current.protocol.ground).toBe('teal');
    expect(savedFraming.current.protocol.parentStudyId).toBe('parent-study-001');
    expect(savedFraming.current.protocol.guide.map((g) => g.id)).toEqual(['opening', 'q-shift', 'closing']);
    expect(savedFraming.current.protocol.reading.focus).toBe('Focus on unspoken handover assumptions.');
    expect(savedFraming.current.protocol.reading.codebook.map((c) => c.label)).toEqual(['Handoff gap', 'Workaround']);

    // Idempotent replay of revision-2 saveInterviewProtocol AFTER revision 5 still returns saved at revision 2 with current revision 5!
    const replayedIp = await stub.saveInterviewProtocol({
      actor: EDITOR,
      studyId,
      base: baseInterview,
      interview: nextInterview,
      idempotencyKey: 'slice-ip-key-0000000001',
      now: T0 + 5_000,
    });
    expect(replayedIp).toMatchObject({
      status: 'saved',
      revision: 2,
      current: { revision: 5 },
    });
    // Reusing that key with a different slice payload returns key-reused.
    expect(await stub.saveInterviewProtocol({
      actor: EDITOR,
      studyId,
      base: nextInterview,
      interview: { ...nextInterview, voice: 'device' },
      idempotencyKey: 'slice-ip-key-0000000001',
      now: T0 + 6_000,
    })).toEqual({ status: 'key-reused' });

    // True same-slice conflict on InterviewProtocolSlice against stale rev-1 base returns stale without writing revision 6.
    const staleIp = await stub.saveInterviewProtocol({
      actor: OWNER,
      studyId,
      base: baseInterview,
      interview: { ...baseInterview, voice: 'device' },
      idempotencyKey: 'slice-ip-stale-00000001',
      now: T0 + 7_000,
    });
    expect(staleIp).toMatchObject({
      status: 'stale',
      current: { revision: 5 },
    });

    // 5-8. Prompt-bearing framing edits (researchQuestion, description, topicAreas) mark interviewChanged: true, while ground-only stays false.
    const rev6 = await stub.saveStudyFraming({
      actor: OWNER,
      studyId,
      base: nextFraming,
      framing: { ...nextFraming, researchQuestion: 'Refined RQ for wave 2?' },
      idempotencyKey: 'slice-fr-rq-00000000001',
      now: T0 + 7_100,
    });
    expect(rev6).toMatchObject({ status: 'saved', revision: 6 });

    const framingAt6 = { ...nextFraming, researchQuestion: 'Refined RQ for wave 2?' };
    const rev7 = await stub.saveStudyFraming({
      actor: OWNER,
      studyId,
      base: framingAt6,
      framing: { ...framingAt6, description: 'Updated study context sent to interviewer.' },
      idempotencyKey: 'slice-fr-desc-000000001',
      now: T0 + 7_200,
    });
    expect(rev7).toMatchObject({ status: 'saved', revision: 7 });

    const framingAt7 = { ...framingAt6, description: 'Updated study context sent to interviewer.' };
    const rev8 = await stub.saveStudyFraming({
      actor: OWNER,
      studyId,
      base: framingAt7,
      framing: { ...framingAt7, topicAreas: ['Night shift', 'Escalation'] },
      idempotencyKey: 'slice-fr-topics-0000001',
      now: T0 + 7_300,
    });
    expect(rev8).toMatchObject({ status: 'saved', revision: 8 });

    const framingAt8 = { ...framingAt7, topicAreas: ['Night shift', 'Escalation'] };
    const rev9 = await stub.saveStudyFraming({
      actor: OWNER,
      studyId,
      base: framingAt8,
      framing: { ...framingAt8, ground: 'plum' },
      idempotencyKey: 'slice-fr-ground-0000001',
      now: T0 + 7_400,
    });
    expect(rev9).toMatchObject({ status: 'saved', revision: 9 });

    // listRevisions reports exact interviewChanged and consentChanged flags newest-first.
    const listedRevs = await stub.listRevisions({ actor: READER, studyId, now: T0 + 8_000 });
    if (listedRevs.status !== 'revisions') throw new Error(listedRevs.status);
    expect(
      listedRevs.revisions.map((r) => ({
        revision: r.revision,
        interviewChanged: r.interviewChanged,
        consentChanged: r.consentChanged,
      })),
    ).toEqual([
      { revision: 9, interviewChanged: false, consentChanged: false },
      { revision: 8, interviewChanged: true, consentChanged: false },
      { revision: 7, interviewChanged: true, consentChanged: false },
      { revision: 6, interviewChanged: true, consentChanged: false },
      { revision: 5, interviewChanged: false, consentChanged: true },
      { revision: 4, interviewChanged: false, consentChanged: false },
      { revision: 3, interviewChanged: false, consentChanged: false },
      { revision: 2, interviewChanged: true, consentChanged: false },
      { revision: 1, interviewChanged: true, consentChanged: true },
    ]);

    expect(await restoreRefuses()).toEqual({});
  });

  it('holds unversioned saveInterviewProtocol/saveAnalysisProtocol only when the target slice carries V9 efforts and replays pre-upgrade receipts across V9', async () => {
    const stub = workspaceStub();
    const studyId = crypto.randomUUID();

    // 1. Seed a pre-V9 study and revision 1 directly (study_revisions is insert-only!) without ModelChoice.effort keys.
    const baseProto = protocol({ name: 'V9 Slice Skew & Pre-Upgrade Replay', researchQuestion: 'How does rolling deploy preserve efforts?' });
    const legacyRawProtocol = {
      ...baseProto,
      models: Object.fromEntries(
        (['interview', 'reading', 'crossCase', 'explore'] as const).map((job) => [
          job,
          { provider: baseProto.models[job].provider, model: baseProto.models[job].model },
        ]),
      ),
    };
    await sql(
      `INSERT INTO studies (id, revision, collecting, created_at, updated_at, project_id) VALUES (?, 1, 'paused', ?, ?, ?)`,
      studyId, T0, T0, NIGHT,
    );
    await sql(
      `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, 1, ?, NULL, ?)`,
      studyId, T0, JSON.stringify(legacyRawProtocol),
    );
    const read1 = await stub.readStudy({ actor: EDITOR, studyId });
    if (read1.status !== 'found') throw new Error(read1.status);
    await sql(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
       VALUES ('revision-save', ?, '1', ?, 'saved', NULL, ?, ?)`,
      `${studyId}:pre-v9-full-save-key-01`,
      studyId,
      T0,
      T0 + DAY,
    );

    // Replaying pre-upgrade full saveRevision under V9 matches projected canonical protocol!
    const currentProto = read1.current.protocol as unknown as Protocol;
    expect(await stub.saveRevisionV9({
      actor: OWNER,
      projectId: NIGHT,
      studyId,
      expectedRevision: 0,
      protocol: currentProto,
      idempotencyKey: 'pre-v9-full-save-key-01',
      now: T0 + 100,
    })).toEqual({ status: 'saved', revision: 1 });
    // Different protocol under the same pre-upgrade key still returns key-reused.
    expect(await stub.saveRevisionV9({
      actor: OWNER,
      projectId: NIGHT,
      studyId,
      expectedRevision: 0,
      protocol: { ...currentProto, name: 'Different Name' },
      idempotencyKey: 'pre-v9-full-save-key-01',
      now: T0 + 101,
    })).toEqual({ status: 'key-reused' });

    // Seed pre-V9 slice receipts (computed without effort fields on ModelChoice) and verify replay.
    const baseIp = extractInterviewProtocol(read1.current.protocol);
    const baseAp = extractAnalysisProtocol(read1.current.protocol);
    const preV9IpDigest = createHash('sha256').update(legacyCanonicalInterviewProtocolJson(baseIp)!, 'utf8').digest('hex');
    const preV9ApDigest = createHash('sha256').update(legacyCanonicalAnalysisProtocolJson(baseAp)!, 'utf8').digest('hex');
    await sql(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
       VALUES ('revision-save', ?, ?, ?, 'saved', NULL, ?, ?),
              ('revision-save', ?, ?, ?, 'saved', NULL, ?, ?)`,
      `${studyId}:pre-v9-ip-slice-key-01`, `interview:1:${preV9IpDigest}`, studyId, T0, T0 + DAY,
      `${studyId}:pre-v9-ap-slice-key-01`, `analysis:1:${preV9ApDigest}`, studyId, T0, T0 + DAY,
    );
    expect(await stub.saveInterviewProtocolV9({
      actor: EDITOR, studyId, base: baseIp, interview: baseIp, idempotencyKey: 'pre-v9-ip-slice-key-01', now: T0 + 200,
    })).toMatchObject({ status: 'saved', revision: 1 });
    expect(await stub.saveInterviewProtocolV9({
      actor: EDITOR, studyId, base: baseIp,
      interview: { ...baseIp, conversationReasoning: 'high', model: { ...baseIp.model, effort: 'high' } },
      idempotencyKey: 'pre-v9-ip-slice-key-01', now: T0 + 201,
    })).toEqual({ status: 'key-reused' });
    expect(await stub.saveAnalysisProtocolV9({
      actor: EDITOR, studyId, base: baseAp, analysis: baseAp, idempotencyKey: 'pre-v9-ap-slice-key-01', now: T0 + 202,
    })).toMatchObject({ status: 'saved', revision: 1 });
    expect(await stub.saveAnalysisProtocolV9({
      actor: EDITOR, studyId, base: baseAp,
      analysis: { ...baseAp, models: { ...baseAp.models, reading: { ...baseAp.models.reading, effort: 'high' } } },
      idempotencyKey: 'pre-v9-ap-slice-key-01', now: T0 + 203,
    })).toEqual({ status: 'key-reused' });

    // 2. Save V9 interview effort ('high') via saveInterviewProtocolV9 -> revision 2.
    const v9Ip = { ...baseIp, conversationReasoning: 'high' as const, model: { ...baseIp.model, effort: 'high' as const } };
    expect(await stub.saveInterviewProtocolV9({
      actor: EDITOR, studyId, base: baseIp, interview: v9Ip, idempotencyKey: 'v9-ip-set-high-key-0001', now: T0 + 300,
    })).toMatchObject({ status: 'saved', revision: 2 });

    // Old Worker calling unversioned saveInterviewProtocol fails closed (`unavailable`) because interview slice holds 'high'.
    expect(await stub.saveInterviewProtocol({
      actor: EDITOR, studyId, base: baseIp, interview: baseIp, idempotencyKey: 'old-ip-held-key-0000001', now: T0 + 301,
    })).toEqual({ status: 'unavailable' });

    // Meanwhile, analysis slice still holds legacy 'medium', so old Worker calling unversioned saveAnalysisProtocol SUCCEEDS -> revision 3!
    const nextApFocus = { ...baseAp, reading: { ...baseAp.reading, focus: 'Updated focus from old worker.' } };
    const rev3 = await stub.saveAnalysisProtocol({
      actor: EDITOR, studyId, base: baseAp, analysis: nextApFocus, idempotencyKey: 'old-ap-allowed-key-0001', now: T0 + 302,
    });
    expect(rev3).toMatchObject({ status: 'saved', revision: 3 });
    if (rev3.status !== 'saved') throw new Error(rev3.status);
    expect(rev3.current.protocol.conversationReasoning).toBe('high');

    // 3. Save V9 analysis effort ('xhigh') via saveAnalysisProtocolV9 -> revision 4; unversioned saveAnalysisProtocol now fails closed (`unavailable`).
    const v9Ap = {
      ...nextApFocus,
      models: { ...nextApFocus.models, reading: { ...nextApFocus.models.reading, effort: 'xhigh' as const } },
    };
    expect(await stub.saveAnalysisProtocolV9({
      actor: EDITOR, studyId, base: nextApFocus, analysis: v9Ap, idempotencyKey: 'v9-ap-set-xhigh-key-001', now: T0 + 303,
    })).toMatchObject({ status: 'saved', revision: 4 });
    expect(await stub.saveAnalysisProtocol({
      actor: EDITOR, studyId, base: nextApFocus, analysis: nextApFocus, idempotencyKey: 'old-ap-held-key-0000001', now: T0 + 304,
    })).toEqual({ status: 'unavailable' });

    expect(await restoreRefuses()).toEqual({});
  });
});

async function runInSql(studyId: string, linkId: string, total: number, skipNumber: number): Promise<void> {
  let num = 0;
  for (let i = 1; i <= total; i += 1) {
    num += 1;
    if (num === skipNumber) num += 1;
    const digest = i.toString(16).padStart(64, '0');
    await sql(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, ?, 1, 'en', ?, ?, ?, ?, 'finished')`,
      digest, studyId, linkId, T0 + i, T0 + i, T0 + 7 * DAY, T0 + i,
    );
    await sql(
      `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
       VALUES (?, ?, ?, ?, ?, ?, 'finished')`,
      `session-${digest}`, studyId, T0 + i, T0 + i, num, digest,
    );
  }
  await sql(`UPDATE studies SET next_interview_number = ? WHERE id = ?`, num + 1, studyId);
}
