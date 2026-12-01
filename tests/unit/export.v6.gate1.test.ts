import { describe, expect, it } from 'vitest';
import { listAllInterviews } from '@/components/interviews/port';
import { readOverview, type OverviewPort } from '@/components/study/port';
import {
  buildStudyExportContext,
  exportContentDisposition,
  passagesV2CsvRows,
  projectExportInterview,
  slugifyExportName,
  type FoundExportStudy,
} from '@/lib/export/v6';
import type { ExportItem, InterviewListItem } from '@/lib/storage/methods';
import { makeProtocol } from '../fixtures/protocol';

function makeListItem(num: number): InterviewListItem {
  return {
    id: `interview-${num}`,
    studyId: 'study-1',
    number: num,
    ended: { sessionDigest: `dg-${num}`, how: 'concluded', at: 1_790_000_000_000 + num },
    completedAt: 1_790_000_000_000 + num,
  };
}

describe('Gate 1 Export v2 & pagination continuation regressions', () => {
  it('fails closed in collectPages callers when a mixed-version continuation overlaps already-seen IDs', async () => {
    const all501 = Array.from({ length: 501 }, (_, idx) => makeListItem(idx + 1));

    const mixedInterviews = await listAllInterviews(
      {
        listInterviews: async ({ cursor }) => {
          if (!cursor) {
            return {
              status: 'interviews',
              interviews: all501.slice(0, 500),
              nextCursor: 'cursor-after-500',
            };
          }
          // Simulate an older DO instance ignoring `cursor` and returning all 501 rows from index 0.
          return {
            status: 'interviews',
            interviews: all501,
          };
        },
      },
      'study-1',
    );
    expect(mixedInterviews).toEqual({ status: 'unavailable' });

    const overviewPort: OverviewPort = {
      countInProgress: async () => ({ status: 'counted', open: 0, byRevision: [] }),
      listInterviews: async () => ({ status: 'interviews', interviews: [makeListItem(1)] }),
      listLinks: async ({ cursor }) => {
        if (!cursor) {
          return {
            status: 'links',
            links: [
              { id: 'link-1', studyId: 'study-1', studyRevision: 1, label: 'Spring', interviews: 0, createdAt: 1_000, expiresAt: null, revokedAt: null },
            ],
            nextCursor: 'cursor-after-link-1',
          };
        }
        return {
          status: 'links',
          links: [
            { id: 'link-1', studyId: 'study-1', studyRevision: 1, label: 'Spring', interviews: 0, createdAt: 1_000, expiresAt: null, revokedAt: null },
            { id: 'link-2', studyId: 'study-1', studyRevision: 1, label: 'Summer', interviews: 0, createdAt: 2_000, expiresAt: null, revokedAt: null },
          ],
        };
      },
      setCollecting: async () => ({ status: 'set' }),
      endInProgress: async () => ({ status: 'ended', ended: 0, kept: 0, deleted: 0 }),
      revokeLink: async () => ({ status: 'revoked', ended: 0, kept: 0 }),
      createLink: async () => ({ status: 'quota-exceeded' }),
    };
    expect(await readOverview(overviewPort, 'study-1')).toEqual({ status: 'unavailable' });
  });

  it('truncates export filenames at Unicode code-point boundaries without splitting surrogate pairs', () => {
    const titleWithEmojiAt72 = `${'A'.repeat(71)}🧪ExtraTail`;
    const slug = slugifyExportName(titleWithEmojiAt72, 'study', 'study-12345678');
    expect(slug).toBe('a'.repeat(71));

    const header = exportContentDisposition(titleWithEmojiAt72, 'study', 'study-12345678', '-export.zip');
    const match = header.match(/filename\*=UTF-8''(.+)$/);
    expect(match).not.toBeNull();
    expect(decodeURIComponent(match![1])).toBe(`${'A'.repeat(71)}🧪-export.zip`);
  });

  it('preserves per-turn profile updates on interviewer turns and resolves originalCodeLabel from the reading specRevision', () => {
    const author = { id: 'person-1', email: 'ada@example.test', name: 'Ada', installationOwner: false };
    const found: FoundExportStudy = {
      status: 'found',
      snapshot: 'f'.repeat(64),
      interviewCount: 1,
      study: {
        id: 'study-1',
        projectId: '11111111-1111-4111-8111-111111111111',
        revision: 2,
        collecting: 'open',
        createdAt: 1_790_000_000_000,
        updatedAt: 1_790_000_010_000,
      },
      revisions: [
        {
          studyId: 'study-1',
          revision: 1,
          createdAt: 1_790_000_000_000,
          createdBy: { by: author.id },
          protocol: makeProtocol({
            guide: [
              {
                id: 'field-role',
                kind: 'profile',
                field: { label: 'Role', extractionHint: 'Current role', required: false },
              },
            ],
            reading: {
              focus: 'Read for role transitions.',
              language: 'en',
              codebook: [{ id: 'code-1', label: 'Initial v1 label', addedBy: author.id }],
            },
          }),
        },
        {
          studyId: 'study-1',
          revision: 2,
          createdAt: 1_790_000_010_000,
          createdBy: { by: author.id },
          protocol: makeProtocol({
            guide: [
              {
                id: 'field-role',
                kind: 'profile',
                field: { label: 'Role', extractionHint: 'Current role', required: false },
              },
            ],
            reading: {
              focus: 'Read for role transitions.',
              language: 'en',
              codebook: [{ id: 'code-1', label: 'Renamed v2 label', addedBy: author.id }],
            },
          }),
        },
      ],
      crossCase: [],
      decisions: [],
      memos: [],
      aggregate: null,
      explorations: [],
      people: [author],
    };

    const item: ExportItem = {
      interview: makeListItem(1),
      acceptedAt: 1_790_000_001_000,
      transcript: {
        kind: 'turns',
        revision: 1,
        language: 'en',
        turns: [
          {
            seq: 1,
            at: 1_790_000_002_000,
            role: 'interviewer',
            text: 'What role did you start in?',
            covered: [],
            revisit: [],
            profile: [{ fieldId: 'field-role', value: 'engineer', status: 'extracted' }],
            concludes: false,
            execution: { release: '6.0.0', model: 'gemini-3-flash', routedProvider: null },
          },
          {
            seq: 2,
            at: 1_790_000_003_000,
            role: 'participant',
            text: 'I started as an engineer and became a manager.',
            messageId: 'm-1',
          },
          {
            seq: 3,
            at: 1_790_000_004_000,
            role: 'interviewer',
            text: 'Thank you for clarifying.',
            covered: [],
            revisit: [],
            profile: [{ fieldId: 'field-role', value: 'manager', status: 'extracted' }],
            concludes: true,
            execution: { release: '6.0.0', model: 'gemini-3-flash', routedProvider: null },
          },
        ],
      },
      readings: [
        {
          id: 'reading-v1',
          interviewId: 'interview-1',
          runId: 'run-1',
          generation: 1,
          specRevision: 1,
          summary: 'Moved from engineering into management.',
        },
      ],
      passages: [
        {
          id: 'passage-v1',
          interviewId: 'interview-1',
          source: 'reading',
          readingId: 'reading-v1',
          span: { turn: 2, start: 0, end: 46 },
          text: 'I started as an engineer and became a manager.',
          code: { codeId: 'code-1' },
          modelReason: 'Role transition.',
        },
      ],
      decisions: [],
      memos: [],
    };

    const ctx = buildStudyExportContext(found);
    const projected = projectExportInterview(ctx, item);

    // Folded profile has final value 'manager', while each interviewer turn preserves its own profile update!
    expect(projected.profile).toEqual([
      { fieldId: 'field-role', label: 'Role', value: 'manager', status: 'extracted' },
    ]);
    expect(projected.turns[0].profile).toEqual([
      { fieldId: 'field-role', value: 'engineer', status: 'extracted' },
    ]);
    expect(projected.turns[2].profile).toEqual([
      { fieldId: 'field-role', value: 'manager', status: 'extracted' },
    ]);

    // Passage from specRevision 1 keeps originalCodeLabel = 'Initial v1 label', while effectiveCodeLabel reflects v2 'Renamed v2 label'.
    expect(projected.passages[0]).toMatchObject({
      originalCodeId: 'code-1',
      originalCodeLabel: 'Initial v1 label',
      effectiveCodeId: 'code-1',
      effectiveCodeLabel: 'Renamed v2 label',
    });

    const csv = passagesV2CsvRows(projected);
    expect(csv).toContain('Initial v1 label');
    expect(csv).toContain('Renamed v2 label');
  });
});
