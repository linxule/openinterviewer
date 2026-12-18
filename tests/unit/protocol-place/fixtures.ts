import {
  heldInMemory,
  memoryPort,
  memoryStimulusHandlers,
  peopleNamedBy,
  studyFound,
  type MemoryStudy,
  type SaveRecord,
} from '@/components/protocol/memoryPort';
import type { StudyFound } from '@/components/protocol/store';
import type { Person } from '@/lib/people/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { makeStudyConfig } from '../../fixtures/models';

export const STUDY_ID = 'study-classroom';
export const PROJECT_ID = 'project-teachers';
const person = (id: string, name: string, email: string): Person => ({ id, name, email, installationOwner: false });
export const ANA = person('person-ana', 'Ana Silva', 'a.silva@uni.edu');
export const BEN = person('person-ben', 'Ben Okafor', 'b.okafor@uni.edu');
export const MEI = person('person-mei', 'Mei Tan', 'm.tan@uni.edu');

/** A 5.4 study in English and French, as the 6.0 upgrade writes it out. */
export const upgradedProtocol = (): Protocol => upgradeProtocol(makeStudyConfig({
  name: 'Classroom AI, spring',
  consentText: 'This study asks teachers how they use AI in lessons.\n\nYou may stop at any time.',
  interviewLanguages: ['en', 'fr'],
  consentTextTranslations: {
    fr: 'Cette étude demande aux enseignants comment ils utilisent l’IA en classe.\n\nVous pouvez arrêter à tout moment.',
  },
  thankYouTextTranslations: {},
  coreQuestions: ['How did you first use AI in a lesson?', 'What changed after that?'],
  researcherContact: 'a.silva@uni.edu',
}), { defaultModel: { provider: 'gemini', model: 'gemini-4-neon' }, transport: 'cloudflare-gateway', readingLanguage: 'en' });

export const newProtocol = (): Protocol => startingProtocol({
  name: 'Untitled study',
  researchQuestion: '',
  languages: ['en'],
  model: { provider: 'claude', model: 'claude-haiku-5-5' },
  readingLanguage: 'en',
});

/** Version 1, written by the upgrade. */
export function upgradedRevision(protocol = upgradedProtocol()): StudyRevision {
  return { studyId: STUDY_ID, revision: 1, createdAt: Date.UTC(2026, 10, 1, 9), createdBy: 'upgrade', protocol };
}

/** One study's versions, shared by everyone who opens it, saved with compare-and-set as `saveRevision` does. */
export function sharedStudy(revisions: StudyRevision[] = [upgradedRevision()], interviews?: MemoryStudy['interviews'], people: Person[] = [ANA, BEN, MEI]) {
  const holder = heldInMemory({ studyId: STUDY_ID, projectId: PROJECT_ID, revisions, people, interviews });
  const saves: SaveRecord[] = [];
  const stimulus = memoryStimulusHandlers(holder);
  return {
    holder,
    portFor: (who: Person) => memoryPort(holder, who.id, saves),
    uploadStimulus: stimulus.uploadStimulus,
    readStimulus: stimulus.readStimulus,
    saves,
    current: () => holder.get().revisions.at(-1)!,
    /**
     * What the shell passes as `start`: its `readStudy` reply, as read when the page opened. With a
     * revision, the reply as it was when that was current (a tab opened before a later save).
     */
    start: (revision?: StudyRevision): StudyFound => {
      const found = studyFound(holder.get())!;
      return revision ? { ...found, current: revision, people: peopleNamedBy(holder.get().people, [revision]) } : found;
    },
  };
}

/** A tab's sessionStorage: each tab has its own. */
export function tabStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() { return items.size; },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => { items.delete(key); },
    setItem: (key, value) => { items.set(key, String(value)); },
  };
}
