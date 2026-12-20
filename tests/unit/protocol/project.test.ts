import { describe, expect, it } from 'vitest';
import { projectRevision } from '@/lib/protocol/project';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { StudyRevision } from '@/lib/protocol/types';

const protocol = startingProtocol({
  name: 'Night shifts',
  researchQuestion: 'How do nurses hand over?',
  languages: ['en'],
  model: { provider: 'gemini', model: 'gemini-4-neon' },
  readingLanguage: 'en',
});
protocol.guide.splice(1, 0, { id: 'role', kind: 'profile', field: { label: 'Role', extractionHint: 'Their role', required: true } });
protocol.reading.codebook = [{ id: 'c1', label: 'Handover', addedBy: 'person-1' }];

const revision: StudyRevision = { studyId: 'study-1', revision: 3, createdAt: 1_760_000_000_000, createdBy: { by: 'person-1' }, protocol };

describe('projectRevision', () => {
  it('reads a stored revision onto the current shape, dropping fields this version does not know at every level', () => {
    const stored = structuredClone(revision) as unknown as Record<string, any>;
    stored.retired = true;
    stored.createdBy.via = 'agent';
    stored.protocol.estimatedMinutes = 15;
    stored.protocol.consent.style = 'boxed';
    stored.protocol.consent.blocks[0].kind = 'ai-statement';
    stored.protocol.guide[0].scripted = true;
    stored.protocol.guide[1].field.weight = 2;
    stored.protocol.instructions[0].locked = true;
    stored.protocol.models.interview.region = 'eu';
    stored.protocol.reading.approach = 'inductive';
    stored.protocol.reading.codebook[0].parentId = 'c0';

    expect(projectRevision(JSON.parse(JSON.stringify(stored)))).toEqual(revision);
  });

  it('keeps a revision written by the upgrade as such', () => {
    expect(projectRevision({ ...revision, createdBy: 'upgrade' }).createdBy).toBe('upgrade');
  });

  it('projects legacy records without ModelChoice.effort from conversationReasoning and defaults analysis jobs to medium', () => {
    const legacy = JSON.parse(JSON.stringify(revision)) as Record<string, any>;
    delete legacy.protocol.models.interview.effort;
    delete legacy.protocol.models.reading.effort;
    legacy.protocol.models.crossCase.effort = 'unknown-future-effort';
    legacy.protocol.models.explore.effort = 'xhigh';
    legacy.protocol.conversationReasoning = 'medium';

    const projected = projectRevision(legacy);
    expect(projected.protocol.conversationReasoning).toBe('medium');
    expect(projected.protocol.models).toEqual({
      interview: { provider: 'gemini', model: 'gemini-4-neon', effort: 'medium' },
      reading: { provider: 'gemini', model: 'gemini-4-neon', effort: 'medium' },
      crossCase: { provider: 'gemini', model: 'gemini-4-neon', effort: 'medium' },
      explore: { provider: 'gemini', model: 'gemini-4-neon', effort: 'xhigh' },
    });
  });
});
