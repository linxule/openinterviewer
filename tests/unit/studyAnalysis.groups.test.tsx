import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  buildDataset,
  CLAUDE_READER,
  frameFor,
  GEMINI_READER,
  ROLES,
  SEMINAR_A,
  SEMINAR_B,
  type As,
  type Fixture,
  type SyntheticAnalysisDataset,
} from '@/app/dev/analysis/fixtures';
import { createMemoryAnalysisPort } from '@/app/dev/analysis/memoryPort';
import { AnalysisPlace, type AnalysisPlacePort } from '@/components/studyAnalysis';
import { groupedSelection, groupsOf, versionCuts, type GroupableInterview } from '@/components/studyAnalysis/groups';
import { normalizeComparisonGroups } from '@/lib/reading/types';
import { PROVIDER_MODELS } from '@/lib/providerRegistry';

type CrossCaseRequest = Parameters<AnalysisPlacePort['requestCrossCase']>[0];
type AskRequest = Parameters<AnalysisPlacePort['askQuestion']>[0];

function renderAnalysis(
  fixture: Fixture,
  as: As,
  options: {
    mutate?: (dataset: SyntheticAnalysisDataset) => void;
    wrapPort?: (port: AnalysisPlacePort, dataset: SyntheticAnalysisDataset) => AnalysisPlacePort;
  } = {},
) {
  const dataset = buildDataset(fixture);
  options.mutate?.(dataset);
  const controller = createMemoryAnalysisPort(dataset, { person: ROLES[as].me, role: ROLES[as].role });
  const port = options.wrapPort ? options.wrapPort(controller.port, dataset) : controller.port;
  const utils = render(
    <AnalysisPlace
      frame={frameFor(dataset, as)}
      person={ROLES[as].me}
      found={dataset.found}
      projectId={dataset.projectId}
      port={port}
      interviewsHref="/studies/study-classroom-spring/interviews"
    />,
  );
  return { ...utils, dataset };
}

const region = (name: string) => screen.findByRole('region', { name });
const chooseLens = (key: string) => fireEvent.change(screen.getByLabelText('Readings shown'), { target: { value: key } });
const CLAUDE = 'claude:claude-sonnet-4-6';
const GEMINI = 'gemini:gemini-4-carbon';
const KEPT = /Passage in turn 4: “I re-worked every algebra step/;
const UNKEPT = /Passage in turn 2: “my mentor handed me a prompt sheet/;

function interview(number: number, facts: Partial<GroupableInterview> = {}): GroupableInterview {
  return { id: `int-${number}`, number, imported: false, version: null, link: null, ...facts };
}

describe('the ways a study’s interviews divide into groups', () => {
  it('offers origin only when both kinds exist, and names the groups in the study’s own words', () => {
    const conducted = [interview(1), interview(2)];
    expect(groupsOf({ kind: 'origin' }, conducted)).toBeNull();
    expect(groupsOf({ kind: 'origin' }, [...conducted, interview(3, { imported: true })])).toEqual([
      { id: 'conducted', label: 'Conducted here', interviewIds: ['int-1', 'int-2'] },
      { id: 'imported', label: 'Imported', interviewIds: ['int-3'] },
    ]);
  });

  it('cuts only at versions with interviews on both sides, and leaves out an interview that has no version', () => {
    const held = [
      interview(1, { version: 2 }), interview(2, { version: 4 }), interview(3, { version: 4 }),
      interview(4, { version: 7 }), interview(5, { imported: true }),
    ];
    expect(versionCuts(held)).toEqual([4, 7]);
    expect(versionCuts([interview(1, { version: 3 }), interview(2, { version: 3 }), interview(3, { imported: true })])).toEqual([]);
    expect(groupedSelection({ kind: 'version', from: 4 }, held)).toEqual({
      groups: [
        { id: 'before-4', label: 'Before version 4', interviewIds: ['int-1'] },
        { id: 'from-4', label: 'From version 4', interviewIds: ['int-2', 'int-3', 'int-4'] },
      ],
      interviewIds: ['int-1', 'int-2', 'int-3', 'int-4'],
      leftOut: 1,
    });
    // A cut with nothing before it or one absent from versionCuts is stale: the request reads ungrouped.
    expect(groupedSelection({ kind: 'version', from: 2 }, held)).toEqual({
      groups: null, interviewIds: held.map((entry) => entry.id), leftOut: 0,
    });
    expect(groupsOf({ kind: 'version', from: 3 }, held)).toBeNull();
    expect(groupedSelection({ kind: 'version', from: 3 }, held)).toEqual({
      groups: null, interviewIds: held.map((entry) => entry.id), leftOut: 0,
    });
  });

  it('cuts only at versions where interviewChanged !== false when revision metadata is provided', () => {
    const held = [
      interview(1, { version: 1 }),
      interview(2, { version: 2 }),
      interview(3, { version: 3 }),
      interview(4, { version: 4 }),
    ];
    // Versions 2 and 4 were analysis-only saves (interviewChanged === false); only 1 and 3 changed the interview protocol.
    const interviewChanged = new Set([1, 3]);
    expect(versionCuts(held, interviewChanged)).toEqual([3]);
    expect(groupsOf({ kind: 'version', from: 2 }, held, interviewChanged)).toBeNull();
    expect(groupedSelection({ kind: 'version', from: 3 }, held, interviewChanged)).toEqual({
      groups: [
        { id: 'before-3', label: 'Before version 3', interviewIds: ['int-1', 'int-2'] },
        { id: 'from-3', label: 'From version 3', interviewIds: ['int-3', 'int-4'] },
      ],
      interviewIds: ['int-1', 'int-2', 'int-3', 'int-4'],
      leftOut: 0,
    });
    // Even if no interview ran at v3 itself and wave 2 ran at v4 (after a codebook tweak), v3 still cuts wave 1 from wave 2.
    const wave1AndWave2 = [interview(1, { version: 1 }), interview(2, { version: 4 })];
    expect(versionCuts(wave1AndWave2, interviewChanged)).toEqual([3]);
    // If only version 1 changed the interview protocol, codebook-only versions never manufacture a version cohort.
    expect(versionCuts([interview(1, { version: 1 }), interview(2, { version: 2 })], new Set([1]))).toEqual([]);
  });

  it('disambiguates duplicate participant link labels across distinct links', () => {
    const sameLabel = [
      interview(1, { version: 1, link: { id: 'a'.repeat(64), label: 'Link made 19 Dec 2026' } }),
      interview(2, { version: 1, link: { id: 'b'.repeat(64), label: 'Link made 19 Dec 2026' } }),
      interview(3, { version: 1, link: { id: 'a'.repeat(64), label: 'Link made 19 Dec 2026' } }),
    ];
    const groups = groupsOf({ kind: 'link' }, sameLabel);
    expect(groups).toEqual([
      { id: 'a'.repeat(64), label: 'Link made 19 Dec 2026 (1)', interviewIds: ['int-1', 'int-3'] },
      { id: 'b'.repeat(64), label: 'Link made 19 Dec 2026 (2)', interviewIds: ['int-2'] },
    ]);
    expect(normalizeComparisonGroups(groups)).toEqual(groups);
  });

  it('makes one group per participant link, for two to eight links', () => {
    const link = (index: number) => ({ id: String(index).repeat(64), label: `Panel ${index}` });
    const through = (count: number) => Array.from({ length: count * 2 }, (_, index) => interview(index + 1, { version: 1, link: link(index % count) }));
    expect(groupsOf({ kind: 'link' }, through(1))).toBeNull();
    expect(groupsOf({ kind: 'link' }, through(9))).toBeNull();
    expect(groupsOf({ kind: 'link' }, [...through(2), interview(9, { imported: true })])).toEqual([
      { id: '0'.repeat(64), label: 'Panel 0', interviewIds: ['int-1', 'int-3'] },
      { id: '1'.repeat(64), label: 'Panel 1', interviewIds: ['int-2', 'int-4'] },
    ]);
    expect(groupsOf({ kind: 'link' }, through(8))).toHaveLength(8);
  });
});

describe('a reading-model lens on the Analysis place', () => {
  it('is absent while one model has read the study, and offers no groups where the interviews do not divide', async () => {
    renderAnalysis('day60', 'owner');
    const comparisons = await region('Comparisons');
    expect(screen.queryByLabelText('Readings shown')).toBeNull();
    expect(within(comparisons).queryByRole('group', { name: 'Compare groups' })).toBeNull();
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Get a new comparison' }));
    expect(within(comparisons).queryByRole('group', { name: 'Compare groups' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    expect(within(await region('Ask about whole transcripts')).queryByRole('group', { name: 'Compare groups' })).toBeNull();
  });

  it('offers each model that has read an interview, with how many it has read', async () => {
    renderAnalysis('mixed', 'editor');
    await region('Codes');
    const lens = screen.getByLabelText('Readings shown') as HTMLSelectElement;
    expect([...lens.options].map((option) => option.textContent)).toEqual(['Latest reading', CLAUDE, GEMINI]);
    expect(lens.value).toBe('');
    const facts = lens.closest('div')!.parentElement!.textContent;
    expect(facts).toContain(`Read by ${CLAUDE}: 3 of 6 interviews`);
    expect(facts).toContain(`Read by ${GEMINI}: 2 of 6 interviews`);
  });

  it('keeps a suggestion a person kept in view and in the counts under every lens, and shows the rest only under their own model', async () => {
    renderAnalysis('mixed', 'editor');
    const passages = await region('Passages across interviews');
    const matrix = screen.getByRole('region', { name: 'Codes across interviews' });
    const quietVerification = () => matrix.querySelector('[data-matrix-interviews="codeId:code-quiet-verification"]')?.textContent;

    // Latest reading: Interview 3's is the second model's, and Ben's kept passage from the first still stands.
    expect(within(within(passages).getByRole('group', { name: KEPT })).getByText('Kept by Ben Okafor')).toBeTruthy();
    expect(within(passages).getByRole('group', { name: /“because it invents signs”/ })).toBeTruthy();
    expect(within(passages).getByRole('group', { name: UNKEPT })).toBeTruthy();
    expect(quietVerification()).toBe('2');

    chooseLens(GEMINI);
    expect(within(within(passages).getByRole('group', { name: KEPT })).getByText('Kept by Ben Okafor')).toBeTruthy();
    expect(within(passages).queryByRole('group', { name: UNKEPT })).toBeNull();
    expect(quietVerification()).toBe('2');
    expect(matrix.textContent).toContain(
      `counted from readings by ${GEMINI}, suggestions a person kept from any reading, and researchers’ marks.`,
    );
    // An interview this model has not read says so, instead of looking like one with nothing in it.
    expect(within(matrix).getByRole('columnheader', { name: 'Interview 28 No reading' })).toBeTruthy();
    expect(within(matrix).getByRole('columnheader', { name: 'Interview 3' })).toBeTruthy();

    chooseLens(CLAUDE);
    expect(within(within(passages).getByRole('group', { name: KEPT })).getByText('Kept by Ben Okafor')).toBeTruthy();
    expect(within(passages).getByRole('group', { name: UNKEPT })).toBeTruthy();
    expect(within(passages).queryByRole('group', { name: /“because it invents signs”/ })).toBeNull();
    // Interview 44's suggestion is the other model's and nobody kept it.
    expect(quietVerification()).toBe('1');
  });

  it('leaves a kept suggestion’s note in place when it is removed under another model’s lens, so it can be restored', async () => {
    renderAnalysis('mixed', 'editor');
    const passages = await region('Passages across interviews');
    chooseLens(GEMINI);
    const note = within(passages).getByRole('group', { name: KEPT });
    fireEvent.click(within(note).getByRole('button', { name: 'Remove' }));
    const said = await within(note).findByText('Removed. Restore brings it back.');
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(within(passages).getByRole('group', { name: KEPT })).toBe(note);
    expect(within(note).getByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Codes across interviews' })
      .querySelector('[data-matrix-interviews="codeId:code-quiet-verification"]')?.textContent).toBe('1');
  });
});

describe('where a cited turn is, with its place in the recording', () => {
  it('adds the recording offset to a citation of an imported turn that has one, and nothing to one that has none', async () => {
    renderAnalysis('mixed', 'editor', {
      mutate: (dataset) => {
        const comparison = dataset.comparisons[0];
        comparison.passages!.push({ id: 'p-44-2', interviewId: 'int-44', text: 'if I cannot, I did not learn it.', code: { codeId: 'code-boundary' } });
        comparison.sources.push({ interviewId: 'int-44', passageIds: ['p-44-2'] });
        comparison.reading.patterns[1].supporting.push('p-44-2');
        dataset.answers[0].result!.findings[0].challenging = [
          { interviewId: 'int-44', turnIndex: 2, quote: 'redo it cold the next morning' },
        ];
      },
    });

    const passages = await region('Passages across interviews');
    const marked = within(passages).getByRole('group', { name: /Passage in turn 2: “if I cannot, I did not learn it/ }).closest('li')!;
    fireEvent.click(within(marked).getByRole('button', { name: 't.2' }));
    expect(within(marked).getByText('Interview 44 · turn 2 · 14:32')).toBeTruthy();
    const conducted = within(passages).getByRole('group', { name: /Passage in turn 2: “My lab partner showed it to me/ }).closest('li')!;
    fireEvent.click(within(conducted).getByRole('button', { name: 't.2' }));
    expect(within(conducted).getByText('Interview 3 · turn 2')).toBeTruthy();

    const comparisons = screen.getByRole('region', { name: 'Comparisons' });
    fireEvent.click(within(comparisons).getByRole('button', { name: '44.t2' }));
    expect(within(comparisons).getByText('Interview 44 · turn 2 · 14:32')).toBeTruthy();
    expect(within(comparisons).getByText('When a worked solution looks right, what do you do next?')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const ask = await region('Ask about whole transcripts');
    fireEvent.click(within(ask).getByRole('button', { name: '44.t2' }));
    expect(within(ask).getByText('Interview 44 · turn 2 · 14:32')).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: '12.t4' }));
    expect(within(ask).getByText('Interview 12 · turn 4')).toBeTruthy();
  });
});

describe('a comparison across groups and under a lens', () => {
  function recording(replies: Array<Awaited<ReturnType<AnalysisPlacePort['requestCrossCase']>>> = []) {
    const calls: CrossCaseRequest[] = [];
    const wrapPort = (base: AnalysisPlacePort): AnalysisPlacePort => ({
      ...base,
      async requestCrossCase(input) {
        calls.push(input);
        return replies.shift() ?? base.requestCrossCase(input);
      },
    });
    return { calls, wrapPort };
  }
  const openComposer = (comparisons: HTMLElement) =>
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Get a new comparison' }));
  const run = (comparisons: HTMLElement) =>
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Run comparison' }));

  it('offers origin, version and participant link, says what each gives, and sends the groups with only their interviews', async () => {
    const { calls, wrapPort } = recording();
    renderAnalysis('mixed', 'owner', { wrapPort });
    const comparisons = await region('Comparisons');
    expect(within(comparisons).queryByRole('group', { name: 'Compare groups' })).toBeNull();
    openComposer(comparisons);
    const groups = within(comparisons).getByRole('group', { name: 'Compare groups' });
    expect(within(groups).getAllByRole('radio').map((radio) => radio.parentElement?.textContent)).toEqual([
      'No groups', 'Origin', 'Version', 'Participant link',
    ]);
    expect(within(groups).getByRole('radio', { name: 'No groups' })).toBeChecked();

    fireEvent.click(within(groups).getByRole('radio', { name: 'Origin' }));
    expect(comparisons.textContent).toContain('Conducted here: 4 interviews · Imported: 2 interviews');
    run(comparisons);
    await within(comparisons).findByText('Comparison queued.');
    expect(calls[0]).toMatchObject({
      interviewIds: ['int-3', 'int-12', 'int-28', 'int-41', 'int-44', 'int-45'],
      groups: [
        { id: 'conducted', label: 'Conducted here', interviewIds: ['int-3', 'int-12', 'int-28', 'int-41'] },
        { id: 'imported', label: 'Imported', interviewIds: ['int-44', 'int-45'] },
      ],
    });
    expect(calls[0]).not.toHaveProperty('readingModel');
    expect(calls[0]).not.toHaveProperty('model');
  });

  it('cuts at a version the researcher picks and leaves out the interviews that have none', async () => {
    const { calls, wrapPort } = recording();
    renderAnalysis('mixed', 'owner', {
      wrapPort,
      mutate: (dataset) => { dataset.interviews.find((entry) => entry.item.id === 'int-41')!.item.revision = 4; },
    });
    const comparisons = await region('Comparisons');
    openComposer(comparisons);
    fireEvent.click(within(comparisons).getByRole('radio', { name: 'Version' }));
    // The newest version with interviews is the cut first offered.
    const cut = within(comparisons).getByLabelText('From version') as HTMLSelectElement;
    expect([...cut.options].map((option) => option.value)).toEqual(['3', '4']);
    expect(cut.value).toBe('4');
    expect(comparisons.textContent).toContain('Before version 4: 3 interviews · From version 4: 1 interview');
    fireEvent.change(cut, { target: { value: '3' } });
    expect(comparisons.textContent).toContain('Before version 3: 2 interviews · From version 3: 2 interviews');
    expect(within(comparisons).getByText('2 interviews are in none of these groups and are left out.')).toBeTruthy();
    run(comparisons);
    await within(comparisons).findByText('Comparison queued.');
    expect(calls[0].interviewIds).toEqual(['int-3', 'int-12', 'int-28', 'int-41']);
    expect(calls[0].groups).toEqual([
      { id: 'before-3', label: 'Before version 3', interviewIds: ['int-3', 'int-12'] },
      { id: 'from-3', label: 'From version 3', interviewIds: ['int-28', 'int-41'] },
    ]);
  });

  it('filters AnalysisPlace version cohorts using listRevisions interviewChanged flags and falls back non-blockingly when unavailable', async () => {
    renderAnalysis('mixed', 'owner', {
      mutate: (dataset) => {
        dataset.interviews.find((entry) => entry.item.id === 'int-3')!.item.revision = 1;
        dataset.interviews.find((entry) => entry.item.id === 'int-12')!.item.revision = 2;
        dataset.interviews.find((entry) => entry.item.id === 'int-28')!.item.revision = 3;
        dataset.interviews.find((entry) => entry.item.id === 'int-41')!.item.revision = 4;
      },
      wrapPort: (base) => ({
        ...base,
        async listRevisions() {
          return {
            status: 'revisions',
            revisions: [
              { revision: 4, createdAt: 4, createdBy: { by: 'person-ana' }, interviews: 1, inProgress: 0, interviewChanged: false, consentChanged: false },
              { revision: 3, createdAt: 3, createdBy: { by: 'person-ana' }, interviews: 1, inProgress: 0, interviewChanged: true, consentChanged: false },
              { revision: 2, createdAt: 2, createdBy: { by: 'person-ana' }, interviews: 1, inProgress: 0, interviewChanged: false, consentChanged: false },
              { revision: 1, createdAt: 1, createdBy: { by: 'person-ana' }, interviews: 1, inProgress: 0, interviewChanged: true, consentChanged: true },
            ],
            people: [],
          };
        },
      }),
    });
    const comparisons = await region('Comparisons');
    openComposer(comparisons);
    fireEvent.click(within(comparisons).getByRole('radio', { name: 'Version' }));
    // Only version 3 changed the interview protocol (versions 2 and 4 were codebook saves), so no selector is needed and it cuts cleanly at 3.
    expect(within(comparisons).queryByLabelText('From version')).toBeNull();
    expect(comparisons.textContent).toContain('Before version 3: 2 interviews · From version 3: 2 interviews');
  });

  it('loads AnalysisPlace cleanly when listRevisions is unavailable', async () => {
    renderAnalysis('mixed', 'owner', {
      wrapPort: (base) => ({
        ...base,
        async listRevisions() {
          return { status: 'unavailable' };
        },
      }),
    });
    const comparisons = await region('Comparisons');
    openComposer(comparisons);
    fireEvent.click(within(comparisons).getByRole('radio', { name: 'Version' }));
    expect(comparisons.textContent).toContain('Before version 3: 2 interviews · From version 3: 2 interviews');
  });

  it('reads only what the lens’s model read or a person stands behind, and names that model as the readings to use', async () => {
    const { calls, wrapPort } = recording();
    renderAnalysis('mixed', 'owner', { wrapPort });
    const comparisons = await region('Comparisons');
    openComposer(comparisons);
    chooseLens(CLAUDE);
    expect(comparisons.textContent).toContain(
      `A new comparison reads passages from readings by ${CLAUDE}, suggestions a person kept and people’s marks: 4 of 6 interviews have any.`,
    );
    // Interview 44 was read by the other model but holds a passage Ana marked; 41 and 45 hold nothing under this lens.
    fireEvent.click(within(comparisons).getByRole('radio', { name: 'Origin' }));
    expect(comparisons.textContent).toContain('Conducted here: 3 interviews · Imported: 1 interview');
    fireEvent.click(within(comparisons).getByRole('radio', { name: 'Participant link' }));
    expect(comparisons.textContent).toContain('Seminar group A: 2 interviews · Seminar group B: 1 interview');
    expect(within(comparisons).getByText('1 interview is in none of these groups and is left out.')).toBeTruthy();
    run(comparisons);
    await within(comparisons).findByText('Comparison queued.');
    expect(calls[0]).toMatchObject({
      interviewIds: ['int-3', 'int-12', 'int-28'],
      readingModel: CLAUDE_READER,
      groups: [
        { id: SEMINAR_A.id, label: 'Seminar group A', interviewIds: ['int-3', 'int-12'] },
        { id: SEMINAR_B.id, label: 'Seminar group B', interviewIds: ['int-28'] },
      ],
    });
  });

  it('keeps one request key across a retry of the same comparison and takes a new one when its groups, lens, model or thinking effort change', async () => {
    const ambiguous = { status: 'ambiguous' } as const;
    const { calls, wrapPort } = recording([
      ambiguous,
      ambiguous,
      ambiguous,
      ambiguous,
      ambiguous,
      ambiguous,
      ambiguous,
    ]);
    const { dataset } = renderAnalysis('mixed', 'owner', { wrapPort });
    const studyModel = dataset.found.current.protocol.models.crossCase;
    const comparisons = await region('Comparisons');
    openComposer(comparisons);
    const again = async () => {
      const before = calls.length;
      run(comparisons);
      await waitFor(() => expect(calls).toHaveLength(before + 1));
      await within(comparisons).findByText('Could not confirm whether that change was saved.');
    };

    await again();
    await again();
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);

    fireEvent.click(within(comparisons).getByRole('radio', { name: 'Origin' }));
    await again();
    chooseLens(GEMINI);
    await again();

    // 1-click contrasting thinking effort on the study's own model passes `{ provider, model, effort: 'high' }` and rotates idempotencyKey!
    const effortSelect = document.getElementById('comparison-lens-effort') as HTMLSelectElement;
    expect(effortSelect).toBe(within(comparisons).getByLabelText('Thinking'));
    fireEvent.change(effortSelect, { target: { value: 'high' } });
    await again();

    // 1-click contrasting model via ModelEffortField (`#comparison-lens-model`) passes `{ provider, model, effort }`!
    const other = PROVIDER_MODELS.openai[0];
    const modelSelect = document.getElementById('comparison-lens-model') as HTMLSelectElement;
    expect(modelSelect).toBe(within(comparisons).getByLabelText('Comparison model'));
    fireEvent.change(modelSelect, { target: { value: `openai\u0000${other.id}` } });
    await again();

    // Returning to the study's configured model & effort omits the `model` override cleanly.
    fireEvent.change(modelSelect, { target: { value: `${studyModel.provider}\u0000${studyModel.model}` } });
    fireEvent.change(effortSelect, { target: { value: studyModel.effort ?? 'medium' } });
    await again();

    expect(calls[3]).toMatchObject({ readingModel: GEMINI_READER });
    expect(calls[3]).not.toHaveProperty('model');
    expect(calls[4]).toMatchObject({
      readingModel: GEMINI_READER,
      model: { provider: studyModel.provider, model: studyModel.model, effort: 'high' },
    });
    expect(calls[5]).toMatchObject({
      readingModel: GEMINI_READER,
      model: { provider: 'openai', model: other.id, effort: 'high' },
    });
    expect(calls[6]).toMatchObject({ readingModel: GEMINI_READER });
    expect(calls[6]).not.toHaveProperty('model');
    expect(new Set([calls[0].idempotencyKey, calls[2].idempotencyKey, calls[3].idempotencyKey, calls[4].idempotencyKey, calls[5].idempotencyKey]).size).toBe(5);
  });

  it('names the interviews the chosen model has not read when the store refuses the comparison for them', async () => {
    const { wrapPort } = recording([{ status: 'unread-by-model', interviewIds: ['int-41', 'int-28', 'int-gone'] }]);
    renderAnalysis('mixed', 'owner', { wrapPort });
    const comparisons = await region('Comparisons');
    openComposer(comparisons);
    chooseLens(GEMINI);
    run(comparisons);
    const said = await within(comparisons).findByText(
      'Interview 28, Interview 41 have no reading by this model yet, so no comparison was started.',
    );
    await waitFor(() => expect(document.activeElement).toBe(said));
  });

  it('says on a saved comparison which model was asked, whose readings it read, its groups, and each finding’s counts group by group', async () => {
    renderAnalysis('mixed', 'reader');
    const comparisons = await region('Comparisons');
    expect(comparisons.textContent).toContain(`Requested as ${CLAUDE}`);
    expect(comparisons.textContent).toContain(`Readings by ${CLAUDE}`);
    expect(within(comparisons).getByText('Groups compared').parentElement?.textContent)
      .toBe('Groups comparedSeminar group A: 2 interviews · Seminar group B: 2 interviews');
    // Both findings rest on group A alone; the first is challenged from group B, whose other interview gave no passage.
    expect(within(comparisons).getAllByText(
      'Seminar group A: supporting passages from 2 of 2 interviews · challenging passages from 0 · no passage cited from 0',
    )).toHaveLength(2);
    expect(within(comparisons).getByText(
      'Seminar group B: supporting passages from 0 of 2 interviews · challenging passages from 1 · no passage cited from 1',
    )).toBeTruthy();
    expect(within(comparisons).getByText(
      'Seminar group B: supporting passages from 0 of 2 interviews · challenging passages from 0 · no passage cited from 2',
    )).toBeTruthy();
    // Someone who can only read is offered nothing to run.
    expect(within(comparisons).queryByRole('group', { name: 'Compare groups' })).toBeNull();
    expect(within(comparisons).queryByLabelText('Comparison model')).toBeNull();
  });
});

describe('a question about whole transcripts across groups', () => {
  async function openAsk(wrapPort: (base: AnalysisPlacePort) => AnalysisPlacePort) {
    renderAnalysis('mixed', 'owner', { wrapPort });
    await region('Codes');
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    return region('Ask about whole transcripts');
  }
  const askIt = (ask: HTMLElement, question: string) => {
    fireEvent.change(within(ask).getByLabelText('Question'), { target: { value: question } });
    fireEvent.click(within(ask).getByRole('button', { name: 'Ask transcripts' }));
  };

  it('sends the groups with the interviews they divide and shows them on the saved answer', async () => {
    const calls: AskRequest[] = [];
    const ask = await openAsk((base) => ({
      ...base,
      askQuestion: (input) => { calls.push(input); return base.askQuestion(input); },
    }));
    const groups = within(ask).getByRole('group', { name: 'Compare groups' });
    expect(within(groups).getAllByRole('radio').map((radio) => radio.parentElement?.textContent)).toEqual([
      'No groups', 'Origin', 'Version', 'Participant link',
    ]);
    fireEvent.click(within(groups).getByRole('radio', { name: 'Origin' }));
    expect(ask.textContent).toContain('Conducted here: 4 interviews · Imported: 2 interviews');
    askIt(ask, 'How does checking differ between the two?');
    await within(ask).findByText('Answer saved.');
    expect(calls[0]).toMatchObject({
      question: 'How does checking differ between the two?',
      interviewIds: ['int-3', 'int-12', 'int-28', 'int-41', 'int-44', 'int-45'],
      groups: [
        { id: 'conducted', label: 'Conducted here', interviewIds: ['int-3', 'int-12', 'int-28', 'int-41'] },
        { id: 'imported', label: 'Imported', interviewIds: ['int-44', 'int-45'] },
      ],
    });
    const saved = within(ask).getByRole('heading', { name: 'How does checking differ between the two?' }).closest('li')!;
    expect(within(saved).getByText('Asked across groups').parentElement?.textContent)
      .toBe('Asked across groupsConducted here: 4 interviews · Imported: 2 interviews');
    // An answer asked without groups says nothing about groups.
    const earlier = within(ask).getByRole('heading', { name: 'When do participants mention tutors, lab partners or classmates?' }).closest('li')!;
    expect(within(earlier).queryByText('Asked across groups')).toBeNull();
  });

  it('keeps one request key for a question asked again as it was, and takes a new one when the groups change', async () => {
    const calls: AskRequest[] = [];
    const ask = await openAsk((base) => ({
      ...base,
      askQuestion: async (input) => { calls.push(input); return { status: 'unavailable' }; },
    }));
    const again = async () => {
      const before = calls.length;
      fireEvent.click(within(ask).getByRole('button', { name: 'Ask transcripts' }));
      await waitFor(() => expect(calls).toHaveLength(before + 1));
      await within(ask).findByText('Could not reach the study store. Try again.');
    };
    fireEvent.change(within(ask).getByLabelText('Question'), { target: { value: 'What changed?' } });
    await again();
    await again();
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
    expect(calls[0]).not.toHaveProperty('groups');
    expect(calls[0]).not.toHaveProperty('interviewIds');

    fireEvent.click(within(ask).getByRole('radio', { name: 'Version' }));
    expect(within(ask).getByText('4 of 6 interviews')).toBeTruthy();
    await again();
    await again();
    expect(calls[2].idempotencyKey).not.toBe(calls[0].idempotencyKey);
    expect(calls[3].idempotencyKey).toBe(calls[2].idempotencyKey);
    expect(calls[2]).toMatchObject({
      interviewIds: ['int-3', 'int-12', 'int-28', 'int-41'],
      groups: [
        { id: 'before-3', label: 'Before version 3', interviewIds: ['int-3', 'int-12'] },
        { id: 'from-3', label: 'From version 3', interviewIds: ['int-28', 'int-41'] },
      ],
    });

    fireEvent.click(within(ask).getByRole('radio', { name: 'Participant link' }));
    await again();
    expect(new Set(calls.map((call) => call.idempotencyKey)).size).toBe(3);
    expect(calls[4].groups?.map((group) => group.label)).toEqual(['Seminar group A', 'Seminar group B']);
  });

  it('withdraws a way of grouping once the interviews chosen no longer divide by it', async () => {
    const ask = await openAsk((base) => base);
    fireEvent.click(within(ask).getByRole('radio', { name: 'Origin' }));
    fireEvent.click(within(ask).getByRole('button', { name: 'Choose interviews' }));
    fireEvent.click(within(ask).getByRole('checkbox', { name: 'Interview 44' }));
    expect(ask.textContent).toContain('Conducted here: 4 interviews · Imported: 1 interview');
    fireEvent.click(within(ask).getByRole('checkbox', { name: 'Interview 45' }));
    expect(within(ask).queryByRole('radio', { name: 'Origin' })).toBeNull();
    expect(within(ask).getByRole('radio', { name: 'No groups' })).toBeChecked();
    expect(within(ask).getByText('4 of 6 interviews')).toBeTruthy();
  });

  it('clears a stale version cut cleanly when the interview carrying that version is unchecked', async () => {
    const calls: AskRequest[] = [];
    renderAnalysis('mixed', 'owner', {
      mutate: (dataset) => {
        // Versions present: 1 (int-3), 2 (int-12), 3 (int-28), 4 (int-41) -> cuts [2, 3, 4].
        dataset.interviews.find((entry) => entry.item.id === 'int-3')!.item.revision = 1;
        dataset.interviews.find((entry) => entry.item.id === 'int-12')!.item.revision = 2;
        dataset.interviews.find((entry) => entry.item.id === 'int-28')!.item.revision = 3;
        dataset.interviews.find((entry) => entry.item.id === 'int-41')!.item.revision = 4;
      },
      wrapPort: (base) => ({
        ...base,
        askQuestion: (input) => { calls.push(input); return base.askQuestion(input); },
      }),
    });
    await region('Codes');
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const ask = await region('Ask about whole transcripts');
    fireEvent.click(within(ask).getByRole('radio', { name: 'Version' }));
    const cut = within(ask).getByLabelText('From version') as HTMLSelectElement;
    fireEvent.change(cut, { target: { value: '3' } });
    expect(cut.value).toBe('3');

    // Deselect Interview 28 (the only version-3 interview): cut 3 disappears, resets to No groups, and submits ungrouped.
    fireEvent.click(within(ask).getByRole('button', { name: 'Choose interviews' }));
    fireEvent.click(within(ask).getByRole('checkbox', { name: 'Interview 28' }));
    expect(within(ask).queryByLabelText('From version')).toBeNull();
    expect(within(ask).getByRole('radio', { name: 'No groups' })).toBeChecked();
    askIt(ask, 'How do remaining interviews compare?');
    await within(ask).findByText('Answer saved.');
    expect(calls[0]).not.toHaveProperty('groups');
    expect(calls[0].interviewIds).toEqual(['int-3', 'int-12', 'int-41', 'int-44', 'int-45']);
  });
});
