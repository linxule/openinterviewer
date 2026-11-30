// Consent in the real WorkspaceStore is the participant's acceptance of the
// researcher's consent text: session, study revision, text hash and time.
// Records an earlier object wrote with a transport disclosure stay readable
// and are never compared with anything.
import { beforeEach, describe, expect, it } from 'vitest';
import { reset } from 'cloudflare:test';
import { workspaceStub } from './helpers';
import {
  createStudy,
  enrolParticipant,
  frozenInput,
  persistInput,
  sql,
  T0,
} from './fixtures';

beforeEach(async () => {
  await reset();
});

describe('consent records the acceptance, nothing about routes', () => {
  it('a consent stored with a transport disclosure verifies, replays the first acceptance and completes', async () => {
    const study = await createStudy();
    const participant = await enrolParticipant(study);
    // What an earlier object stored for a consent page that named Cloudflare AI Gateway.
    await sql(`UPDATE consents SET record_json = json_set(record_json, '$.disclosedTransport', 'cloudflare-gateway')`);
    const binding = {
      participantSessionId: participant.sessionId,
      studyId: study.id,
      studyRevision: study.revision,
      consentHash: participant.consentHash,
      now: T0 + 60_000,
    };

    expect(await workspaceStub().verifyConsent(binding)).toMatchObject({ status: 'accepted' });
    expect(await workspaceStub().recordConsent(binding))
      .toMatchObject({ status: 'accepted', consent: { acceptedAt: participant.consentAcceptedAt } });
    const input = await persistInput(participant);
    expect(await workspaceStub().persistCompletedInterview(input)).toEqual({ status: 'created' });
    const [job] = await sql<{ input_json: string }>('SELECT input_json FROM analysis_jobs');
    expect(JSON.parse(job.input_json)).toEqual(frozenInput(study));
  });

  it('an interview stored with consent-notice fields reads back with them', async () => {
    const study = await createStudy();
    const participant = await enrolParticipant(study);
    const input = await persistInput(participant);
    expect(await workspaceStub().persistCompletedInterview(input)).toEqual({ status: 'created' });
    await sql(`UPDATE interviews SET record_json = json_set(record_json,
      '$.providerCommitment', 'fixed', '$.consentTransport', 'cloudflare-gateway')`);

    expect(await workspaceStub().getInterview({ interviewId: input.interview.id })).toMatchObject({
      status: 'found',
      interview: { providerCommitment: 'fixed', consentTransport: 'cloudflare-gateway' },
    });
  });
});
