// A synthetic 6.0 protocol: two languages, a guide with every item kind, and
// the researcher's instructions as two blocks.

import type { Protocol } from '@/lib/protocol/types';

export function makeProtocol(overrides: Partial<Protocol> = {}): Protocol {
  return {
    name: 'Keeping up with work',
    description: 'How people in small teams handle work that grows faster than their time.',
    researchQuestion: 'How do people in small teams decide what to let go of when their work grows faster than their time?',
    topicAreas: ['Workload change', 'Deciding what to set aside'],
    languages: ['en', 'fr'],
    consent: {
      label: { en: 'Research consent', fr: 'Consentement' },
      blocks: [{ text: { en: 'You can stop at any time.', fr: 'Vous pouvez arrêter à tout moment.' } }],
      acceptLabel: { en: 'I agree', fr: "J'accepte" },
    },
    guide: [
      { id: 'opening', kind: 'opening', text: 'Invite them to describe their own situation', probes: [] },
      { id: 'role', kind: 'profile', field: { label: 'Role', extractionHint: 'Their job and the size of their team', required: true } },
      {
        id: 'set-aside',
        kind: 'question',
        text: 'When there is more to do than time allows, how do they decide what to set aside?',
        probes: ['Ask for the last time it happened', 'Ask who else knew'],
      },
      {
        id: 'seniority',
        kind: 'profile',
        field: { label: 'Seniority', extractionHint: 'How long they have worked there', required: false, options: ['Under a year', 'One to five years', 'Longer'] },
      },
      { id: 'closing', kind: 'closing', text: 'Ask whether there is anything else they want to add', probes: [] },
    ],
    instructions: [
      {
        title: 'How to ask',
        text: 'Ask one question at a time. Follow the guide, but do not ask about something the participant has already explained. When an answer is general, ask for a specific occasion. Use their words. If they decline, move on. If they want to finish, finish.',
      },
      { title: '', text: 'Keep a neutral stance: do not praise or judge an answer.' },
    ],
    thankYou: { en: 'Thank you.', fr: 'Merci.' },
    voice: 'off',
    unfinished: 'discard',
    models: {
      interview: { provider: 'gemini', model: 'gemini-4-carbon' },
      reading: { provider: 'gemini', model: 'gemini-4-carbon' },
      crossCase: { provider: 'gemini', model: 'gemini-4-carbon' },
      explore: { provider: 'gemini', model: 'gemini-4-carbon' },
    },
    conversationReasoning: 'low',
    reading: { focus: 'Read for how they decide.', codebook: [], language: 'en' },
    ...overrides,
  };
}
