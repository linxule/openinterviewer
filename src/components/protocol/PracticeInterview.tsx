'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Choice, Disclosure, Field, Notice, Turn } from '@/components/ui';
import { messagesFor } from '@/lib/i18n/messages';
import { LANGUAGE_NATIVE_NAMES, LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { renderConsentPage, textIn } from '@/lib/protocol/consentPage';
import type { Protocol } from '@/lib/protocol/types';
import { ConsentPage, ThankYouPage } from './ParticipantPages';
import type { PracticeTurn, RequestPracticeTurn } from './practiceApi';
import { S } from './strings';

type Stage = 'consent' | 'interview' | 'ended';
type Trouble = 'failed' | 'limited' | 'refused';

/**
 * A practice interview on the unsaved draft: the participant's consent page,
 * the conversation and the thank-you page, in a language the study offers.
 * Each interviewer turn is one call to the "Try it" route; nothing is stored.
 */
export function PracticeInterview({ studyId, protocol, onBack, requestTurn }: {
  studyId: string;
  protocol: Protocol;
  onBack: () => void;
  requestTurn: RequestPracticeTurn;
}) {
  const [language, setLanguage] = useState(protocol.languages[0]);
  const [stage, setStage] = useState<Stage>('consent');
  const [turns, setTurns] = useState<PracticeTurn[]>([]);
  const [waiting, setWaiting] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [answer, setAnswer] = useState('');
  const startedAt = useRef(0);
  const heading = useRef<HTMLParagraphElement>(null);
  const messages = messagesFor(language);

  useEffect(() => { heading.current?.focus(); }, []);

  const ask = async (sofar: PracticeTurn[]) => {
    setWaiting(true);
    setTrouble(null);
    const result = await requestTurn({
      studyId,
      protocol,
      language,
      turns: sofar,
      minutesSinceStart: Math.max(0, (Date.now() - startedAt.current) / 60_000),
    });
    setWaiting(false);
    if (result.status !== 'reply') return setTrouble(result.status);
    const { text, covered, revisit, profile, concludes } = result.reply;
    setTurns([...sofar, { role: 'interviewer', text, covered, revisit, profile }]);
    if (concludes) setStage('ended');
  };

  const accept = () => {
    startedAt.current = Date.now();
    setStage('interview');
    void ask([]);
  };

  const send = () => {
    const text = answer.trim();
    if (text === '' || waiting) return;
    const next: PracticeTurn[] = [...turns, { role: 'participant', text }];
    setTurns(next);
    setAnswer('');
    void ask(next);
  };

  const restart = () => {
    setTurns([]);
    setTrouble(null);
    setStage('consent');
  };

  return (
    // A participant's page is Paper, also inside a researcher's Night.
    <div data-theme="paper" className="min-h-dvh bg-paper-0 text-ink-700">
      <Disclosure className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p ref={heading} tabIndex={-1} className="outline-none">{S.practice.band}</p>
        <button type="button" onClick={onBack} className="min-h-11 font-semibold underline underline-offset-2">
          {S.practice.back}
        </button>
      </Disclosure>

      <main lang={LANGUAGE_TAGS[language]} className="mx-auto max-w-measure space-y-8 px-4 py-10 sm:px-8 sm:py-14">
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
          <div role="log" aria-live="polite" className="space-y-7">
            {turns.map((turn, index) => (
              <Turn key={index} speaker={turn.role}>
                <span className="sr-only">{turn.role === 'interviewer' ? messages.interview.srInterviewer : messages.interview.srYou} </span>
                <span className="whitespace-pre-wrap">{turn.text}</span>
              </Turn>
            ))}
            {waiting ? <p className="font-sans text-meta text-ink-500" lang="en">{S.practice.waiting}</p> : null}
          </div>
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
          <form
            className="space-y-3"
            onSubmit={(event) => { event.preventDefault(); send(); }}
          >
            <Field label={messages.interview.responseLabel} voice="words">
              <textarea
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                placeholder={messages.interview.placeholder}
                rows={3}
                className="max-h-[24rem] resize-y"
              />
            </Field>
            <div className="flex flex-wrap justify-between gap-3">
              <Button type="button" onClick={() => setStage('ended')}>{S.practice.finish}</Button>
              <Button type="submit" variant="primary" disabled={waiting || answer.trim() === ''}>{messages.interview.send}</Button>
            </div>
          </form>
        ) : null}

        {stage === 'ended' ? (
          <div className="space-y-8 border-t border-ink-300 pt-8">
            <ThankYouPage text={textIn(protocol.thankYou, language)} contact={protocol.researcherContact} language={language} />
            <Button type="button" onClick={restart}>{S.practice.again}</Button>
          </div>
        ) : null}
      </main>
    </div>
  );
}
