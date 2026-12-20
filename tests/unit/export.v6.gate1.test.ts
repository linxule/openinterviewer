import { describe, expect, it } from 'vitest';
import { listAllInterviews } from '@/components/interviews/port';
import { readOverview, type OverviewPort } from '@/components/study/port';
import {
  buildStudyExportContext,
  buildStudyMetadataObject,
  exportContentDisposition,
  passagesV2CsvRows,
  projectExportInterview,
  slugifyExportName,
  transcriptsV2Interview,
  turnsV2CsvHeader,
  turnsV2CsvRows,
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
      saveStudyFraming: async () => ({ status: 'unavailable' }),
      listCrossCaseReadings: async () => ({ status: 'unavailable' }),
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


function csvCells(line: string): string[] {
  return line
    .replace(/^\uFEFF/, '')
    .replace(/\r?\n$/, '')
    .split(',')
    .map((cell) => cell.replace(/^"|"$/g, '').replace(/""/g, '"'));
}

function makeOffsetAndPassageContext() {
  const author = { id: 'person-1', email: 'ada@example.test', name: 'Ada', installationOwner: false };
  const found: FoundExportStudy = {
    status: 'found',
    snapshot: 'e'.repeat(64),
    interviewCount: 1,
    study: {
      id: 'study-1',
      projectId: '11111111-1111-4111-8111-111111111111',
      revision: 1,
      collecting: 'open',
      createdAt: 1_790_000_000_000,
      updatedAt: 1_790_000_000_000,
    },
    revisions: [
      {
        studyId: 'study-1',
        revision: 1,
        createdAt: 1_790_000_000_000,
        createdBy: { by: author.id },
        protocol: makeProtocol({
          reading: {
            focus: 'Read for handoffs.',
            language: 'en',
            codebook: [
              { id: 'code-a', label: 'Code A', addedBy: author.id },
              { id: 'code-b', label: 'Code B', addedBy: author.id },
            ],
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
  return { author, found, ctx: buildStudyExportContext(found) };
}

describe('Export v2 recording offsets and Law 2 passage preservation', () => {
  it('exports offsetMs on imported turns in JSONL, recording_offset_ms in turns.csv with blank at_utc, and [m:ss] in Markdown', () => {
    const { author, ctx } = makeOffsetAndPassageContext();
    const item: ExportItem = {
      interview: { ...makeListItem(7), ended: null, imported: { at: 1_790_000_010_000, by: author.id, conductedAt: null, sourceLabel: 'Audio' } },
      transcript: {
        kind: 'imported',
        language: 'en',
        importedAt: 1_790_000_010_000,
        importedBy: author.id,
        conductedAt: null,
        sourceLabel: 'Audio',
        turns: [
          { seq: 1, role: 'participant', speaker: 'Speaker A', text: 'Timed first answer.', offsetMs: 872_000 },
          { seq: 2, role: 'interviewer', speaker: null, text: 'Long timestamp question.', offsetMs: 3_723_000 },
          { seq: 3, role: 'participant', speaker: null, text: 'Untimed answer.', offsetMs: null },
        ],
      },
      readings: [],
      passages: [],
      decisions: [],
      memos: [],
    };

    const projected = projectExportInterview(ctx, item);
    expect(projected.turns.map((turn) => turn.offsetMs)).toEqual([872_000, 3_723_000, null]);
    expect(projected.turns.map((turn) => turn.at)).toEqual([null, null, null]);

    const header = csvCells(turnsV2CsvHeader());
    const offsetCol = header.indexOf('recording_offset_ms');
    const atUtcCol = header.indexOf('at_utc');
    expect(offsetCol).toBeGreaterThan(-1);
    expect(atUtcCol).toBeGreaterThan(-1);
    const rows = turnsV2CsvRows(projected).trimEnd().split('\r\n').map(csvCells);
    expect(rows.map((cells) => cells[offsetCol])).toEqual(['872000', '3723000', '']);
    expect(rows.map((cells) => cells[atUtcCol])).toEqual(['', '', '']);

    const lines = transcriptsV2Interview(projected).split('\n');
    expect(lines).toContain('#### Turn 1 · Participant (Speaker A) [14:32]');
    expect(lines).toContain('#### Turn 2 · Interviewer [1:02:03]');
    expect(lines).toContain('#### Turn 3 · Participant');
  });

  it('keeps set-code suggestions from earlier readings active (Law 2), pins highest generation via selectPinnedReading, and exports groups/readingModel', () => {
    const { author, found, ctx } = makeOffsetAndPassageContext();
    const model = { provider: 'openai', model: 'gpt-6.1-sol' } as const;
    const readingModel = { provider: 'claude', model: 'claude-sonnet-5' } as const;
    found.crossCase = [
      {
        reading: { id: 'cc-1', studyId: 'study-1', runId: 'cc-run-1', patterns: [], divergences: [], limitations: [] },
        sources: [],
        passages: [],
        specRevision: 1,
        model,
        readingModel,
        groups: [{ id: 'g-1', label: 'Group 1', interviewIds: ['interview-7'], originalCount: 3 }],
        deletedInterviews: 0,
      },
    ];
    const freshCtx = buildStudyExportContext(found);

    const item: ExportItem = {
      interview: { ...makeListItem(7), ended: null },
      transcript: {
        kind: 'turns',
        revision: 1,
        language: 'en',
        turns: [{ seq: 1, at: 1_790_000_000_000, role: 'participant', text: 'Words in the transcript for passages.', messageId: 'm-1' }],
      },
      // Out of generation order: selectPinnedReading must still pick generation 2, not array tail r-1.
      readings: [
        { id: 'r-2', interviewId: 'interview-7', runId: 'run-2', generation: 2, specRevision: 1, summary: 'Second', model },
        { id: 'r-1', interviewId: 'interview-7', runId: 'run-1', generation: 1, specRevision: 1, summary: 'First', model },
      ],
      passages: [
        {
          id: 'p-kept', interviewId: 'interview-7', source: 'reading', readingId: 'r-1',
          span: { turn: 1, start: 0, end: 5 }, text: 'kept words from gen one', code: { codeId: 'code-a' }, modelReason: 'm1',
        },
        {
          id: 'p-unkept', interviewId: 'interview-7', source: 'reading', readingId: 'r-1',
          span: { turn: 1, start: 6, end: 11 }, text: 'unkept words from gen one', code: { codeId: 'code-a' }, modelReason: 'm2',
        },
        {
          id: 'p-latest', interviewId: 'interview-7', source: 'reading', readingId: 'r-2',
          span: { turn: 1, start: 12, end: 18 }, text: 'latest words from gen two', code: { codeId: 'code-b' }, modelReason: 'm3',
        },
        {
          id: 'p-person', interviewId: 'interview-7', source: 'person', by: author.id,
          span: { turn: 1, start: 19, end: 25 }, text: 'human marked words', code: { codeId: 'code-a' },
        },
      ],
      decisions: [
        {
          target: { kind: 'passage', passageId: 'p-kept' },
          change: { kind: 'set-code', code: { codeId: 'code-b' } },
          version: 1,
          by: author.id,
          at: 1_790_000_005_000,
        },
      ],
      memos: [],
    };

    const projected = projectExportInterview(freshCtx, item);
    const byId = new Map(projected.passages.map((entry) => [entry.id, entry]));
    expect(byId.get('p-kept')).toMatchObject({
      effectiveStatus: 'active', originalCodeId: 'code-a', effectiveCodeId: 'code-b', effectiveCodeLabel: 'Code B',
    });
    expect(byId.get('p-unkept')?.effectiveStatus).toBe('superseded-reading');
    expect(byId.get('p-latest')?.effectiveStatus).toBe('active');

    expect(projected.effectivePassages.map((entry) => entry.id).sort()).toEqual(['p-kept', 'p-latest', 'p-person']);
    expect(projected.effectivePassages.find((entry) => entry.id === 'p-kept')?.code).toEqual({ codeId: 'code-b' });

    const passagesSection = transcriptsV2Interview(projected).split('### Passages')[1] ?? '';
    expect(passagesSection).toContain('kept words from gen one');
    expect(passagesSection).toContain('Suggested, kept by Ada');
    expect(passagesSection).toContain('latest words from gen two');
    expect(passagesSection).toContain('human marked words');
    expect(passagesSection).not.toContain('unkept words from gen one');

    const metadata = buildStudyMetadataObject(freshCtx, new Date('2026-12-18T00:00:00.000Z'));
    expect(metadata.comparisons[0]).toMatchObject({ requestedModel: model, readingModel, groups: found.crossCase[0].groups });
  });
});
