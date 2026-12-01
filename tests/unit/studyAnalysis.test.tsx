import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ANA, BEN, buildDataset, frameFor, ROLES, type As, type Fixture } from '@/app/dev/analysis/fixtures';
import { createMemoryAnalysisPort } from '@/app/dev/analysis/memoryPort';
import { AnalysisPlace } from '@/components/studyAnalysis';
import { buildFollowupFromPatternPrompt, followupProtocol } from '@/lib/prompts/reading';

function renderAnalysis(fixture: Fixture = 'day60', as: As = 'editor') {
  const dataset = buildDataset(fixture);
  const controller = createMemoryAnalysisPort(dataset, { person: ROLES[as].me, role: ROLES[as].role });
  const frame = frameFor(dataset, as);
  const utils = render(
    <AnalysisPlace
      frame={frame}
      person={ROLES[as].me}
      found={dataset.found}
      projectId={dataset.projectId}
      port={controller.port}
      interviewsHref="/studies/study-classroom-spring/interviews"
    />,
  );
  return { ...utils, dataset, controller };
}

describe('6.0 Analysis place UI', () => {
  it('renders codebook with addedBy names, matches computed matrix counts, and contains no "yours" tally', async () => {
    const { container } = renderAnalysis('day60', 'editor');
    await screen.findByRole('region', { name: 'Codes' });

    const codesRegion = screen.getByRole('region', { name: 'Codes' });
    expect(within(codesRegion).getByText('Origin of use')).toBeTruthy();
    expect(within(codesRegion).getAllByText('added by Ana Silva').length).toBeGreaterThanOrEqual(2);
    expect(within(codesRegion).getByText('added by Ben Okafor')).toBeTruthy();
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
    expect(within(matrixRegion).getByLabelText('Origin of use, Interview 41: 0 passages')).toBeTruthy();

    // Clicking a matrix cell moves focus to Passages both on first selection and when already selected (no focus-theft trap).
    fireEvent.click(cellBtn);
    expect(document.activeElement?.textContent).toBe('Passages across interviews');
    cellBtn.focus();
    fireEvent.click(cellBtn);
    expect(document.activeElement?.textContent).toBe('Passages across interviews');

    // Ruling 22 #13: never show a "yours" tally.
    expect(container.textContent?.toLowerCase()).not.toContain('yours');
  });

  it('adds a new code to the codebook and moves focus back to the trigger via useFocusNext', async () => {
    renderAnalysis('day60', 'editor');
    const codesRegion = await screen.findByRole('region', { name: 'Codes' });

    const openBtn = within(codesRegion).getByRole('button', { name: 'Add a code' });
    fireEvent.click(openBtn);

    const nameInput = within(codesRegion).getByLabelText('Code name');
    expect(document.activeElement).toBe(nameInput);

    fireEvent.change(nameInput, { target: { value: 'Bench notebook first' } });
    fireEvent.change(within(codesRegion).getByLabelText('Definition'), {
      target: { value: 'Drafting from lab notes before opening any model.' },
    });
    fireEvent.click(within(codesRegion).getByRole('button', { name: 'Add code' }));

    await within(codesRegion).findByText('Added “Bench notebook first” to the codebook.');
    expect(within(codesRegion).getByText('Bench notebook first')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(within(codesRegion).getByRole('button', { name: 'Add a code' }));
    });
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
});
