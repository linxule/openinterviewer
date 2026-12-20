import {
  ANA,
  BEN,
  buildDataset,
  DANA,
  ROLES,
  type As,
  type SyntheticAnalysisDataset,
} from '@/app/dev/analysis/fixtures';
import { createMemoryAnalysisPort, type MemoryAnalysisController } from '@/app/dev/analysis/memoryPort';
import type { StudyFound } from '@/components/interviews/port';
import { STUDY_STATE_WORDS, studyGround, type StudyFrameProps } from '@/components/ui';
import { applyAnalysisProtocol, extractAnalysisProtocol } from '@/lib/protocol/slices';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';

export { ANA, BEN, DANA, ROLES, type As };

export const ANALYSIS_PROTOCOL_FIXTURES = ['empty', 'imported', 'day60'] as const;
export type AnalysisProtocolFixture = (typeof ANALYSIS_PROTOCOL_FIXTURES)[number];

export interface DevAnalysisProtocolSetup {
  dataset: SyntheticAnalysisDataset;
  /** Snapshot handed to `<AnalysisProtocolPlace found={...}>` at mount time. */
  initialFound: StudyFound;
  controller: MemoryAnalysisController;
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
}

export function buildAnalysisProtocolSetup(
  fixture: AnalysisProtocolFixture,
  as: As,
  options: { someoneFirst?: boolean } = {},
): DevAnalysisProtocolSetup {
  const dataset = buildDataset(fixture === 'empty' ? 'empty' : 'day60');
  const listedClaude = { provider: 'claude' as const, model: DEFAULT_MODEL_BY_PROVIDER.claude };
  dataset.found.current.protocol.models = {
    interview: { ...listedClaude, effort: 'low' },
    reading: { ...listedClaude, effort: 'medium' },
    crossCase: { ...listedClaude, effort: 'medium' },
    explore: { ...listedClaude, effort: 'medium' },
  };
  if (fixture === 'imported') {
    dataset.found.current.protocol.reading.codebook = [];
    dataset.found.study.collecting = 'paused';
  }

  const initialFound: StudyFound = structuredClone(dataset.found);
  const controller = createMemoryAnalysisPort(dataset, {
    person: ROLES[as].me,
    role: ROLES[as].role,
  });

  if (options.someoneFirst) {
    const otherAuthor = ROLES[as].me.id === ANA.id ? BEN : ANA;
    const baseSlice = extractAnalysisProtocol(dataset.found.current.protocol);
    const updatedSlice = {
      ...baseSlice,
      reading: {
        ...baseSlice.reading,
        focus: 'Attend closely to when students verify generated equations by hand versus trusting peer chats.',
      },
    };
    const nextRevision = dataset.found.study.revision + 1;
    const now = Date.now();
    const mergedProtocol = applyAnalysisProtocol(dataset.found.current.protocol, updatedSlice);
    dataset.found.study = { ...dataset.found.study, revision: nextRevision, updatedAt: now };
    dataset.found.current = {
      studyId: dataset.found.study.id,
      revision: nextRevision,
      createdAt: now,
      createdBy: { by: otherAuthor.id },
      protocol: mergedProtocol,
    };
  }

  const frame: Omit<StudyFrameProps, 'actions' | 'children'> = {
    studyId: initialFound.study.id,
    studyName: initialFound.current.protocol.name,
    ground: studyGround(initialFound.study.id, initialFound.current.protocol.ground),
    project: { name: dataset.projectName, href: `/projects/${dataset.projectId}` },
    place: 'analysis-protocol',
    heading: 'Analysis protocol',
    role: ROLES[as].role,
    state: STUDY_STATE_WORDS[initialFound.study.collecting],
  };

  return { dataset, initialFound, controller, frame };
}
