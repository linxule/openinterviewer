// Process control and browser-equivalent 6.0 API clients for the restart lane.
// The test process owns every runner it spawns (each in its own process
// group), the state directory they persist to, and nothing else.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { FAILED_PREFIX, HELD_PREFIX, OWNER_EMAIL, READY_PREFIX, SECRETS, STUDY_MODEL, syntheticProtocol } from './synthetic.mjs';

const ROOT = path.resolve(__dirname, '../..');
const RUNNER = path.join(ROOT, 'tests/cloudflare-restart/runner.mjs');

// ---------- State directory ----------

export function makeStateDir(label: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `oi-restart-${label}-`));
  mkdirSync(path.join(dir, 'home'));
  mkdirSync(path.join(dir, 'tmp'));
  return dir;
}

export function removeStateDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

// ---------- Runner processes ----------

export type Runner = {
  runtime: string;
  pid: number;
  workerUrl: string;
  controlUrl: string;
  child: ChildProcess;
  exited: Promise<void>;
  tree: number[];
  output: string[];
  held(what: string, timeoutMs: number): Promise<{ what: string; status?: number }>;
};

function descendants(pid: number): number[] {
  let children: number[] = [];
  try {
    children = execFileSync('pgrep', ['-P', String(pid)]).toString().trim().split('\n').filter(Boolean).map(Number);
  } catch {
    children = [];
  }
  return children.flatMap((child) => [child, ...descendants(child)]);
}

function runnerEnv(stateDir: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: path.join(stateDir, 'home'),
    TMPDIR: `${path.join(stateDir, 'tmp')}/`,
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_SEND_ERROR_REPORTS: 'false',
    WRANGLER_HIDE_BANNER: 'true',
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
    CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false',
    NO_COLOR: '1',
  };
}

export async function startRunner(
  stateDir: string,
  runtime: string,
  options: { holdReading?: boolean; worker?: 'artifact' | 'txprobe' } = {},
): Promise<Runner> {
  const args = [RUNNER, '--state', stateDir, '--runtime', runtime, '--worker', options.worker ?? 'artifact'];
  if (options.holdReading) args.push('--hold-reading');
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: runnerEnv(stateDir) as NodeJS.ProcessEnv,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  const holds: Array<{ what: string; status?: number }> = [];
  const holdWaiters = new Set<() => void>();
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const ready = await new Promise<{ pid: number; workerUrl: string; controlUrl: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`runner ${runtime} not ready after 90 s:\n${output.join('')}`)), 90_000);
    let buffered = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      output.push(chunk.toString());
      buffered += chunk.toString();
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith(READY_PREFIX)) {
          clearTimeout(timer);
          resolve(JSON.parse(line.slice(READY_PREFIX.length)));
        } else if (line.startsWith(FAILED_PREFIX)) {
          clearTimeout(timer);
          reject(new Error(`runner ${runtime} refused to start: ${line.slice(FAILED_PREFIX.length)}`));
        } else if (line.startsWith(HELD_PREFIX)) {
          holds.push(JSON.parse(line.slice(HELD_PREFIX.length)));
          for (const wake of holdWaiters) wake();
        }
      }
    });
    child.stderr!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`runner ${runtime} exited before ready (${code ?? signal}):\n${output.join('')}`));
    });
  });
  const held = (what: string, timeoutMs: number) => new Promise<{ what: string; status?: number }>((resolve, reject) => {
    const check = () => {
      const index = holds.findIndex((hold) => hold.what === what);
      if (index === -1) return false;
      const [hold] = holds.splice(index, 1);
      holdWaiters.delete(check);
      clearTimeout(timer);
      resolve(hold);
      return true;
    };
    const timer = setTimeout(() => {
      holdWaiters.delete(check);
      reject(new Error(`runner ${runtime} held no ${what} within ${timeoutMs} ms`));
    }, timeoutMs);
    if (!check()) holdWaiters.add(check);
  });
  return { runtime, ...ready, child, exited, tree: descendants(ready.pid), output, held };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function killRunner(runner: Runner): Promise<number[]> {
  try {
    process.kill(-runner.pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
  const pids = [runner.pid, ...runner.tree];
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  await runner.exited;
  const deadline = Date.now() + 10_000;
  while (pids.some(alive)) {
    if (Date.now() > deadline) throw new Error(`processes survived SIGKILL: ${pids.filter(alive).join(', ')}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return pids;
}

// ---------- Durable fixture record (<state>/events.jsonl) ----------

export type RunnerEvent = {
  at: number;
  runtime: string;
  pid: number;
  kind: 'ready' | 'outbound' | 'held' | 'refused' | 'log' | 'request' | 'reply-held' | 'reply-forwarded' | 'frozen';
  operation?: string;
  model?: string;
  keyPresented?: boolean;
  method?: string;
  url?: string;
  path?: string;
  status?: number;
  reason?: string;
  processes?: number;
  message?: string;
};

export function readEvents(stateDir: string): RunnerEvent[] {
  const file = path.join(stateDir, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as RunnerEvent);
}

export function readingRequests(stateDir: string, runtime?: string): RunnerEvent[] {
  return readEvents(stateDir).filter((event) => event.kind === 'outbound' && event.operation === 'reading'
    && (runtime === undefined || event.runtime === runtime));
}

export function jobLogs(stateDir: string, runtime: string): Array<{ at: number; operation?: string; reason?: string }> {
  return readEvents(stateDir)
    .filter((event) => event.kind === 'log' && event.runtime === runtime && event.message?.includes('"event":"analysis.job"'))
    .map((event) => ({ at: event.at, ...(JSON.parse(event.message!.slice(event.message!.indexOf('{'))) as { operation?: string; reason?: string }) }));
}

export async function waitFor<T>(what: string, probe: () => T | null | undefined | false, timeoutMs: number, intervalMs = 100): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function control(runner: Runner, pathname: string, method = 'POST'): Promise<Record<string, unknown>> {
  const response = await fetch(new URL(pathname, runner.controlUrl), { method });
  return await response.json() as Record<string, unknown>;
}

// ---------- Browser-equivalent 6.0 API clients ----------

const PARTICIPANT_SESSION_HEADER = 'X-OpenInterviewer-Participant-Session';
export const GREETING_TEXT = 'Tell me how you return to a saved research document.';
export const ANSWER = 'I keep a short project note so I remember why I saved the document.';
export const FOLLOWUP_TEXT = 'Is there anything else you want to add about how you use those notes?';

export function send(base: string, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(pathname, base), { redirect: 'manual', ...init });
}

export function sendJson(base: string, pathname: string, method: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return send(base, pathname, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

export async function readJson(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

function cookieStartingWith(response: Response, prefix: string): string | null {
  for (const value of response.headers.getSetCookie()) {
    const [pair] = value.split(';');
    const [key, ...rest] = pair.split('=');
    const trimmed = key.trim();
    if (trimmed.startsWith(prefix)) return `${trimmed}=${rest.join('=')}`;
  }
  return null;
}

export async function tokens(runner: Runner): Promise<{ researcherAssertion: string; operatorAssertion: string }> {
  return (await control(runner, '/tokens', 'GET')) as { researcherAssertion: string; operatorAssertion: string };
}

export async function rpc(runner: Runner, method: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const { researcherAssertion } = await tokens(runner);
  const response = await sendJson(runner.workerUrl, '/api/rpc', 'POST', { method, input }, {
    'Cf-Access-Jwt-Assertion': researcherAssertion,
  });
  expect(response.status, `rpc ${method}`).toBe(200);
  return readJson(response);
}

export type ParticipantSession = { cookie: string; handle: string };

/**
 * Bootstrap the installation owner, create a project and 6.0 study, mint a
 * participant link, accept consent, and run opening + one answer turn; returns
 * the open session ready to finish (`POST /p/api/finish`).
 */
export async function participantReadyToFinish(runner: Runner): Promise<{ studyId: string; session: ParticipantSession }> {
  const { operatorAssertion } = await tokens(runner);
  const boot = await sendJson(runner.workerUrl, '/api/operator/bootstrap', 'POST', { email: OWNER_EMAIL }, {
    Authorization: `Bearer ${SECRETS.OPERATOR_TOKEN}`,
    'Cf-Access-Jwt-Assertion': operatorAssertion,
  });
  expect(boot.status).toBe(200);
  await boot.arrayBuffer();

  const projectReply = await rpc(runner, 'createProject', {
    name: 'Synthetic restart-lane project',
    idempotencyKey: `proj-${randomUUID()}`,
  });
  expect(projectReply.status).toBe('created');
  const projectId = (projectReply.project as { id: string }).id;

  const studyId = randomUUID();
  const protocol = syntheticProtocol('openai', STUDY_MODEL, 'Synthetic restart-lane study');
  const saved = await rpc(runner, 'saveRevision', {
    projectId,
    studyId,
    expectedRevision: 0,
    protocol,
    idempotencyKey: `rev-${randomUUID()}`,
  });
  expect(saved).toMatchObject({ status: 'saved', revision: 1 });

  const linkReply = await rpc(runner, 'createLink', { studyId, label: 'Restart link', expiresAt: null });
  expect(linkReply.status).toBe('created');
  const code = (linkReply.url as string).split('/').pop()!;

  const entered = await sendJson(runner.workerUrl, '/p/api/enter', 'POST', { code });
  expect(entered.status).toBe(200);
  const enterBody = await readJson(entered) as { status: string; offer: string };
  expect(enterBody.status).toBe('offered');

  const consented = await sendJson(runner.workerUrl, '/p/api/consent', 'POST', { offer: enterBody.offer, language: 'en' });
  expect(consented.status).toBe(200);
  const consentBody = await readJson(consented) as { status: string; handle: string };
  expect(consentBody.status).toBe('started');
  const cookie = cookieStartingWith(consented, 'participant-session-');
  expect(cookie).toBeTruthy();
  const session: ParticipantSession = { cookie: cookie!, handle: consentBody.handle };

  const opening = await sendJson(runner.workerUrl, '/p/api/turn', 'POST', { kind: 'opening' }, {
    Cookie: session.cookie,
    [PARTICIPANT_SESSION_HEADER]: session.handle,
  });
  expect(opening.status).toBe(200);
  expect(await readJson(opening)).toMatchObject({
    status: 'recorded',
    turns: [{ seq: 1, role: 'interviewer', text: GREETING_TEXT }],
  });

  const answer = await sendJson(runner.workerUrl, '/p/api/turn', 'POST', {
    kind: 'answer',
    messageId: 'msg-00000001',
    text: ANSWER,
  }, {
    Cookie: session.cookie,
    [PARTICIPANT_SESSION_HEADER]: session.handle,
  });
  expect(answer.status).toBe(200);
  expect(await readJson(answer)).toMatchObject({
    status: 'recorded',
    turns: [
      { seq: 2, role: 'participant', text: ANSWER },
      { seq: 3, role: 'interviewer', text: FOLLOWUP_TEXT },
    ],
  });

  return { studyId, session };
}

export function finish(base: string, session: ParticipantSession): Promise<Response> {
  return send(base, '/p/api/finish', {
    method: 'POST',
    headers: { Cookie: session.cookie, [PARTICIPANT_SESSION_HEADER]: session.handle },
  });
}

export type ReadingItem = {
  id: string;
  interviewId: string;
  runId: string;
  summary: string | null;
  generation: number;
  specRevision: number;
  state: string;
  execution: { release: string; model: string | null; routedProvider: string | null } | null;
};

export async function listReadings(runner: Runner, interviewId: string): Promise<{ readings: ReadingItem[]; passages: Array<Record<string, unknown>> }> {
  const reply = await rpc(runner, 'listReadings', { interviewId }) as {
    status: string;
    readings: ReadingItem[];
    passages: Array<Record<string, unknown>>;
  };
  expect(reply.status).toBe('readings');
  return { readings: reply.readings, passages: reply.passages };
}

export async function readInterview(runner: Runner, studyId: string, number: number): Promise<Record<string, unknown>> {
  const reply = await rpc(runner, 'readInterview', { studyId, number });
  expect(reply.status).toBe('found');
  return reply;
}

export async function listInterviews(runner: Runner, studyId: string): Promise<Array<{ id: string; number: number; ending: string }>> {
  const reply = await rpc(runner, 'listInterviews', { studyId }) as {
    status: string;
    interviews: Array<{ id: string; number: number; ending: string }>;
  };
  expect(reply.status).toBe('interviews');
  return reply.interviews;
}

export type OperatorStatus = {
  counts: Record<string, number>;
  jobs: { pending: number; claimed: number; started: number; recoveryRequired: number; oldestActiveAgeMs: number | null };
  alarm: { scheduledAt: number | null };
  maintenance: { state: string };
};

export async function operatorStatus(runner: Runner): Promise<OperatorStatus> {
  const { operatorAssertion } = await tokens(runner);
  const response = await send(runner.workerUrl, '/api/operator/status', {
    headers: {
      Authorization: `Bearer ${SECRETS.OPERATOR_TOKEN}`,
      'Cf-Access-Jwt-Assertion': operatorAssertion,
    },
  });
  expect(response.status).toBe(200);
  return await readJson(response) as unknown as OperatorStatus;
}
