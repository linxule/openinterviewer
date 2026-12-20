import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildFilesFixture, type FixtureRole } from '@/app/dev/files/fixtures';
import { S as ProtocolS } from '@/components/protocol/strings';
import {
  downloadExportFromApi,
  exportUrlFor,
  FilesPlace,
  S,
  type DownloadHandler,
  type DownloadTarget,
  type FilesPort,
} from '@/components/files';

const NOW = Date.UTC(2026, 10, 15, 12, 0, 0);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function openFilesPlace(
  as: FixtureRole,
  overrides: {
    download?: DownloadHandler;
    port?: Partial<FilesPort>;
  } = {},
) {
  const bundle = buildFilesFixture('day10', as, NOW);
  const calls: DownloadTarget[] = [];
  const defaultDownload: DownloadHandler = async (target) => {
    calls.push(target);
    return bundle.download(target);
  };
  const port: FilesPort = {
    ...bundle.port,
    ...overrides.port,
  };
  const utils = render(
    <FilesPlace
      frame={bundle.frame}
      found={bundle.found}
      project={bundle.project}
      port={port}
      download={overrides.download ?? defaultDownload}
    />,
  );
  return { ...bundle, calls, port, ...utils };
}

describe('the 6.0 Files place', () => {
  it('gives Can read collaborators every study, consent, and project download while showing zero destructive controls', async () => {
    const { calls } = openFilesPlace('reader');

    // StudyFrame role-by-absence banner for Can read
    expect(screen.getByText(/You can read this project/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: S.studyFiles.formatsLabel })).toBeInTheDocument();

    // Consent pages is folded at rest, summarizing saved versions; unfolding reveals version buttons
    const consentRegion = screen.getByRole('region', { name: S.consent.title });
    expect(await within(consentRegion).findByText('3 saved versions.')).toBeInTheDocument();
    expect(within(consentRegion).queryByRole('button', { name: 'View Français, version 3' })).toBeNull();
    fireEvent.click(within(consentRegion).getByRole('button', { name: 'Show Consent pages' }));
    expect(await screen.findByText(/Version 3/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'View Français, version 3' })).toBeInTheDocument();

    // All downloads are available to Can read
    expect(screen.getByRole('heading', { level: 3, name: S.studyFiles.protocolsTitle })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.interviewProtocolAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.analysisProtocolAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.archiveAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.transcriptsAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.interviewsCsvAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.turnsCsvAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.readingsCsvAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.passagesCsvAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.codesCsvAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.memosCsvAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.jsonlAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.studyFiles.jsonAction })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.projectFiles.downloadZip })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S.projectFiles.downloadTranscripts })).toBeInTheDocument();

    // Zero destructive controls or headings for Can read!
    expect(screen.queryByRole('region', { name: S.deleteStudy.title })).toBeNull();
    expect(screen.queryByRole('button', { name: S.deleteStudy.trigger })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();

    // Can read downloads Readings (.csv) and the project archive, receiving focus on the outcome notice
    fireEvent.click(screen.getByRole('button', { name: S.studyFiles.readingsCsvAction }));
    const readingsOutcome = await screen.findByText('Downloaded classroom-ai-spring-readings.csv.');
    expect(document.activeElement).toBe(readingsOutcome);

    fireEvent.click(screen.getByRole('button', { name: S.projectFiles.downloadZip }));
    const outcome = await screen.findByText('Downloaded teachers-and-ai-export.zip.');
    expect(calls).toEqual([
      { scope: 'study', studyId: 'study-classroom', format: 'readings-csv' },
      { scope: 'project', projectId: 'project-teachers', format: 'zip' },
    ]);
    expect(document.activeElement).toBe(outcome);
  });

  it('keeps Delete study absent for Can edit collaborators as well', async () => {
    openFilesPlace('editor');
    expect(await screen.findByText('3 saved versions.')).toBeInTheDocument();
    expect(screen.queryByText(/You can read this project/)).toBeNull();
    expect(screen.getByRole('button', { name: S.studyFiles.archiveAction })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: S.deleteStudy.title })).toBeNull();
    expect(screen.queryByRole('button', { name: S.deleteStudy.trigger })).toBeNull();
  });

  it('shows Delete study only to Owner with one inline confirmation, no checkbox or browser dialog, and immediate focus management', async () => {
    let deleteCount = 0;
    openFilesPlace('owner', {
      port: {
        deleteStudy: async () => {
          deleteCount += 1;
          return { status: 'deleted' };
        },
      },
    });

    expect(await screen.findByText('3 saved versions.')).toBeInTheDocument();

    const deleteRegion = screen.getByRole('region', { name: S.deleteStudy.title });
    expect(within(deleteRegion).queryByText(/Permanently deletes/)).toBeNull();
    const trigger = within(deleteRegion).getByRole('button', { name: S.deleteStudy.trigger });

    // Open inline confirmation: zero checkboxes, zero browser confirm() calls
    fireEvent.click(trigger);
    expect(within(deleteRegion).getByText('Delete Classroom AI, spring and its 41 interviews?')).toBeInTheDocument();
    expect(within(deleteRegion).queryByRole('checkbox')).toBeNull();

    // Cancel returns focus to the trigger without deleting
    fireEvent.click(within(deleteRegion).getByRole('button', { name: S.deleteStudy.cancel }));
    expect(deleteCount).toBe(0);
    const restoredTrigger = within(deleteRegion).getByRole('button', { name: S.deleteStudy.trigger });
    expect(document.activeElement).toBe(restoredTrigger);

    // Reopen and confirm permanent deletion; focus moves immediately to the deletion confirmation status
    fireEvent.click(restoredTrigger);
    fireEvent.click(within(deleteRegion).getByRole('button', { name: S.deleteStudy.confirm }));

    const deletedNotice = await screen.findByText('Classroom AI, spring was deleted from this installation.');
    expect(deleteCount).toBe(1);
    expect(document.activeElement).toBe(deletedNotice);
    expect(screen.getByRole('link', { name: 'Back to Teachers and AI' })).toHaveAttribute('href', '/projects/project-teachers');
  });

  it('previews rendered consent pages per version and language inside PaperFrame and returns focus on Hide', async () => {
    openFilesPlace('reader');
    expect(await screen.findByText('3 saved versions.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show Consent pages' }));

    const viewLatestFr = await screen.findByRole('button', { name: 'View Français, version 3' });
    fireEvent.click(viewLatestFr);

    const previewRegion = await screen.findByRole('region', { name: 'What a participant reads · version 3' });
    expect(document.activeElement?.contains(previewRegion)).toBe(true);
    expect(within(previewRegion).getByRole('heading', { name: 'Classroom AI, spring' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: S.consent.hidePreview }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'What a participant reads · version 3' })).toBeNull();
    });
    expect(document.activeElement).toBe(viewLatestFr);
  });

  it('shows a version’s consent page as the protocol does, naming a missing translation in the same words', async () => {
    const base = buildFilesFixture('day10', 'reader', NOW);
    const current = base.found.current;
    const [first, ...rest] = current.protocol.consent.blocks;
    const untranslated = { ...current, revision: 2, protocol: { ...current.protocol, consent: { ...current.protocol.consent, blocks: [{ text: { en: first.text.en } }, ...rest] } } };
    openFilesPlace('reader', { port: { readRevision: async () => ({ status: 'found', revision: untranslated, people: base.found.people }) } });
    expect(await screen.findByText('3 saved versions.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show Consent pages' }));

    fireEvent.click(await screen.findByRole('button', { name: 'View Français, version 2' }));
    const previewRegion = await screen.findByRole('region', { name: 'What a participant reads · version 2' });
    expect(within(previewRegion).getByText(`${ProtocolS.consent.gap('fr')} (1)`)).toBeInTheDocument();
  });

  it('moves focus onto the first language button when "Load languages" unmounts on older versions (>10 versions)', async () => {
    const base = buildFilesFixture('day10', 'reader', NOW);
    const currentRev = base.found.current;
    const twelveRevisions = Array.from({ length: 12 }, (_, idx) => {
      const revNum = 12 - idx;
      return {
        revision: revNum,
        createdAt: NOW - idx * 86_400_000,
        createdBy: { by: base.found.people[0].id },
        interviews: 2,
        inProgress: 0,
      };
    });

    openFilesPlace('reader', {
      port: {
        listRevisions: async () => ({
          status: 'revisions',
          revisions: twelveRevisions,
          people: base.found.people,
        }),
        readRevision: async ({ revision }) => ({
          status: 'found',
          revision: { ...currentRev, revision },
          people: base.found.people,
        }),
      },
    });

    expect(await screen.findByText('12 saved versions.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show Consent pages' }));
    const loadOldest = await screen.findByRole('button', { name: 'Load languages, version 1' });
    loadOldest.focus();
    fireEvent.click(loadOldest);

    const viewV1En = await screen.findByRole('button', { name: 'View English, version 1' });
    expect(document.activeElement).toBe(viewV1En);
  });

  it('reports mid-export snapshot changes cleanly and moves focus to the failure message without claiming success', async () => {
    openFilesPlace('owner', {
      download: async () => ({ status: 'changed' }),
    });

    fireEvent.click(screen.getByRole('button', { name: S.studyFiles.archiveAction }));
    const changedNotice = await screen.findByText(S.download.changed);
    expect(document.activeElement).toBe(changedNotice);
    expect(screen.queryByText(/^Downloaded .+\.$/)).toBeNull();
  });

  it('refuses to save truncated ZIP or Markdown HTTP responses lacking their final completion sentinel', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]), { status: 200 }),
    );
    expect(await downloadExportFromApi({ scope: 'study', studyId: 'study-classroom', format: 'zip' })).toEqual({
      status: 'changed',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('# Classroom AI — interview transcripts\n\n## Interview 1\n\n> Partial stream without footer\n', {
        status: 200,
      }),
    );
    expect(await downloadExportFromApi({ scope: 'study', studyId: 'study-classroom', format: 'transcripts' })).toEqual({
      status: 'changed',
    });

    expect(createObjectUrl).not.toHaveBeenCalled();
  });

  it('does not fold Consent pages or claim 1 saved version when listRevisions fails', async () => {
    openFilesPlace('reader', {
      port: {
        listRevisions: async () => ({ status: 'unavailable' }),
      },
    });

    await screen.findByText(S.load.unavailable);
    const consentRegion = screen.getByRole('region', { name: S.consent.title });
    expect(within(consentRegion).queryByText('1 saved version.')).toBeNull();
    expect(within(consentRegion).queryByRole('button', { name: 'Show Consent pages' })).toBeNull();
    expect(within(consentRegion).getByRole('button', { name: 'View Français, version 3' })).toBeInTheDocument();
  });

  it('downloads standalone interview and analysis protocol Markdown files with Outcome focus', async () => {
    expect(
      exportUrlFor({ scope: 'study', studyId: 'study-classroom', format: 'interview-protocol' }),
    ).toBe('/api/export/studies/study-classroom?format=interview-protocol');
    expect(
      exportUrlFor({ scope: 'study', studyId: 'study-classroom', format: 'analysis-protocol' }),
    ).toBe('/api/export/studies/study-classroom?format=analysis-protocol');

    const calls: DownloadTarget[] = [];
    openFilesPlace('reader', {
      download: async (target) => {
        calls.push(target);
        const filename =
          target.scope === 'study' && target.format === 'interview-protocol'
            ? 'classroom-ai-spring-interview-protocol.md'
            : 'classroom-ai-spring-analysis-protocol.md';
        return { status: 'downloaded', filename };
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Download interview protocol (.md)' }));
    const ipOutcome = await screen.findByText('Downloaded classroom-ai-spring-interview-protocol.md.');
    expect(ipOutcome).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Download analysis protocol (.md)' }));
    const apOutcome = await screen.findByText('Downloaded classroom-ai-spring-analysis-protocol.md.');
    expect(apOutcome).toHaveFocus();

    expect(calls).toEqual([
      { scope: 'study', studyId: 'study-classroom', format: 'interview-protocol' },
      { scope: 'study', studyId: 'study-classroom', format: 'analysis-protocol' },
    ]);

    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('# Classroom AI, spring — interview protocol\n', {
        status: 200,
        headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
      }),
    );
    expect(
      await downloadExportFromApi({ scope: 'study', studyId: 'study-classroom', format: 'interview-protocol' }),
    ).toEqual({
      status: 'downloaded',
      filename: 'study-classroom-interview-protocol.md',
    });
    expect(anchorClick).toHaveBeenCalledTimes(1);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('   ', { status: 200 }));
    expect(
      await downloadExportFromApi({ scope: 'study', studyId: 'study-classroom', format: 'analysis-protocol' }),
    ).toEqual({ status: 'changed' });
  });

  it('deduplicates unchanged consent versions in Consent pages while keeping total interview counts for Delete study', async () => {
    const base = buildFilesFixture('day10', 'owner', NOW);
    const currentRev = base.found.current;
    const revisionsWithCodebookSaves = [
      {
        revision: 4,
        createdAt: NOW - 86_400_000,
        createdBy: { by: base.found.people[1].id },
        interviews: 5,
        inProgress: 0,
        interviewChanged: false,
        consentChanged: false,
      },
      {
        revision: 3,
        createdAt: NOW - 2 * 86_400_000,
        createdBy: { by: base.found.people[0].id },
        interviews: 12,
        inProgress: 0,
        interviewChanged: false,
        consentChanged: false,
      },
      {
        revision: 2,
        createdAt: NOW - 5 * 86_400_000,
        createdBy: { by: base.found.people[0].id },
        interviews: 14,
        inProgress: 0,
        interviewChanged: true,
        consentChanged: true,
      },
      {
        revision: 1,
        createdAt: NOW - 10 * 86_400_000,
        createdBy: { by: base.found.people[0].id },
        interviews: 10,
        inProgress: 0,
        interviewChanged: true,
        consentChanged: true,
      },
    ];

    openFilesPlace('owner', {
      port: {
        listRevisions: async () => ({
          status: 'revisions',
          revisions: revisionsWithCodebookSaves,
          people: base.found.people,
        }),
        readRevision: async ({ revision }) => ({
          status: 'found',
          revision: { ...currentRev, revision },
          people: base.found.people,
        }),
      },
    });

    const consentRegion = screen.getByRole('region', { name: S.consent.title });
    expect(await within(consentRegion).findByText('2 saved versions.')).toBeInTheDocument();
    fireEvent.click(within(consentRegion).getByRole('button', { name: 'Show Consent pages' }));

    expect(await within(consentRegion).findByText(/Version 2/)).toBeInTheDocument();
    expect(within(consentRegion).getByText(/Version 1/)).toBeInTheDocument();
    expect(within(consentRegion).queryByText(/Version 3/)).toBeNull();
    expect(within(consentRegion).queryByText(/Version 4/)).toBeNull();

    // Delete study still sums all 41 interviews across versions 1..4!
    const deleteRegion = screen.getByRole('region', { name: S.deleteStudy.title });
    fireEvent.click(within(deleteRegion).getByRole('button', { name: S.deleteStudy.trigger }));
    expect(within(deleteRegion).getByText('Delete Classroom AI, spring and its 41 interviews?')).toBeInTheDocument();
  });
});
