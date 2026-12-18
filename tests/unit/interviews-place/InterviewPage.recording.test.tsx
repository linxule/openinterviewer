import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { InterviewPage } from '@/components/interviews/InterviewPage';
import { ROLES, shellFor, STUDIES, type StudyName } from '@/app/dev/interviews/fixtures';
import { memoryPort } from '@/app/dev/interviews/memoryPort';

const HREF = '/studies/study-classroom/interviews';

async function open(studyName: StudyName, number: number) {
  const study = STUDIES[studyName]();
  const view = render(<InterviewPage {...shellFor(study, 'owner', number)} port={memoryPort(study, { person: ROLES.owner.me, role: ROLES.owner.role })} href={HREF} number={number} />);
  await screen.findByRole('list', { name: 'Transcript' });
  await screen.findByRole('heading', { name: 'Reading' });
  return { study, view };
}

const player = () => document.querySelector('audio');
const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const attach = (name: string) => fireEvent.change(picker(), { target: { files: [new File(['sound'], name, { type: 'audio/mpeg' })] } });
const play = (time: string, turn: number) => screen.getByRole('button', { name: `Play from ${time}, turn ${turn}` });

let made = 0;
const createObjectURL = vi.fn((_file: Blob) => `blob:recording-${(made += 1)}`);
const revokeObjectURL = vi.fn();
const playing = vi.fn(() => Promise.resolve());

beforeEach(() => {
  made = 0;
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(playing);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  playing.mockClear();
});

describe('an interview with a place in a recording', () => {
  it('shows each timed turn’s offset under its coordinate and offers local audio only to an interview that has offsets', async () => {
    await open('day60', 35);
    // Every turn of the imported recording has one, and an hour in reads as H:MM:SS.
    for (const offset of ['0:12', '0:31', '14:32', '14:51', '31:05', '31:49', '1:04:32', '1:04:58']) {
      expect(screen.getByText(offset)).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Attach local audio' })).toBeInTheDocument();
    // Without audio the offsets are words, not actions.
    expect(screen.queryByRole('button', { name: /^Play from/ })).toBeNull();
    expect(player()).toBeNull();

    cleanup();
    await open('day60', 12);
    expect(screen.queryByRole('button', { name: 'Attach local audio' })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('plays a recording attached here from the turn that was chosen, and says it stays in this browser', async () => {
    await open('day60', 35);
    attach('staffroom.mp3');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const audio = player()!;
    expect(audio).toHaveAttribute('src', 'blob:recording-1');
    expect(audio).toHaveAttribute('controls');
    // Law 14: the sentence that says what happened takes focus.
    expect(document.activeElement).toHaveTextContent('Attached staffroom.mp3. Stays in this browser only and clears on reload.');
    expect(screen.getByRole('button', { name: 'Replace audio' })).toBeInTheDocument();

    const first = play('14:32', 3);
    expect(first).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(first);
    expect(audio.currentTime).toBe(14 * 60 + 32);
    expect(playing).toHaveBeenCalledTimes(1);
    expect(play('14:32', 3)).toHaveAttribute('aria-pressed', 'true');

    // Another turn takes over; the hour-long offset seeks in seconds, not as text.
    fireEvent.click(play('1:04:32', 7));
    expect(audio.currentTime).toBe(64 * 60 + 32);
    expect(play('1:04:32', 7)).toHaveAttribute('aria-pressed', 'true');
    expect(play('14:32', 3)).toHaveAttribute('aria-pressed', 'false');

    // Stopping the recording leaves no turn playing.
    fireEvent.pause(audio);
    expect(play('1:04:32', 7)).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not say a turn is playing when the browser refuses to play it', async () => {
    await open('day60', 35);
    attach('staffroom.mp3');
    playing.mockRejectedValueOnce(new DOMException('no', 'NotSupportedError'));
    await act(async () => { fireEvent.click(play('14:32', 3)); });
    expect(play('14:32', 3)).toHaveAttribute('aria-pressed', 'false');
  });

  it('lets the old address go when another recording replaces it, when it is detached and when the page is left', async () => {
    const { view } = await open('day60', 35);
    attach('first.mp3');
    expect(revokeObjectURL).not.toHaveBeenCalled();

    attach('second.wav');
    expect(player()).toHaveAttribute('src', 'blob:recording-2');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenLastCalledWith('blob:recording-1');
    expect(document.activeElement).toHaveTextContent('Attached second.wav.');

    fireEvent.click(screen.getByRole('button', { name: 'Detach audio' }));
    expect(revokeObjectURL).toHaveBeenLastCalledWith('blob:recording-2');
    expect(player()).toBeNull();
    expect(document.activeElement).toHaveTextContent('Detached second.wav.');
    // The offsets are words again, and attaching afresh needs no reload.
    expect(screen.queryByRole('button', { name: /^Play from/ })).toBeNull();
    expect(screen.getByText('14:32')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Attach local audio' })).toBeInTheDocument();

    attach('third.ogg');
    expect(player()).toHaveAttribute('src', 'blob:recording-3');
    view.unmount();
    expect(revokeObjectURL).toHaveBeenLastCalledWith('blob:recording-3');
    expect(revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it('keeps the offset under the coordinate while a passage is being marked', async () => {
    await open('day60', 35);
    attach('staffroom.mp3');
    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 4' }));
    const group = screen.getByRole('group', { name: 'Mark a passage in turn 4' });
    const turn = group.closest('li')!;
    expect(within(turn).getByRole('button', { name: 'Play from 14:51, turn 4' })).toBeInTheDocument();
    expect(within(turn).getByText('t. 4')).toBeInTheDocument();
  });
});
