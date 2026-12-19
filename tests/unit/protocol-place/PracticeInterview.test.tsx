import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PracticeInterview } from '@/components/protocol/PracticeInterview';
import {
  requestPracticeSpeech,
  requestPracticeTurn,
  type PracticeReply,
  type PracticeSpeech,
  type PracticeTurnInput,
  type RequestPracticeSpeech,
} from '@/components/protocol/practiceApi';
import type { Protocol } from '@/lib/protocol/types';
import type { StimulusImage } from '@/lib/stimulus/image';
import { STUDY_ID, upgradedProtocol } from './fixtures';

const SNAPSHOT = vi.hoisted(() => ({ mediaType: 'image/png', data: 'iVBORw0KGgo=' }) as const);

// The frame's own capture belongs to the participant's page. Here it stands as a
// button that hands the practice an image, which is all the practice knows of it.
vi.mock('@/components/participant/StimulusFrame', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/participant/StimulusFrame')>()),
  StimulusFrame: ({
    onStimulusImage,
    pointedAttached,
  }: {
    onStimulusImage?: (image: StimulusImage) => void;
    pointedAttached?: boolean;
  }) => (
    <div>
      <button type="button" onClick={() => onStimulusImage?.(SNAPSHOT)}>Share this view</button>
      {pointedAttached ? <p>Pointed view ready</p> : null}
    </div>
  ),
}));

/** An interviewer that asks "Question 1", "Question 2", … and records what each turn was sent. */
function interviewer() {
  const calls: PracticeTurnInput[] = [];
  const state = { failing: false };
  const requestTurn = async (input: PracticeTurnInput): Promise<PracticeReply> => {
    calls.push(input);
    if (state.failing) return { status: 'failed' };
    const asked = input.turns.filter((turn) => turn.role === 'interviewer').length;
    return { status: 'reply', reply: { text: `Question ${asked + 1}`, covered: [], revisit: [], profile: [], concludes: false } };
  };
  return { calls, state, requestTurn };
}

const noSpeech: RequestPracticeSpeech = async () => ({ status: 'unavailable' });

function practise(protocol: Protocol, requestSpeech: RequestPracticeSpeech = noSpeech) {
  const { calls, state, requestTurn } = interviewer();
  const utils = render(
    <PracticeInterview
      studyId={STUDY_ID}
      protocol={protocol}
      onBack={() => undefined}
      requestTurn={requestTurn}
      requestSpeech={requestSpeech}
      stimulusHtml="<p>Prototype</p>"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'I consent — begin the interview' }));
  return { calls, state, ...utils };
}

const answerBox = () => screen.getByRole('textbox', { name: 'Your response' });
function answer(words: string) {
  fireEvent.change(answerBox(), { target: { value: words } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

/** The audio elements the practice made, in order, standing in for the browser's player. */
class FakeAudio {
  static made: FakeAudio[] = [];
  play = vi.fn(async () => undefined);
  pause = vi.fn();
  addEventListener = vi.fn();
  constructor(readonly src: string) { FakeAudio.made.push(this); }
}

function stubPlayer() {
  FakeAudio.made = [];
  vi.stubGlobal('Audio', FakeAudio);
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:question'), revokeObjectURL: vi.fn() });
}

function stubDeviceVoices(voices: Pick<SpeechSynthesisVoice, 'localService' | 'lang' | 'voiceURI'>[]) {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { getVoices: () => voices, speak, cancel, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    voice: unknown = null;
    lang = '';
    onerror: unknown = null;
    constructor(readonly text: string) {}
  });
  return { speak, cancel };
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

describe('the practice interview with a prototype', () => {
  const withPrototype = (): Protocol => ({
    ...upgradedProtocol(),
    stimulus: { title: 'Triage prototype', task: '', source: { kind: 'html', stimulusId: 'stim-triage', sha256: 'a'.repeat(64), observeInteractions: true } },
  });

  it('sends the view shared from the prototype with the next turn, again when that turn is asked again, and with no turn after it', async () => {
    const { calls, state } = practise(withPrototype());
    expect(await screen.findByText('Question 1')).toBeInTheDocument();
    expect(calls[0]).not.toHaveProperty('stimulusImage');
    // Text only: nothing offers to speak.
    expect(screen.queryByRole('button', { name: 'Hear it again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Share this view' }));
    expect(screen.getByText('Pointed view ready')).toBeInTheDocument();
    state.failing = true;
    answer('I pressed Assign.');
    expect(await screen.findByText('The interviewer could not reply.')).toBeInTheDocument();
    expect(calls[1].stimulusImage).toEqual(SNAPSHOT);
    expect(screen.getByText('Pointed view ready')).toBeInTheDocument();

    state.failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(await screen.findByText('Question 2')).toBeInTheDocument();
    expect(calls[2].stimulusImage).toEqual(SNAPSHOT);
    expect(screen.queryByText('Pointed view ready')).toBeNull();

    answer('Then I looked at the second bay.');
    expect(await screen.findByText('Question 3')).toBeInTheDocument();
    expect(calls[3]).not.toHaveProperty('stimulusImage');
  });

  it('puts the shared view in the body the "Try it" route receives', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return Response.json({ reply: { text: 'Question 1', covered: [], revisit: [], profile: [], concludes: false } });
    }));
    const turn = { studyId: STUDY_ID, protocol: withPrototype(), language: 'en' as const, turns: [], minutesSinceStart: 0 };
    await requestPracticeTurn({ ...turn, stimulusImage: SNAPSHOT });
    await requestPracticeTurn(turn);
    expect(bodies[0].stimulusImage).toEqual(SNAPSHOT);
    expect(bodies[1]).not.toHaveProperty('stimulusImage');
  });
});

describe('the practice interview with spoken questions', () => {
  const spokenBy = (interviewerVoice: 'provider' | 'device'): Protocol => ({ ...upgradedProtocol(), interviewerVoice });

  it('speaks each question from the voice service, plays it again without asking the service twice, and goes quiet on Mute, on typing and on leaving', async () => {
    stubPlayer();
    let next: PracticeSpeech = { status: 'audio', blob: new Blob(['audio'], { type: 'audio/mpeg' }) };
    const requestSpeech = vi.fn<RequestPracticeSpeech>(async () => next);
    expect(screen.queryByRole('button', { name: 'Hear it again' })).toBeNull();
    const { unmount } = practise(spokenBy('provider'), requestSpeech);

    expect(await screen.findByText('Question 1')).toBeInTheDocument();
    await waitFor(() => expect(FakeAudio.made).toHaveLength(1));
    expect(requestSpeech).toHaveBeenCalledExactlyOnceWith({ studyId: STUDY_ID, text: 'Question 1', language: 'en', provider: 'gemini' });
    expect(FakeAudio.made[0].play).toHaveBeenCalledOnce();
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'off');
    expect(document.querySelector('p.sr-only[aria-live="polite"]')).toHaveTextContent('');

    // The same audio, started inside the press.
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    expect(FakeAudio.made).toHaveLength(2);
    expect(FakeAudio.made[0].pause).toHaveBeenCalled();
    expect(FakeAudio.made[1].play).toHaveBeenCalledOnce();
    expect(requestSpeech).toHaveBeenCalledOnce();

    fireEvent.change(answerBox(), { target: { value: 'I am ans' } });
    expect(FakeAudio.made[1].pause).toHaveBeenCalled();

    const mute = screen.getByRole('button', { name: 'Mute' });
    fireEvent.click(mute);
    expect(mute).toHaveAttribute('aria-pressed', 'true');
    answer('I am answering.');
    expect(await screen.findByText('Question 2')).toBeInTheDocument();
    expect(requestSpeech).toHaveBeenCalledOnce();

    // Muted questions are still there to be asked for.
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    await waitFor(() => expect(FakeAudio.made).toHaveLength(3));
    expect(requestSpeech).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Question 2' }));

    fireEvent.click(mute);
    expect(mute).toHaveAttribute('aria-pressed', 'false');
    next = { status: 'unavailable' };
    answer('And another thing.');
    expect(await within(screen.getByRole('log')).findByText('Question 3')).toBeInTheDocument();
    expect(await screen.findByText('The question could not be spoken just now.')).toBeInTheDocument();
    expect(document.querySelector('p.sr-only[aria-live="polite"]')).toHaveTextContent('Question 3');
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
    expect(FakeAudio.made).toHaveLength(3);

    next = { status: 'audio', blob: new Blob(['audio'], { type: 'audio/mpeg' }) };
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    await waitFor(() => expect(FakeAudio.made).toHaveLength(4));
    expect(screen.queryByText('The question could not be spoken just now.')).toBeNull();
    expect(document.querySelector('p.sr-only[aria-live="polite"]')).toHaveTextContent('');
    unmount();
    expect(FakeAudio.made[3].pause).toHaveBeenCalled();
  });

  it('populates the sr-only aria-live fallback when autoplay is rejected in PracticeInterview', async () => {
    stubPlayer();
    FakeAudio.made = [];
    vi.stubGlobal('Audio', class extends FakeAudio {
      override play = vi.fn(async () => { throw new DOMException('Blocked', 'NotAllowedError'); });
    });
    const requestSpeech = vi.fn<RequestPracticeSpeech>(async () => ({ status: 'audio', blob: new Blob(['audio'], { type: 'audio/mpeg' }) }));
    practise(spokenBy('provider'), requestSpeech);

    expect(await within(screen.getByRole('log')).findByText('Question 1')).toBeInTheDocument();
    expect(await screen.findByText('The question could not be spoken just now.')).toBeInTheDocument();
    expect(document.querySelector('p.sr-only[aria-live="polite"]')).toHaveTextContent('Question 1');
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('does not speak a reply that arrives after Finish', async () => {
    stubPlayer();
    const requestSpeech = vi.fn<RequestPracticeSpeech>(async () => ({ status: 'audio', blob: new Blob(['audio']) }));
    practise(spokenBy('provider'), requestSpeech);
    expect(await screen.findByText('Question 1')).toBeInTheDocument();
    await waitFor(() => expect(FakeAudio.made).toHaveLength(1));

    answer('One last thing.');
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('button', { name: 'Start the practice again' })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Question 2')).toBeNull();
    expect(screen.queryByText('The interviewer is replying…')).toBeNull();
    expect(requestSpeech).toHaveBeenCalledOnce();
  });

  it('speaks with a voice on this computer and never one the browser fetches', async () => {
    const { speak, cancel } = stubDeviceVoices([
      { localService: false, lang: 'en-US', voiceURI: 'remote-us' },
      { localService: true, lang: 'fr-FR', voiceURI: 'local-fr' },
      { localService: true, lang: 'en-GB', voiceURI: 'local-gb' },
    ]);
    const requestSpeech = vi.fn<RequestPracticeSpeech>(noSpeech);
    practise(spokenBy('device'), requestSpeech);
    expect(await screen.findByText('Question 1')).toBeInTheDocument();

    expect(speak).toHaveBeenCalledOnce();
    expect(speak.mock.calls[0][0]).toMatchObject({ text: 'Question 1', lang: 'en-GB', voice: { voiceURI: 'local-gb' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    expect(speak).toHaveBeenCalledTimes(2);

    cancel.mockClear();
    fireEvent.change(answerBox(), { target: { value: 'I' } });
    expect(cancel).toHaveBeenCalled();
    expect(requestSpeech).not.toHaveBeenCalled();
  });

  it('says so, and offers nothing to press, where the browser has no voice of its own for the language', async () => {
    const { speak } = stubDeviceVoices([{ localService: false, lang: 'en-US', voiceURI: 'remote-us' }]);
    practise(spokenBy('device'));
    expect(await screen.findByText('Question 1')).toBeInTheDocument();
    expect(screen.getByText('This browser has no voice of its own for English, so the questions are shown as text only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hear it again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();
    expect(speak).not.toHaveBeenCalled();
  });

  it('asks the speak route for one question as audio, and calls anything else unavailable', async () => {
    const requests: { url: string; body: unknown }[] = [];
    const replies = [
      new Response(new Uint8Array([1, 2, 3, 4, 5]), { headers: { 'Content-Type': 'audio/mpeg' } }),
      Response.json({ error: 'Speech is not configured.' }, { status: 503 }),
      Response.json({ audio: 'not audio' }),
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(init.body as string) });
      const reply = replies.shift();
      if (!reply) throw new TypeError('offline');
      return reply;
    }));
    const input = { studyId: STUDY_ID, text: 'Question 1', language: 'fr' as const, provider: 'openai' as const };

    const spoken = await requestPracticeSpeech(input);
    expect(spoken.status).toBe('audio');
    expect(spoken.status === 'audio' && spoken.blob.size).toBe(5);
    expect(requests[0]).toEqual({ url: `/api/studies/${STUDY_ID}/speak`, body: { text: 'Question 1', language: 'fr', provider: 'openai' } });
    expect(await requestPracticeSpeech(input)).toEqual({ status: 'unavailable' });
    expect(await requestPracticeSpeech(input)).toEqual({ status: 'unavailable' });
    expect(await requestPracticeSpeech(input)).toEqual({ status: 'unavailable' });
  });
});
