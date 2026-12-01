import { Button, Label, Verbatim } from '@/components/ui';
import { LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { CONSENT_LABELS, type DemoLanguage, type DemoProtocol } from './study';

/** The page preview and the participant use the same words and order. */
export function DemoConsent({ protocol, language, onAccept }: {
  protocol: DemoProtocol;
  language: DemoLanguage;
  onAccept?: () => void;
}) {
  const { clauses, acceptLabel } = protocol.consent[language];
  const Heading = onAccept ? 'h1' : 'h2';

  return (
    <div lang={LANGUAGE_TAGS[language]} className="space-y-6">
      <div className="space-y-2">
        <Label>{CONSENT_LABELS[language]}</Label>
        <Heading tabIndex={onAccept ? -1 : undefined} className="text-ink-900">
          <Verbatim as="span" size="display">{protocol.name}</Verbatim>
        </Heading>
      </div>
      {clauses.map((clause, index) => (
        <Verbatim key={index} size="prose" className="whitespace-pre-wrap">{clause}</Verbatim>
      ))}
      {onAccept ? (
        <Button type="button" variant="primary" data-testid="demo-consent-accept" onClick={onAccept} className="w-full">
          {acceptLabel}
        </Button>
      ) : (
        <p className="flex min-h-11 items-center justify-center bg-action px-5 text-center font-sans text-body font-bold text-paper-1">
          {acceptLabel}
        </p>
      )}
    </div>
  );
}
