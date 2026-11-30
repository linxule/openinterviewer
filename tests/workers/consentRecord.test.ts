// Consent in the real WorkspaceStore is the participant's acceptance of the
// researcher's consent text: session, study revision, text hash and time.
// Records a 5.x object wrote with a transport disclosure stay readable and
// are never compared with anything.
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

async function consentRow(): Promise<Record<string, unknown>> {
  const [row] = await sql<{ record_json: string }>('SELECT record_json FROM consents');
  return JSON.parse(row.record_json);
}

/** What a 5.x object stored for a consent page that named Cloudflare AI Gateway. */
async function markConsentDisclosedGateway(): Promise<void> {
  await sql(`UPDATE consents SET record_json = json_set(record_json, '$.disclosedTransport', 'cloudflare-gateway')`);
}

describe('consent records the acceptance, nothing about routes', () => {
  it('stores no disclosure member, and a replay returns the first acceptance', async () => {
    const study = await createStudy();
    const participant = await enrolParticipant(study);
    expect(await consentRow()).not.toHaveProperty('disclosedTransport');

    const binding = {
      participantSessionId: participant.sessionId,
      studyId: study.id,
      studyRevision: study.revision,
      consentHash: participant.consentHash,
      now: T0 + 60_000,
    };
    expect(await workspaceStub().recordConsent(binding))
      .toMatchObject({ status: 'accepted', consent: { acceptedAt: participant.consentAcceptedAt } });
  });

  it('a consent a 5.x object stored with a disclosure verifies, replays and completes', async () => {
    const study = await createStudy();
    const participant = await enrolParticipant(study);
    await markConsentDisclosedGateway();
    const binding = {
      participantSessionId: participant.sessionId,
      studyId: study.id,
      studyRevision: study.revision,
      consentHash: participant.consentHash,
      now: T0,
    };

    expect(await workspaceStub().verifyConsent(binding)).toMatchObject({ status: 'accepted' });
    expect(await workspaceStub().recordConsent(binding))
      .toMatchObject({ status: 'accepted', consent: { acceptedAt: participant.consentAcceptedAt } });
    const input = await persistInput(participant);
    expect(await workspaceStub().persistCompletedInterview(input)).toEqual({ status: 'created' });

    const [record] = await sql<{ record_json: string }>('SELECT record_json FROM interviews');
    expect(JSON.parse(record.record_json)).not.toHaveProperty('consentTransport');
    const [job] = await sql<{ input_json: string }>('SELECT input_json FROM analysis_jobs');
    expect(JSON.parse(job.input_json)).toEqual(frozenInput(study));
  });
});

describe('completion against a study stored with the removed provider commitment', () => {
  it('commits an interview that records no commitment', async () => {
    const study = await createStudy();
    await sql(`UPDATE studies SET config_json = json_set(config_json, '$.aiProviderCommitment', 'fixed') WHERE id = ?`, study.id);
    const participant = await enrolParticipant(study);
    const input = await persistInput(participant);

    expect(await workspaceStub().persistCompletedInterview(input)).toEqual({ status: 'created' });
    const [record] = await sql<{ record_json: string }>('SELECT record_json FROM interviews');
    expect(JSON.parse(record.record_json)).not.toHaveProperty('providerCommitment');
  });
});

describe('an interview stored by 5.x with its consent-notice fields', () => {
  it('is read back with them, and with its collection snapshot as stored', async () => {
    const study = await createStudy();
    const participant = await enrolParticipant(study);
    const input = await persistInput(participant);
    expect(await workspaceStub().persistCompletedInterview(input)).toEqual({ status: 'created' });
    await sql(
      `UPDATE interviews SET record_json = json_set(record_json,
        '$.providerCommitment', 'fixed', '$.consentTransport', 'cloudflare-gateway',
        '$.collectionConfig', json(?))`,
      JSON.stringify({ ...study.config, aiProviderCommitment: 'fixed' }),
    );

    const read = await workspaceStub().getInterview({ interviewId: input.interview.id });
    expect(read).toMatchObject({
      status: 'found',
      interview: {
        providerCommitment: 'fixed',
        consentTransport: 'cloudflare-gateway',
        collectionConfig: { aiProviderCommitment: 'fixed' },
      },
    });
  });
});
