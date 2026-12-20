// Synthetic builders for the 6.0 study and conversation tests: a study saved by
// a member of the synthetic installation, a link, a participant session, and a
// provider that answers the object's own interviewer call with scripted
// synthetic replies. Everything goes through the object's methods.
import { expect, vi } from 'vitest';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import type { WorkspaceContext } from '../../cloudflare/workspace/context';
import type { InterviewLanguage } from '../../src/lib/i18n/languages';
import type { Actor } from '../../src/lib/people/types';
import type { Protocol } from '../../src/lib/protocol/types';
import type * as Methods from '../../src/lib/storage/methods';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';
import { randomHex64, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { EDITOR, NIGHT } from './peopleFixtures';

export const MINUTE = 60 * 1000;

export function contextOf(state: DurableObjectState): WorkspaceContext {
  return { sql: state.storage.sql, storage: state.storage, env: testEnv, objectName: state.id.name };
}

const INTERVIEW_MODEL = { provider: 'openai', model: 'gpt-6.1-sol', effort: 'low' } as const;
const ANALYSIS_MODEL = { provider: 'openai', model: 'gpt-6.1-sol', effort: 'medium' } as const;

export function protocol(overrides: Partial<Protocol> = {}): Protocol {
  return makeProtocol({
    models: {
      interview: INTERVIEW_MODEL,
      reading: ANALYSIS_MODEL,
      crossCase: ANALYSIS_MODEL,
      explore: ANALYSIS_MODEL,
    },
    ...overrides,
  });
}

/** A study the editor saves as its first version, in the project they edit. */
export async function saveStudy(overrides: Partial<Protocol> = {}, now = T0): Promise<string> {
  const studyId = crypto.randomUUID();
  const reply = await workspaceStub().saveRevision({
    actor: EDITOR, studyId, projectId: NIGHT, expectedRevision: 0, protocol: protocol(overrides), idempotencyKey: crypto.randomUUID(), now,
  });
  expect(reply).toEqual({ status: 'saved', revision: 1 });
  return studyId;
}

export function saveNext(studyId: string, expectedRevision: number, overrides: Partial<Protocol> = {}, actor: Actor = EDITOR, now = T0) {
  return workspaceStub().saveRevision({ actor, studyId, expectedRevision, protocol: protocol(overrides), idempotencyKey: crypto.randomUUID(), now });
}

export async function makeLink(studyId: string, options: { label?: string; expiresAt?: number | null; now?: number } = {}): Promise<string> {
  const linkId = randomHex64();
  const reply = await workspaceStub().createLink({
    actor: EDITOR, studyId, label: options.label ?? '', expiresAt: options.expiresAt ?? null, now: options.now ?? T0, linkId,
  });
  expect(reply.status).toBe('created');
  return linkId;
}

/** A budget that admits: one counter with room. */
export function budget(maximum = 1_000): Methods.Budget {
  return { counters: [{ key: randomHex64(), maximum, windowSeconds: 3600 }] };
}

export type Sitting = { studyId: string; linkId: string; sessionDigest: string };

/** A participant who has accepted the consent page of `revision` through a new link. */
export async function sit(
  studyId: string,
  options: { linkId?: string; revision?: number; language?: InterviewLanguage; now?: number } = {},
): Promise<Sitting> {
  const now = options.now ?? T0;
  const linkId = options.linkId ?? await makeLink(studyId, { now });
  const sessionDigest = randomHex64();
  const reply = await workspaceStub().startSession({
    sessionDigest, linkId, studyId, revision: options.revision ?? 1, language: options.language ?? 'en', budget: budget(), now,
  });
  expect(reply.status).toBe('started');
  return { studyId, linkId, sessionDigest };
}

export function turn(sitting: Sitting, request: Methods.TurnRequest, now = T0 + MINUTE) {
  return workspaceStub().beginTurn({ sessionDigest: sitting.sessionDigest, request, budget: budget(), now });
}

export function answer(sitting: Sitting, text: string, messageId = crypto.randomUUID(), now = T0 + MINUTE) {
  return turn(sitting, { kind: 'answer', messageId, text }, now);
}

export function state(sitting: Sitting, now = T0 + MINUTE) {
  return workspaceStub().sessionState({ sessionDigest: sitting.sessionDigest, now });
}

type Reply = () => Response;

export type Held = {
  /** Resolves once the object's request has reached the provider. */
  reached: Promise<void>;
  /** Lets the held request finish with this reply. */
  release: (reply?: Reply) => void;
};

/**
 * The synthetic provider behind the object's interviewer call. Each request
 * takes the next scripted reply; a request with none scripted, or to anything
 * but the AI Gateway, fails the test.
 */
export function installProvider() {
  const requests: Array<{ url: string; body: { input?: string; instructions?: string } }> = [];
  const script: Array<() => Response | Promise<Response>> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    gatewayProviderOf(request.url);
    requests.push({ url: request.url, body: JSON.parse(await request.text()) });
    const next = script.shift();
    if (!next) throw new Error('the test scripted no reply for this provider request');
    return next();
  });
  const says = (text: string, fields: Parameters<typeof interviewerReplyText>[1] = {}): Reply =>
    () => Response.json(syntheticBody('openai', interviewerReplyText(text, fields), { model: 'gpt-6.1-sol-2031-01-01' }));
  return {
    requests,
    says,
    /** The interviewer's next message. */
    say(message: string, fields: Parameters<typeof interviewerReplyText>[1] = {}) {
      script.push(says(message, fields));
    },
    /** The interviewer ends the interview with these words. */
    farewell(text: string) {
      script.push(says(text, { ends: true }));
    },
    status(status: number) {
      script.push(() => Response.json({ error: { message: 'synthetic provider error', type: 'synthetic' } }, { status }));
    },
    /** Output that is not an interviewer reply. */
    garbled() {
      script.push(() => Response.json(syntheticBody('openai', 'not a reply', { model: 'gpt-6.1-sol-2031-01-01' })));
    },
    /**
     * The next request waits at the provider until the test releases it. Each
     * side waits on a timer of its own: a promise settled in the object's
     * request and awaited in the test's (or the reverse) crashes the local
     * runtime at the next reset.
     */
    hold(): Held {
      let arrived = false;
      let released: Reply | undefined;
      script.push(async () => {
        arrived = true;
        while (!released) await pause();
        return released();
      });
      return {
        reached: (async () => { while (!arrived) await pause(); })(),
        release: (reply = says('Thank you. What happened next?')) => { released = reply; },
      };
    },
  };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

export type Provider = ReturnType<typeof installProvider>;

/** A participant past the opening, ready to answer. */
export async function opened(provider: Provider, studyId: string, options: Parameters<typeof sit>[1] = {}): Promise<Sitting> {
  const sitting = await sit(studyId, options);
  provider.say('To begin, tell me about your work.', { asks: 'opening' });
  const reply = await turn(sitting, { kind: 'opening' }, options.now ?? T0);
  expect(reply.status).toBe('recorded');
  return sitting;
}

/** A participant who has given one answer and had the interviewer's reply. */
export async function answered(provider: Provider, studyId: string, options: Parameters<typeof sit>[1] = {}): Promise<Sitting> {
  const sitting = await opened(provider, studyId, options);
  provider.say('And then?');
  expect((await answer(sitting, 'It grew faster than we could hire.', crypto.randomUUID(), options.now ?? T0)).status).toBe('recorded');
  return sitting;
}

/** A participant whose interview ended by their own Finish, after one answer. */
export async function finished(provider: Provider, studyId: string, options: Parameters<typeof sit>[1] = {}): Promise<Sitting> {
  const sitting = await answered(provider, studyId, options);
  expect(await workspaceStub().finishSession({ sessionDigest: sitting.sessionDigest, now: options.now ?? T0 })).toEqual({ status: 'finished' });
  return sitting;
}

/** What a restore of the store as it stands would refuse (the importer's own check); empty when it would restore. */
export function restoreRefuses(): Promise<Record<string, number>> {
  return runInDurableObject(workspaceStub(), (_instance, state) => danglingReferences(state.storage.sql));
}

/** Runs the object's alarm now: lapses and bounded cleanup. */
export async function sweep(): Promise<void> {
  const stub = workspaceStub();
  await runInDurableObject(stub, async (_instance, state) => {
    if ((await state.storage.getAlarm()) === null) await state.storage.setAlarm(Date.now() + 60 * MINUTE);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}
