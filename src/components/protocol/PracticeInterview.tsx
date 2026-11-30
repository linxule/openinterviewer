'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Disclosure, Turn } from '@/components/ui';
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
    <div className="min-h-dvh bg-paper-0">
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
              <fieldset className="space-y-2 font-sans">
                <legend className="text-[13px] font-semibold leading-[20px] text-ink-900">{messages.language.label}</legend>
                <div className="flex flex-wrap gap-2">
                  {protocol.languages.map((option) => (
                    <label
                      key={option}
                      lang={LANGUAGE_TAGS[option]}
                      className={`cursor-pointer rounded-sm border px-3 py-1.5 text-[15px] ${option === language ? 'border-ink-900 bg-paper-2 text-ink-900' : 'border-ink-300 text-ink-700 hover:bg-paper-2'}`}
                    >
                      <input type="radio" name="practice-language" value={option} checked={option === language} onChange={() => setLanguage(option)} className="sr-only" />
                      {LANGUAGE_NATIVE_NAMES[option]}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            <ConsentPage page={renderConsentPage(protocol, language)} onAccept={accept} />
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
            {waiting ? <p className="font-sans text-[13px] leading-[20px] text-ink-500" lang="en">{S.practice.waiting}</p> : null}
          </div>
        ) : null}

        {trouble ? (
          <div className="space-y-3 border-l-2 border-error bg-paper-2 px-4 py-3 font-sans text-[15px] leading-[24px] text-ink-900" lang="en">
            <p>{trouble === 'limited' ? S.practice.limited : trouble === 'refused' ? S.practice.refused : S.practice.failed}</p>
            {trouble === 'failed' ? (
              <Button type="button" onClick={() => void ask(turns)}>{S.practice.askAgain}</Button>
            ) : null}
          </div>
        ) : null}

        {stage === 'interview' ? (
          <form
            className="space-y-3"
            onSubmit={(event) => { event.preventDefault(); send(); }}
          >
            <label className="block">
              <span className="sr-only">{messages.interview.responseLabel}</span>
              <textarea
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                placeholder={messages.interview.placeholder}
                rows={3}
                className="w-full rounded-sm border border-ink-300 bg-paper-2 px-3 py-2 font-sans text-[17px] leading-[28px] text-ink-900"
              />
            </label>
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
