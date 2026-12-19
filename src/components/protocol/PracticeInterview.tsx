'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button, Choice, Disclosure, Field, Ground, Notice, PaperFrame, Segment, Turn } from '@/components/ui';
import { STIMULUS_VIEW_WORDS, StimulusFrame } from '@/components/participant/StimulusFrame';
import { cn } from '@/lib/cn';
import { messagesFor } from '@/lib/i18n/messages';
import { LANGUAGE_NATIVE_NAMES, LANGUAGE_TAGS, languageName } from '@/lib/i18n/languages';
import { renderConsentPage, textIn } from '@/lib/protocol/consentPage';
import type { Protocol } from '@/lib/protocol/types';
import { appendBoundedStimulusEvent, type StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import type { StimulusImage } from '@/lib/stimulus/image';
import { ConsentPage, ThankYouPage } from './ParticipantPages';
import type { PracticeTurn, RequestPracticeSpeech, RequestPracticeTurn } from './practiceApi';
import { usePracticeSpeech } from './practiceSpeech';
import type { ReadStudyStimulus } from './stimulusApi';
import { S } from './strings';

type Stage = 'consent' | 'interview' | 'ended';
type Trouble = 'failed' | 'limited' | 'refused';

/**
 * A practice interview on the unsaved draft: the participant's consent page,
 * the conversation and the thank-you page, in a language the study offers.
 * Each interviewer turn is one call to the "Try it" route; nothing is stored.
 * Where the study has the interviewer's questions spoken, each is spoken as it
 * arrives, and stops when the researcher writes, sends, finishes or leaves.
 */
export function PracticeInterview({
  studyId,
  protocol,
  onBack,
  requestTurn,
  requestSpeech,
  stimulusHtml,
  readStimulus,
}: {
  studyId: string;
  protocol: Protocol;
  onBack: () => void;
  requestTurn: RequestPracticeTurn;
  requestSpeech: RequestPracticeSpeech;
  stimulusHtml?: string | null;
  readStimulus?: ReadStudyStimulus;
}) {
  const [language, setLanguage] = useState(protocol.languages[0]);
  const [stage, setStage] = useState<Stage>('consent');
  const [turns, setTurns] = useState<PracticeTurn[]>([]);
  const [waiting, setWaiting] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [answer, setAnswer] = useState('');
  const [mobilePane, setMobilePane] = useState<'stimulus' | 'interview'>('interview');
  const [hasPendingImage, setHasPendingImage] = useState(false);
  const stimulusEvents = useRef<StimulusMilestoneEvent[]>([]);
  // The prototype as last shared from its frame, for the next turn asked.
  const pendingImage = useRef<StimulusImage | null>(null);
  // Advanced when the researcher finishes, so a reply still on its way is neither shown nor spoken.
  const run = useRef(0);
  const startedAt = useRef(0);
  const heading = useRef<HTMLParagraphElement>(null);
  const messages = messagesFor(language);

  useLayoutEffect(() => { heading.current?.focus(); }, []);

  const recordMilestone = useCallback((event: StimulusMilestoneEvent) => {
    stimulusEvents.current = appendBoundedStimulusEvent(stimulusEvents.current, event);
  }, []);

  const keepImage = useCallback((image: StimulusImage) => {
    pendingImage.current = image;
    setHasPendingImage(true);
  }, []);

  const voiceMode = protocol.interviewerVoice ?? 'off';
  const speechProvider = protocol.models.interview.provider;
  const speech = usePracticeSpeech({
    mode: voiceMode,
    language,
    request: useCallback(
      (text: string) => requestSpeech({ studyId, text, language, provider: speechProvider }),
      [requestSpeech, studyId, language, speechProvider],
    ),
  });

  const loadSavedStimulus = useCallback(
    (stimulusId: string) => (readStimulus ? readStimulus(studyId, stimulusId) : Promise.resolve({ status: 'unavailable' })),
    [readStimulus, studyId],
  );

  const ask = async (sofar: PracticeTurn[]) => {
    setWaiting(true);
    setTrouble(null);
    const events = stimulusEvents.current;
    const image = pendingImage.current;
    const mine = run.current;
    const result = await requestTurn({
      studyId,
      protocol,
      language,
      turns: sofar,
      minutesSinceStart: Math.max(0, (Date.now() - startedAt.current) / 60_000),
      ...(events.length > 0 ? { stimulusEvents: events } : {}),
      ...(image ? { stimulusImage: image } : {}),
    });
    if (run.current !== mine) return;
    setWaiting(false);
    // A turn that failed keeps its image for "Ask again"; one shared while the reply ran waits for the next turn.
    if (result.status !== 'reply') return setTrouble(result.status);
    if (pendingImage.current === image) {
      pendingImage.current = null;
      setHasPendingImage(false);
    }
    const { text, covered, revisit, profile, concludes } = result.reply;
    setTurns([...sofar, { role: 'interviewer', text, covered, revisit, profile }]);
    if (concludes) setStage('ended');
    speech.speakNew(text);
  };

  const accept = () => {
    startedAt.current = Date.now();
    stimulusEvents.current = [];
    pendingImage.current = null;
    setHasPendingImage(false);
    setMobilePane('interview');
    setStage('interview');
    void ask([]);
  };

  const send = () => {
    const text = answer.trim();
    if (text === '' || waiting) return;
    const next: PracticeTurn[] = [...turns, { role: 'participant', text }];
    setTurns(next);
    setAnswer('');
    speech.stop();
    void ask(next);
  };

  const finish = () => {
    run.current += 1;
    speech.stop();
    setWaiting(false);
    setStage('ended');
  };

  const restart = () => {
    speech.stop();
    setTurns([]);
    setTrouble(null);
    stimulusEvents.current = [];
    pendingImage.current = null;
    setHasPendingImage(false);
    setMobilePane('interview');
    setStage('consent');
  };

  const showStimulus = Boolean(protocol.stimulus && stage === 'interview');
  const stimWords = STIMULUS_VIEW_WORDS[language];
  const lastQuestion = turns.findLast((turn) => turn.role === 'interviewer')?.text;

  const paperFrame = (
    <PaperFrame
      label={S.practice.page}
      aside={languageName(language)}
      className={showStimulus ? 'min-w-0' : 'mt-8 max-w-[44rem]'}
    >
      <div lang={LANGUAGE_TAGS[language]} className="space-y-8">
        {stage === 'consent' ? (
          <>
            {protocol.languages.length > 1 ? (
              <Choice
                legend={messages.language.label}
                value={language}
                onChange={setLanguage}
                options={protocol.languages.map((option) => ({ value: option, label: LANGUAGE_NATIVE_NAMES[option], lang: LANGUAGE_TAGS[option] }))}
              />
            ) : null}
            <ConsentPage page={renderConsentPage(protocol, language)} heading="h2" onAccept={accept} />
          </>
        ) : null}

        {stage !== 'consent' ? (
          <>
            {/* A question being spoken is not also announced: two voices at once help nobody. */}
            <div role="log" aria-live={speech.speaking ? 'off' : 'polite'} className="space-y-7">
              {turns.map((turn, index) => (
                <Turn key={index} speaker={turn.role}>
                  <span className="sr-only">{turn.role === 'interviewer' ? messages.interview.srInterviewer : messages.interview.srYou} </span>
                  <span className="whitespace-pre-wrap">{turn.text}</span>
                </Turn>
              ))}
              {waiting ? <p className="font-sans text-meta text-ink-500" lang="en">{S.practice.waiting}</p> : null}
            </div>
            <p className="sr-only" aria-live="polite">{speech.fallbackAnnouncement ?? ''}</p>
          </>
        ) : null}

        {voiceMode !== 'off' && lastQuestion !== undefined ? (
          speech.available ? (
            <div lang="en">
              <div className="flex flex-wrap gap-x-5">
                <Button type="button" variant="text" onClick={() => speech.speakAgain(lastQuestion)}>{S.practice.hearAgain}</Button>
                <Button type="button" variant="text" aria-pressed={speech.muted} onClick={speech.toggleMuted}>{S.practice.mute}</Button>
              </div>
              <p role="status" className="font-sans text-meta text-ink-500">{speech.failed ? S.practice.notSpoken : null}</p>
            </div>
          ) : (
            <p lang="en" className="font-sans text-meta text-ink-500">{S.practice.noDeviceVoice(language)}</p>
          )
        ) : null}

        {trouble ? (
          <Notice
            tone="error"
            lang="en"
            actions={trouble === 'failed' ? <Button onClick={() => void ask(turns)}>{S.practice.askAgain}</Button> : undefined}
          >
            <p>{trouble === 'limited' ? S.practice.limited : trouble === 'refused' ? S.practice.refused : S.practice.failed}</p>
          </Notice>
        ) : null}

        {stage === 'interview' ? (
          // The answer being written is on the study’s wash, as on the participant’s own page.
          <Ground tone="wash" bleed className="py-6">
            <form
              className="space-y-3"
              onSubmit={(event) => { event.preventDefault(); send(); }}
            >
              <Field label={messages.interview.responseLabel} voice="words" opens>
                <textarea
                  value={answer}
                  onChange={(event) => { speech.stop(); setAnswer(event.target.value); }}
                  placeholder={messages.interview.placeholder}
                  rows={3}
                  className="max-h-[24rem] resize-y"
                />
              </Field>
              <div className="flex flex-wrap justify-between gap-3">
                <Button type="button" onClick={finish}>{S.practice.finish}</Button>
                <Button type="submit" variant="primary" disabled={answer.trim() === ''} pending={waiting}>{messages.interview.send}</Button>
              </div>
            </form>
          </Ground>
        ) : null}

        {stage === 'ended' ? (
          <div className="space-y-8 pt-8">
            <ThankYouPage text={textIn(protocol.thankYou, language)} contact={protocol.researcherContact} language={language} />
            <Button type="button" onClick={restart}>{S.practice.again}</Button>
          </div>
        ) : null}
      </div>
    </PaperFrame>
  );

  return (
    <div>
      <Disclosure className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p ref={heading} tabIndex={-1}>{S.practice.band}</p>
        <Button type="button" variant="text" onClick={onBack}>{S.practice.back}</Button>
      </Disclosure>

      {showStimulus && protocol.stimulus ? (
        <div className="mt-8 space-y-4">
          <div role="group" aria-label={stimWords.viewLabel} className="flex flex-wrap gap-x-5 lg:hidden">
            <Segment
              current={mobilePane === 'stimulus'}
              onSelect={() => setMobilePane('stimulus')}
              className="px-0.5 font-sans text-meta font-semibold text-ink-900"
            >
              {stimWords.prototype}
            </Segment>
            <Segment
              current={mobilePane === 'interview'}
              onSelect={() => setMobilePane('interview')}
              className="px-0.5 font-sans text-meta font-semibold text-ink-900"
            >
              {messages.conversation.heading}
            </Segment>
          </div>
          <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-8">
            <div
              data-theme="paper"
              className={cn(mobilePane === 'stimulus' ? 'flex' : 'hidden', 'min-h-[30rem] flex-col lg:flex')}
            >
              <StimulusFrame
                stimulus={protocol.stimulus}
                language={language}
                inlineHtml={stimulusHtml}
                loadHtml={loadSavedStimulus}
                onMilestone={recordMilestone}
                onStimulusImage={protocol.stimulus.source.kind === 'html' ? keepImage : undefined}
                pointedAttached={hasPendingImage}
              />
            </div>
            <div className={cn(mobilePane === 'interview' ? 'block' : 'hidden', 'lg:block lg:min-w-0')}>
              {paperFrame}
            </div>
          </div>
        </div>
      ) : (
        paperFrame
      )}
    </div>
  );
}
