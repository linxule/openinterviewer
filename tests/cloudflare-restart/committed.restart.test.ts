// Restart lane: a committed participant finish across a real process kill.
// The production Worker runs from dist/cloudflare/artifact in a runner process
// (runner.mjs) that persists to a directory this file owns; each scenario
// SIGKILLs the runner's whole process group and starts a new runner on the same
// directory. State is observed only after the restart, through the Worker's own
// API, plus the runner's durable fixture record (events.jsonl) for provider
// request counts.
import { afterAll, describe, expect, it } from 'vitest';
import {
  ANSWER,
  control,
  finish,
  jobLogs,
  killRunner,
  listInterviews,
  listReadings,
  makeStateDir,
  operatorStatus,
  participantReadyToFinish,
  readEvents,
  readInterview,
  readingRequests,
  removeStateDir,
  startRunner,
  waitFor,
  type ReadingItem,
  type Runner,
} from './lane';
import { SERVED_MODEL, STUDY_MODEL } from './synthetic.mjs';
import { INSIGHT } from '../e2e-cloudflare/fixtureData.mjs';

const live = new Set<Runner>();
const dirs: string[] = [];

async function start(dir: string, runtime: string): Promise<Runner> {
  const runner = await startRunner(dir, runtime);
  live.add(runner);
  return runner;
}

async function kill(runner: Runner): Promise<void> {
  await killRunner(runner);
  live.delete(runner);
}

afterAll(async () => {
  for (const runner of live) await killRunner(runner).catch(() => undefined);
  for (const dir of dirs) removeStateDir(dir);
});

function refusedOutbound(dir: string) {
  return readEvents(dir).filter((event) => event.kind === 'refused');
}

async function awaitTerminalReading(runner: Runner, interviewId: string): Promise<ReadingItem> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const { readings } = await listReadings(runner, interviewId);
    const latest = readings.at(-1);
    if (latest && latest.state !== 'pending' && latest.state !== 'claimed' && latest.state !== 'started') {
      return latest;
    }
    if (Date.now() > deadline) throw new Error('reading still pending 30 s after the provider answered');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe('committed finish across SIGKILL and restart', () => {
  it('a finish committed before SIGKILL keeps its run and wake-up: after restart, with no client request, the alarm dispatches, the Queue consumer runs and the reading completes with one reading request', async () => {
    const dir = makeStateDir('committed');
    dirs.push(dir);
    const first = await start(dir, 'r1');
    const { studyId, session } = await participantReadyToFinish(first);

    await control(first, '/freeze-after-save-reply');
    const reply = await finish(first.workerUrl, session);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ status: 'finished' });
    await kill(first);
    expect(readEvents(dir).filter((event) => event.kind === 'frozen' && event.runtime === 'r1')).toHaveLength(1);
    expect(readingRequests(dir, 'r1')).toEqual([]);

    const second = await start(dir, 'r2');
    // No client request: only the restored alarm and the local Queue consumer can call the provider.
    const [readingCall] = await waitFor('the reading request from the restarted runtime', () => {
      const requests = readingRequests(dir, 'r2');
      return requests.length > 0 ? requests : null;
    }, 60_000);
    await waitFor('the consumer to finish executing', () => jobLogs(dir, 'r2').find((log) => log.operation === 'execute'), 30_000);
    expect(readEvents(dir).filter((event) => event.kind === 'request' && event.runtime === 'r2')).toEqual([]);
    expect(readingCall).toMatchObject({ model: STUDY_MODEL, keyPresented: true });

    const interviews = await listInterviews(second, studyId);
    expect(interviews).toHaveLength(1);
    const interviewId = interviews[0].id;
    const reading = await awaitTerminalReading(second, interviewId);
    expect(reading).toMatchObject({
      interviewId,
      generation: 1,
      state: 'complete',
      summary: INSIGHT,
      execution: { model: SERVED_MODEL, routedProvider: null },
    });
    const found = await readInterview(second, studyId, 1);
    expect(found).toMatchObject({
      interview: { id: interviewId, number: 1, ended: { how: 'finished' } },
      transcript: {
        kind: 'turns',
        turns: expect.arrayContaining([expect.objectContaining({ seq: 2, role: 'participant', text: ANSWER })]),
      },
    });
    const operator = await operatorStatus(second);
    expect(operator.counts).toMatchObject({ interviews: 1, analysis_runs: 1, readings: 1 });
    expect(operator.jobs).toMatchObject({ pending: 0, claimed: 0, started: 0, recoveryRequired: 0 });

    expect(readingRequests(dir)).toHaveLength(1);
    expect(refusedOutbound(dir)).toEqual([]);
    await kill(second);
  });

  it('lost finish reply: the object commits, the runtime dies before the client reads the reply, and the same finish replayed after restart is already-ended with one interview, one run and one reading request', async () => {
    const dir = makeStateDir('lost-reply');
    dirs.push(dir);
    const first = await start(dir, 'r1');
    const { studyId, session } = await participantReadyToFinish(first);

    await control(first, '/hold-save-reply');
    const inFlight = finish(first.workerUrl, session).then(
      (response) => ({ status: response.status }),
      (error: unknown) => ({ lost: error instanceof Error ? error.name : 'unknown' }),
    );
    const held = await first.held('save-reply', 30_000);
    await kill(first);
    expect(held.status).toBe(200);
    expect(await inFlight).toHaveProperty('lost');
    expect(readingRequests(dir, 'r1')).toEqual([]);

    const second = await start(dir, 'r2');
    const replay = await finish(second.workerUrl, session);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ status: 'already-ended', how: 'finished', kept: true });

    const interviews = await listInterviews(second, studyId);
    expect(interviews).toHaveLength(1);
    const interviewId = interviews[0].id;
    const operator = await operatorStatus(second);
    expect(operator.counts).toMatchObject({ interviews: 1, analysis_runs: 1 });

    await waitFor('the reading request from the restarted runtime', () => readingRequests(dir, 'r2').length > 0, 60_000);
    expect((await awaitTerminalReading(second, interviewId)).state).toBe('complete');
    expect(readingRequests(dir)).toHaveLength(1);
    const after = await operatorStatus(second);
    expect(after.counts).toMatchObject({ interviews: 1, analysis_runs: 1, readings: 1 });
    expect(refusedOutbound(dir)).toEqual([]);
    await kill(second);
  });
});
