'use client';

// The participant's conversation as the interview page holds it. The store is
// the truth: this hook shows what the store has said, delivers one answer at
// a time, and when a request gets no answer it reads the session's state
// instead of guessing. It never asks the model twice on its own: only the
// delivery of the same answer is retried.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionEnd } from '@/lib/conversation/types';
import { appendBoundedStimulusEvent, type StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import type { StimulusImage } from '@/lib/stimulus/image';
import type { SessionPage } from '@/lib/storage/methods';
import type { ParticipantApi, ShownTurn, StateBody, TurnBody, Unreachable } from '@/services/participantApi';
import { keepDraft, keepOutgoing, readUnsent, type Answer as KeptAnswer } from './unsent';

/** An answer on its way: its words, what the prototype did, and the view the participant pointed at. */
type Answer = KeptAnswer & { stimulusImage?: StimulusImage };

/** How long after a delivery got no answer the same answer is sent again; also retried when the browser comes back online. */
const REDELIVERY_DELAYS_MS = [2_000, 5_000, 15_000];
/** How often the state is read while a call this tab is not waiting on is running. */
const STATE_POLL_MS = 3_000;

export type Conversation =
  | { phase: 'loading' }
  /** The state could not be read. */
  | { phase: 'unavailable' }
  /** This browser holds no cookie for the session, or the store does not know it. */
  | { phase: 'not-open' }
  | {
    phase: 'open';
    page: SessionPage;
    turns: ShownTurn[];
    endsBy: number;
    /**
     * `replying`: a call is running. `no-reply`: the last call failed or may
     * have run, and only the participant starts another. `full`: the
     * interview reached its length limit and only Finish is offered.
     */
    interviewer: 'idle' | 'replying' | 'no-reply' | 'full';
    /** The answer on its way: `retrying` between redeliveries, `not-sent` once they are used up. */
    outgoing: (Answer & { delivery: 'sending' | 'retrying' | 'not-sent' }) | null;
    notice: 'limited' | 'too-long' | 'finish-failed' | 'leave-failed' | null;
  }
  /** `closing`: the interviewer's last words, when the interview ended on them. */
  | { phase: 'ended'; page: SessionPage; how: SessionEnd; reference: string | null; closing?: string };

type Open = Extract<Conversation, { phase: 'open' }>;

function merged(turns: ShownTurn[], more: ShownTurn[]): ShownTurn[] {
  const bySeq = new Map([...turns, ...more].map((turn) => [turn.seq, turn]));
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Turns as the store numbers them: 1, 2, 3… A gap means this tab missed some. */
function hasGap(turns: ShownTurn[]): boolean {
  return turns.some((turn, index) => turn.seq !== index + 1);
}

export function useConversation(api: ParticipantApi, handle: string) {
  const [conversation, setConversation] = useState<Conversation>({ phase: 'loading' });
  const [draft, setDraftText] = useState('');
  const typed = useRef('');
  const current = useRef(conversation);
  /** This tab is waiting on its own turn request, whose reply will say what happened. */
  const waiting = useRef(false);
  const sending = useRef<Promise<void> | null>(null);
  const openingAsked = useRef(false);
  const closing = useRef<string | undefined>(undefined);
  const redelivery = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingStimulus = useRef<StimulusMilestoneEvent[]>([]);
  /** The view the participant pointed at, until the next answer takes it. */
  const pendingImage = useRef<StimulusImage | null>(null);
  const [hasPendingImage, setHasPendingImage] = useState(false);
  const alive = useRef(true);

  const recordStimulusEvent = useCallback((event: StimulusMilestoneEvent) => {
    pendingStimulus.current = appendBoundedStimulusEvent(pendingStimulus.current, event);
  }, []);

  /** Pointing again replaces the view waiting for the next answer. */
  const keepStimulusImage = useCallback((image: StimulusImage | null) => {
    pendingImage.current = image;
    setHasPendingImage(image !== null);
  }, []);

  const show = useCallback((next: Conversation) => {
    current.current = next;
    if (alive.current) setConversation(next);
  }, []);
  const patch = useCallback((change: Partial<Open>) => {
    if (current.current.phase === 'open') show({ ...current.current, ...change });
  }, [show]);

  /** The answer box; what is in it is kept for the tab. A function is given what is in the box now. */
  const setDraft = useCallback((next: string | ((now: string) => string)) => {
    const text = typeof next === 'function' ? next(typed.current) : next;
    typed.current = text;
    setDraftText(text);
    keepDraft(handle, text);
  }, [handle]);

  /** The store did not take the answer: it goes back in the box, above anything typed since. */
  const handBack = useCallback((answer: Answer) => {
    if (answer.stimulusEvents?.length) {
      let restored: StimulusMilestoneEvent[] = [];
      for (const event of [...answer.stimulusEvents, ...pendingStimulus.current]) {
        restored = appendBoundedStimulusEvent(restored, event);
      }
      pendingStimulus.current = restored;
    }
    // A view pointed at since is the newer one.
    if (answer.stimulusImage && !pendingImage.current) keepStimulusImage(answer.stimulusImage);
    setDraft((now) => (now.trim() === '' ? answer.text : `${answer.text}\n\n${now}`));
    keepOutgoing(handle, null);
    patch({ outgoing: null });
  }, [handle, keepStimulusImage, patch, setDraft]);

  /** The store has the answer that was on its way. */
  const stored = useCallback(() => keepOutgoing(handle, null), [handle]);

  const apply = useCallback((state: StateBody | Unreachable) => {
    const before = current.current;
    // An ending is final: a reading of the state that was older than it changes nothing.
    if (before.phase === 'ended') return;
    if (state.status === 'unreachable') {
      if (before.phase === 'loading') show({ phase: 'unavailable' });
      return;
    }
    if (state.status === 'no-session' || state.status === 'not-found') return show({ phase: 'not-open' });
    if (state.status === 'ended') {
      // The session is over: nothing of it stays in the browser.
      if (redelivery.current) clearTimeout(redelivery.current);
      pendingStimulus.current = [];
      keepStimulusImage(null);
      keepOutgoing(handle, null);
      keepDraft(handle, '');
      return show({ phase: 'ended', page: state.page, how: state.how, reference: state.reference, closing: state.closing ?? closing.current });
    }

    const was = before.phase === 'open' ? before : null;
    const delivered = was?.outgoing && state.turns.some((turn) => turn.messageId === was.outgoing!.messageId);
    if (delivered) stored();
    // No call is running and the last word is not the interviewer's: the participant decides what happens next.
    const unanswered = state.uncertain !== undefined || state.turns.at(-1)?.role !== 'interviewer';
    show({
      phase: 'open',
      page: state.page,
      turns: state.turns,
      endsBy: state.endsBy,
      interviewer: was?.interviewer === 'full' ? 'full' : state.pending || waiting.current ? 'replying'
        : unanswered ? 'no-reply'
          : 'idle',
      outgoing: delivered ? null : was?.outgoing ?? null,
      notice: was?.notice ?? null,
    });
  }, [handle, keepStimulusImage, show, stored]);

  const sync = useCallback(async () => apply(await api.state(handle)), [api, apply, handle]);

  /** Draws the ending from the state; the ending is known, so it keeps reading until the store answers. */
  const settleEnding = useCallback(async () => {
    for (const delay of [0, ...REDELIVERY_DELAYS_MS]) {
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (!alive.current) return;
      const state = await api.state(handle);
      if (state.status !== 'unreachable') return apply(state);
    }
    show({ phase: 'unavailable' });
  }, [api, apply, handle, show]);

  const settle = useCallback(async (reply: TurnBody | Unreachable, answer: Answer | null, attempt: number): Promise<void> => {
    const open = current.current.phase === 'open' ? current.current : null;
    if (!open) return;
    /** The store kept the answer though no reply came: it is a turn now. */
    const kept = (seq: number): ShownTurn[] => (answer
      ? merged(open.turns, [{ seq, at: Date.now(), role: 'participant', text: answer.text, messageId: answer.messageId }])
      : open.turns);
    switch (reply.status) {
      case 'recorded':
      case 'replay': {
        if (answer) stored();
        const turns = merged(open.turns, reply.turns);
        patch({ turns, outgoing: null, interviewer: 'idle', notice: null });
        if (reply.status === 'recorded' && reply.ended) {
          closing.current = reply.turns.findLast((turn) => turn.role === 'interviewer')?.text;
          return settleEnding();
        }
        if (hasGap(turns)) return sync();
        return;
      }
      case 'failed':
      case 'uncertain':
        if (answer) stored();
        return patch({ turns: kept(reply.forSeq), outgoing: null, interviewer: 'no-reply' });
      case 'input-full':
        await sync();
        if (current.current.phase !== 'open') return;
        // sync clears the outgoing answer only when the stored turns include its message id.
        if (answer && !current.current.turns.some((turn) => turn.messageId === answer.messageId)) handBack(answer);
        return patch({ interviewer: 'full' });
      case 'pending':
        // Another call is running, perhaps from another tab: the state says whether this answer was stored.
        await sync();
        if (answer && current.current.phase === 'open' && current.current.outgoing) handBack(answer);
        return;
      case 'conflict':
        if (answer) handBack(answer);
        return patch({ interviewer: 'idle' });
      case 'too-long':
      case 'limited':
        if (answer) handBack(answer);
        return patch({ interviewer: answer ? 'idle' : 'no-reply', notice: reply.status });
      case 'ended':
        return settleEnding();
      case 'no-session':
      case 'not-found':
        return show({ phase: 'not-open' });
      case 'unreachable': {
        // No answer came back: the state says what is true. Until it can be read, the page keeps reading it.
        await sync();
        const now = current.current;
        if (!answer || now.phase !== 'open' || now.outgoing?.messageId !== answer.messageId) return;
        if (attempt >= REDELIVERY_DELAYS_MS.length) return patch({ outgoing: { ...answer, delivery: 'not-sent' }, interviewer: 'idle' });
        patch({ outgoing: { ...answer, delivery: 'retrying' }, interviewer: 'idle' });
        redelivery.current = setTimeout(() => void deliverRef.current(answer, attempt + 1), REDELIVERY_DELAYS_MS[attempt]);
      }
    }
  }, [handBack, patch, settleEnding, show, stored, sync]);

  const request = useCallback(async (turn: Parameters<ParticipantApi['turn']>[1], answer: Answer | null, attempt: number) => {
    waiting.current = true;
    const reply = await api.turn(handle, turn);
    waiting.current = false;
    if (alive.current) await settle(reply, answer, attempt);
  }, [api, handle, settle]);

  const deliver = useCallback(async (answer: Answer, attempt: number) => {
    if (redelivery.current) clearTimeout(redelivery.current);
    redelivery.current = null;
    patch({ outgoing: { ...answer, delivery: 'sending' }, interviewer: 'replying', notice: null });
    const delivery = request({ kind: 'answer', ...answer }, answer, attempt);
    sending.current = delivery;
    try {
      await delivery;
    } finally {
      if (sending.current === delivery) sending.current = null;
    }
  }, [patch, request]);
  const deliverRef = useRef(deliver);
  useEffect(() => { deliverRef.current = deliver; }, [deliver]);

  const send = useCallback(() => {
    const open = current.current;
    const text = typed.current;
    if (open.phase !== 'open' || open.interviewer !== 'idle' || open.outgoing || text.trim() === '') return;
    const stimulusEvents = pendingStimulus.current;
    pendingStimulus.current = [];
    const stimulusImage = pendingImage.current;
    keepStimulusImage(null);
    const answer: Answer = {
      messageId: crypto.randomUUID(),
      text,
      ...(stimulusEvents.length > 0 ? { stimulusEvents } : {}),
      ...(stimulusImage ? { stimulusImage } : {}),
    };
    keepOutgoing(handle, answer);
    setDraft('');
    void deliver(answer, 0);
  }, [deliver, handle, keepStimulusImage, setDraft]);

  /** Sends the answer that could not be delivered once more, from the first delay. */
  const sendAgain = useCallback(() => {
    const open = current.current;
    if (open.phase === 'open' && open.outgoing && open.outgoing.delivery !== 'sending') {
      const { delivery: _delivery, ...answer } = open.outgoing;
      void deliver(answer, 0);
    }
  }, [deliver]);

  const askAgain = useCallback(() => {
    const open = current.current;
    if (open.phase !== 'open' || open.interviewer !== 'no-reply') return;
    patch({ interviewer: 'replying', notice: null });
    void request({ kind: 'ask-again', forSeq: open.turns.at(-1)?.seq ?? 0, requestId: crypto.randomUUID() }, null, 0);
  }, [patch, request]);

  const end = useCallback(async (how: 'finish' | 'leave') => {
    if (how === 'finish' && sending.current) {
      const open = current.current;
      const messageId = open.phase === 'open' ? open.outgoing?.messageId : null;
      await sending.current;
      const after = current.current;
      if (!alive.current || after.phase !== 'open' || after.outgoing
        || (messageId && !after.turns.some((turn) => turn.messageId === messageId))) return;
    }
    const reply = await api[how](handle);
    if (reply.status === 'no-session' || reply.status === 'not-found') return show({ phase: 'not-open' });
    if (reply.status !== 'unreachable') return settleEnding();
    // No answer came back: the state says whether the session ended. Only one still open did not.
    await sync();
    patch({ notice: `${how}-failed` });
  }, [api, handle, patch, settleEnding, show, sync]);
  const finish = useCallback(() => end('finish'), [end]);
  const leave = useCallback(() => end('leave'), [end]);

  const load = useCallback(async () => {
    show({ phase: 'loading' });
    const state = await api.state(handle);
    apply(state);
    if (state.status !== 'open') return;
    // An answer that was on its way and is not in the store is shown as not sent; Send again delivers it as the same answer.
    const { outgoing, draft: written } = readUnsent(handle);
    if (outgoing && state.turns.some((turn) => turn.messageId === outgoing.messageId)) stored();
    else if (outgoing) patch({ outgoing: { ...outgoing, delivery: 'not-sent' } });
    typed.current = written;
    setDraftText(written);
    // A session with no turn and no call, running or doubtful, has not been opened yet.
    if (state.turns.length === 0 && !state.pending && !state.uncertain && !openingAsked.current) {
      openingAsked.current = true;
      patch({ interviewer: 'replying' });
      await request({ kind: 'opening' }, null, 0);
    }
  }, [api, apply, handle, patch, request, show, stored]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      if (redelivery.current) clearTimeout(redelivery.current);
    };
  }, [load]);

  // A call this tab is not waiting on (another tab's, or one whose reply was lost) is followed by reading the state.
  const followed = conversation.phase === 'open' && conversation.interviewer === 'replying';
  useEffect(() => {
    if (!followed) return;
    const timer = setInterval(() => { if (!waiting.current) void sync(); }, STATE_POLL_MS);
    return () => clearInterval(timer);
  }, [followed, sync]);

  useEffect(() => {
    const online = () => sendAgain();
    // Another tab may have moved the interview on while this one was hidden.
    const visible = () => {
      if (document.visibilityState === 'visible' && current.current.phase === 'open' && !waiting.current) void sync();
    };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [sendAgain, sync]);

  return {
    conversation, draft, setDraft, send, sendAgain, askAgain, finish, leave,
    recordStimulusEvent, recordStimulusImage: keepStimulusImage, hasPendingImage, reload: load,
  };
}
