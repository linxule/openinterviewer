// Synthetic studies for the development-only Protocol page. Nothing here is a
// real study, person or participant. Imported only by page.dev.tsx, which is a
// route under `next dev` alone (next.config.js), so a build never includes it.

import type { ProtocolPlaceProps } from '@/components/protocol/ProtocolPlace';
import type { ProtocolStore, ShownVersion } from '@/components/protocol/store';
import type { RequestPracticeTurn } from '@/components/protocol/practiceApi';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import type { Protocol } from '@/lib/protocol/types';
import type { StudyConfig } from '@/types';

export const FIXTURES = ['new', 'upgraded', 'reader'] as const;
export type Fixture = (typeof FIXTURES)[number];

const ANA = { id: 'person-ana', name: 'Ana Silva' };
const BEN = { id: 'person-ben', name: 'Ben Okafor' };
const STUDY_ID = 'study-dev-classroom';

const V54_STUDY: StudyConfig = {
  id: STUDY_ID,
  createdAt: Date.UTC(2026, 8, 14),
  name: 'Classroom AI, spring',
  description: 'Secondary teachers in three schools talk about the first times they used AI tools with a class.',
  researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
  coreQuestions: [
    'How did you first come to use an AI tool in a lesson?',
    'Tell me about a lesson where it went differently from what you planned.',
    'Who do you talk to when you are deciding whether to use it?',
  ],
  topicAreas: ['First use', 'Colleagues', 'Marking'],
  profileSchema: [
    { id: 'role', label: 'Current role', extractionHint: 'Their teaching role and subject', required: true },
    { id: 'years', label: 'Years teaching', extractionHint: 'A number of years', required: false },
  ],
  aiBehavior: 'standard',
  aiProvider: 'gemini',
  aiModel: 'gemini-4-neon',
  consentText: 'This study asks secondary teachers how they decide to use AI tools in their lessons. It is run by the School of Education.\n\nThe interview takes about twenty minutes. You can skip any question.',
  interviewLanguages: ['en', 'fr'],
  consentTextTranslations: {
    fr: 'Cette étude demande aux enseignants du secondaire comment ils décident d’utiliser des outils d’IA en classe. Elle est menée par la Faculté des sciences de l’éducation.\n\nL’entretien dure environ vingt minutes. Vous pouvez passer n’importe quelle question.',
  },
  thankYouText: 'Thank you for your time. If you want to add anything later, write to the address below.',
  thankYouTextTranslations: { fr: 'Merci pour votre temps. Si vous souhaitez ajouter quelque chose plus tard, écrivez à l’adresse ci-dessous.' },
  researcherContact: 'a.silva@uni.example',
  voiceInput: 'installation',
};

function upgraded(): ShownVersion {
  const protocol = upgradeProtocol(V54_STUDY, { defaultModel: { provider: 'gemini', model: 'gemini-4-neon' }, transport: 'cloudflare-gateway', readingLanguage: 'en' });
  return {
    revision: { studyId: STUDY_ID, revision: 3, createdAt: Date.UTC(2026, 11, 1, 9, 30), createdBy: 'upgrade', protocol },
    savedBy: null,
  };
}

/**
 * Saves are kept in this page's memory. With `someoneFirst`, Ben has saved a
 * version from the same starting version before the person's first save, so
 * that save is refused as stale and the comparison shows.
 */
function memoryStore(start: ShownVersion | null, as: { id: string; name: string }, someoneFirst: boolean): ProtocolStore {
  let current = start;
  let pendingOther = someoneFirst;
  const bump = (protocol: Protocol, by: { id: string; name: string }): ShownVersion => ({
    revision: { studyId: STUDY_ID, revision: (current?.revision.revision ?? 0) + 1, createdAt: Date.now(), createdBy: { by: by.id }, protocol },
    savedBy: by.name,
  });
  return {
    async save({ expectedRevision, protocol }) {
      if (pendingOther && current) {
        pendingOther = false;
        const theirs = structuredClone(current.revision.protocol);
        theirs.guide = theirs.guide.filter((item) => !(item.kind === 'closing' && /feedback|retour/i.test(item.text)));
        theirs.consent.blocks[0].text.en = `${theirs.consent.blocks[0].text.en} Ben's sentence about recordings.`;
        current = bump(theirs, BEN);
      }
      if (expectedRevision !== (current?.revision.revision ?? 0)) return { status: 'stale', current: current! };
      current = bump(protocol, as);
      return { status: 'saved', revision: current.revision.revision };
    },
    async current() {
      return current ? { status: 'current', version: current } : { status: 'unavailable' };
    },
  };
}

/**
 * A scripted interviewer for "Try it", with no model. The guide holds instructions, not words to read
 * out, so it greets plainly and then asks only the guide's questions, as written, in order.
 */
const scriptedTurn: RequestPracticeTurn = async ({ protocol, turns }) => {
  const asked = turns.filter((turn) => turn.role === 'interviewer').length;
  const prompts = [
    'Thank you for taking part. To begin, could you tell me a little about your work?',
    ...protocol.guide.flatMap((item) => (item.kind === 'question' ? [item.text] : [])),
  ];
  await new Promise((resolve) => setTimeout(resolve, 300));
  return {
    status: 'reply',
    reply: { text: prompts[asked] ?? 'Thank you, that is everything I wanted to ask.', covered: [], revisit: [], profile: [], concludes: asked >= prompts.length },
  };
};

export function fixtureProps(fixture: Fixture, someoneFirst: boolean): ProtocolPlaceProps {
  if (fixture === 'new') {
    const protocol = startingProtocol({
      name: 'Teachers and AI, pilot',
      researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
      languages: ['en'],
      model: { provider: 'claude', model: 'claude-haiku-5-5' },
      readingLanguage: 'en',
    });
    return { studyId: 'study-dev-new', person: ANA, canEdit: true, start: { kind: 'new', protocol }, store: memoryStore(null, ANA, false), requestTurn: scriptedTurn };
  }
  const version = upgraded();
  return {
    studyId: STUDY_ID,
    person: fixture === 'reader' ? BEN : ANA,
    canEdit: fixture !== 'reader',
    start: { kind: 'saved', version },
    store: memoryStore(version, ANA, someoneFirst),
    requestTurn: scriptedTurn,
  };
}
