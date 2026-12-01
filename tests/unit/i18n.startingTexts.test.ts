import { expect, it } from 'vitest';
import { INTERVIEW_LANGUAGES } from '@/lib/i18n/languages';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import { V5_CONSENT } from '@/lib/protocol/v5Words';
import { validateProtocol } from '@/lib/protocol/validate';

it('gives a new study its own data notice and a thank-you page that still reads correctly after naming the draft', () => {
  const draft = startingProtocol({
    name: 'Untitled study', researchQuestion: '', model: { provider: 'claude', model: 'claude-haiku-5-5' },
    languages: [...INTERVIEW_LANGUAGES], readingLanguage: 'en',
  });
  const result = validateProtocol({ ...draft, name: 'Night shifts' });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  for (const language of INTERVIEW_LANGUAGES) {
    const page = renderConsentPage(result.protocol, language);
    expect(page.name).toBe('Night shifts');
    expect(page.blocks).not.toContain(V5_CONSENT[language].controller);
    expect(result.protocol.thankYou[language]).not.toContain('Untitled study');
  }
});
