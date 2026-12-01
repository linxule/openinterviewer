// Restart lane: SIGKILL while a paid provider reading call is in flight.
// The synthetic provider holds the reading request, so the run's start marker
// is committed and the call has reached the provider when the runtime dies.
// After a restart on the same persistence directory the run must never be
// retried automatically: when the 180 s claim lease expires, the restored
// alarm's watchdog records recovery-required.
import { afterAll, describe, expect, it } from 'vitest';
import { ANALYSIS_CLAIM_LEASE_MS, QUEUED_SYNTHESIS_DEADLINE_MS, ANALYSIS_ATTACH_MARGIN_MS } from '../../src/lib/storage/analysisProtocol';
import {
  finish,
  jobLogs,
  killRunner,
  listInterviews,
  listReadings,
  makeStateDir,
  operatorStatus,
  participantReadyToFinish,
  readEvents,
  readingRequests,
  removeStateDir,
  startRunner,
  waitFor,
  type Runner,
} from './lane';
import { STUDY_MODEL } from './synthetic.mjs';

const live = new Set<Runner>();
const dir = makeStateDir('lease');

afterAll(async () => {
  for (const runner of live) await killRunner(runner).catch(() => undefined);
  removeStateDir(dir);
});

describe('SIGKILL during a started provider call', () => {
  it('a run whose provider call was in flight at SIGKILL is never retried: after restart the lease watchdog records recovery-required and the provider saw one reading request', async () => {
    expect(ANALYSIS_CLAIM_LEASE_MS).toBeGreaterThanOrEqual(QUEUED_SYNTHESIS_DEADLINE_MS + ANALYSIS_ATTACH_MARGIN_MS);

    const first = await startRunner(dir, 'r1', { holdReading: true });
    live.add(first);
    const { studyId, session } = await participantReadyToFinish(first);
    const finishSentAt = Date.now();
    const reply = await finish(first.workerUrl, session);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ status: 'finished' });

    await first.held('reading', 60_000);
    const [started] = readingRequests(dir, 'r1');
    expect(started).toMatchObject({ model: STUDY_MODEL, keyPresented: true });
    await killRunner(first);
    live.delete(first);

    const second = await startRunner(dir, 'r2');
    live.add(second);
    const operator = await operatorStatus(second);
    expect(operator.jobs).toMatchObject({ pending: 0, claimed: 0, started: 1, recoveryRequired: 0 });
    expect(operator.counts).toMatchObject({ interviews: 1, analysis_runs: 1 });

    const leaseEndsBy = started.at + ANALYSIS_CLAIM_LEASE_MS;
    const scheduledAt = operator.alarm.scheduledAt;
    expect(scheduledAt).not.toBeNull();
    expect(scheduledAt!).toBeLessThanOrEqual(leaseEndsBy);
    const requestsBeforeWatchdog = readEvents(dir).filter((event) => event.kind === 'request' && event.runtime === 'r2').length;

    const watchdog = await waitFor(
      'the lease-expired watchdog event',
      () => jobLogs(dir, 'r2').find((log) => log.operation === 'watchdog' && log.reason === 'lease-expired'),
      Math.max(0, leaseEndsBy - Date.now()) + 60_000,
      500,
    );
    expect(watchdog.at).toBeGreaterThanOrEqual(finishSentAt + ANALYSIS_CLAIM_LEASE_MS);
    expect(readEvents(dir).filter((event) => event.kind === 'request' && event.runtime === 'r2')).toHaveLength(requestsBeforeWatchdog);

    const interviews = await listInterviews(second, studyId);
    expect(interviews).toHaveLength(1);
    const { readings } = await listReadings(second, interviews[0].id);
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({ generation: 1, state: 'recovery-required', summary: null });

    const settled = await operatorStatus(second);
    expect(settled.jobs).toMatchObject({ pending: 0, claimed: 0, started: 0, recoveryRequired: 1 });
    expect(settled.counts).toMatchObject({ interviews: 1, analysis_runs: 1, readings: 0 });

    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(readingRequests(dir)).toHaveLength(1);
    expect(readingRequests(dir, 'r2')).toEqual([]);
    expect(readEvents(dir).filter((event) => event.kind === 'refused')).toEqual([]);
    await killRunner(second);
    live.delete(second);
  });
});
