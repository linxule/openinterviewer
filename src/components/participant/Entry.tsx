'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Choice, Notice, Verbatim } from '@/components/ui';
import { ConsentPage } from '@/components/protocol/ParticipantPages';
import { LANGUAGE_NATIVE_NAMES, LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import { messagesFor } from '@/lib/i18n/messages';
import type { EnterBody, ParticipantApi } from '@/services/participantApi';
import { browserLanguage, moment, Sheet } from './Sheet';

type Offered = Extract<EnterBody, { status: 'offered' }>;
type Refusal = Exclude<EnterBody['status'], 'offered'> | 'unavailable';

type Stage =
  | { at: 'loading' }
  | { at: 'refused'; why: Refusal }
  /** An interview begun in this browser is open on the link. */
  | { at: 'resume'; offered: Offered & { resumable: NonNullable<Offered['resumable']> } }
  | { at: 'consent'; offered: Offered; trouble?: 'failed' | 'limited' | 'read-again' };

/**
 * A participant link's page: what the link answers, the choice to continue an
 * interview begun in this browser, and the consent page the study's version
 * holds. Accepting it starts the session and opens the interview.
 */
export function Entry({ api, code, open }: {
  api: ParticipantApi;
  /** The link's code, from the address. */
  code: string;
  /** Leaves for the interview page of the session `handle` selects. */
  open: (handle: string) => void;
}) {
  const [stage, setStage] = useState<Stage>({ at: 'loading' });
  const [chosen, setChosen] = useState<InterviewLanguage | null>(null);
  const [accepting, setAccepting] = useState(false);
  const alive = useRef(true);

  const enter = useCallback(async (trouble?: 'read-again') => {
    const reply = await api.enter(code);
    if (!alive.current) return;
    if (reply.status !== 'offered') return setStage({ at: 'refused', why: reply.status === 'unreachable' ? 'unavailable' : reply.status });
    const { resumable } = reply;
    setStage(resumable && !trouble ? { at: 'resume', offered: { ...reply, resumable } } : { at: 'consent', offered: reply, trouble });
  }, [api, code]);

  useEffect(() => {
    alive.current = true;
    void enter();
    return () => { alive.current = false; };
  }, [enter]);

  const offered = stage.at === 'resume' || stage.at === 'consent' ? stage.offered : null;
  // A page read again may no longer offer the language chosen on the one before.
  const language = chosen !== null && (offered === null || offered.languages.includes(chosen)) ? chosen : browserLanguage(offered?.languages);
  const m = messagesFor(language).entry;
  const title = offered?.page[0].name;

  const accept = async () => {
    if (stage.at !== 'consent') return;
    setAccepting(true);
    const reply = await api.consent(stage.offered.offer, language);
    if (!alive.current) return;
    if (reply.status === 'started') return open(reply.handle);
    setAccepting(false);
    if (reply.status === 'offer-expired') return enter('read-again');
    if (reply.status === 'paused') return setStage({ at: 'refused', why: 'paused' });
    if (reply.status === 'link-inactive') return setStage({ at: 'refused', why: 'revoked' });
    setStage({ ...stage, trouble: reply.status === 'limited' ? 'limited' : 'failed' });
  };

  if (stage.at === 'loading') {
    return (
      <Sheet language={language}>
        <p role="status" className="font-sans text-body text-ink-500">{m.loading}</p>
      </Sheet>
    );
  }

  if (stage.at === 'refused') {
    const words: Record<Refusal, string> = {
      'not-found': m.notFound, expired: m.expired, revoked: m.revoked, paused: m.paused, unavailable: m.unavailable,
    };
    return (
      <Sheet language={language}>
        <h1 className="font-sans text-heading text-ink-900">{words[stage.why]}</h1>
        {stage.why === 'unavailable' ? (
          <Button onClick={() => { setStage({ at: 'loading' }); void enter(); }}>{m.tryAgain}</Button>
        ) : null}
      </Sheet>
    );
  }

  if (stage.at === 'resume') {
    const { resumable, closed } = stage.offered;
    const started = m.started(moment(resumable.startedAt, language, false));
    return (
      <Sheet language={language} title={title} ground={stage.offered.ground}>
        <Verbatim as="h1" size="display" className="text-ink-900 @5xl:sr-only">{title}</Verbatim>
        <div className="space-y-2 font-sans text-body text-ink-700">
          {closed ? <p>{closed === 'paused' ? m.paused : m.expired}</p> : null}
          <p>{started} {closed ? m.continueOnly : m.continueOrNew}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={() => open(resumable.handle)}>{m.continue}</Button>
          {closed ? null : <Button onClick={() => setStage({ at: 'consent', offered: stage.offered })}>{m.startNew}</Button>}
        </div>
      </Sheet>
    );
  }

  const { languages, page, ground } = stage.offered;
  const { trouble } = stage;
  return (
    <Sheet language={language} title={title} ground={ground}>
      {languages.length > 1 ? (
        <div className="space-y-2">
          <Choice
            legend={messagesFor(language).language.label}
            value={language}
            options={languages.map((option) => ({ value: option, label: LANGUAGE_NATIVE_NAMES[option], lang: LANGUAGE_TAGS[option] }))}
            onChange={setChosen}
          />
          <p className="font-sans text-meta text-ink-500">{messagesFor(language).language.hint}</p>
        </div>
      ) : null}
      {trouble === 'read-again' ? <Notice role="status">{m.readAgain}</Notice> : null}
      <ConsentPage heading="h1" page={page.find((view) => view.language === language)!} onAccept={() => void accept()} accepting={accepting} />
      {trouble === 'failed' || trouble === 'limited' ? (
        <Notice tone="error" role="alert">{trouble === 'limited' ? m.startLimited : m.startFailed}</Notice>
      ) : null}
    </Sheet>
  );
}
