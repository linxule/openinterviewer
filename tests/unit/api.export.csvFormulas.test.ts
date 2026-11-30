// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from 'vitest';
import JSZip from 'jszip';
import { makeStoredInterview } from '../fixtures/models';
import type { StoredInterview } from '@/types';

/**
 * CSV formula-injection neutralization contract.
 *
 * Any cell value (study name, insight text, etc.) that begins with a
 * spreadsheet formula prefix (=, +, -, @, tab, CR) must be neutralized in the
 * exported summary.csv so the CSV cannot execute formulas in spreadsheet apps.
 * The archive is the one the export route streams from a store snapshot.
 */

const contextMock = vi.hoisted(() => ({
  getRequestContext: vi.fn(),
}));

vi.mock('@/lib/researcherContext', () => contextMock);

import { GET } from '@/app/api/interviews/export/route';

function parseCsvRow(row: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < row.length; index += 1) {
    const character = row[index];
    if (character === '"') {
      if (quoted && row[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else {
      cell += character;
    }
  }

  cells.push(cell);
  return cells;
}

/** A workspace store whose export snapshot holds exactly these interviews. */
function snapshotOf(interviews: StoredInterview[]): void {
  contextMock.getRequestContext.mockResolvedValue({
    authorized: true,
    context: {
      store: {
        beginExport: async () => ({ status: 'ok', sequence: 1, count: interviews.length, studyIds: [] }),
        readExportPage: async () => ({ status: 'ok', interviews, aggregates: [], explorations: [], nextCursor: null }),
        verifyExportSequence: async () => 'unchanged',
      },
    },
  });
}

async function readSummaryRow(interview: StoredInterview): Promise<string[]> {
  snapshotOf([interview]);
  const response = await GET();
  expect(response.status).toBe(200);

  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  const csv = await zip.file('summary.csv')!.async('string');
  return parseCsvRow(csv.split('\n')[1]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/interviews/export summary.csv formula neutralization', () => {
  it('neutralizes spreadsheet formulas in the study name cell', async () => {
    const formula = '=HYPERLINK("https://evil.example","Click me")';
    const cells = await readSummaryRow(
      makeStoredInterview({ id: 'interview-x', studyName: formula })
    );

    expect(cells[1]).toBe(`'${formula}`);
  });

  it.each(['=', '+', '-', '@', '\t', '\r'])(
    'neutralizes a %j-prefixed study name',
    async (prefix) => {
      const formula = `${prefix}SUM(1,1)`;
      const cells = await readSummaryRow(
        makeStoredInterview({ id: 'interview-x', studyName: formula })
      );

      expect(cells[1]).toBe(`'${formula}`);
    }
  );

  it('neutralizes formulas in synthesis insight cells', async () => {
    const formula = '@SUM(1,1)';
    const cells = await readSummaryRow(
      makeStoredInterview({
        id: 'interview-x',
        synthesis: {
          statedPreferences: [],
          revealedPreferences: [],
          themes: [],
          contradictions: [],
          keyInsights: [],
          bottomLine: formula,
        },
      })
    );

    expect(cells[6]).toBe(`'${formula}`);
  });

  it('leaves benign cell values untouched', async () => {
    const cells = await readSummaryRow(
      makeStoredInterview({ id: 'interview-x', studyName: 'Plain Study Name' })
    );

    expect(cells[1]).toBe('Plain Study Name');
  });
});

it('exports each recorded manner unchanged, including absence on older interviews', async () => {
  snapshotOf([
    makeStoredInterview({ id: 'recorded', conductedWithInstructions: 'Instructions at collection.' }),
    makeStoredInterview({ id: 'legacy' }),
  ]);
  const response = await GET();
  expect(response.status).toBe(200);
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  const records = await Promise.all(Object.values(zip.files).filter(file => file.name.endsWith('.json')).map(async file => JSON.parse(await file.async('string'))));
  expect(records.find(record => record.id === 'recorded').conductedWithInstructions).toBe('Instructions at collection.');
  expect(records.find(record => record.id === 'legacy')).not.toHaveProperty('conductedWithInstructions');
});
