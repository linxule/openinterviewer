import { startingProtocol } from '@/lib/protocol/startingTexts';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import type { Protocol } from '@/lib/protocol/types';
import type { ProtocolStore, SaveReply, ShownVersion } from '@/components/protocol/store';
import { makeStudyConfig } from '../../fixtures/models';

export const STUDY_ID = 'study-classroom';
export const ANA = { id: 'person-ana', name: 'Ana Silva' };
export const BEN = { id: 'person-ben', name: 'Ben Okafor' };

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

export function upgradedVersion(protocol = upgradedProtocol()): ShownVersion {
  return {
    revision: { studyId: STUDY_ID, revision: 3, createdAt: Date.UTC(2026, 10, 1, 9), createdBy: 'upgrade', protocol },
    savedBy: null,
  };
}

/** One study's versions, saved with compare-and-set as `saveRevision` does, shared by everyone who opens it. */
export function sharedStudy(start: ShownVersion) {
  let current = start;
  const saves: { by: string; expectedRevision: number; protocol: Protocol }[] = [];
  const asPerson = (person: { id: string; name: string }): ProtocolStore => ({
    async save({ expectedRevision, protocol }): Promise<SaveReply> {
      saves.push({ by: person.id, expectedRevision, protocol });
      if (expectedRevision !== current.revision.revision) return { status: 'stale', current };
      const revision = current.revision.revision + 1;
      current = { revision: { studyId: STUDY_ID, revision, createdAt: Date.now(), createdBy: { by: person.id }, protocol }, savedBy: person.name };
      return { status: 'saved', revision };
    },
    async current() {
      return { status: 'current', version: current };
    },
  });
  return { asPerson, saves, current: () => current };
}
