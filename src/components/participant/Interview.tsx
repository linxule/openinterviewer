'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Button, ConfirmInPlace, Field, Ground, Notice, Segment, Turn, Verbatim } from '@/components/ui';
import { cn } from '@/lib/cn';
import { MAX_ANSWER_CHARS } from '@/lib/conversation/types';
import { LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { messagesFor, type Messages } from '@/lib/i18n/messages';
import { useInterviewerSpeech } from '@/lib/voice/useInterviewerSpeech';
import { speechJoiner, useVoiceInput } from '@/lib/voice/useVoiceInput';
import type { ParticipantApi } from '@/services/participantApi';
import { Ending } from './Ending';
import { browserLanguage, moment, Sheet } from './Sheet';
import { STIMULUS_VIEW_WORDS, StimulusFrame } from './StimulusFrame';
import { useConversation, type Conversation } from './useConversation';

/** The answer box shows its count from here on. */
const COUNT_FROM = MAX_ANSWER_CHARS * 0.8;

type Open = Extract<Conversation, { phase: 'open' }>;

/** What is true of an answer, under it: the participant's own words stay as they wrote them. */
function Answer({ text, label, children }: { text: string; label: string; children?: ReactNode }) {
  return (
    <div>
      <Turn speaker="participant">
        <span className="sr-only">{label} </span>
        <span className="whitespace-pre-wrap">{text}</span>
      </Turn>
      {children ? <div className="mt-2 font-sans text-meta text-ink-500">{children}</div> : null}
    </div>
  );
}

/** Focus is on no control: the page holds it. */
const onPage = () => document.activeElement === null || document.activeElement === document.body;

/** One notice at most: what stopped the interview, and the one thing to do about it. */
function Stopped({ open, m, tryAgain, askAgain, finish, hasDraft, carryOn }: {
  open: Open;
  m: Messages['conversation'];
  /** The notice's one action, which takes focus when the answer form goes. */
  carryOn: RefObject<HTMLButtonElement | null>;
  /** The words for asking for the opening once more: nothing has been asked yet. */
  tryAgain: string;
  askAgain: () => void;
  finish: () => Promise<void>;
  hasDraft: boolean;
}) {
  const { interviewer, notice, turns } = open;
  // The action is read with what it answers, also when it takes focus as the page opens.
  const said = useId();
  if (interviewer === 'full') {
    return (
      <Notice live actions={hasDraft ? undefined : <Button ref={carryOn} variant="primary" aria-describedby={said} onClick={() => void finish()}>{m.finish}</Button>}>
        <span id={said}>{notice === 'finish-failed' ? m.finishFailed : m.full}</span>
      </Notice>
    );
  }
  const failed = notice === 'finish-failed' ? m.finishFailed : notice === 'leave-failed' ? m.leaveFailed : null;
  const wait = notice === 'limited' ? m.limited : notice === 'too-long' ? m.tooLong : null;
  if (interviewer === 'no-reply') {
    return (
      <Notice tone="error" live actions={<Button ref={carryOn} variant="primary" aria-describedby={said} onClick={askAgain}>{turns.length === 0 ? tryAgain : m.askAgain}</Button>}>
        <span id={said}>{failed ?? wait ?? (turns.length === 0 ? m.noOpening : m.noReply)}</span>
      </Notice>
    );
  }
  if (failed) return <Notice tone="error" live>{failed}</Notice>;
  return wait ? <Notice live>{wait}</Notice> : null;
}

function OpenInterview({ api, handle, open, conversation }: {
  api: ParticipantApi;
  handle: string;
  open: Open;
  conversation: Omit<ReturnType<typeof useConversation>, 'conversation' | 'reload'>;
}) {
  const { draft, setDraft, send, sendAgain, askAgain, finish, leave, recordStimulusEvent, recordStimulusImage, hasPendingImage } = conversation;
  const { page, turns, outgoing, interviewer } = open;
  const [mobilePane, setMobilePane] = useState<'stimulus' | 'interview'>('interview');
  const [voiceInserted, setVoiceInserted] = useState(false);
  const outgoingWasVoice = useRef(false);
  const outgoingVoiceMessageId = useRef<string | null>(null);
  const loadStimulusHtml = useCallback(
    (stimulusId: string) => (api.stimulus ? api.stimulus(handle, stimulusId) : Promise.resolve({ status: 'unreachable' })),
    [api, handle],
  );

  // Focus on the page while the interview is open goes to what carries it on,
  // in the commit that draws it, also as the page opens. When only the
  // participant can move it on (no reply, full), the notice's action (Ask
  // again, Try again, Finish) takes it. When the answer form is drawn, the
  // answer box takes it under the question to answer, or Send while the
  // interviewer is replying (after Ask again), showing the running request.
  // Someone reading elsewhere, on a control or away from the end of the page,
  // keeps their place; Send keeps focus through a reply.
  const atEnd = useRef(true);
  const answerBox = useRef<HTMLTextAreaElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const carryOn = useRef<HTMLButtonElement>(null);
  const finishTrigger = useRef<HTMLButtonElement>(null);
  const stopped = interviewer === 'no-reply' || interviewer === 'full';
  const formDrawn = turns.length > 0 && !stopped;
  const wasStopped = useRef(false);
  const wasDrawn = useRef(false);
  useLayoutEffect(() => {
    if (stopped && !wasStopped.current && onPage() && atEnd.current) (carryOn.current ?? finishTrigger.current)?.focus();
    wasStopped.current = stopped;
  }, [stopped]);
  useLayoutEffect(() => {
    if (formDrawn && !wasDrawn.current && onPage() && atEnd.current) (interviewer === 'replying' ? sendButton : answerBox).current?.focus();
    wasDrawn.current = formDrawn;
  }, [formDrawn, interviewer]);
  const resend = () => {
    sendButton.current?.focus();
    sendAgain();
  };
  // Like Send, pressing Ask again puts the participant at the end of the page.
  const askAgainHere = () => {
    atEnd.current = true;
    askAgain();
  };
  const { language } = page;
  const messages = messagesFor(language);
  const m = messages.conversation;
  const voiceWords = messages.interview.voice;
  const speechWords = messages.interview.speech;

  const voice = useVoiceInput({
    mode: page.voice,
    language,
    studyId: undefined,
    researcherPreview: false,
    participantSessionHandle: handle,
    transcribeUrl: '/p/api/transcribe',
    // The words land in the answer box for the participant to check; nothing is sent for them.
    onText: (text) => {
      setVoiceInserted(true);
      setDraft((now) => (now.trimEnd() ? `${now.trimEnd()}${speechJoiner(language)}${text}` : text));
    },
  });
  const speaking = voice.state.kind === 'starting' || voice.state.kind === 'listening' || voice.state.kind === 'stopping';
  const recording = voice.state.kind === 'recording' || speaking;
  const voiceBusy = recording || voice.state.kind === 'transcribing';
  const showVoice = voice.enabled && voice.supported;

  // The question is on the page as text; speech only adds to it, and stops the moment the participant starts to answer.
  const question = turns.findLast((turn) => turn.role === 'interviewer');
  const speech = useInterviewerSpeech({
    mode: page.interviewerVoice,
    language,
    api,
    handle,
    turnSeq: question?.seq ?? null,
    turnText: question?.text ?? null,
  });

  // New words are followed only by someone already reading the end of the page.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const track = () => {
      atEnd.current = document.documentElement.scrollHeight - window.innerHeight - window.scrollY <= 120;
    };
    track();
    window.addEventListener('scroll', track, { passive: true });
    return () => window.removeEventListener('scroll', track);
  }, []);
  useEffect(() => {
    if (!atEnd.current) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    end.current?.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'end' });
  }, [turns.length, outgoing, interviewer]);

  useEffect(() => {
    if (outgoing) {
      if (outgoingWasVoice.current) outgoingVoiceMessageId.current = outgoing.messageId;
      return;
    }
    if (!outgoingWasVoice.current) return;
    const sentId = outgoingVoiceMessageId.current;
    outgoingWasVoice.current = false;
    outgoingVoiceMessageId.current = null;
    const stored = sentId !== null && turns.some((turn) => turn.messageId === sentId);
    if (!stored && draft.trim() !== '') setVoiceInserted(true);
  }, [draft, outgoing, turns]);

  const tooLong = draft.length > MAX_ANSWER_CHARS;
  const canSend = interviewer === 'idle' && !outgoing && !voiceBusy && !tooLong && draft.trim() !== '';
  const sending = interviewer === 'replying' || outgoing?.delivery === 'sending' || outgoing?.delivery === 'retrying';
  const submit = () => {
    if (!canSend) return;
    atEnd.current = true;
    speech.stop();
    outgoingWasVoice.current = voiceInserted;
    outgoingVoiceMessageId.current = null;
    setVoiceInserted(false);
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  const number = new Intl.NumberFormat(LANGUAGE_TAGS[language]);
  const answers = turns.filter((turn) => turn.role === 'participant');
  const firstAnswer = answers[0];
  const lastAnswer = outgoing ? undefined : answers.at(-1);

  const interviewSheet = (
    <Sheet language={language} title={page.name} ground={page.ground} className={page.stimulus ? 'min-h-full' : undefined}>
      <Verbatim as="h1" size="display" className="text-ink-900 @5xl:sr-only">{page.name}</Verbatim>

      {/* A question being spoken is not also announced: two voices at once help nobody. */}
      <div role="log" aria-live={speech.speaking ? 'off' : 'polite'} className="relative space-y-7">
        {turns.map((turn) => (turn.role === 'interviewer' ? (
          <Turn key={turn.seq} speaker="interviewer">
            <span className="sr-only">{messages.interview.srInterviewer} </span>
            <span className="whitespace-pre-wrap">{turn.text}</span>
          </Turn>
        ) : (
          <Answer key={turn.seq} text={turn.text} label={messages.interview.srYou}>
            {turn === firstAnswer ? m.savedNote(moment(open.endsBy, language, true)) : turn === lastAnswer ? m.saved : null}
          </Answer>
        )))}
        {outgoing ? (
          <Answer text={outgoing.text} label={messages.interview.srYou}>
            {outgoing.delivery === 'sending' ? m.sending : outgoing.delivery === 'retrying' ? m.retrying : (
              <span className="flex flex-wrap items-center gap-x-3">
                {m.notSent}
                <Button variant="text" onClick={resend}>{m.sendAgain}</Button>
              </span>
            )}
          </Answer>
        ) : null}
        {interviewer === 'replying' ? (
          <p role="status" className="font-sans text-meta text-ink-500">{turns.length === 0 ? messages.entry.loading : m.replying}</p>
        ) : null}
      </div>
      <p className="sr-only" aria-live="polite">{speech.fallbackAnnouncement ?? ''}</p>

      {speech.available ? (
        <div className="flex flex-wrap items-center gap-x-5">
          <Button type="button" variant="text" onClick={speech.hearAgain}>{speechWords.hearAgain}</Button>
          <Button type="button" variant="text" onClick={speech.muted ? speech.unmute : speech.mute}>
            {speech.muted ? speechWords.unmute : speechWords.mute}
          </Button>
        </div>
      ) : null}

      <Stopped open={open} m={m} tryAgain={messages.entry.tryAgain} askAgain={askAgainHere} finish={finish} hasDraft={draft.length > 0} carryOn={carryOn} />

      {interviewer === 'full' && draft.length > 0 ? (
        <Field label={messages.interview.responseLabel} voice="words">
          <textarea value={draft} readOnly rows={3} />
        </Field>
      ) : null}
      {/* Before the first question, and when only the participant can move the interview on (Ask again, or Finish), there is nothing to answer. */}
      {!formDrawn ? null : (
        <Ground tone="wash" bleed className="py-6">
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <Field label={messages.interview.responseLabel} voice="words" opens error={tooLong ? m.tooLong : undefined}>
            <textarea
              ref={answerBox}
              value={draft}
              onChange={(event) => {
                speech.stop();
                const value = event.target.value;
                setDraft(value);
                if (value.trim() === '') setVoiceInserted(false);
              }}
              onKeyDown={onKeyDown}
              placeholder={messages.interview.placeholder}
              rows={3}
              className="max-h-[40vh] resize-none overflow-y-auto"
            />
          </Field>
          {draft.length >= COUNT_FROM ? (
            <p role="status" className="font-sans text-meta text-ink-500">
              {m.characters(number.format(draft.length), number.format(MAX_ANSWER_CHARS))}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            {showVoice ? (
              <Button
                type="button"
                onClick={() => {
                  // The question stops before the microphone opens, or the microphone would hear it.
                  speech.stop();
                  voice.toggle();
                }}
                pending={voice.state.kind === 'transcribing' || voice.state.kind === 'preparing' || voice.state.kind === 'stopping'}
              >
                {recording ? voiceWords.stop : voiceWords.start}
              </Button>
            ) : null}
            <div className="ml-auto flex items-center gap-4">
              <p className="font-sans text-meta text-ink-500 pointer-coarse:hidden">{messages.interview.sendShortcut}</p>
              <Button ref={sendButton} type="submit" variant="primary" aria-disabled={!canSend} pending={sending}>{messages.interview.send}</Button>
            </div>
          </div>
          {voice.enabled && voice.state.kind !== 'idle' ? (
            <p role={voice.state.kind === 'error' ? 'alert' : 'status'} className="font-sans text-meta text-ink-700">
              {voice.state.kind === 'recording'
                ? voiceWords.recording(`${Math.floor(voice.state.seconds / 60)}:${String(voice.state.seconds % 60).padStart(2, '0')}`)
                : voice.state.kind === 'ready' ? voiceWords.ready
                  : voice.state.kind === 'starting' ? voiceWords.starting
                    : voice.state.kind === 'listening' || voice.state.kind === 'stopping' ? voiceWords.listening
                      : voice.state.kind === 'transcribing' ? voiceWords.transcribing
                        : voice.state.kind === 'preparing' ? voiceWords.preparing
                          : voiceWords[voice.state.reason]}
            </p>
          ) : null}
          {voice.enabled && speaking && voice.preview ? (
            <p lang={voice.speechTag} className="font-sans text-meta text-ink-500">{voice.preview}</p>
          ) : null}
          {voiceInserted && !voiceBusy && draft.trim() !== '' ? (
            <p className="font-sans text-meta text-ink-500">{voiceWords.review}</p>
          ) : null}
        </form>
        </Ground>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* Finish is on the page from the first turn; the notice of a full interview carries its own. */}
        {(interviewer === 'full' && !draft.length) || turns.length === 0 ? null : (
          <ConfirmInPlace
            triggerRef={interviewer === 'full' ? finishTrigger : undefined}
            trigger={m.finish}
            question={m.finishQuestion}
            confirm={m.finish}
            cancel={m.keepGoing}
            tone="primary"
            onConfirm={finish}
          >
            {[
              m.finishBody,
              outgoing ? m.finishUnsent : null,
              draft.trim() === '' ? null : m.finishDraft,
            ].filter(Boolean).join(' ')}
          </ConfirmInPlace>
        )}
        <ConfirmInPlace
          trigger={m.leave}
          triggerVariant="text"
          question={m.leaveQuestion}
          confirm={m.leaveConfirm}
          cancel={m.stay}
          onConfirm={leave}
        >
          {m.leaveBody}
        </ConfirmInPlace>
      </div>
      <div ref={end} />
    </Sheet>
  );

  if (!page.stimulus) return interviewSheet;

  const stimWords = STIMULUS_VIEW_WORDS[language];
  return (
    <div data-theme="paper" className="min-h-dvh bg-paper-0 text-ink-700">
      <div lang={LANGUAGE_TAGS[language]} className="sticky top-0 z-20 bg-paper-1 px-5 py-2 lg:hidden">
        <div role="group" aria-label={stimWords.viewLabel} className="flex flex-wrap gap-x-5">
          <Segment
            data-testid="participant-pane-stimulus"
            current={mobilePane === 'stimulus'}
            onSelect={() => setMobilePane('stimulus')}
            className="px-0.5 font-sans text-meta font-semibold text-ink-900"
          >
            {stimWords.prototype}
          </Segment>
          <Segment
            data-testid="participant-pane-interview"
            current={mobilePane === 'interview'}
            onSelect={() => setMobilePane('interview')}
            className="px-0.5 font-sans text-meta font-semibold text-ink-900"
          >
            {m.heading}
          </Segment>
        </div>
      </div>

      <div className="lg:grid lg:min-h-dvh lg:grid-cols-2 lg:gap-x-1.5">
        <aside
          aria-label={page.stimulus.title.trim() || stimWords.prototype}
          className={cn(
            mobilePane === 'stimulus' ? 'flex' : 'hidden',
            'min-h-[calc(100dvh-3rem)] flex-col bg-paper-0 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:min-h-0',
          )}
        >
          <StimulusFrame
            stimulus={page.stimulus}
            language={language}
            loadHtml={loadStimulusHtml}
            onMilestone={recordStimulusEvent}
            onStimulusImage={page.stimulus.source.kind === 'html' ? recordStimulusImage : undefined}
            pointedAttached={hasPendingImage}
          />
        </aside>
        <div className={cn(mobilePane === 'interview' ? 'block' : 'hidden', 'lg:relative lg:block lg:min-w-0')}>
          {interviewSheet}
        </div>
      </div>
    </div>
  );
}

/** The interview page of the session `handle` selects: the conversation, the answer box, Finish, and the ending. */
export function Interview({ api, handle }: { api: ParticipantApi; handle: string }) {
  const { conversation, reload, ...actions } = useConversation(api, handle);
  if (conversation.phase === 'open') return <OpenInterview api={api} handle={handle} open={conversation} conversation={actions} />;
  if (conversation.phase === 'ended') {
    return <Ending page={conversation.page} how={conversation.how} reference={conversation.reference} closing={conversation.closing} />;
  }

  // Before the session answers, the page is in the browser's language.
  const language = browserLanguage();
  const words = messagesFor(language);
  const m = words.conversation;
  return (
    <Sheet language={language}>
      {conversation.phase === 'loading' ? (
        <p role="status" className="font-sans text-body text-ink-500">{words.entry.loading}</p>
      ) : conversation.phase === 'unavailable' ? (
        <Notice live actions={<Button onClick={() => void reload()}>{words.entry.tryAgain}</Button>}>{m.loadFailed}</Notice>
      ) : (
        <>
          <h1 className="font-sans text-title text-ink-900">{m.notOpenTitle}</h1>
          <p className="font-sans text-body text-ink-700">{m.notOpenBody}</p>
        </>
      )}
    </Sheet>
  );
}
