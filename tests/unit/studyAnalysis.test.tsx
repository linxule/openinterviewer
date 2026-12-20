import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ANA,
  BEN,
  buildDataset,
  frameFor,
  ROLES,
  type As,
  type Fixture,
  type SyntheticAnalysisDataset,
} from '@/app/dev/analysis/fixtures';
import { createMemoryAnalysisPort } from '@/app/dev/analysis/memoryPort';
import { AnalysisPlace, type AnalysisPlacePort } from '@/components/studyAnalysis';
import type { Person } from '@/lib/people/types';
import { buildFollowupFromPatternPrompt, followupProtocol } from '@/lib/prompts/reading';

function renderAnalysis(
  fixture: Fixture = 'day60',
  as: As = 'editor',
  options: {
    mutate?: (dataset: SyntheticAnalysisDataset) => void;
    wrapPort?: (port: AnalysisPlacePort, dataset: SyntheticAnalysisDataset) => AnalysisPlacePort;
    onRefreshStudy?: () => void;
  } = {},
) {
  const dataset = buildDataset(fixture);
  options.mutate?.(dataset);
  const controller = createMemoryAnalysisPort(dataset, { person: ROLES[as].me, role: ROLES[as].role });
  const port = options.wrapPort ? options.wrapPort(controller.port, dataset) : controller.port;
  const frame = frameFor(dataset, as);
  const utils = render(
    <AnalysisPlace
      frame={frame}
      person={ROLES[as].me}
      found={dataset.found}
      projectId={dataset.projectId}
      port={port}
      interviewsHref="/studies/study-classroom-spring/interviews"
      onRefreshStudy={options.onRefreshStudy}
    />,
  );
  return { ...utils, dataset, controller };
}

describe('6.0 Analysis place UI', () => {
  it('renders codebook with addedBy names, matches computed matrix counts, and contains no "yours" tally', async () => {
    const { container } = renderAnalysis('day60', 'editor');
    await screen.findByRole('region', { name: 'Codes' });

    const codesRegion = screen.getByRole('region', { name: 'Codes' });
    const modeSwitcher = screen.getByRole('group', { name: 'Across interviews' });
    const comparisonsRegion = screen.getByRole('region', { name: 'Comparisons' });
    // Mode switcher and active across-interview workspace sit near the top of AnalysisPlace, before Codes and Matrix!
    expect(modeSwitcher.compareDocumentPosition(comparisonsRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(comparisonsRegion.compareDocumentPosition(codesRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Folded by default when the matrix is rendered below it, with codebook + proposed summary.
    expect(within(codesRegion).getByText('3 codes in the codebook · 1 proposed by a reading.')).toBeTruthy();
    expect(within(codesRegion).queryByText('Origin of use')).toBeNull();
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Show Codes' }));

    expect(within(codesRegion).getByText('Origin of use')).toBeTruthy();
    expect(within(codesRegion).getAllByText('added by Ana Silva').length).toBeGreaterThanOrEqual(2);
    expect(within(codesRegion).getByText('added by Ben Okafor')).toBeTruthy();
    expect(within(codesRegion).getByRole('heading', { level: 3, name: 'Proposed by a reading' })).toBeTruthy();
    expect(within(codesRegion).getByText('Peer checking')).toBeTruthy();

    // Matrix counts match effective passages across the 4 interviews:
    // code-origin -> Interview 3 (1), Interview 12 (1) => 2 interviews
    // code-quiet-verification -> Interview 3 (1) => 1 interview
    // code-boundary -> Interview 12 (1) => 1 interview
    // proposed:Peer checking -> Interview 28 (1) => 1 interview
    const matrixRegion = screen.getByRole('region', { name: 'Codes across interviews' });
    expect(matrixRegion.querySelector('[data-matrix-interviews="codeId:code-origin"]')?.textContent).toBe('2');
    expect(matrixRegion.querySelector('[data-matrix-interviews="codeId:code-quiet-verification"]')?.textContent).toBe('1');
    expect(matrixRegion.querySelector('[data-matrix-interviews="codeId:code-boundary"]')?.textContent).toBe('1');
    expect(matrixRegion.querySelector('[data-matrix-interviews="proposed:Peer checking"]')?.textContent).toBe('1');
    const cellBtn = within(matrixRegion).getByRole('button', { name: 'Origin of use, Interview 3: 1 passage' });
    expect(cellBtn).toBeTruthy();
    expect(cellBtn).toHaveAttribute('data-cell', '');
    expect(within(matrixRegion).getByText('Origin of use, Interview 41: 0 passages')).toBeTruthy();
    const rowBtn = within(matrixRegion).getByRole('button', { name: 'Origin of use' });
    expect(cellBtn).toHaveAttribute('aria-pressed', 'false');

    // The passages in view are said by which button is pressed: one at a time, row or cell.
    fireEvent.click(rowBtn);
    expect(rowBtn).toHaveAttribute('aria-pressed', 'true');
    // Clicking a matrix cell moves focus to the visible Passages h2 (never sr-only) both on first selection and when already selected.
    fireEvent.click(cellBtn);
    expect(cellBtn).toHaveAttribute('aria-pressed', 'true');
    expect(rowBtn).toHaveAttribute('aria-pressed', 'false');
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.classList.contains('sr-only')).toBe(false);
    expect(document.activeElement?.textContent).toBe('Passages across interviews');
    cellBtn.focus();
    fireEvent.click(cellBtn);
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toBe('Passages across interviews');

    // Ruling 22 #13: never show a "yours" tally; study memos heading matches Overview vocabulary.
    expect(container.textContent?.toLowerCase()).not.toContain('yours');
    expect(screen.getByRole('region', { name: 'Memos on this study' })).toBeTruthy();
  });

  it('adds a new code to the codebook and moves focus to the visible outcome via useFocusNext without duplicate live announcement', async () => {
    const { container } = renderAnalysis('day60', 'editor');
    const codesRegion = await screen.findByRole('region', { name: 'Codes' });

    const openBtn = within(codesRegion).getByRole('button', { name: 'Add a code' });
    const editProtocolLink = within(codesRegion).getByRole('link', { name: 'Edit analysis protocol' });
    expect(editProtocolLink).toHaveAttribute('href', '/studies/study-classroom-spring/analysis-protocol#codebook');
    fireEvent.click(openBtn);

    const nameInput = within(codesRegion).getByLabelText('Code name');
    expect(document.activeElement).toBe(nameInput);

    fireEvent.change(nameInput, { target: { value: 'Bench notebook first' } });
    fireEvent.change(within(codesRegion).getByLabelText('Definition'), {
      target: { value: 'Drafting from lab notes before opening any model.' },
    });
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add code' }));

    const outcome = await within(codesRegion).findByText('Added “Bench notebook first” to the codebook.');
    expect(within(codesRegion).getByText('Bench notebook first')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(outcome);
    });
    expect(container.querySelector('[aria-live="polite"]')?.textContent ?? '').not.toContain(
      'Added “Bench notebook first” to the codebook.',
    );
  });

  it('shows who changed a passage first when two people correct the same passage concurrently', async () => {
    const { dataset } = renderAnalysis('day60', 'editor');
    const passagesRegion = await screen.findByRole('region', { name: 'Passages across interviews' });

    // Ana changes p-12-1 on the server after Ben loaded the page (advancing version from 0 to 1).
    dataset.decisions.push({
      target: { kind: 'passage', passageId: 'p-12-1' },
      change: { kind: 'exclude' },
      version: 1,
      by: ANA.id,
      at: Date.now(),
    });

    // Ben clicks Keep on p-12-1 (which was still version 0 in Ben's loaded view).
    const note = within(passagesRegion).getByRole('group', {
      name: /Passage in turn 2: “my mentor handed me a prompt sheet/,
    });
    fireEvent.click(within(note).getByRole('button', { name: 'Keep' }));

    await within(note).findByText('Ana Silva changed this passage a moment ago. It is shown as they left it.');
    expect(within(note).getByText('Removed by Ana Silva')).toBeTruthy();
  });

  it('opens inline citations with the interviewer question, preserves comparison snapshots after later edits, and reports deleted interviews', async () => {
    const { unmount } = renderAnalysis('day60', 'editor');
    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });

    // Agreed count sentence with supporting, challenging and no passage cited!
    expect(
      within(comparisons).getByText(
        'Supporting passages from 2 of 4 interviews · challenging passages from 1 · no passage cited from 1',
      ),
    ).toBeTruthy();

    // Open inline citation on pattern 1 -> shows interviewer question and exact words.
    fireEvent.click(within(comparisons).getAllByRole('button', { name: '3.t4' })[0]);
    expect(within(comparisons).getByText('What did you do with what it gave you?')).toBeTruthy();
    expect(within(comparisons).getByText('Interview 3 · turn 4')).toBeTruthy();

    // Remove p-12-1 in Passages across interviews, then unfold "Passages this comparison read": snapshot keeps p-12-1!
    const passagesRegion = screen.getByRole('region', { name: 'Passages across interviews' });
    const note = within(passagesRegion).getByRole('group', {
      name: /Passage in turn 2: “my mentor handed me a prompt sheet/,
    });
    fireEvent.click(within(note).getByRole('button', { name: 'Remove' }));
    await within(note).findByText('Removed by Ben Okafor');

    fireEvent.click(within(comparisons).getByRole('button', { name: 'Show Passages this comparison read' }));
    const snapshot = screen.getByRole('region', { name: 'Passages this comparison read' });
    // Un-nested inside Comparisons: uses h3 rather than a nested Section h2.
    expect(within(snapshot).getByRole('heading', { level: 3, name: 'Passages this comparison read' })).toBeTruthy();
    expect(within(snapshot).getByText(/my mentor handed me a prompt sheet from last term/)).toBeTruthy();

    unmount();

    // Deleted-interview fixture shows exact sentence!
    renderAnalysis('deleted', 'editor');
    const deletedComp = await screen.findByRole('region', { name: 'Comparisons' });
    expect(within(deletedComp).getByText('1 interview was deleted after this comparison.')).toBeTruthy();
  });

  it('starts a follow-up study beside a comparison finding and switches cleanly to Ask about whole transcripts', async () => {
    const { controller, dataset } = renderAnalysis('day60', 'owner');
    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });

    const followupButtons = within(comparisons).getAllByRole('button', { name: 'Start a follow-up study' });
    fireEvent.click(followupButtons[0]);

    const nameInput = await within(comparisons).findByLabelText('Study name');
    expect(document.activeElement).toBe(nameInput);

    fireEvent.click(within(comparisons).getByRole('button', { name: 'Create follow-up study' }));
    await within(comparisons).findByText(/Created follow-up study/);
    const openFollowup = within(comparisons).getByRole('link', { name: 'Open follow-up study' });
    expect(openFollowup.getAttribute('href')).toMatch(/^\/studies\/[^/]+\/interview-protocol$/);

    expect(controller.savedProtocols).toHaveLength(1);
    const saved = controller.savedProtocols[0];
    expect(saved.projectId).toBe(dataset.projectId);
    expect(saved.protocol.parentStudyId).toBe(dataset.found.study.id);
    expect('parentStudyName' in saved.protocol).toBe(false);
    expect('generatedFrom' in saved.protocol).toBe(false);

    // Switch Choice to "Ask about whole transcripts"
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const askRegion = await screen.findByRole('region', { name: 'Ask about whole transcripts' });
    expect(within(askRegion).getByText('When do participants mention tutors, lab partners or classmates?')).toBeTruthy();

    fireEvent.change(within(askRegion).getByLabelText('Question'), {
      target: { value: 'How do students verify equations?' },
    });
    fireEvent.click(within(askRegion).getByRole('button', { name: 'Ask transcripts' }));
    await within(askRegion).findByText('How do students verify equations?');
  });

  it('enforces role-by-absence for Can read: shows saved comparisons and Ask answers with zero write or paid controls', async () => {
    renderAnalysis('day60', 'reader');
    await screen.findByRole('region', { name: 'Codes' });

    expect(screen.getByText(/You can read this project/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Edit analysis protocol' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to codebook' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run comparison' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get a new comparison' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start a follow-up study' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a memo' })).toBeNull();

    // Switch to Ask about whole transcripts: saved answer shows, question box & paid button are absent!
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const askRegion = await screen.findByRole('region', { name: 'Ask about whole transcripts' });
    expect(within(askRegion).getByText('When do participants mention tutors, lab partners or classmates?')).toBeTruthy();
    expect(within(askRegion).queryByLabelText('Question')).toBeNull();
    expect(within(askRegion).queryByRole('button', { name: 'Ask transcripts' })).toBeNull();
  });

  it('renders unlocated quotes in sans-serif with "Not found in the transcript" and never underlines or fabricates Interview 1 in Comparisons or Ask', async () => {
    renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        // 1. Unlocated model passage on Interview 12 (span: null) + passage from a deleted interview (int-999).
        const int12 = dataset.interviews.find((i) => i.item.id === 'int-12')!;
        int12.passages.push({
          id: 'p-12-unlocated',
          interviewId: 'int-12',
          source: 'reading',
          readingId: 'rd-12-1',
          span: null,
          text: 'Paraphrased words that do not occur verbatim in turn two.',
          code: { codeId: 'code-origin' },
          modelReason: 'Model paraphrased instead of quoting verbatim.',
        });
        const comp = dataset.comparisons[0];
        comp.passages = [
          ...(comp.passages ?? []),
          {
            id: 'p-12-unlocated',
            interviewId: 'int-12',
            text: 'Paraphrased words that do not occur verbatim in turn two.',
            code: { codeId: 'code-origin' },
          },
          {
            id: 'p-deleted-999',
            interviewId: 'int-999',
            text: 'Quote saved before Interview 999 was deleted.',
            code: null,
          },
        ];
        comp.sources.push({ interviewId: 'int-999', passageIds: ['p-deleted-999'] });
        comp.reading.patterns[0].supporting.push('p-12-unlocated', 'p-deleted-999');

        // 2. Ask answer with 1 verified quote, 1 hallucinated quote on Interview 3, and 1 quote on deleted int-999.
        dataset.answers[0].result!.findings[0].challenging = [
          {
            interviewId: 'int-3',
            turnIndex: 2,
            quote: 'Hallucinated sentence absent from Interview 3.',
          },
        ];
        dataset.answers[0].result!.findings[0].uncertain = [
          {
            interviewId: 'int-999',
            turnIndex: 2,
            quote: 'Quote referencing an interview no longer in the study.',
          },
        ];
      },
    });

    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });
    expect(within(comparisons).getByText('Interview 12 · Not found in the transcript')).toBeTruthy();
    const unlocatedComparisonQuote = within(comparisons).getByText(
      '“Paraphrased words that do not occur verbatim in turn two.”',
    );
    expect(unlocatedComparisonQuote.closest('.font-serif')).toBeNull();
    expect(unlocatedComparisonQuote.closest('button')).toBeNull();
    expect(within(comparisons).queryByText(/Interview 1\b/)).toBeNull();

    fireEvent.click(within(comparisons).getByRole('button', { name: 'Show Passages this comparison read' }));
    const snapshot = screen.getByRole('region', { name: 'Passages this comparison read' });
    expect(within(snapshot).getByText('Deleted interview')).toBeTruthy();
    expect(within(snapshot).getByText('Its interview has been deleted')).toBeTruthy();
    const deletedSnapQuote = within(snapshot).getByText('“Quote saved before Interview 999 was deleted.”');
    expect(deletedSnapQuote.closest('.font-serif')).toBeNull();
    expect(within(snapshot).queryByText(/Interview 1\b/)).toBeNull();

    // Switch to Ask about whole transcripts and verify render-time resolveEvidenceRef!
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const askRegion = await screen.findByRole('region', { name: 'Ask about whole transcripts' });

    // Verified quote on Interview 12 turn 4 renders a <Citation> with preceding interviewer question.
    const verifiedBtn = within(askRegion).getByRole('button', { name: '12.t4' });
    fireEvent.click(verifiedBtn);
    expect(within(askRegion).getByText('Is there anything you never put into it?')).toBeTruthy();
    expect(
      within(askRegion).getByText('If it sounds polished in a way that is not mine, my tutor hears it immediately.'),
    ).toBeTruthy();

    // A quote the transcript lacks says "Not found"; one whose interview is gone says so. Neither is a <Citation>.
    expect(within(askRegion).queryByRole('button', { name: '3.t2' })).toBeNull();
    expect(within(askRegion).queryByRole('button', { name: '1.t2' })).toBeNull();
    expect(within(askRegion).getByText('Interview 3 · Not found in the transcript')).toBeTruthy();
    expect(within(askRegion).getByText('Its interview has been deleted')).toBeTruthy();
    const hallucinatedNode = within(askRegion).getByText('“Hallucinated sentence absent from Interview 3.”');
    expect(hallucinatedNode.closest('.font-serif')).toBeNull();
    expect(hallucinatedNode.closest('button')).toBeNull();
    expect(within(askRegion).queryByText(/Interview 1\b/)).toBeNull();
  });

  it('hides historical failed comparison runs older than a completed comparison, shows newer failures, and avoids duplicate Facts items', async () => {
    const { unmount } = renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        const completedAt = dataset.comparisons[0].completedAt!;
        dataset.comparisons[0].execution = null;
        dataset.comparisonRuns = [
          {
            runId: 'run-old-failed',
            specRevision: 2,
            state: 'failed',
            allocatedAt: completedAt - 60_000,
          },
        ];
      },
    });

    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });
    expect(within(comparisons).queryByText('The last comparison failed before it could be saved.')).toBeNull();
    expect(within(comparisons).getByText('Codebook from version 3').parentElement?.textContent).toBe(
      'Codebook from version 3 · 4 interviews read',
    );
    unmount();

    renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        const completedAt = dataset.comparisons[0].completedAt!;
        dataset.comparisonRuns = [
          {
            runId: 'run-newer-failed',
            specRevision: 3,
            state: 'failed',
            allocatedAt: completedAt + 60_000,
          },
        ];
      },
    });
    const newerComparisons = await screen.findByRole('region', { name: 'Comparisons' });
    expect(within(newerComparisons).getByText('The last comparison failed before it could be saved.')).toBeTruthy();
    // Auto-opens the comparison composer when a newer run failed so the researcher can retry right away.
    expect(within(newerComparisons).getByLabelText('Comparison model')).toBeTruthy();
    expect(within(newerComparisons).getByRole('button', { name: 'Run comparison' })).toBeTruthy();
  });

  it('refreshes study shell on added codes, merges collaborator people on existing codes, and pages listInterviews across cursors', async () => {
    const ELENA: Person = {
      id: 'person-elena',
      email: 'elena.rostova@uni.edu',
      name: 'Elena Rostova',
      installationOwner: false,
    };
    const onRefreshStudy = vi.fn();
    let listCalls = 0;

    renderAnalysis('day60', 'editor', {
      onRefreshStudy,
      wrapPort: (base, dataset) => ({
        ...base,
        async listInterviews({ studyId, cursor }) {
          if (studyId !== dataset.found.study.id) return { status: 'not-found' };
          listCalls += 1;
          const items = dataset.interviews.map((i) => i.item);
          if (!cursor) {
            return { status: 'interviews', interviews: items.slice(0, 2), nextCursor: 'page-2' };
          }
          return { status: 'interviews', interviews: items.slice(2) };
        },
        async addCode(input) {
          if (input.label === 'Collaborator code') {
            return {
              status: 'exists',
              code: { id: 'code-collab', label: 'Collaborator code', addedBy: ELENA.id },
              people: [ELENA],
            };
          }
          return base.addCode(input);
        },
      }),
    });

    const codesRegion = await screen.findByRole('region', { name: 'Codes' });
    expect(listCalls).toBe(2);
    const matrixRegion = screen.getByRole('region', { name: 'Codes across interviews' });
    expect(within(matrixRegion).getByRole('columnheader', { name: 'Interview 41' })).toBeTruthy();

    // 1. Adding a brand-new code triggers onRefreshStudy() so Protocol sees the incremented revision.
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add a code' }));
    fireEvent.change(within(codesRegion).getByLabelText('Code name'), { target: { value: 'Fresh code' } });
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add code' }));
    await within(codesRegion).findByText('Added “Fresh code” to the codebook.');
    expect(onRefreshStudy).toHaveBeenCalledTimes(1);

    // 2. Adding a label that a collaborator just created ('exists') merges reply.people without redundant refresh.
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add a code' }));
    fireEvent.change(within(codesRegion).getByLabelText('Code name'), { target: { value: 'Collaborator code' } });
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add code' }));
    await within(codesRegion).findByText('“Collaborator code” is already in the codebook.');
    expect(within(codesRegion).getByText('added by Elena Rostova')).toBeTruthy();
    expect(onRefreshStudy).toHaveBeenCalledTimes(1);
  });

  it('focuses visible per-pattern outcomes on Keep/Edit/Remove and retains idempotent identities on follow-up draft and creation retries', async () => {
    const draftCalls: Array<{ idempotencyKey: string; patternId: string }> = [];
    const saveCalls: Array<{ studyId: string; idempotencyKey: string; name: string }> = [];
    let draftAttempt = 0;
    let saveAttempt = 0;

    const { container } = renderAnalysis('day60', 'owner', {
      wrapPort: (base) => ({
        ...base,
        async draftFollowup(input) {
          draftAttempt += 1;
          draftCalls.push({ idempotencyKey: input.idempotencyKey, patternId: input.patternId });
          if (draftAttempt === 1) return { status: 'unavailable' };
          return base.draftFollowup(input);
        },
        async saveRevision(input) {
          saveAttempt += 1;
          saveCalls.push({ studyId: input.studyId, idempotencyKey: input.idempotencyKey, name: input.protocol.name });
          if (saveAttempt === 1) return { status: 'ambiguous' };
          return base.saveRevision(input);
        },
      }),
    });

    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });

    // Patterns start unaccepted ("Suggested"): clicking Keep removes Keep button and focuses <Outcome> "Finding kept."
    expect(within(comparisons).getAllByText('Suggested').length).toBeGreaterThanOrEqual(1);
    expect(within(comparisons).queryByText('Suggested finding')).toBeNull();
    const keepButtons = within(comparisons).getAllByRole('button', { name: 'Keep' });
    fireEvent.click(keepButtons[0]);
    const keptOutcome = await within(comparisons).findByText('Finding kept.');
    expect(keptOutcome).toHaveAttribute('data-outcome', 'done');
    await waitFor(() => expect(document.activeElement).toBe(keptOutcome));
    expect(container.querySelector('[aria-live="polite"]')?.textContent ?? '').not.toContain('Finding kept.');

    // Edit finding -> Save finding -> focuses <Outcome> "Finding updated."
    fireEvent.click(within(comparisons).getAllByRole('button', { name: 'Edit' })[0]);
    const ideaInput = await within(comparisons).findByLabelText('Central idea');
    fireEvent.change(ideaInput, { target: { value: 'Edited finding idea.' } });
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Save finding' }));
    const updatedOutcome = await within(comparisons).findByText('Finding updated.');
    expect(updatedOutcome).toHaveAttribute('data-outcome', 'done');
    await waitFor(() => expect(document.activeElement).toBe(updatedOutcome));

    // Remove finding -> focuses <Outcome> "Finding removed."
    fireEvent.click(within(comparisons).getAllByRole('button', { name: 'Remove' })[1]);
    const removedOutcome = await within(comparisons).findByText('Finding removed.');
    expect(removedOutcome).toHaveAttribute('data-outcome', 'done');
    await waitFor(() => expect(document.activeElement).toBe(removedOutcome));

    // Follow-up draft retry retains idempotencyKey across lost reply
    fireEvent.click(within(comparisons).getAllByRole('button', { name: 'Start a follow-up study' })[0]);
    await within(comparisons).findByText('Could not reach the study store. Try again.');
    fireEvent.click(within(comparisons).getAllByRole('button', { name: 'Start a follow-up study' })[0]);
    await within(comparisons).findByLabelText('Study name');
    expect(draftCalls).toHaveLength(2);
    expect(draftCalls[1].idempotencyKey).toBe(draftCalls[0].idempotencyKey);

    // Follow-up study creation retry retains exact studyId, idempotencyKey and protocol
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Create follow-up study' }));
    await within(comparisons).findByText('Could not confirm whether that change was saved.');
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Create follow-up study' }));
    const createdOutcome = await within(comparisons).findByText(/Created follow-up study/);
    await waitFor(() => expect(document.activeElement).toBe(createdOutcome));
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[1].studyId).toBe(saveCalls[0].studyId);
    expect(saveCalls[1].idempotencyKey).toBe(saveCalls[0].idempotencyKey);
    expect(saveCalls[1].name).toBe(saveCalls[0].name);
  });

  it('distinguishes failed Ask loads from empty notebooks, handles unsaved answers honestly with save-only recovery, supports >100 interview narrowing, and slices astral-plane emoji citations cleanly', async () => {
    let failList = true;
    const askCalls: Array<{ idempotencyKey: string; interviewIds?: readonly string[] }> = [];
    let saveCalls = 0;

    const { unmount } = renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        // Put astral-plane emoji in Interview 3 turn 2 and Interview 12 turn 2 (trailing word)
        const int3 = dataset.interviews.find((i) => i.item.id === 'int-3')!;
        if (int3.transcript.kind === 'turns') {
          int3.transcript.turns[1] = { ...int3.transcript.turns[1], text: '👋 hello world' };
        }
        const int12 = dataset.interviews.find((i) => i.item.id === 'int-12')!;
        if (int12.transcript.kind === 'turns') {
          int12.transcript.turns[1] = { ...int12.transcript.turns[1], text: '👋 hello' };
        }
        dataset.answers[0].result!.findings[0].supporting = [
          { interviewId: 'int-3', turnIndex: 2, quote: 'hello' },
          { interviewId: 'int-12', turnIndex: 2, quote: 'hello' },
        ];
      },
      wrapPort: (base) => ({
        ...base,
        async listQuestions(input) {
          if (failList) return { status: 'unavailable' };
          const listed = await base.listQuestions(input);
          if (listed.status !== 'answers') return listed;
          return { status: 'answers', answers: listed.answers.map((answer) => answer.question === 'Unsaved test question?'
            ? { ...answer, status: 'running', result: undefined, execution: undefined } : answer) };
        },
        async askQuestion(input) {
          askCalls.push({ idempotencyKey: input.idempotencyKey, interviewIds: input.interviewIds });
          const res = await base.askQuestion(input);
          if (res.status === 'answered') {
            return { status: 'answered', answer: res.answer, unsaved: true, saveReceipt: 'receipt-for-this-answer' };
          }
          return res;
        },
        async saveQuestion(input) {
          expect(input.saveReceipt).toBe('receipt-for-this-answer');
          expect(input.answer).toMatchObject({ status: 'complete', result: { answer: expect.any(String) } });
          saveCalls += 1;
          return base.saveQuestion(input);
        },
      }),
    });

    await screen.findByRole('region', { name: 'Codes' });
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const askRegion = await screen.findByRole('region', { name: 'Ask about whole transcripts' });

    // Failed list load shows error notice + Try again, NOT "No saved transcript questions yet."
    expect(within(askRegion).getByText('Saved transcript questions could not be loaded right now.')).toBeTruthy();
    expect(within(askRegion).queryByText('No saved transcript questions yet.')).toBeNull();

    // Unsaved answer does NOT announce "Answer saved.", shows "Not yet saved" + "Save answer", and saves without calling askQuestion again!
    fireEvent.change(within(askRegion).getByLabelText('Question'), {
      target: { value: 'Unsaved test question?' },
    });
    fireEvent.click(within(askRegion).getByRole('button', { name: 'Ask transcripts' }));
    const unsavedMsg = await within(askRegion).findByText(
      'Answer ready, not yet saved. Save it before leaving this page.',
    );
    await waitFor(() => expect(document.activeElement).toBe(unsavedMsg));
    expect(within(askRegion).queryByText('Answer saved.')).toBeNull();
    expect(within(askRegion).getByText(/Not yet saved/)).toBeTruthy();

    failList = false;
    fireEvent.click(within(askRegion).getByRole('button', { name: 'Try again' }));
    await within(askRegion).findByText('When do participants mention tutors, lab partners or classmates?');

    // Emoji citations slice exact 'hello' from both '👋 hello world' and '👋 hello' without shifting or throwing!
    fireEvent.click(within(askRegion).getByRole('button', { name: '3.t2' }));
    fireEvent.click(within(askRegion).getByRole('button', { name: '12.t2' }));
    expect(within(askRegion).getAllByText('hello')).toHaveLength(2);

    fireEvent.click(within(askRegion).getByRole('button', { name: 'Save answer' }));
    const savedMsg = await within(askRegion).findByText('Answer saved.');
    await waitFor(() => expect(document.activeElement).toBe(savedMsg));
    expect(saveCalls).toBe(1);
    expect(askCalls).toHaveLength(1);
    unmount();

    // >100 interviews: defaults to 100 selected and sends narrowed interviewIds
    const oversizedAskCalls: Array<readonly string[] | undefined> = [];
    renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        const template = dataset.interviews[0];
        while (dataset.interviews.length < 101) {
          const n = dataset.interviews.length + 50;
          dataset.interviews.push({
            ...template,
            item: { ...template.item, id: `int-extra-${n}`, number: n },
            readings: [],
            passages: [],
          });
        }
      },
      wrapPort: (base) => ({
        ...base,
        async askQuestion(input) {
          oversizedAskCalls.push(input.interviewIds);
          return base.askQuestion(input);
        },
      }),
    });

    await screen.findByRole('region', { name: 'Codes' });
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const bigAsk = await screen.findByRole('region', { name: 'Ask about whole transcripts' });
    expect(within(bigAsk).getByText('100 of 101 interviews')).toBeTruthy();

    fireEvent.change(within(bigAsk).getByLabelText('Question'), {
      target: { value: 'Narrowed 100-interview question?' },
    });
    fireEvent.click(within(bigAsk).getByRole('button', { name: 'Ask transcripts' }));
    await within(bigAsk).findByText('Narrowed 100-interview question?');
    expect(oversizedAskCalls).toHaveLength(1);
    expect(oversizedAskCalls[0]).toHaveLength(100);
  });

  it('names the interviews an Ask could not read and opens the interviews to leave them out', async () => {
    renderAnalysis('day60', 'editor', {
      wrapPort: (base) => ({ ...base, askQuestion: async () => ({ status: 'unreadable', interviews: [3, 12] }) }),
    });
    await screen.findByRole('region', { name: 'Codes' });
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const ask = await screen.findByRole('region', { name: 'Ask about whole transcripts' });
    fireEvent.change(within(ask).getByLabelText('Question'), { target: { value: 'Why?' } });
    fireEvent.click(within(ask).getByRole('button', { name: 'Ask transcripts' }));
    const said = await within(ask).findByText('Interview 3, Interview 12 can’t be read, so nothing was asked. Leave them out and ask again.');
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(within(ask).getByRole('button', { name: 'Hide interview selection' })).toBeTruthy();
  });

  it('keeps one Citation coordinate per located passage, moves Open transcript inside it, and caps unfiltered passages at 12', async () => {
    renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        const int3 = dataset.interviews.find((entry) => entry.item.id === 'int-3')!;
        for (let i = 1; i <= 12; i += 1) {
          int3.passages.push({
            id: `p-extra-${i}`,
            interviewId: 'int-3',
            source: 'person',
            by: ANA.id,
            span: { turn: 2, start: 0, end: 12 },
            text: `Extra passage number ${i}`,
            code: { codeId: 'code-origin' },
          });
        }
      },
    });

    const passagesRegion = await screen.findByRole('region', { name: 'Passages across interviews' });
    // 5 passages in day60 + 12 extra = 17 total -> capped at 12 unfiltered rows with a Show all toggle.
    expect(within(passagesRegion).getAllByRole('listitem')).toHaveLength(12);
    const showAllBtn = within(passagesRegion).getByRole('button', { name: 'Show all 17 passages' });
    expect(showAllBtn).toBeTruthy();

    // Located row shows no stray Open transcript link at rest and only one t.2 coordinate inside <Citation>.
    const firstRow = within(passagesRegion).getAllByRole('listitem')[0];
    expect(within(firstRow).queryByRole('link', { name: 'Open transcript' })).toBeNull();
    expect(within(firstRow).getAllByText('t.2')).toHaveLength(1);
    fireEvent.click(within(firstRow).getByRole('button', { name: 't.2' }));
    const openLink = within(firstRow).getByRole('link', { name: 'Open transcript' });
    expect(openLink.getAttribute('href')).toBe('/studies/study-classroom-spring/interviews/3#turn-2');

    // Filtering auto-shows all matching passages (even when >12 match) without needing the cap toggle.
    fireEvent.change(within(passagesRegion).getByLabelText('Code'), { target: { value: 'codeId:code-origin' } });
    expect(within(passagesRegion).getAllByRole('listitem')).toHaveLength(14);
    expect(within(passagesRegion).queryByRole('button', { name: /Show all \d+ passages/ })).toBeNull();

    // Clearing the filter restores the 12-row cap until the researcher clicks Show all 17 passages.
    fireEvent.click(within(passagesRegion).getByRole('button', { name: 'Show all passages' }));
    expect(within(passagesRegion).getAllByRole('listitem')).toHaveLength(12);
    const expandBtn = within(passagesRegion).getByRole('button', { name: 'Show all 17 passages' });
    expandBtn.focus();
    expect(document.activeElement).toBe(expandBtn);
    fireEvent.click(expandBtn);
    const expandedItems = within(passagesRegion).getAllByRole('listitem');
    expect(expandedItems).toHaveLength(17);
    // Law 14: unmounting the "Show all" button moves focus synchronously to the first newly revealed passage (13th row).
    expect(document.activeElement).toBe(expandedItems[12]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('preserves saved and draft passage memos on overflow rows across 12-row cap toggles', async () => {
    renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        const int3 = dataset.interviews.find((entry) => entry.item.id === 'int-3')!;
        for (let i = 1; i <= 12; i += 1) {
          int3.passages.push({
            id: `p-extra-${i}`,
            interviewId: 'int-3',
            source: 'person',
            by: ANA.id,
            span: { turn: 2, start: 0, end: 12 },
            text: `Extra passage number ${i}`,
            code: { codeId: 'code-origin' },
          });
        }
      },
    });

    const passagesRegion = await screen.findByRole('region', { name: 'Passages across interviews' });
    // Filter to 14 rows matching code-origin so rows 13 and 14 (overflow rows) are visible.
    fireEvent.change(within(passagesRegion).getByLabelText('Code'), { target: { value: 'codeId:code-origin' } });
    const filteredRows = within(passagesRegion).getAllByRole('listitem');
    expect(filteredRows).toHaveLength(14);

    // Save a memo on the 13th row and leave an unsaved draft open on the 14th row.
    const row13 = filteredRows[12];
    fireEvent.click(within(row13).getByRole('button', { name: 'Memo' }));
    fireEvent.change(within(row13).getByLabelText('Memo'), { target: { value: 'Saved overflow memo' } });
    fireEvent.click(within(row13).getByRole('button', { name: 'Save memo' }));
    await within(row13).findByText('Saved overflow memo');

    const row14 = filteredRows[13];
    fireEvent.click(within(row14).getByRole('button', { name: 'Memo' }));
    fireEvent.change(within(row14).getByLabelText('Memo'), { target: { value: 'Draft overflow memo' } });

    // Clear the filter (re-applying the 12-row cap), then expand all 17 passages.
    fireEvent.click(within(passagesRegion).getByRole('button', { name: 'Show all passages' }));
    expect(within(passagesRegion).getAllByRole('listitem')).toHaveLength(12);
    fireEvent.click(within(passagesRegion).getByRole('button', { name: 'Show all 17 passages' }));
    expect(within(passagesRegion).getAllByRole('listitem')).toHaveLength(17);

    // Both the saved memo and the open draft on overflow rows survived untouched.
    expect(within(passagesRegion).getByText('Saved overflow memo')).toBeTruthy();
    expect(within(passagesRegion).getByDisplayValue('Draft overflow memo')).toBeTruthy();
  });

  it('keeps the Add a code form locked while saving and reopens Codes to focus the outcome if folded mid-flight', async () => {
    let releaseAdd!: () => void;
    renderAnalysis('day60', 'editor', {
      wrapPort: (base) => ({
        ...base,
        async addCode(input) {
          await new Promise<void>((resolve) => {
            releaseAdd = resolve;
          });
          return base.addCode(input);
        },
      }),
    });

    const codesRegion = await screen.findByRole('region', { name: 'Codes' });
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add a code' }));
    const nameInput = within(codesRegion).getByLabelText('Code name');
    const defInput = within(codesRegion).getByLabelText('Definition');
    fireEvent.change(nameInput, { target: { value: 'Pending code' } });
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add code' }));

    expect(nameInput).toBeDisabled();
    expect(defInput).toBeDisabled();

    // Folding Codes mid-flight hides the body, then settling reopens it and focuses the outcome.
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Hide Codes' }));
    expect(within(codesRegion).queryByLabelText('Code name')).toBeNull();

    releaseAdd();
    const outcome = await within(codesRegion).findByText('Added “Pending code” to the codebook.');
    await waitFor(() => expect(document.activeElement).toBe(outcome));
  });

  it('collapses comparison run options behind Get a new comparison when a saved comparison is open, and opens them by default when none exists', async () => {
    const { unmount } = renderAnalysis('day60', 'editor');
    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });
    expect(within(comparisons).queryByLabelText('Comparison model')).toBeNull();
    expect(within(comparisons).queryByRole('button', { name: 'Run comparison' })).toBeNull();

    const trigger = within(comparisons).getByRole('button', { name: 'Get a new comparison' });
    fireEvent.click(trigger);
    const modelSelect = within(comparisons).getByLabelText('Comparison model');
    expect(document.activeElement).toBe(modelSelect);
    expect(within(comparisons).getByRole('button', { name: 'Run comparison' })).toBeTruthy();

    fireEvent.click(within(comparisons).getByRole('button', { name: 'Cancel' }));
    expect(within(comparisons).queryByLabelText('Comparison model')).toBeNull();
    expect(document.activeElement).toBe(within(comparisons).getByRole('button', { name: 'Get a new comparison' }));
    unmount();

    // With no saved comparison yet, model picker and Run comparison are open immediately.
    renderAnalysis('day60', 'editor', {
      mutate: (dataset) => {
        dataset.comparisons = [];
      },
    });
    const emptyComparisons = await screen.findByRole('region', { name: 'Comparisons' });
    expect(within(emptyComparisons).getByLabelText('Comparison model')).toBeTruthy();
    expect(within(emptyComparisons).getByRole('button', { name: 'Run comparison' })).toBeTruthy();
    expect(within(emptyComparisons).queryByRole('button', { name: 'Get a new comparison' })).toBeNull();
  });

  it('focuses the checked grouping radio when reopening the composer, and keeps Run comparison mounted and pending until reload resolves', async () => {
    let listCrossCaseCalls = 0;
    let releaseReload: (() => void) | null = null;

    renderAnalysis('mixed', 'editor', {
      wrapPort: (base) => ({
        ...base,
        async listCrossCaseReadings(input) {
          listCrossCaseCalls += 1;
          const res = await base.listCrossCaseReadings(input);
          if (listCrossCaseCalls === 2) {
            await new Promise<void>((resolve) => {
              releaseReload = resolve;
            });
          }
          return res;
        },
      }),
    });

    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Get a new comparison' }));
    const originRadio = within(comparisons).getByRole('radio', { name: 'Origin' });
    fireEvent.click(originRadio);
    expect(originRadio).toBeChecked();

    // Closing and reopening focuses the checked radio ("Origin"), not the first unchecked radio ("No groups").
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Get a new comparison' }));
    expect(document.activeElement).toBe(within(comparisons).getByRole('radio', { name: 'Origin' }));

    // Running comparison keeps the focused Run button mounted and busy while reload is in flight.
    const runBtn = within(comparisons).getByRole('button', { name: 'Run comparison' });
    runBtn.focus();
    fireEvent.click(runBtn);
    await waitFor(() => expect(releaseReload).not.toBeNull());
    expect(document.activeElement).toBe(runBtn);
    expect(runBtn).toHaveAttribute('aria-busy', 'true');

    releaseReload!();
    const outcome = await within(comparisons).findByText('Comparison queued.');
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    expect(within(comparisons).queryByRole('button', { name: 'Run comparison' })).toBeNull();
  });

  it('clears the consumed idempotencyKey and announces a truthful Outcome with Check status when reload fails after requestCrossCase is accepted', async () => {
    const requestKeys: string[] = [];
    let reloadMode: 'ok' | 'unavailable' | 'throw' = 'ok';
    let listCalls = 0;

    renderAnalysis('day60', 'editor', {
      wrapPort: (base) => ({
        ...base,
        async requestCrossCase(input) {
          requestKeys.push(input.idempotencyKey);
          return base.requestCrossCase(input);
        },
        async listCrossCaseReadings(input) {
          listCalls += 1;
          if (listCalls > 1) {
            if (reloadMode === 'unavailable') return { status: 'unavailable' };
            if (reloadMode === 'throw') throw new Error('network reset');
          }
          return base.listCrossCaseReadings(input);
        },
      }),
    });

    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });

    // 1. Transient unavailable reply on reload after requestCrossCase returns accepted.
    reloadMode = 'unavailable';
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Get a new comparison' }));
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Run comparison' }));

    const notRefreshed = await within(comparisons).findByText(
      /Comparison queued, but this page could not refresh right now\./,
    );
    expect(notRefreshed).toHaveAttribute('data-outcome', 'done');
    expect(document.activeElement).toBe(notRefreshed);
    // Composer remains open until reload succeeds, and a fresh idempotencyKey is minted if run again.
    expect(within(comparisons).getByRole('button', { name: 'Run comparison' })).toBeTruthy();

    // Retrying Check status while reload throws does not reject unhandled and keeps the truthful Outcome focused.
    reloadMode = 'throw';
    fireEvent.click(within(notRefreshed).getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(listCalls).toBe(3));
    const stillNotRefreshed = within(comparisons).getByText(
      /Comparison queued, but this page could not refresh right now\./,
    );
    expect(document.activeElement).toBe(stillNotRefreshed);

    // Clicking Run comparison again before reload succeeds uses a fresh rotated idempotencyKey (not the consumed key).
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Run comparison' }));
    await waitFor(() => expect(requestKeys).toHaveLength(2));
    expect(requestKeys[1]).not.toBe(requestKeys[0]);

    // When Check status succeeds, the composer closes and the queued status is shown.
    reloadMode = 'ok';
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Check status' }));
    const queuedOutcome = await within(comparisons).findByText('Comparison queued.');
    expect(document.activeElement).toBe(queuedOutcome);
    expect(within(comparisons).queryByRole('button', { name: 'Run comparison' })).toBeNull();
  });

  it('prevents an older in-flight reloadComparisons from clobbering newer patternDecisions or newer reload state, and moves focus cleanly when active Check status clears', async () => {
    let listCalls = 0;
    let releaseStaleReload: (() => void) | null = null;
    let failNextReload = false;

    const { dataset } = renderAnalysis('day60', 'editor', {
      mutate: (ds) => {
        ds.comparisonRuns = [
          {
            runId: 'run-active',
            specRevision: 3,
            state: 'pending',
            allocatedAt: Date.now(),
          },
        ];
      },
      wrapPort: (base) => ({
        ...base,
        async listCrossCaseReadings(input) {
          listCalls += 1;
          if (failNextReload) {
            failNextReload = false;
            return { status: 'unavailable' };
          }
          const snapshot = await base.listCrossCaseReadings(input);
          if (listCalls === 2) {
            // Capture the pre-decision snapshot and hold it in flight.
            const frozen = structuredClone(snapshot);
            await new Promise<void>((resolve) => {
              releaseStaleReload = resolve;
            });
            return frozen;
          }
          return snapshot;
        },
      }),
    });

    const comparisons = await screen.findByRole('region', { name: 'Comparisons' });

    // 1. Start Check status (holds pre-decision snapshot), then Keep pattern 0 while reload is in flight.
    const checkBtn = within(comparisons).getByRole('button', { name: 'Check status' });
    fireEvent.click(checkBtn);
    await waitFor(() => expect(releaseStaleReload).not.toBeNull());

    fireEvent.click(within(comparisons).getAllByRole('button', { name: 'Keep' })[0]);
    await within(comparisons).findByText('Finding kept.');
    expect(within(comparisons).getByText(/Kept by/)).toBeTruthy();

    // Resolve the stale reload captured BEFORE Keep: it must NOT wipe the newer local decision!
    releaseStaleReload!();
    await waitFor(() => expect(checkBtn).not.toHaveAttribute('aria-busy', 'true'));
    expect(within(comparisons).getByText(/Kept by/)).toBeTruthy();

    // 2. Make Check status fail once (shows error Outcome), then complete the run and succeed on Check status:
    //    stale error clears AND focus moves synchronously off the unmounting Check status button (never to body).
    failNextReload = true;
    fireEvent.click(within(comparisons).getByRole('button', { name: 'Check status' }));
    await within(comparisons).findByText('Could not reach the study store. Try again.');

    dataset.comparisonRuns = [];
    const activeCheck = within(comparisons).getByRole('button', { name: 'Check status' });
    activeCheck.focus();
    fireEvent.click(activeCheck);

    await waitFor(() => expect(within(comparisons).queryByRole('button', { name: 'Check status' })).toBeNull());
    expect(within(comparisons).queryByText('Could not reach the study store. Try again.')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(within(comparisons).getByRole('heading', { level: 2, name: 'Comparisons' }));
  });
});

describe('follow-up protocol and prompt helpers', () => {
  it('builds a data-only follow-up prompt and a 6.0 protocol carrying parentStudyId alone', () => {
    const dataset = buildDataset('day60');
    const parent = dataset.found.current.protocol;
    const prompt = buildFollowupFromPatternPrompt(parent, {
      heading: 'Private verification',
      centralIdea: 'Students re-work steps privately.',
      supportingQuotes: ['Quote A'],
      challengingQuotes: ['Quote B'],
    });
    expect(prompt.system).toContain('Write name, researchQuestion and coreQuestions in English.');
    expect(JSON.parse(prompt.input)).toMatchObject({
      parentStudyName: parent.name,
      finding: { heading: 'Private verification', supportingPassages: ['Quote A'], challengingPassages: ['Quote B'] },
    });

    const next = followupProtocol(parent, 'study-parent', {
      name: 'Verification follow-up',
      researchQuestion: 'How does private checking work?',
      coreQuestions: ['First question?', 'Second question?'],
    });
    expect(next.parentStudyId).toBe('study-parent');
    expect(next.models.crossCase).toEqual(parent.models.crossCase);
    expect(next.guide.map((g) => g.kind)).toEqual(['opening', 'question', 'question', 'closing']);
    expect(BEN.name).toBe('Ben Okafor');
  });

  it('fails to load rather than call a quote unfound when a transcript could not be read', async () => {
    renderAnalysis('day60', 'editor', {
      wrapPort: (base) => ({
        ...base,
        readInterview: async (input) => (input.number === 12 ? { status: 'unavailable' } : base.readInterview(input)),
      }),
    });
    expect(await screen.findByText('This study’s analysis could not be loaded right now.')).toBeTruthy();
    expect(screen.queryByText(/Not found in the transcript/)).toBeNull();
  });
});
