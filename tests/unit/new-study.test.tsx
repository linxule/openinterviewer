import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import NewStudyPage from '@/app/(researcher)/studies/new/page';
import { ANA, fixturePorts } from '@/app/dev/shell/fixtures';
import { NewStudy } from '@/components/shell/NewStudy';
import { nextGround } from '@/lib/protocol/ground';
import type { MethodInput } from '@/lib/storage/methods';
import { IDEMPOTENCY_KEY } from '@/lib/storage/types';
import { navigation } from './shell/navigation';
import { renderPage } from './shell/render';

vi.mock('next/navigation', async () => (await import('./shell/navigation')).navigationMock());

const landedOnNewStudy = () =>
  vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'New study' })).toHaveFocus());

beforeEach(() => {
  document.title = 'OpenInterviewer';
  navigation.pathname = '/studies/new';
  navigation.search = 'project=teachers-and-ai';
  navigation.push.mockReset();
  navigation.replace.mockReset();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('NewStudy 20-second doorway', () => {
  it('renders a calm single-sheet doorway, defaults to paused collection and Design interview protocol, and creates version 1', async () => {
    const ports = fixturePorts('empty', 'owner');
    const createStudy = vi.fn(ports.studies.createStudy);
    const onSaved = vi.fn();

    renderPage(
      <NewStudy projectId="teachers-and-ai" onSaved={onSaved} />,
      { ...ports, studies: { ...ports.studies, createStudy } },
    );
    await landedOnNewStudy();

    expect(document.title).toBe('New study · OpenInterviewer');
    expect(screen.getByRole('link', { name: 'Teachers and AI' })).toHaveAttribute('href', '/projects/teachers-and-ai');
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/projects/teachers-and-ai');
    expect(screen.queryByRole('navigation', { name: 'Study' })).not.toBeInTheDocument();

    const nameInput = screen.getByRole('textbox', { name: 'Study name' });
    expect(nameInput).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Create study' })).toBeDisabled();

    expect(screen.getByRole('radio', { name: 'Vermilion' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Design interview protocol' })).toBeChecked();

    fireEvent.change(nameInput, { target: { value: '  Marking with AI  ' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Cobalt' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Research question' }), {
      target: { value: '  How do teachers check automated feedback?  ' },
    });

    const submit = screen.getByRole('button', { name: 'Create study' });
    expect(submit).toBeEnabled();
    expect(window.sessionStorage.getItem('oi:new-study:teachers-and-ai')).toBeTruthy();

    fireEvent.click(submit);
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    const [createdId, destinationPath] = onSaved.mock.calls[0] as [string, string];
    expect(destinationPath).toBe(`/studies/${createdId}/interview-protocol`);
    expect(window.sessionStorage.getItem('oi:new-study:teachers-and-ai')).toBeNull();
    expect(window.sessionStorage.getItem('oi:new-study-attempt:teachers-and-ai')).toBeNull();

    expect(createStudy).toHaveBeenCalledTimes(1);
    const sent = createStudy.mock.calls[0][0] as Omit<MethodInput<'createStudy'>, 'actor' | 'now'>;
    expect(sent).toEqual({
      projectId: 'teachers-and-ai',
      studyId: createdId,
      name: 'Marking with AI',
      ground: 'cobalt',
      researchQuestion: 'How do teachers check automated feedback?',
      collecting: 'paused',
      idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY),
    });

    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    expect(
      listed.status === 'studies'
        && listed.studies.map((s) => [s.id, s.name, s.revision, s.ground, s.collecting]),
    ).toEqual([[createdId, 'Marking with AI', 1, 'cobalt', 'paused']]);
  });

  it.each([
    ['Import transcripts', (id: string) => `/studies/${id}/interviews?import=1`],
    ['Design interview protocol', (id: string) => `/studies/${id}/interview-protocol`],
    ['Design analysis protocol', (id: string) => `/studies/${id}/analysis-protocol`],
  ] as const)('routes "%s" directly to its starting destination via NewStudyPage', async (choiceLabel, expectedPath) => {
    const ports = fixturePorts('empty', 'editor');
    renderPage(<NewStudyPage />, ports);
    await landedOnNewStudy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), {
      target: { value: `Study for ${choiceLabel}` },
    });
    fireEvent.click(screen.getByRole('radio', { name: choiceLabel }));
    fireEvent.click(screen.getByRole('button', { name: 'Create study' }));

    await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledTimes(1));
    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    if (listed.status !== 'studies') throw new Error(listed.status);
    expect(navigation.replace).toHaveBeenCalledWith(expectedPath(listed.studies[0].id));
  });

  it('picks nextGround(taken) so a new study starts on a colour no sibling study uses yet', async () => {
    const ports = fixturePorts('one', 'owner');
    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    if (listed.status !== 'studies') throw new Error(listed.status);
    const taken = listed.studies.map((study) => study.ground);

    renderPage(<NewStudy projectId="teachers-and-ai" onSaved={() => {}} />, ports);
    await landedOnNewStudy();

    const checked = within(screen.getByRole('group', { name: 'Color' }))
      .getAllByRole('radio')
      .filter((radio) => (radio as HTMLInputElement).checked);
    expect(checked.map((radio) => (radio as HTMLInputElement).value)).toEqual([nextGround(taken)]);
  });

  it('preserves studyId and idempotencyKey across unavailable and ambiguous retries, and resets after key-reused', async () => {
    const ports = fixturePorts('empty', 'owner');
    const calls: Array<Omit<MethodInput<'createStudy'>, 'actor' | 'now'>> = [];
    const createStudy = vi
      .fn<typeof ports.studies.createStudy>()
      .mockImplementationOnce(async (input) => {
        calls.push(input);
        return { status: 'unavailable' };
      })
      .mockImplementationOnce(async (input) => {
        calls.push(input);
        return { status: 'ambiguous' };
      })
      .mockImplementationOnce(async (input) => {
        calls.push(input);
        return ports.studies.createStudy(input);
      });
    const onSaved = vi.fn();

    renderPage(
      <NewStudy projectId="teachers-and-ai" onSaved={onSaved} />,
      { ...ports, studies: { ...ports.studies, createStudy } },
    );
    await landedOnNewStudy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), {
      target: { value: 'Resilient study' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Import transcripts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create study' }));

    expect(await screen.findByText('That didn’t go through. Nothing was saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByText(/We couldn’t confirm whether the study was created/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(3);
    expect(calls[1].studyId).toBe(calls[0].studyId);
    expect(calls[2].studyId).toBe(calls[0].studyId);
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
    expect(calls[2].idempotencyKey).toBe(calls[0].idempotencyKey);
    expect(onSaved).toHaveBeenCalledWith(calls[0].studyId, `/studies/${calls[0].studyId}/interviews?import=1`);
  });

  it('mints a fresh idempotencyKey when the store replies key-reused', async () => {
    const ports = fixturePorts('empty', 'owner');
    const keys: string[] = [];
    const createStudy = vi
      .fn<typeof ports.studies.createStudy>()
      .mockImplementationOnce(async (input) => {
        keys.push(input.idempotencyKey);
        return { status: 'key-reused' };
      })
      .mockImplementationOnce(async (input) => {
        keys.push(input.idempotencyKey);
        return ports.studies.createStudy(input);
      });
    const onSaved = vi.fn();

    renderPage(
      <NewStudy projectId="teachers-and-ai" onSaved={onSaved} />,
      { ...ports, studies: { ...ports.studies, createStudy } },
    );
    await landedOnNewStudy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), { target: { value: 'Fresh key study' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create study' }));
    expect(await screen.findByText('That save request expired. Press Create study to try again.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create study' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('is not offered to a reader or for a project the signed-in account cannot access', async () => {
    const sentence = `You’re signed in as ${ANA.email}, and that account cannot start a study in a project at this address.`;
    const { unmount } = renderPage(<NewStudy projectId="teachers-and-ai" onSaved={() => {}} />, fixturePorts('empty', 'reader'));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Teachers and AI')).not.toBeInTheDocument();
    unmount();

    renderPage(<NewStudy projectId="someone-elses" onSaved={() => {}} />, fixturePorts('empty', 'editor'));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  it('does not redirect or call onSaved when NewStudy unmounts before an in-flight createStudy resolves', async () => {
    const ports = fixturePorts('empty', 'owner');
    let resolveCreation!: (reply: Awaited<ReturnType<typeof ports.studies.createStudy>>) => void;
    const createStudy = vi.fn<typeof ports.studies.createStudy>().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreation = resolve;
        }),
    );
    const onSaved = vi.fn();

    const { unmount } = renderPage(
      <NewStudy projectId="teachers-and-ai" onSaved={onSaved} />,
      { ...ports, studies: { ...ports.studies, createStudy } },
    );
    await landedOnNewStudy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), {
      target: { value: 'Cancelled mid-flight' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create study' }));
    expect(createStudy).toHaveBeenCalledTimes(1);
    const sent = createStudy.mock.calls[0][0];

    // Researcher clicks Cancel / navigates away before createStudy resolves.
    unmount();

    resolveCreation({ status: 'created', studyId: sent.studyId, revision: 1 });
    await Promise.resolve();
    await Promise.resolve();

    expect(onSaved).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('oi:new-study:teachers-and-ai')).toBeNull();
    expect(window.sessionStorage.getItem('oi:new-study-attempt:teachers-and-ai')).toBeNull();
  });
});
