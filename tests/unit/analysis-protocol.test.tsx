import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AnalysisProtocolPage from '@/app/(researcher)/studies/[id]/analysis-protocol/page';
import {
  ANA,
  BEN,
  buildAnalysisProtocolSetup,
  ROLES,
  type AnalysisProtocolFixture,
  type As,
  type DevAnalysisProtocolSetup,
} from '@/app/dev/analysis-protocol/fixtures';
import {
  AnalysisProtocolPlace,
  analysisDraftStorageKey,
  parseStarterCodes,
  TEST_READING_POLL_MS,
} from '@/components/analysisProtocol';
import { UNSERVED_FILES_PORT } from '@/components/files/port';
import { UNSERVED_INSTALLATION_PORT } from '@/components/installation/port';
import { UNSERVED_INTERVIEWS_PORT } from '@/components/interviews/port';
import { UNSERVED_PEOPLE_PORT } from '@/components/people/port';
import { PortsProvider, type ResearcherPorts } from '@/components/shell/ports';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { AccessSessionProvider } from '@/components/shell/session';
import { StudyProvider } from '@/components/shell/Study';
import type { AnalysisPlacePort } from '@/components/studyAnalysis';
import {
  applyAnalysisProtocol,
  applyInterviewProtocol,
  applyStudyFraming,
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
} from '@/lib/protocol/slices';
import { DEFAULT_MODEL_BY_PROVIDER, PROVIDER_MODELS } from '@/lib/providerRegistry';

const CLAUDE_MODEL_ID = DEFAULT_MODEL_BY_PROVIDER.claude;
const CLAUDE_LABEL = PROVIDER_MODELS.claude.find((m) => m.id === CLAUDE_MODEL_ID)!.label;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function renderPlace(
  fixture: AnalysisProtocolFixture = 'day60',
  as: As = 'owner',
  options: {
    someoneFirst?: boolean;
    storage?: Storage | null;
    mutate?: (setup: DevAnalysisProtocolSetup) => void;
    wrapPort?: (port: AnalysisPlacePort, setup: DevAnalysisProtocolSetup) => AnalysisPlacePort;
    onRefreshStudy?: () => void;
  } = {},
) {
  const setup = buildAnalysisProtocolSetup(fixture, as, { someoneFirst: options.someoneFirst });
  options.mutate?.(setup);
  const storage = options.storage === undefined ? createMemoryStorage() : options.storage;
  const port = options.wrapPort ? options.wrapPort(setup.controller.port, setup) : setup.controller.port;
  const utils = render(
    <AnalysisProtocolPlace
      frame={setup.frame}
      person={ROLES[as].me}
      found={setup.initialFound}
      port={port}
      interviewsHref={`/studies/${setup.frame.studyId}/interviews`}
      overviewHref={`/studies/${setup.frame.studyId}`}
      onRefreshStudy={options.onRefreshStudy}
      drafts={storage}
    />,
  );
  return { ...utils, setup, storage, port };
}

afterEach(() => {
  window.location.hash = '';
  vi.useRealTimers();
});

describe('parseStarterCodes', () => {
  it('parses em-dash, colon, and bare starter codes while preserving internal hyphens and colons inside definitions', () => {
    const parsed = parseStarterCodes(`
      1. Origin of use — How the student first tried a tool: e.g. a lab partner
      - Peer-to-peer check: Comparing notes — before lecture — with a classmate
      * Quiet verification - Re-working algebra steps on paper
      Solo reflection
    `);
    expect(parsed).toEqual([
      {
        label: 'Origin of use',
        definition: 'How the student first tried a tool: e.g. a lab partner',
      },
      {
        label: 'Peer-to-peer check',
        definition: 'Comparing notes — before lecture — with a classmate',
      },
      {
        label: 'Quiet verification',
        definition: 'Re-working algebra steps on paper',
      },
      {
        label: 'Solo reflection',
      },
    ]);
  });
});

describe('Analysis protocol place', () => {
  it('opens Stage 1 on first visit (empty codebook) and steps 1 -> 2 -> 3 with synchronous heading focus', () => {
    renderPlace('empty', 'owner');

    // Grounding context & Markdown download link
    expect(
      screen.getByText(
        'How do undergraduate students decide what coursework stays their own hand and what they check with AI?',
      ),
    ).toBeTruthy();
    const overviewLink = screen.getByRole('link', { name: 'Edit on Overview' });
    expect(overviewLink).toHaveAttribute('href', '/studies/study-classroom-autumn');

    const downloadLink = screen.getByRole('link', { name: 'Download protocol (.md)' });
    expect(downloadLink).toHaveAttribute(
      'href',
      '/api/export/studies/study-classroom-autumn?format=analysis-protocol',
    );
    expect(downloadLink).toHaveAttribute('download');

    // No interviews in `empty`, so TestReadingAside is absent
    expect(screen.queryByRole('complementary')).toBeNull();

    const focusStage = document.getElementById('focus')!;
    const codebookStage = document.getElementById('codebook')!;
    const modelsStage = document.getElementById('models')!;

    expect(focusStage).toHaveAttribute('data-stage', 'open');
    expect(codebookStage).toHaveAttribute('data-stage', 'settled');
    expect(modelsStage).toHaveAttribute('data-stage', 'settled');

    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'Attend to private paper verification versus peer group checks.' },
    });
    fireEvent.change(screen.getByLabelText('Reading language'), {
      target: { value: 'fr' },
    });

    // Step 1 -> Step 2 synchronously focuses Stage 2's heading
    fireEvent.click(within(focusStage).getByRole('button', { name: 'Continue' }));
    expect(focusStage).toHaveAttribute('data-stage', 'settled');
    expect(codebookStage).toHaveAttribute('data-stage', 'open');
    expect(document.activeElement?.id).toBe('codebook-heading');
    expect(focusStage.textContent).toContain('Notes in French');
    expect(focusStage.textContent).toContain('Attend to private paper verification versus peer group checks.');

    // Step 2 -> Step 3 synchronously focuses Stage 3's heading
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Continue' }));
    expect(codebookStage).toHaveAttribute('data-stage', 'settled');
    expect(modelsStage).toHaveAttribute('data-stage', 'open');
    expect(document.activeElement?.id).toBe('models-heading');
  });

  it('starts settled on returning visits and opens #codebook directly with heading focus when linked by hash', async () => {
    const first = renderPlace('day60', 'editor');
    await screen.findByRole('complementary', { name: 'Test on one interview' });

    expect(document.getElementById('focus')).toHaveAttribute('data-stage', 'settled');
    expect(document.getElementById('codebook')).toHaveAttribute('data-stage', 'settled');
    expect(document.getElementById('models')).toHaveAttribute('data-stage', 'settled');
    expect(document.getElementById('codebook')?.textContent).toContain(
      '3 codes',
    );
    expect(document.getElementById('codebook')?.textContent).toContain(
      'Origin of use, Quiet verification, Where they draw the line',
    );

    // 1-click open and 1-click settle with synchronous focus handoff
    fireEvent.click(screen.getByRole('button', { name: 'Change Codebook' }));
    expect(document.getElementById('codebook')).toHaveAttribute('data-stage', 'open');
    expect(document.activeElement?.id).toBe('codebook-heading');

    fireEvent.click(screen.getByRole('button', { name: 'Done Codebook' }));
    expect(document.getElementById('codebook')).toHaveAttribute('data-stage', 'settled');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change Codebook' }));
    first.unmount();

    // Arriving via `/studies/:id/analysis-protocol#codebook` opens Stage 2 immediately
    window.location.hash = '#codebook';
    renderPlace('day60', 'editor');
    expect(document.getElementById('codebook')).toHaveAttribute('data-stage', 'open');
    expect(document.activeElement?.id).toBe('codebook-heading');
  });

  it('edits, reorders, removes/undoes, bulk-pastes starter codes, and promotes model-proposed codes inside Stage 2', async () => {
    window.location.hash = '#codebook';
    const { container, setup } = renderPlace('day60', 'editor');

    // Wait for readings to load so Interview 28's proposed code "Peer checking" appears in Stage 2
    const codebookStage = document.getElementById('codebook')!;
    await within(codebookStage).findByText('Proposed by a reading');
    expect(within(codebookStage).getByText('Peer checking')).toBeTruthy();

    // Promote "Peer checking" in 1 click -> moves into codebook and focuses Law-14 Outcome without duplicate live region text
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Add to codebook' }));
    const promotedOutcome = within(codebookStage).getByText('Added “Peer checking” to the codebook.');
    expect(document.activeElement).toBe(promotedOutcome);
    expect(within(codebookStage).queryByText('Proposed by a reading')).toBeNull();
    expect(container.querySelector('[aria-live="polite"]')?.textContent ?? '').not.toContain(
      'Added “Peer checking” to the codebook.',
    );

    // Bulk-paste starter codes (deduplicating "Peer checking" while adding two new codes)
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Paste starter codes' }));
    fireEvent.change(within(codebookStage).getByLabelText('Starter codes'), {
      target: {
        value: [
          'Peer checking: Duplicate ignored',
          'Bench notebook — Drafting by hand before opening any model',
          'Office-hours check: Asking the TA first',
        ].join('\n'),
      },
    });
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Add codes' }));
    const pastedOutcome = within(codebookStage).getByText('Added 2 codes to the codebook.');
    expect(document.activeElement).toBe(pastedOutcome);

    // Add a manual code, edit its label & definition, move it up, remove and undo
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Add a code' }));
    const nameInput = within(codebookStage).getByLabelText('Code name') as HTMLInputElement;
    expect(document.activeElement).toBe(nameInput);
    fireEvent.change(nameInput, { target: { value: 'Citation audit' } });
    fireEvent.change(within(codebookStage).getByLabelText('Definition (optional)'), {
      target: { value: 'Verifying every reference against the library catalogue.' },
    });
    fireEvent.click(within(codebookStage).getByRole('button', { name: /Move up/ }));
    fireEvent.click(within(codebookStage).getByRole('button', { name: /Remove, “Citation audit”/ }));
    expect(within(codebookStage).getByText('Removed “Citation audit”.')).toBeTruthy();
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Undo' }));

    // Save via ActionBar and inspect persisted codebook
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const savedOutcome = await screen.findByText('Saved as version 4.');
    expect(document.activeElement).toBe(savedOutcome);

    const savedCodebook = setup.dataset.found.current.protocol.reading.codebook;
    expect(savedCodebook.map((c) => c.label)).toEqual([
      'Origin of use',
      'Quiet verification',
      'Where they draw the line',
      'Peer checking',
      'Bench notebook',
      'Citation audit',
      'Office-hours check',
    ]);
    const bench = savedCodebook.find((c) => c.label === 'Bench notebook')!;
    expect(bench.definition).toBe('Drafting by hand before opening any model');
    expect(bench.addedBy).toBe(BEN.id);
    expect(bench.id).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('configures unified and per-task analysis models and jumps directly to an invalid custom model via Show me', async () => {
    window.location.hash = '#models';
    const { setup } = renderPlace('empty', 'owner');
    const modelsStage = document.getElementById('models')!;

    expect(within(modelsStage).getByText(`All analysis tasks use ${CLAUDE_LABEL}.`)).toBeTruthy();

    // Split into per-task models
    fireEvent.click(within(modelsStage).getByRole('button', { name: 'Choose for each analysis task' }));
    expect(within(modelsStage).getByText(`Reading each interview uses ${CLAUDE_LABEL}.`)).toBeTruthy();
    expect(within(modelsStage).getByText(`Comparing interviews uses ${CLAUDE_LABEL}.`)).toBeTruthy();
    expect(within(modelsStage).getByText(`Answering questions about transcripts uses ${CLAUDE_LABEL}.`)).toBeTruthy();

    // Set crossCase to a custom model ID, first invalid (empty) to test validation Show me jump!
    fireEvent.click(within(modelsStage).getByRole('button', { name: 'Change, comparison model' }));
    fireEvent.click(within(modelsStage).getByRole('radio', { name: /A model not listed/ }));
    const modelIdInput = within(modelsStage).getByLabelText('Model identifier') as HTMLInputElement;
    fireEvent.change(modelIdInput, { target: { value: '' } });
    fireEvent.click(within(modelsStage).getByRole('button', { name: 'Done' }));
    fireEvent.click(within(modelsStage).getByRole('button', { name: 'Done Analysis models' }));
    expect(modelsStage).toHaveAttribute('data-stage', 'settled');

    // Attempt Save -> refused Notice -> Show me reopens Stage 3 & custom picker and focuses Model identifier!
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText(/can’t be saved as written/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(modelsStage).toHaveAttribute('data-stage', 'open');
    const reopenedInput = within(modelsStage).getByLabelText('Model identifier') as HTMLInputElement;
    expect(document.activeElement).toBe(reopenedInput);

    // Fix custom model identifier and save
    fireEvent.change(reopenedInput, { target: { value: 'claude-opus-custom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved as version 4.');
    expect(setup.dataset.found.current.protocol.models.reading.model).toBe(CLAUDE_MODEL_ID);
    expect(setup.dataset.found.current.protocol.models.crossCase.model).toBe('claude-opus-custom');
    expect(setup.dataset.found.current.protocol.models.explore.model).toBe(CLAUDE_MODEL_ID);
  });

  it('persists scoped sessionStorage drafts, succeeds across concurrent interview-slice saves, and preserves edits typed while saving', async () => {
    const storage = createMemoryStorage();
    let releaseSave: (() => void) | null = null;

    const first = renderPlace('empty', 'owner', {
      storage,
      wrapPort: (base, setup) => ({
        ...base,
        async saveAnalysisProtocol(input) {
          // Simulate a concurrent interview-protocol save having already advanced the study from v3 to v4!
          const interviewSlice = extractInterviewProtocol(setup.dataset.found.current.protocol);
          setup.dataset.found.study.revision += 1;
          setup.dataset.found.current = {
            ...setup.dataset.found.current,
            revision: setup.dataset.found.study.revision,
            protocol: applyInterviewProtocol(setup.dataset.found.current.protocol, {
              ...interviewSlice,
              thankYou: { en: 'Updated thank-you note from a concurrent tab.' },
            }),
          };
          await new Promise<void>((resolve) => {
            releaseSave = resolve;
          });
          return base.saveAnalysisProtocol(input);
        },
      }),
    });

    const keyV3 = analysisDraftStorageKey({
      personId: ANA.id,
      studyId: 'study-classroom-autumn',
      baseRevision: 3,
    });

    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'First focus draft.' },
    });
    expect(storage.getItem(keyV3)).toContain('First focus draft.');

    // Unmount and remount with the same tab storage -> restores draft and offers Discard them
    first.unmount();
    renderPlace('empty', 'owner', {
      storage,
      wrapPort: (base, setup) => ({
        ...base,
        async saveAnalysisProtocol(input) {
          const interviewSlice = extractInterviewProtocol(setup.dataset.found.current.protocol);
          setup.dataset.found.study.revision += 1;
          setup.dataset.found.current = {
            ...setup.dataset.found.current,
            revision: setup.dataset.found.study.revision,
            protocol: applyInterviewProtocol(setup.dataset.found.current.protocol, {
              ...interviewSlice,
              thankYou: { en: 'Updated thank-you note from a concurrent tab.' },
            }),
          };
          await new Promise<void>((resolve) => {
            releaseSave = resolve;
          });
          return base.saveAnalysisProtocol(input);
        },
      }),
    });

    expect((screen.getByLabelText('Reading focus') as HTMLTextAreaElement).value).toBe('First focus draft.');
    expect(screen.getByText(/Restored your unsaved changes/)).toBeTruthy();

    // Start Save, then type additional words while the save RPC is in flight!
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(releaseSave).not.toBeNull());

    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'First focus draft, plus words typed in flight.' },
    });

    await act(async () => {
      releaseSave!();
    });

    // Orthogonal interview save moved study to v4, our analysis save wrote v5 without conflict, AND in-flight typing was preserved!
    expect((screen.getByLabelText('Reading focus') as HTMLTextAreaElement).value).toBe(
      'First focus draft, plus words typed in flight.',
    );
    expect(storage.getItem(keyV3)).toBeNull();
    const keyV5 = analysisDraftStorageKey({
      personId: ANA.id,
      studyId: 'study-classroom-autumn',
      baseRevision: 5,
    });
    expect(storage.getItem(keyV5)).toContain('First focus draft, plus words typed in flight.');
  });

  it('resolves slice-CAS stale conflicts via both Use saved version and Keep my draft and save', async () => {
    // 1. Keep my draft and save
    const first = renderPlace('empty', 'owner', { someoneFirst: true });
    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'My independent focus draft.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText(/Ben Okafor saved version 4 while you were editing/);
    expect(screen.getByRole('button', { name: 'Use saved version' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my draft and save' }));

    await screen.findByText('Saved as version 5.');
    expect(first.setup.dataset.found.current.protocol.reading.focus).toBe('My independent focus draft.');
    first.unmount();

    // 2. Use saved version
    renderPlace('empty', 'owner', { someoneFirst: true });
    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'Draft I will discard.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText(/Ben Okafor saved version 4 while you were editing/);
    fireEvent.click(screen.getByRole('button', { name: 'Use saved version' }));

    const adopted = await screen.findByText('Showing version 4 as it was saved. Your draft was discarded.');
    expect(document.activeElement).toBe(adopted);
    expect((screen.getByLabelText('Reading focus') as HTMLTextAreaElement).value).toBe(
      'Attend closely to when students verify generated equations by hand versus trusting peer chats.',
    );
  });

  it('auto-saves dirty protocol before Run test reading, polls active readings safely, and cancels polling on unmount', async () => {
    let asyncMode = false;
    let listReadingsAfterQueue = 0;

    const { setup, unmount } = renderPlace('imported', 'owner', {
      wrapPort: (base, s) => ({
        ...base,
        async requestReading(input) {
          if (!asyncMode) return base.requestReading(input);
          const found = s.dataset.interviews.find((entry) => entry.item.id === input.interviewId)!;
          const nextGen = found.readings.reduce((max, r) => Math.max(max, r.generation), 0) + 1;
          found.readings.push({
            id: `reading-${input.interviewId}-g${nextGen}`,
            interviewId: input.interviewId,
            runId: `run-async-${nextGen}`,
            generation: nextGen,
            specRevision: s.dataset.found.study.revision,
            state: 'pending',
            model: { ...s.dataset.found.current.protocol.models.reading },
            execution: null,
            completedAt: null,
            summary: null,
          });
          return { status: 'accepted', runId: `run-async-${nextGen}`, generation: nextGen };
        },
        async listReadings(input) {
          const found = s.dataset.interviews.find((entry) => entry.item.id === input.interviewId);
          const pending = found?.readings.find((r) => r.state === 'pending');
          if (asyncMode && pending) {
            listReadingsAfterQueue += 1;
            if (listReadingsAfterQueue >= 3) {
              pending.state = 'complete';
              pending.completedAt = Date.now();
              pending.summary = 'Polled reading summary after background completion.';
              found!.passages.push({
                id: 'p-polled-1',
                interviewId: input.interviewId,
                readingId: pending.id,
                source: 'reading',
                span: { turn: 2, start: 0, end: 25 },
                text: 'My lab partner showed it',
                code: { proposed: 'Lab partner demo' },
                modelReason: 'Shows peer introduction of the tool.',
              });
            }
          }
          return base.listReadings(input);
        },
      }),
    });

    const aside = await screen.findByRole('complementary', { name: 'Test on one interview' });

    // Edit Stage 1 focus so draft is dirty, pick Interview 12, and click Run test reading
    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'Focus specifically on lab partner demonstrations.' },
    });
    fireEvent.change(within(aside).getByLabelText('Interview'), {
      target: { value: 'int-12' },
    });
    expect(within(aside).getByRole('link', { name: 'Open transcript' })).toHaveAttribute(
      'href',
      '/studies/study-classroom-spring/interviews/12',
    );

    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    const immediateOutcome = await within(aside).findByText(
      'Saved protocol and completed a test reading for Interview 12.',
    );
    expect(document.activeElement).toBe(immediateOutcome);
    // Protocol auto-saved to version 4 BEFORE requestReading ran, so the reading recorded specRevision 4!
    expect(setup.dataset.found.study.revision).toBe(4);
    expect(within(aside).getByText('Reading generation 2 under version 4.')).toBeTruthy();

    // Now test asynchronous pending -> bounded polling -> completion + unmount cleanup
    vi.useFakeTimers();
    asyncMode = true;
    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(within(aside).getByText('Queued a test reading for Interview 12.')).toBeTruthy();
    expect(within(aside).getByText('Reading running…')).toBeTruthy();

    // First poll tick (listReadingsAfterQueue === 2 -> still pending)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEST_READING_POLL_MS);
    });
    expect(within(aside).getByText('Reading running…')).toBeTruthy();

    // Second poll tick (listReadingsAfterQueue === 3 -> complete!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEST_READING_POLL_MS);
    });
    expect(within(aside).getByText('Polled reading summary after background completion.')).toBeTruthy();
    expect(within(aside).getByText('Lab partner demo')).toBeTruthy();
    expect(within(aside).getByText('My lab partner showed it')).toBeTruthy();

    // Start one more pending run, unmount immediately, and advance timers to prove zero post-unmount polling!
    listReadingsAfterQueue = 0;
    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    await act(async () => {
      await Promise.resolve();
    });
    const callsAtUnmount = listReadingsAfterQueue;
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEST_READING_POLL_MS * 5);
    });
    expect(listReadingsAfterQueue).toBe(callsAtUnmount);
  });

  it('enforces Law 6 role-by-absence for Can read: shows full read-only protocol with zero edit chrome or test-reading controls', () => {
    renderPlace('day60', 'reader');

    expect(screen.getByText(/You can read this project/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download protocol (.md)' })).toBeTruthy();
    expect(screen.getByText('Origin of use')).toBeTruthy();
    expect(screen.getByText(`All analysis tasks use ${CLAUDE_LABEL}.`)).toBeTruthy();

    expect(screen.queryByRole('link', { name: 'Edit on Overview' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Change/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Done/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Paste starter codes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('mounts AnalysisProtocolPage inside StudyPlace with document title, h1 focus, and aria-current="page"', async () => {
    const setup = buildAnalysisProtocolSetup('day60', 'owner');
    const unavailable = async () => ({ status: 'unavailable' as const });
    const ports: ResearcherPorts = {
      shell: {
        async whoAmI() {
          return {
            status: 'person',
            person: ANA,
            memberships: [{ projectId: setup.dataset.projectId, personId: ANA.id, role: 'owner' }],
          };
        },
        readStudy: (input) => setup.controller.port.readStudy(input),
        async listProjects() {
          return {
            status: 'projects',
            projects: [
              {
                id: setup.dataset.projectId,
                name: setup.dataset.projectName,
                owner: ANA,
                role: 'owner',
                studies: 1,
                members: 2,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          };
        },
      },
      studies: {
        listProjects: unavailable,
        listStudies: unavailable,
        createProject: unavailable,
        createStudy: unavailable,
      },
      people: UNSERVED_PEOPLE_PORT,
      installation: UNSERVED_INSTALLATION_PORT,
      overview: {
        countInProgress: unavailable,
        listInterviews: unavailable,
        listLinks: unavailable,
        listCrossCaseReadings: unavailable,
        setCollecting: unavailable,
        endInProgress: unavailable,
        revokeLink: unavailable,
        saveStudyFraming: unavailable,
        createLink: unavailable,
      },
      protocol: {
        saveRevision: unavailable,
        saveInterviewProtocol: unavailable,
        saveStudyFraming: unavailable,
        readStudy: unavailable,
        listRevisions: unavailable,
        readRevision: unavailable,
      },
      interviews: UNSERVED_INTERVIEWS_PORT,
      analysis: setup.controller.port,
      files: UNSERVED_FILES_PORT,
      requestTurn: async () => ({ status: 'failed' as const }),
    };

    render(
      <AccessSessionProvider teamDomain="study.cloudflareaccess.com" onSignIn={() => {}}>
        <PortsProvider value={ports}>
          <ResearcherShell>
            <StudyProvider studyId={setup.frame.studyId}>
              <AnalysisProtocolPage />
            </StudyProvider>
          </ResearcherShell>
        </PortsProvider>
      </AccessSessionProvider>,
    );

    const h1 = await screen.findByRole('heading', { level: 1, name: 'Analysis protocol' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect(document.title).toContain('Analysis protocol');
    expect(document.title).toContain('Classroom AI, spring');
    const nav = screen.getByRole('navigation', { name: 'Study' });
    expect(within(nav).getByRole('link', { name: 'Analysis protocol' })).toHaveAttribute('aria-current', 'page');
  });

  it('rebases an unsaved tab draft seamlessly when Study framing saves a new version on Overview, and preserves conflicts when the analysis slice changed', async () => {
    const storage = createMemoryStorage();
    const studyId = 'study-classroom-autumn';
    const keyV3 = analysisDraftStorageKey({ personId: ANA.id, studyId, baseRevision: 3 });
    const keyV4 = analysisDraftStorageKey({ personId: ANA.id, studyId, baseRevision: 4 });

    // 1. Ana edits Reading focus + adds a starter code at version 3, then follows "Edit on Overview".
    const firstVisit = renderPlace('empty', 'owner', { storage });
    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'Attend to peer checking vs hand-written verification.' },
    });
    fireEvent.click(within(document.getElementById('focus')!).getByRole('button', { name: 'Continue' }));
    const codebookStage = document.getElementById('codebook')!;
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Paste starter codes' }));
    fireEvent.change(within(codebookStage).getByLabelText('Starter codes'), {
      target: { value: 'Hand sketch — Working the proof on scratch paper first' },
    });
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Add codes' }));
    expect(storage.getItem(keyV3)).toContain('Attend to peer checking vs hand-written verification.');
    firstVisit.unmount();

    // Returning from Overview after saving Study framing (revision bumped 3 -> 4 without changing the analysis slice):
    const secondVisit = renderPlace('empty', 'owner', {
      storage,
      mutate: (setup) => {
        const framing = extractStudyFraming(setup.initialFound.current.protocol);
        const updatedProtocol = applyStudyFraming(setup.initialFound.current.protocol, {
          ...framing,
          researchQuestion: 'How do undergraduates verify AI coursework on paper?',
        });
        setup.dataset.found.study.revision = 4;
        setup.dataset.found.current = {
          ...setup.dataset.found.current,
          revision: 4,
          protocol: updatedProtocol,
        };
        setup.initialFound = structuredClone(setup.dataset.found);
      },
    });

    expect(screen.getByText(/Restored your unsaved changes/)).toBeTruthy();
    expect(screen.getByText('How do undergraduates verify AI coursework on paper?')).toBeTruthy();
    expect((screen.getByLabelText('Reading focus') as HTMLTextAreaElement).value).toBe(
      'Attend to peer checking vs hand-written verification.',
    );
    expect(document.getElementById('codebook')?.textContent).toContain('Hand sketch');
    expect(storage.getItem(keyV3)).toBeNull();
    expect(storage.getItem(keyV4)).toContain('Attend to peer checking vs hand-written verification.');

    // Clicking Save commits version 5 cleanly with zero stale conflict, preserving both v4's research question and Ana's draft!
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved as version 5.');
    expect(secondVisit.setup.dataset.found.current.revision).toBe(5);
    expect(secondVisit.setup.dataset.found.current.protocol.researchQuestion).toBe(
      'How do undergraduates verify AI coursework on paper?',
    );
    expect(secondVisit.setup.dataset.found.current.protocol.reading.focus).toBe(
      'Attend to peer checking vs hand-written verification.',
    );
    expect(secondVisit.setup.dataset.found.current.protocol.reading.codebook.map((c) => c.label)).toEqual([
      'Hand sketch',
    ]);
    secondVisit.unmount();

    // 2. Same-slice change while away: Ben saves an analysis change in v4 while Ana's tab holds an unsaved v3 draft.
    const conflictStorage = createMemoryStorage();
    const beforeAway = renderPlace('empty', 'owner', { storage: conflictStorage });
    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'Ana’s unsaved focus before Overview.' },
    });
    beforeAway.unmount();

    renderPlace('empty', 'owner', {
      storage: conflictStorage,
      mutate: (setup) => {
        const benSlice = extractAnalysisProtocol(setup.initialFound.current.protocol);
        const updatedProtocol = applyAnalysisProtocol(setup.initialFound.current.protocol, {
          ...benSlice,
          reading: { ...benSlice.reading, focus: 'Ben’s saved focus in v4.' },
        });
        setup.dataset.found.study.revision = 4;
        setup.dataset.found.current = {
          ...setup.dataset.found.current,
          revision: 4,
          createdBy: { by: BEN.id },
          protocol: updatedProtocol,
        };
        setup.initialFound = structuredClone(setup.dataset.found);
      },
    });

    expect(screen.getByText(/Restored your unsaved changes/)).toBeTruthy();
    expect((screen.getByLabelText('Reading focus') as HTMLTextAreaElement).value).toBe(
      'Ana’s unsaved focus before Overview.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Ben Okafor saved version 4 while you were editing/);
  });

  it('keeps keyboard focus on stage inputs during background poll completion, checks ambiguous generation advances, flags stale-spec active runs, and renders servedModel', async () => {
    let mode: 'ambiguous-no-run' | 'ambiguous-committed' | 'stale-existing' | 'async-Served' = 'ambiguous-no-run';
    let pollCount = 0;

    const { container } = renderPlace('imported', 'owner', {
      wrapPort: (base, s) => ({
        ...base,
        async requestReading(input) {
          const found = s.dataset.interviews.find((entry) => entry.item.id === input.interviewId)!;
          if (mode === 'ambiguous-no-run') {
            return { status: 'ambiguous' };
          }
          if (mode === 'ambiguous-committed') {
            const nextGen = found.readings.reduce((max, r) => Math.max(max, r.generation), 0) + 1;
            found.readings.push({
              id: `reading-${input.interviewId}-g${nextGen}`,
              interviewId: input.interviewId,
              runId: `run-ambig-${nextGen}`,
              generation: nextGen,
              specRevision: s.dataset.found.study.revision,
              state: 'complete',
              model: { ...s.dataset.found.current.protocol.models.reading },
              execution: { release: '6.10.0', model: 'claude-sonnet-5-5-20261022', routedProvider: null },
              completedAt: Date.now(),
              summary: 'Ambiguous reading that actually committed.',
            });
            return { status: 'ambiguous' };
          }
          if (mode === 'stale-existing') {
            // Simulate an already-running reading whose specRevision is older (version 3) than the newly saved version 4!
            const oldGen = found.readings.reduce((max, r) => Math.max(max, r.generation), 0) + 1;
            found.readings.push({
              id: `reading-${input.interviewId}-g${oldGen}`,
              interviewId: input.interviewId,
              runId: `run-old-spec-${oldGen}`,
              generation: oldGen,
              specRevision: 3,
              state: 'started',
              model: { ...s.dataset.found.current.protocol.models.reading },
              execution: null,
              completedAt: null,
              summary: null,
            });
            return { status: 'existing', runId: `run-old-spec-${oldGen}`, generation: oldGen };
          }
          // 'async-Served': queue pending run that settles on poll with a distinct served execution.model
          const nextGen = found.readings.reduce((max, r) => Math.max(max, r.generation), 0) + 1;
          found.readings.push({
            id: `reading-${input.interviewId}-g${nextGen}`,
            interviewId: input.interviewId,
            runId: `run-poll-${nextGen}`,
            generation: nextGen,
            specRevision: s.dataset.found.study.revision,
            state: 'pending',
            model: { ...s.dataset.found.current.protocol.models.reading },
            execution: null,
            completedAt: null,
            summary: null,
          });
          return { status: 'accepted', runId: `run-poll-${nextGen}`, generation: nextGen };
        },
        async listReadings(input) {
          const found = s.dataset.interviews.find((entry) => entry.item.id === input.interviewId);
          const active = found?.readings.find((r) => r.state === 'pending' || r.state === 'started');
          if (mode === 'async-Served' && active) {
            pollCount += 1;
            if (pollCount >= 2) {
              active.state = 'complete';
              active.completedAt = Date.now();
              active.execution = { release: '6.10.0', model: 'claude-sonnet-5-5-20261022', routedProvider: null };
              active.summary = 'Completed quietly in background while researcher kept typing.';
            }
          }
          return base.listReadings(input);
        },
      }),
    });

    const aside = await screen.findByRole('complementary', { name: 'Test on one interview' });
    // Interview 12 starts with an older completed generation-1 reading in 'imported'.
    fireEvent.change(within(aside).getByLabelText('Interview'), { target: { value: 'int-12' } });

    // 1. (#4/#9) Ambiguous request that did NOT create generation 2: Check must NOT mistake generation 1 for the requested test!
    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    await within(aside).findByText(/Could not confirm whether that test reading started\./);
    fireEvent.click(within(aside).getByRole('button', { name: 'Check' }));
    const notStarted = await within(aside).findByText('No new test reading started. Run a test reading when ready.');
    expect(document.activeElement).toBe(notStarted);

    // 2. (#4/#9 + #18) Ambiguous request that DID commit generation 2: Check reports ready and renders servedModel (`served as`)!
    mode = 'ambiguous-committed';
    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    await within(aside).findByText(/Could not confirm whether that test reading started\./);
    fireEvent.click(within(aside).getByRole('button', { name: 'Check' }));
    const readyOutcome = await within(aside).findByText('Test reading ready for Interview 12.');
    expect(document.activeElement).toBe(readyOutcome);
    expect(within(aside).getByText(`claude:${CLAUDE_MODEL_ID}`)).toBeTruthy();
    expect(within(aside).getByText('claude-sonnet-5-5-20261022')).toBeTruthy();
    expect(aside.textContent).toContain('served as');

    // 3. (#8 UI) Auto-saving dirty protocol (v3 -> v4) when `existing` returns an older specRevision (v3) reports truthfully!
    mode = 'stale-existing';
    fireEvent.change(screen.getByLabelText('Reading focus'), {
      target: { value: 'Updated focus for version 4.' },
    });
    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    const olderRunning = await within(aside).findByText(
      'Saved as version 4. A reading from version 3 is still running; wait for it to finish, then run a test reading.',
    );
    expect(document.activeElement).toBe(olderRunning);

    // 4. (#2/#20) Background poll completion NEVER steals keyboard focus from the stage textarea being edited!
    vi.useFakeTimers();
    mode = 'async-Served';
    pollCount = 0;
    const interviewSelect = within(aside).getByLabelText('Interview') as HTMLSelectElement;
    const otherInterviewId = [...interviewSelect.options].find((opt) => opt.value !== 'int-12')!.value;
    fireEvent.change(interviewSelect, { target: { value: otherInterviewId } });
    fireEvent.click(within(aside).getByRole('button', { name: 'Run test reading' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(within(aside).getByText('Reading running…')).toBeTruthy();

    const focusTextarea = screen.getByLabelText('Reading focus') as HTMLTextAreaElement;
    focusTextarea.focus();
    fireEvent.change(focusTextarea, { target: { value: 'Typing mid-sentence while background reading finishes…' } });
    expect(document.activeElement).toBe(focusTextarea);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEST_READING_POLL_MS);
    });
    expect(document.activeElement).toBe(focusTextarea);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEST_READING_POLL_MS);
    });
    // Reading updated in place, politely announced, and keyboard focus NEVER left the textarea!
    expect(within(aside).getByText('Completed quietly in background while researcher kept typing.')).toBeTruthy();
    expect(document.activeElement).toBe(focusTextarea);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toMatch(
      /^Test reading ready for Interview \d+\.$/,
    );
  });

  it('guards CAS base on idempotent receipt replay (#7), keeps pasted codebook text verbatim (#13), and restores focus on Paste Cancel & ModelPicker Done (Law 14)', async () => {
    let saveCalls = 0;
    let releaseFirstSave: (() => void) | null = null;

    renderPlace('empty', 'owner', {
      wrapPort: (base, setup) => ({
        ...base,
        async saveAnalysisProtocol(input) {
          saveCalls += 1;
          if (saveCalls === 1) {
            await new Promise<void>((resolve) => {
              releaseFirstSave = resolve;
            });
            const saved = await base.saveAnalysisProtocol(input);
            if (saved.status !== 'saved') return saved;
            // Simulate teammate Ben saving version 5 with a conflicting analysis slice BEFORE our replayed v4 receipt returns!
            const benProtocol = applyAnalysisProtocol(saved.current.protocol, {
              ...extractAnalysisProtocol(saved.current.protocol),
              reading: {
                ...saved.current.protocol.reading,
                focus: 'Ben’s concurrent v5 focus.',
              },
            });
            setup.dataset.found.study.revision = 5;
            setup.dataset.found.current = {
              ...saved.current,
              revision: 5,
              createdBy: { by: BEN.id },
              protocol: benProtocol,
            };
            return {
              status: 'saved',
              revision: saved.revision,
              current: structuredClone(setup.dataset.found.current),
              people: [ANA, BEN],
            };
          }
          return base.saveAnalysisProtocol(input);
        },
      }),
    });

    // 1. (#7) Save v4 while typing post-flight edits; receipt replays `{ revision: 4, current: v5 }`.
    const focusTextarea = screen.getByLabelText('Reading focus');
    fireEvent.change(focusTextarea, { target: { value: 'Ana’s v4 focus.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(releaseFirstSave).not.toBeNull());

    // Type further edits while save is in flight
    fireEvent.change(focusTextarea, { target: { value: 'Ana’s v6 follow-up focus.' } });
    await act(async () => {
      releaseFirstSave!();
    });

    // Subsequent Save MUST send Ana's committed v4 slice as `base` (not Ben's v5 slice!) so Ben's v5 triggers `stale`!
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Ben Okafor saved version 5 while you were editing/);
    fireEvent.click(screen.getByRole('button', { name: 'Use saved version' }));
    await screen.findByText('Showing version 5 as it was saved. Your draft was discarded.');

    // 2. (+Kimi Law-14) Focus returns to `Paste starter codes` on `Cancel`, and to `#change-model-all` on `AnalysisModelPicker` `Done`.
    fireEvent.click(screen.getByRole('button', { name: 'Change Codebook' }));
    const codebookStage = document.getElementById('codebook')!;
    const pasteOpenBtn = within(codebookStage).getByRole('button', { name: 'Paste starter codes' });
    fireEvent.click(pasteOpenBtn);
    expect(document.activeElement).toBe(within(codebookStage).getByLabelText('Starter codes'));
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(within(codebookStage).getByRole('button', { name: 'Paste starter codes' }));

    fireEvent.click(screen.getByRole('button', { name: 'Change Analysis models' }));
    const modelsStage = document.getElementById('models')!;
    fireEvent.click(within(modelsStage).getByRole('button', { name: 'Change, model for all analysis tasks' }));
    fireEvent.click(within(modelsStage).getByRole('button', { name: 'Done' }));
    const changeAllBtn = within(modelsStage).getByRole('button', { name: 'Change, model for all analysis tasks' });
    expect(changeAllBtn).toHaveAttribute('id', 'change-model-all');
    expect(document.activeElement).toBe(changeAllBtn);

    // 3. (#13) Pasting starter codes over 200 / 2,000 chars keeps words verbatim (never silently `.slice`d) and flags them via Save -> Show me!
    fireEvent.click(screen.getByRole('button', { name: 'Change Codebook' }));
    const prefix200 = 'A'.repeat(200);
    const longLabelA = `${prefix200}-alpha`;
    const longLabelB = `${prefix200}-beta`;
    const longDef = 'D'.repeat(2050);

    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Paste starter codes' }));
    fireEvent.change(within(codebookStage).getByLabelText('Starter codes'), {
      target: {
        value: `${longLabelA} — ${longDef}\n${longLabelB} — Distinct suffix after 200 chars`,
      },
    });
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Add codes' }));
    expect(within(codebookStage).getByText('Added 2 codes to the codebook.')).toBeTruthy();
    expect(within(codebookStage).getByText(longLabelA)).toBeTruthy();
    expect(within(codebookStage).getByText(longLabelB)).toBeTruthy();
    expect(within(codebookStage).getByText(longDef)).toBeTruthy();

    // Settle Stage 2, click Save -> refused Notice -> Show me reopens Stage 2 and focuses the over-limit code input!
    fireEvent.click(within(codebookStage).getByRole('button', { name: 'Done Codebook' }));
    expect(codebookStage).toHaveAttribute('data-stage', 'settled');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText(/can’t be saved as written/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(codebookStage).toHaveAttribute('data-stage', 'open');
    const codeNameInput = within(codebookStage).getByLabelText('Code name') as HTMLInputElement;
    expect(document.activeElement).toBe(codeNameInput);
    expect(codeNameInput.value).toBe(longLabelA);
  });
});
