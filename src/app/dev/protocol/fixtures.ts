// Synthetic studies for the development-only Protocol page. Nothing here is a
// real study, person or participant. Imported only by page.dev.tsx, which is a
// route under `next dev` alone (next.config.js), so a build never includes it.

import {
  heldInBrowser,
  heldInMemory,
  memoryPort,
  memoryStimulusHandlers,
  studyFound,
  type MemoryStudy,
  type StudyHolder,
} from '@/components/protocol/memoryPort';
import type { ReadStudyStimulus, UploadStudyStimulus } from '@/components/protocol/stimulusApi';
import type { StudyFound } from '@/components/protocol/store';
import type { RequestPracticeTurn } from '@/components/protocol/practiceApi';
import type { ProtocolPort } from '@/components/protocol/store';
import type { Person, ProjectRole } from '@/lib/people/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import type { StudyConfig } from '@/types';

/** `new`: not saved yet. `day1`, `day10`, `day60`: a study on that day of its life. */
export const FIXTURES = ['new', 'day1', 'day10', 'day60'] as const;
export type Fixture = (typeof FIXTURES)[number];
export const VIEWERS = ['owner', 'editor', 'reader'] as const;
export type Viewer = (typeof VIEWERS)[number];

const DAY = 86_400_000;
const TODAY = Date.UTC(2026, 10, 30, 9, 30);
const PROJECT = { id: 'project-teachers', name: 'Teachers and AI', href: '#' };

const person = (id: string, name: string, email: string): Person => ({ id, name, email, installationOwner: false });
const ANA = person('person-ana', 'Ana Silva', 'a.silva@uni.example');
const BEN = person('person-ben', 'Ben Okafor', 'b.okafor@uni.example');
const MEI = person('person-mei', 'Mei Tan', 'm.tan@uni.example');
const VIEWER: Record<Viewer, { person: Person; role: ProjectRole }> = {
  owner: { person: ANA, role: 'owner' },
  editor: { person: BEN, role: 'write' },
  reader: { person: MEI, role: 'read' },
};

const V54_STUDY: StudyConfig = {
  id: 'study-classroom',
  createdAt: TODAY - 70 * DAY,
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

const upgraded = (): Protocol =>
  upgradeProtocol(V54_STUDY, { defaultModel: { provider: 'gemini', model: 'gemini-4-neon' }, transport: 'cloudflare-gateway', readingLanguage: 'en' });

// Its questions are spoken by the browser's own voice, so the practice can be heard with no server.
const pilot = (): Protocol => ({
  ...startingProtocol({
    name: 'Teachers and AI, pilot',
    researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
    languages: ['en'],
    model: { provider: 'claude', model: 'claude-sonnet-5-5' },
    readingLanguage: 'en',
  }),
  interviewerVoice: 'device',
});

/** A version saved by someone, `daysAgo` before today, with the words `edit` leaves. */
function versions(studyId: string, first: Protocol, steps: { by: Person | 'upgrade'; daysAgo: number; edit?: (protocol: Protocol) => void }[]): StudyRevision[] {
  let protocol = first;
  return steps.map((step, index) => {
    protocol = structuredClone(protocol);
    step.edit?.(protocol);
    return {
      studyId,
      revision: index + 1,
      createdAt: TODAY - step.daysAgo * DAY + index * 3_600_000,
      createdBy: step.by === 'upgrade' ? 'upgrade' : { by: step.by.id },
      protocol,
    };
  });
}

const dropFeedbackQuestion = (protocol: Protocol) => {
  protocol.guide = protocol.guide.filter((item) => !(item.kind === 'closing' && /feedback/i.test(item.text)));
};

/** Ben's question about marking, asked before the closing, which stays last. */
function addMarkingQuestion(protocol: Protocol) {
  const closing = protocol.guide.findIndex((item) => item.kind === 'closing');
  const at = closing === -1 ? protocol.guide.length : closing;
  protocol.guide.splice(at, 0, { id: 'question-marking', kind: 'question', text: 'Has it changed how you mark or give feedback on work?', probes: [] });
}

function study(fixture: Fixture): MemoryStudy {
  const base = { projectId: PROJECT.id, people: [ANA, BEN, MEI] };
  switch (fixture) {
    case 'new':
      return { ...base, studyId: 'study-pilot', revisions: [] };
    case 'day1':
      return {
        ...base,
        studyId: 'study-pilot',
        revisions: versions('study-pilot', pilot(), [{ by: ANA, daysAgo: 0 }]),
      };
    case 'day10':
      return {
        ...base,
        studyId: 'study-classroom',
        revisions: versions('study-classroom', upgraded(), [
          { by: 'upgrade', daysAgo: 10 },
          { by: ANA, daysAgo: 9, edit: dropFeedbackQuestion },
          {
            by: BEN,
            daysAgo: 4,
            edit: addMarkingQuestion,
          },
        ]),
        interviews: { 1: { interviews: 4, inProgress: 0 }, 2: { interviews: 7, inProgress: 0 }, 3: { interviews: 2, inProgress: 1 } },
      };
    case 'day60':
      return {
        ...base,
        studyId: 'study-classroom',
        revisions: versions('study-classroom', upgraded(), [
          { by: 'upgrade', daysAgo: 60 },
          { by: ANA, daysAgo: 58, edit: dropFeedbackQuestion },
          {
            by: BEN,
            daysAgo: 41,
            edit: addMarkingQuestion,
          },
          {
            by: ANA,
            daysAgo: 30,
            edit: (protocol) => {
              protocol.reading.codebook = [
                { id: 'code-1', label: 'Trial and error', definition: 'Learning what the tool does by trying it in a lesson', addedBy: ANA.id },
                { id: 'code-2', label: 'Colleague as guide', definition: 'A colleague showed them, or they asked one', addedBy: ANA.id },
                { id: 'code-3', label: 'Marking load', addedBy: BEN.id },
                { id: 'code-4', label: 'Pupils’ reaction', addedBy: BEN.id },
                { id: 'code-5', label: 'School policy', definition: 'A rule or guidance from the school or trust', addedBy: ANA.id },
              ];
            },
          },
          {
            by: BEN,
            daysAgo: 22,
            edit: (protocol) => { protocol.topicAreas = [...protocol.topicAreas, 'School policy']; },
          },
          {
            by: ANA,
            daysAgo: 6,
            edit: (protocol) => {
              protocol.models.reading = { provider: 'gemini', model: 'gemini-4-carbon' };
              protocol.models.crossCase = { provider: 'gemini', model: 'gemini-4-carbon' };
            },
          },
        ]),
        interviews: {
          1: { interviews: 4, inProgress: 0 },
          2: { interviews: 11, inProgress: 0 },
          3: { interviews: 9, inProgress: 0 },
          4: { interviews: 14, inProgress: 0 },
          5: { interviews: 12, inProgress: 0 },
          6: { interviews: 3, inProgress: 2 },
        },
      };
  }
}

/** With `someoneFirst`, Ben saves a version before this person's first save, so that save meets the "someone else saved" screen. */
function savingFirst(holder: StudyHolder, port: ProtocolPort): ProtocolPort {
  let pending = true;
  const injectConcurrentSave = () => {
    if (!pending) return;
    pending = false;
    const current = holder.get();
    const latest = current.revisions.at(-1);
    if (latest) {
      const theirs = structuredClone(latest.protocol);
      theirs.consent.blocks[0].text.en = `${theirs.consent.blocks[0].text.en} Recordings are not kept.`;
      dropFeedbackQuestion(theirs);
      current.revisions.push({ studyId: current.studyId, revision: latest.revision + 1, createdAt: Date.now(), createdBy: { by: BEN.id }, protocol: theirs });
      holder.set(current);
    }
  };
  return {
    ...port,
    async saveRevision(input) {
      injectConcurrentSave();
      return port.saveRevision(input);
    },
    async saveInterviewProtocol(input) {
      injectConcurrentSave();
      return port.saveInterviewProtocol(input);
    },
  };
}

/** A scripted interviewer for "Try it", with no model: it greets plainly, then asks the guide's questions as written. */
export const scriptedTurn: RequestPracticeTurn = async ({ protocol, turns }) => {
  const asked = turns.filter((turn) => turn.role === 'interviewer').length;
  const prompts = [
    'Thank you for taking part. To begin, could you tell me a little about your work?',
    ...protocol.guide.flatMap((item) => (item.kind === 'question' || item.kind === 'aspect' ? [item.text] : [])),
  ];
  await new Promise((resolve) => setTimeout(resolve, 300));
  return {
    status: 'reply',
    reply: { text: prompts[asked] ?? 'Thank you, that is everything I wanted to ask.', covered: [], revisit: [], profile: [], concludes: asked >= prompts.length },
  };
};

export interface DevStudy {
  studyId: string;
  project: typeof PROJECT;
  person: Person;
  role: ProjectRole;
  port: ProtocolPort;
  uploadStimulus: UploadStudyStimulus;
  readStimulus: ReadStudyStimulus;
  /** The current version when the page opened with the people `readStudy` names, or the new study's words. */
  start: StudyFound | { status: 'new'; protocol: Protocol };
}

/**
 * One fixture as one person sees it. With `run`, the versions live in this
 * browser's localStorage under that name, so two tabs share them as two tabs
 * share a real study; without it they live in this page's memory.
 */
export function devStudy(fixture: Fixture, viewer: Viewer, options: { run: string | null; someoneFirst: boolean }): DevStudy {
  const holder = options.run ? heldInBrowser(`oi-dev-protocol:${options.run}:${fixture}`, () => study(fixture)) : heldInMemory(study(fixture));
  const { person, role } = VIEWER[viewer];
  const port = memoryPort(holder, person.id);
  const { uploadStimulus, readStimulus } = memoryStimulusHandlers(holder);
  return {
    studyId: holder.get().studyId,
    project: PROJECT,
    person,
    role,
    port: options.someoneFirst ? savingFirst(holder, port) : port,
    uploadStimulus,
    readStimulus,
    start: studyFound(holder.get()) ?? { status: 'new', protocol: pilot() },
  };
}
