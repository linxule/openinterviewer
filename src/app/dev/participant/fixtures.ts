// A synthetic study and a scripted store for the participant's pages: the
// development-only page shows each screen on them, and the component tests
// drive the same script. Nothing here is a real study or participant, and no
// model is called. Imported only by page.dev.tsx, which is a route under
// `next dev` alone (next.config.js), and by tests, so a build never includes it.

import type { SessionEnd } from '@/lib/conversation/types';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { renderConsentPage, textIn } from '@/lib/protocol/consentPage';
import { studyGround } from '@/lib/protocol/ground';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol } from '@/lib/protocol/types';
import type { SessionPage, TurnRequest } from '@/lib/storage/methods';
import type { ConsentBody, EnterBody, ParticipantApi, ShownTurn, StateBody, TurnBody, Unreachable } from '@/services/participantApi';

export const HANDLE = '6a1d0b9e-2c4f-4e8a-8b7d-0f1e2d3c4b5a';
export const REFERENCE = '3f9a2c1b';
const UNREACHABLE: Unreachable = { status: 'unreachable' };

export const PROTOCOL: Protocol = {
  ...startingProtocol({
    name: 'Classroom AI, spring',
    researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
    languages: ['en', 'fr'],
    model: { provider: 'gemini', model: 'gemini-4-neon' },
    readingLanguage: 'en',
  }),
  thankYou: {
    en: 'Thank you for your time. If you want to add anything later, write to the address below.',
    fr: 'Merci pour votre temps. Si vous souhaitez ajouter quelque chose plus tard, écrivez à l’adresse ci-dessous.',
  },
  researcherContact: 'a.silva@uni.example',
};

/** The same study as the Overview, Protocol and Interviews fixtures, so it stands on the same colour. */
export const GROUND = studyGround('study-classroom', PROTOCOL.ground);

export function sessionPage(language: InterviewLanguage, voice: SessionPage['voice'] = 'off'): SessionPage {
  return {
    name: PROTOCOL.name,
    ground: GROUND,
    language,
    voice,
    thankYou: textIn(PROTOCOL.thankYou, language),
    researcherContact: PROTOCOL.researcherContact,
  };
}

/** A conversation to show: the interviewer's lines and the participant's, in order. */
export const LINES: Record<'en' | 'fr', { interviewer: string[]; participant: string[] }> = {
  en: {
    interviewer: [
      'Thank you for taking part. To begin, could you tell me a little about what you teach?',
      'What was the first lesson where you used an AI tool with a class?',
      'You said it gave you the confidence to try. What happened in the room when you did?',
      'Thank you. That is everything I wanted to ask.',
    ],
    participant: [
      'I teach chemistry to fourteen- to sixteen-year-olds. This is my ninth year.',
      'A colleague showed me how she used it to write practice questions. I tried it with my year tens the week after, and that gave me the confidence to try it in front of them.',
      'Half of them wanted to argue with it. I had not planned for that, and it was the best part of the lesson.',
    ],
  },
  fr: {
    interviewer: [
      'Merci de participer. Pour commencer, pourriez-vous me dire en quelques mots ce que vous enseignez ?',
      'Quel a été le premier cours où vous avez utilisé un outil d’IA avec une classe ?',
      'Vous dites que cela vous a donné confiance. Que s’est-il passé dans la salle ce jour-là ?',
      'Merci. C’est tout ce que je souhaitais vous demander.',
    ],
    participant: [
      'J’enseigne la chimie à des élèves de quatorze à seize ans. C’est ma neuvième année.',
      'Une collègue m’a montré comment elle s’en servait pour rédiger des exercices. J’ai essayé avec mes secondes la semaine suivante, et cela m’a donné confiance pour l’utiliser devant eux.',
      'La moitié d’entre eux voulait le contredire. Je ne l’avais pas prévu, et c’était le meilleur moment du cours.',
    ],
  },
};

/** The first `count` turns of the conversation, as the store holds them. */
export function conversation(language: 'en' | 'fr', count: number): ShownTurn[] {
  const startedAt = Date.UTC(2026, 11, 2, 14, 5);
  const lines = LINES[language];
  return Array.from({ length: count }, (_, index): ShownTurn => (index % 2 === 0
    ? { seq: index + 1, at: startedAt + index * 60_000, role: 'interviewer', text: lines.interviewer[index / 2] }
    : { seq: index + 1, at: startedAt + index * 60_000, role: 'participant', text: lines.participant[(index - 1) / 2], messageId: `message-000${index}` }));
}

/**
 * What the next interviewer call does. `drop`: the store keeps the answer and
 * the call runs, but its reply never reaches the browser. `offline`: the
 * request never reaches the store. `other-tab`: a call another tab started is
 * running, so this answer is not taken.
 */
export type Step = 'reply' | 'conclude' | 'fail' | 'uncertain' | 'full' | 'limited' | 'drop' | 'offline' | 'other-tab' | 'ended-by-researcher';

/**
 * One session as the store would answer for it, with the steps of its next
 * calls scripted. Each call takes `delay` milliseconds.
 */
export class ScriptedSession implements Pick<ParticipantApi, 'turn' | 'state' | 'finish' | 'leave'> {
  turns: ShownTurn[];
  steps: Step[];
  pending: { since: number } | null = null;
  uncertain: { forSeq: number } | null = null;
  ended: { how: SessionEnd; reference: string | null; closing?: string } | null = null;
  /** `gone`: this browser holds no cookie for the session. `down`: the store cannot be reached. */
  reach: 'ok' | 'gone' | 'down' = 'ok';
  /** Every turn request, as the route would receive it. */
  requests: TurnRequest[] = [];

  constructor(
    readonly page: SessionPage,
    turns: ShownTurn[] = [],
    steps: Step[] = [],
    readonly delay = 0,
    /** Whether an interview that ends unfinished is kept. */
    readonly keepUnfinished = false,
  ) {
    this.turns = [...turns];
    this.steps = [...steps];
  }

  private get lines() {
    return LINES[this.page.language === 'fr' ? 'fr' : 'en'].interviewer;
  }

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.delay));
  }

  private add(role: ShownTurn['role'], text: string, messageId?: string): ShownTurn {
    const turn: ShownTurn = { seq: this.turns.length + 1, at: Date.now(), role, text, ...(messageId ? { messageId } : {}) };
    this.turns.push(turn);
    return turn;
  }

  private reply(): ShownTurn {
    const asked = this.turns.filter((turn) => turn.role === 'interviewer').length;
    return this.add('interviewer', this.lines[Math.min(asked, this.lines.length - 1)]);
  }

  /** What the researcher's "End all interviews now" does to this session. */
  endByResearcher(): void {
    this.ended = { how: 'ended-by-researcher', reference: this.keepUnfinished ? REFERENCE : null };
  }

  async turn(_handle: string, request: TurnRequest): Promise<TurnBody | Unreachable> {
    this.requests.push(request);
    if (this.reach !== 'ok') return this.reach === 'gone' ? { status: 'no-session' } : UNREACHABLE;
    const step = this.steps.shift() ?? 'reply';
    if (step === 'offline') return UNREACHABLE;
    if (step === 'ended-by-researcher') this.endByResearcher();
    if (this.ended) return { status: 'ended', how: this.ended.how, kept: this.ended.reference !== null };
    if (step === 'limited') return { status: 'limited', retryAfterSeconds: 60 };

    const again = request.kind === 'answer' ? this.turns.find((turn) => turn.messageId === request.messageId) : undefined;
    if (again && !this.pending) return { status: 'replay', turns: this.turns.filter((turn) => turn.seq >= again.seq).slice(0, 2) };
    if (this.pending || step === 'other-tab') {
      this.pending ??= { since: Date.now() };
      return { status: 'pending', since: this.pending.since };
    }

    const answer = request.kind === 'answer' ? this.add('participant', request.text, request.messageId) : null;
    const forSeq = answer?.seq ?? (request.kind === 'ask-again' ? request.forSeq : 0);
    this.uncertain = null;
    if (step === 'full') return { status: 'input-full' };
    if (step === 'fail') return { status: 'failed', forSeq };
    if (step === 'uncertain') {
      this.uncertain = { forSeq };
      return { status: 'uncertain', forSeq };
    }

    this.pending = { since: Date.now() };
    const done = this.wait().then(() => {
      this.pending = null;
      return this.reply();
    });
    if (step === 'drop') return UNREACHABLE;
    const said = await done;
    if (step === 'conclude') this.ended = { how: 'concluded', reference: REFERENCE, closing: said.text };
    return { status: 'recorded', turns: answer ? [answer, said] : [said], ...(step === 'conclude' ? { ended: { how: 'concluded' } } : {}) };
  }

  async state(): Promise<StateBody | Unreachable> {
    if (this.reach !== 'ok') return this.reach === 'gone' ? { status: 'no-session' } : UNREACHABLE;
    if (this.ended) return { status: 'ended', page: this.page, ...this.ended };
    return {
      status: 'open',
      page: this.page,
      turns: [...this.turns],
      ...(this.pending ? { pending: this.pending } : {}),
      ...(this.uncertain ? { uncertain: this.uncertain } : {}),
      endsBy: Date.UTC(2026, 11, 9, 14, 5),
    };
  }

  async finish() {
    if (this.reach !== 'ok') return this.reach === 'gone' ? { status: 'no-session' } as const : UNREACHABLE;
    if (this.ended) return { status: 'already-ended', how: this.ended.how, kept: this.ended.reference !== null } as const;
    // A session with no answer in it keeps no interview.
    this.ended = { how: 'finished', reference: this.turns.some((turn) => turn.role === 'participant') ? REFERENCE : null };
    return { status: 'finished' } as const;
  }

  async leave() {
    if (this.reach !== 'ok') return this.reach === 'gone' ? { status: 'no-session' } as const : UNREACHABLE;
    if (this.ended) return { status: 'already-ended', how: this.ended.how, kept: this.ended.reference !== null } as const;
    this.ended = { how: 'withdrawn', reference: null };
    return { status: 'deleted' } as const;
  }
}

/** The link's side of the store: what entering the link answers, and what accepting its page does. */
export function scriptedLink(
  entered: EnterBody | Unreachable,
  consents: Array<ConsentBody | Unreachable> = [{ status: 'started', handle: HANDLE, endsBy: Date.UTC(2026, 11, 9, 14, 5) }],
): Pick<ParticipantApi, 'enter' | 'consent'> & { accepted: Array<{ offer: string; language: InterviewLanguage }> } {
  const accepted: Array<{ offer: string; language: InterviewLanguage }> = [];
  let entries = 0;
  return {
    accepted,
    async enter() {
      entries += 1;
      return entered.status === 'offered' ? { ...entered, offer: `offer-${entries}` } : entered;
    },
    async consent(offer, language) {
      accepted.push({ offer, language });
      return consents.shift() ?? UNREACHABLE;
    },
  };
}

export function offered(extra: Partial<Extract<EnterBody, { status: 'offered' }>> = {}): Extract<EnterBody, { status: 'offered' }> {
  return {
    status: 'offered',
    offer: 'offer-0',
    ground: GROUND,
    languages: PROTOCOL.languages,
    page: PROTOCOL.languages.map((language) => renderConsentPage(PROTOCOL, language)),
    ...extra,
  };
}

/** A whole API over one link and one session. */
export function scriptedApi(link: Pick<ParticipantApi, 'enter' | 'consent'>, session: ScriptedSession): ParticipantApi {
  return {
    enter: (code) => link.enter(code),
    consent: (offer, language) => link.consent(offer, language),
    turn: (handle, request) => session.turn(handle, request),
    state: () => session.state(),
    finish: () => session.finish(),
    leave: () => session.leave(),
  };
}

// ---------- The screens of the development page ----------

export const SCREENS = [
  'walk',
  'link-not-found', 'link-expired', 'link-revoked', 'link-paused', 'link-unavailable',
  'consent', 'consent-read-again', 'consent-could-not-start', 'resume', 'resume-closed',
  'opening', 'no-opening', 'first-answer', 'conversation', 'sending', 'retrying', 'not-sent', 'no-reply', 'limited',
  'full', 'over-limit', 'finish-confirm', 'leave-confirm', 'voice',
  'ended-complete', 'ended-kept-unfinished', 'ended-not-kept', 'ended-lapsed', 'ended-deleted',
  'not-open', 'unavailable',
] as const;
export type ScreenName = (typeof SCREENS)[number];

export type Screen =
  | { page: 'link'; link: ReturnType<typeof scriptedLink>; session: ScriptedSession }
  | { page: 'interview'; session: ScriptedSession };

/** One screen's link and session, as the store would hold them when a participant sees it. Some need an act: see the screenshot script. */
export function screenFor(name: ScreenName, language: 'en' | 'fr'): Screen {
  const page = sessionPage(language);
  const begun = { handle: HANDLE, startedAt: Date.UTC(2026, 11, 2, 14, 5) };
  const session = (turns: number, steps: Step[] = [], delay = 0) => new ScriptedSession(page, conversation(language, turns), steps, delay);
  const link = (entered: EnterBody | Unreachable, consents?: Array<ConsentBody | Unreachable>, behind = session(0, [], 900)): Screen =>
    ({ page: 'link', link: scriptedLink(entered, consents), session: behind });
  const ended = (how: SessionEnd, reference: string | null): Screen => {
    const over = session(5);
    over.ended = { how, reference };
    return { page: 'interview', session: over };
  };
  const reach = (as: ScriptedSession['reach']): Screen => {
    const unreached = session(3);
    unreached.reach = as;
    return { page: 'interview', session: unreached };
  };

  switch (name) {
    case 'walk': return link(offered(), undefined, session(0, ['reply', 'reply', 'reply', 'conclude'], 900));
    case 'link-not-found': return link({ status: 'not-found' });
    case 'link-expired': return link({ status: 'expired' });
    case 'link-revoked': return link({ status: 'revoked' });
    case 'link-paused': return link({ status: 'paused' });
    case 'link-unavailable': return link(UNREACHABLE);
    case 'consent': return link(offered());
    case 'consent-read-again': return link(offered(), [{ status: 'offer-expired' }]);
    case 'consent-could-not-start': return link(offered(), [UNREACHABLE]);
    case 'resume': return link(offered({ resumable: begun }), undefined, session(3));
    case 'resume-closed': return link(offered({ resumable: begun, closed: 'paused' }), undefined, session(3));
    case 'opening': return { page: 'interview', session: session(0, [], 3_600_000) };
    case 'no-opening': return { page: 'interview', session: session(0, ['fail']) };
    case 'first-answer': return { page: 'interview', session: session(3) };
    case 'conversation': return { page: 'interview', session: session(5) };
    case 'sending': return { page: 'interview', session: session(3, [], 3_600_000) };
    case 'retrying': return { page: 'interview', session: session(3, ['offline', 'offline', 'offline', 'offline']) };
    case 'not-sent': return { page: 'interview', session: session(3, Array<Step>(40).fill('offline')) };
    case 'no-reply': return { page: 'interview', session: session(3, ['fail']) };
    case 'limited': return { page: 'interview', session: session(3, ['limited']) };
    case 'full': return { page: 'interview', session: session(5, ['full']) };
    case 'over-limit':
    case 'finish-confirm':
    case 'leave-confirm': return { page: 'interview', session: session(3) };
    case 'voice': return { page: 'interview', session: new ScriptedSession(sessionPage(language, 'browser'), conversation(language, 3)) };
    case 'ended-complete': return ended('finished', REFERENCE);
    case 'ended-kept-unfinished': return ended('ended-by-researcher', REFERENCE);
    case 'ended-not-kept': return ended('ended-by-researcher', null);
    case 'ended-lapsed': return ended('lapsed', null);
    case 'ended-deleted': return ended('withdrawn', null);
    case 'not-open': return reach('gone');
    case 'unavailable': return reach('down');
  }
}
