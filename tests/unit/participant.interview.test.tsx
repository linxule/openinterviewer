// The interview page over a scripted store: what the participant sees when a
// call replies, fails, is lost on the way, runs in another tab or ends the
// interview. The store's answers are scripted; the page and its hook are real.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import InterviewPage from '@/app/p/interview/page';
import { Interview } from '@/components/participant/Interview';
import { PARTICIPANT_SESSION_HEADER } from '@/services/participantHeaders';
import {
  conversation,
  HANDLE,
  LINES,
  offered,
  REFERENCE,
  scriptedApi,
  scriptedLink,
  ScriptedSession,
  sessionPage,
  type Step,
} from '@/app/dev/participant/fixtures';

const EN = LINES.en;
const ANSWER = 'Half of them wanted to argue with it.';
const NEXT = 'And the other half went quiet.';

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

async function tick(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/** A session three turns in (the interviewer has just asked its second question), with the next calls scripted. */
function underway(steps: Step[] = [], delay = 0, keepUnfinished = false) {
  return new ScriptedSession(sessionPage('en'), conversation('en', 3), steps, delay, keepUnfinished);
}

async function open(session: ScriptedSession) {
  const view = render(<Interview api={scriptedApi(scriptedLink(offered()), session)} handle={HANDLE} />);
  await tick();
  return view;
}

const box = () => screen.getByRole('textbox', { name: 'Your response' });
const send = () => screen.getByRole('button', { name: 'Send' });
async function say(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.click(send());
  await tick();
}
const deliveries = (session: ScriptedSession) => session.requests.filter((request) => request.kind === 'answer');

describe('the interview page', () => {
  it('asks for the opening once when the session has no turn, and not again on a reload; there is no box and no Finish before the first question', async () => {
    const session = new ScriptedSession(sessionPage('en'), [], [], 1_000);

    const first = await open(session);
    expect(screen.getByRole('status')).toHaveTextContent('Opening the interview…');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish' })).not.toBeInTheDocument();
    await tick(1_000);
    expect(box()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
    expect(screen.getByText(EN.interviewer[0])).toBeInTheDocument();
    first.unmount();
    await open(session);

    expect(session.requests).toEqual([{ kind: 'opening' }]);
    expect(screen.getByRole('heading', { level: 1, name: 'Classroom AI, spring' })).toBeInTheDocument();
  });

  it('gives the answer box focus when the first question arrives, and on a page that opens on a question to answer', async () => {
    const first = await open(new ScriptedSession(sessionPage('en'), [], [], 1_000));
    expect(document.body).toHaveFocus();
    await tick(1_000);
    expect(screen.getByText(EN.interviewer[0])).toBeInTheDocument();
    expect(box()).toHaveFocus();
    first.unmount();

    await open(underway());
    expect(box()).toHaveFocus();
  });

  it('leaves focus where the participant put it when the first question arrives', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      await open(new ScriptedSession(sessionPage('en'), [], [], 1_000));
      outside.focus();
      await tick(1_000);
      expect(screen.getByText(EN.interviewer[0])).toBeInTheDocument();
      expect(outside).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  it('leaves a reader away from the end of the page where they are when the first question arrives or the interviewer cannot reply, until they press Ask again', async () => {
    const readElsewhere = () => {
      Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 5_000 });
      fireEvent.scroll(window);
    };
    try {
      const first = await open(new ScriptedSession(sessionPage('en'), [], [], 1_000));
      readElsewhere();
      await tick(1_000);
      expect(screen.getByText(EN.interviewer[0])).toBeInTheDocument();
      expect(document.body).toHaveFocus();
      first.unmount();

      await open(underway(['fail'], 1_000));
      fireEvent.change(box(), { target: { value: ANSWER } });
      fireEvent.click(send());
      readElsewhere();
      await tick(1_000);
      expect(screen.getByRole('button', { name: 'Ask again' })).toBeInTheDocument();
      expect(document.body).toHaveFocus();
      // Pressing it is the participant's own move: Send takes focus.
      fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
      expect(send()).toHaveFocus();
    } finally {
      delete (document.documentElement as { scrollHeight?: number }).scrollHeight;
    }
  });

  it('says the interviewer could not start and asks for the opening again only when the participant says so; nothing to finish yet', async () => {
    const session = new ScriptedSession(sessionPage('en'), [], ['fail']);
    await open(session);

    expect(screen.getByRole('alert')).toHaveTextContent('The interviewer could not start.');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish' })).not.toBeInTheDocument();
    await tick(60_000);
    expect(session.requests).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await tick();

    expect(session.requests[1]).toEqual({ kind: 'ask-again', forSeq: 0, requestId: expect.any(String) });
    expect(screen.getByText(EN.interviewer[0])).toBeInTheDocument();
    expect(box()).toBeInTheDocument();
  });

  it('shows an answer as Sending until the store has it, then Saved under the latest answer only', async () => {
    const session = underway([], 1_000);
    await open(session);
    expect(screen.getByText(/^Your answers are saved as you send them\. You can come back to this interview in this browser until \S+/)).toBeInTheDocument();

    await say(ANSWER);
    expect(screen.getByText('Sending…')).toBeInTheDocument();
    expect(screen.getByText('The interviewer is replying…')).toBeInTheDocument();
    expect(box()).toHaveValue('');

    await tick(1_000);
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(screen.getAllByText('Saved')).toHaveLength(1);
    expect(screen.queryByText('The interviewer is replying…')).not.toBeInTheDocument();
  });

  it('keeps focus on Send through the reply, and the log speaks the next question', async () => {
    const session = underway([], 1_000);
    await open(session);
    fireEvent.change(box(), { target: { value: ANSWER } });
    send().focus();
    fireEvent.click(send());
    await tick(1_000);
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(send()).toHaveFocus();
    expect(send()).not.toBeDisabled();
    expect(send()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('keeps focus on Send when a delivery gives up, and the log speaks that it was not sent', async () => {
    const session = underway(['offline', 'offline', 'offline', 'offline']);
    await open(session);
    fireEvent.change(box(), { target: { value: ANSWER } });
    send().focus();
    fireEvent.click(send());
    await tick(22_000);
    expect(within(screen.getByRole('log')).getByText('Not sent yet.')).toBeInTheDocument();
    expect(send()).toHaveFocus();
    expect(send()).not.toBeDisabled();
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('moves focus to Send when Send again is pressed, so it is not dropped with the button', async () => {
    const session = underway(['offline', 'offline', 'offline', 'offline', 'offline']);
    await open(session);
    fireEvent.change(box(), { target: { value: ANSWER } });
    fireEvent.click(send());
    await tick(22_000);
    const again = screen.getByRole('button', { name: 'Send again' });
    again.focus();
    fireEvent.click(again);
    expect(send()).toHaveFocus();
  });

  it('reads the state when a delivery gets no answer: the stored answer is Saved, the call is still running, and nothing is sent twice', async () => {
    const session = underway(['drop'], 10_000);
    await open(session);

    await say(ANSWER);

    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByText('The interviewer is replying…')).toBeInTheDocument();
    await tick(12_000);
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(screen.queryByText('The interviewer is replying…')).not.toBeInTheDocument();
    expect(deliveries(session)).toHaveLength(1);
  });

  it('sends an answer that never arrived again as the same answer after 2, 5 and 15 seconds, then when the browser is back online', async () => {
    const session = underway(['offline', 'offline', 'offline', 'offline']);
    await open(session);

    await say(ANSWER);
    expect(screen.getByText('Not sent yet. Trying again…')).toBeInTheDocument();
    expect(screen.getByText(ANSWER)).toBeInTheDocument();
    await tick(1_999);
    expect(deliveries(session)).toHaveLength(1);
    await tick(1);
    expect(deliveries(session)).toHaveLength(2);
    await tick(5_000);
    expect(deliveries(session)).toHaveLength(3);
    await tick(15_000);
    expect(deliveries(session)).toHaveLength(4);
    expect(screen.getByText('Not sent yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeInTheDocument();

    await act(async () => { window.dispatchEvent(new Event('online')); });
    await tick();

    expect(new Set(deliveries(session).map((request) => request.kind === 'answer' && request.messageId)).size).toBe(1);
    expect(deliveries(session)).toHaveLength(5);
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
  });

  it('keeps an answer that was not delivered and the next one being written apart through a reload, and sends the first again as the same answer', async () => {
    const session = underway(['offline']);
    const first = await open(session);
    await say(ANSWER);
    fireEvent.change(box(), { target: { value: NEXT } });
    first.unmount();

    await open(session);
    expect(box()).toHaveValue(NEXT);
    expect(screen.getByText(ANSWER)).toBeInTheDocument();
    expect(screen.getByText('Not sent yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await tick();

    const [lost, sent] = deliveries(session);
    expect(sent).toEqual(lost);
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(box()).toHaveValue(NEXT);
  });

  it('does not clear the next answer being written when the store acknowledges the one before it', async () => {
    const session = underway([], 1_000);
    const first = await open(session);
    await say(ANSWER);
    fireEvent.change(box(), { target: { value: NEXT } });

    await tick(1_000);
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(box()).toHaveValue(NEXT);
    first.unmount();
    await open(session);

    expect(box()).toHaveValue(NEXT);
  });

  it('does not put a delivered answer back in the box after a reload during the call', async () => {
    const session = underway(['drop'], 10_000);
    const first = await open(session);
    await say(ANSWER);
    first.unmount();

    await open(session);

    expect(box()).toHaveValue('');
    expect(screen.getByText(ANSWER)).toBeInTheDocument();
    expect(screen.getByText('The interviewer is replying…')).toBeInTheDocument();
  });

  it('says the interviewer could not reply and the answer is saved; Ask again is the participant\'s to press, and there is no box until it is answered', async () => {
    const session = underway(['fail']);
    await open(session);

    await say(ANSWER);
    expect(screen.getByRole('alert')).toHaveTextContent('The interviewer could not reply. Your answer is saved.');
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await tick(60_000);
    expect(session.requests).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    await tick();

    expect(session.requests[1]).toEqual({ kind: 'ask-again', forSeq: 4, requestId: expect.any(String) });
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(box()).toBeInTheDocument();
  });

  it('hands focus to Ask again when the answer form goes, and back to Send when it returns, never leaving it on the page', async () => {
    const session = underway(['fail']);
    await open(session);
    fireEvent.change(box(), { target: { value: ANSWER } });
    send().focus();
    fireEvent.click(send());
    await tick();

    const again = screen.getByRole('button', { name: 'Ask again' });
    expect(again).toHaveFocus();
    fireEvent.click(again);
    expect(send()).toHaveFocus();
    await tick();
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(send()).toHaveFocus();
  });

  it('gives Try again focus when the opening fails, and the answer box when the opening arrives', async () => {
    const session = new ScriptedSession(sessionPage('en'), [], ['fail']);
    await open(session);
    const again = screen.getByRole('button', { name: 'Try again' });
    expect(again).toHaveFocus();
    expect(again).toHaveAccessibleDescription(screen.getByRole('alert').textContent!.replace('Try again', '').trim());
    fireEvent.click(again);
    await tick();
    expect(screen.getByText(EN.interviewer[0])).toBeInTheDocument();
    expect(box()).toHaveFocus();
  });

  it('shows a call that may have run, found on a reload, without calling anything', async () => {
    const session = new ScriptedSession(sessionPage('en'), conversation('en', 4));
    session.uncertain = { forSeq: 4 };

    await open(session);

    expect(screen.getByRole('alert')).toHaveTextContent('The interviewer could not reply. Your answer is saved.');
    expect(session.requests).toEqual([]);
  });

  it('returns an answer to the draft when the full transcript does not contain its message id', async () => {
    const session = underway();
    vi.spyOn(session, 'turn').mockResolvedValue({ status: 'input-full' });
    await open(session);
    await say(ANSWER);
    expect(screen.getByText(/reached its length limit/)).toBeInTheDocument();
    expect(box()).toHaveValue(ANSWER);
    expect(box()).toHaveAttribute('readonly');
    expect(screen.queryByText(ANSWER, { selector: 'span' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByText(/The answer you are writing has not been sent/)).toBeInTheDocument();
  });

  it.each(['offline', 'reply'] as const)('waits for a sending answer before finishing: %s', async (step) => {
    const session = underway([step]);
    const turn = session.turn.bind(session);
    const pending = Promise.withResolvers<void>();
    vi.spyOn(session, 'turn').mockImplementation(async (...args) => { await pending.promise; return turn(...args); });
    const finish = vi.spyOn(session, 'finish');
    await open(session);
    await say(ANSWER);
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByText(/Your last answer has not been sent/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(finish).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    await tick();
    if (step === 'offline') {
      expect(finish).not.toHaveBeenCalled();
      expect(screen.getByText(ANSWER)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
      expect(screen.getByText(/Your last answer has not been sent/)).toBeInTheDocument();
    } else {
      expect(finish).toHaveBeenCalledTimes(1);
      expect(screen.getByText(REFERENCE)).toBeInTheDocument();
    }
  });

  it('offers only Finish when the interview has reached its length limit, and Finish keeps it', async () => {
    const session = underway(['full']);
    await open(session);

    await say(ANSWER);

    expect(screen.getByText('Thank you. This interview has reached its length limit and cannot take another answer. Please finish it now.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText(ANSWER)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await tick();
    expect(screen.getByText('Your interview is saved. You can close this page.')).toBeInTheDocument();
    expect(screen.getByText(REFERENCE)).toBeInTheDocument();
  });

  it('goes from the interviewer\'s closing turn to the ending with no step in between: its last words, the thank-you text and the reference', async () => {
    const session = underway(['conclude']);
    await open(session);

    await say(ANSWER);

    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toBeInTheDocument();
    // The interviewer's last words stay to be read; the answers do not.
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(screen.queryByText(ANSWER)).not.toBeInTheDocument();
    expect(screen.getByText('Thank you for your time. If you want to add anything later, write to the address below.')).toBeInTheDocument();
    expect(screen.getByText('Your interview is saved. You can close this page.')).toBeInTheDocument();
    expect(screen.getByText(REFERENCE)).toBeInTheDocument();
    expect(screen.getByText(/Quote this reference if you write to the researcher/)).toBeInTheDocument();
    expect(screen.getByText('a.silva@uni.example')).toBeInTheDocument();
    expect(session.requests).toHaveLength(1);
  });

  it('shows the interviewer\'s last words again on a reload after the interview ended on them', async () => {
    const session = underway(['conclude']);
    const first = await open(session);
    await say(ANSWER);
    first.unmount();

    await open(session);

    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toBeInTheDocument();
    expect(screen.getByText(EN.interviewer[2])).toBeInTheDocument();
    expect(screen.getByText(REFERENCE)).toBeInTheDocument();
  });

  it('tells a participant whose interview the researcher ended that it ended and was not kept, with no reference', async () => {
    const session = underway(['ended-by-researcher']);
    await open(session);

    await say(ANSWER);

    expect(screen.getByRole('heading', { level: 1, name: 'This interview has ended' })).toBeInTheDocument();
    expect(screen.getByText('The researcher has ended this interview. Your answers were not kept.')).toBeInTheDocument();
    expect(screen.queryByText('Reference')).not.toBeInTheDocument();
    expect(screen.queryByText(/Thank you for your time/)).not.toBeInTheDocument();
  });

  it('gives an interview that was ended and kept its reference', async () => {
    const session = underway([], 0, true);
    await open(session);
    session.endByResearcher();

    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await tick();

    expect(screen.getByText('The researcher has ended this interview. Your answers up to this point are saved.')).toBeInTheDocument();
    expect(screen.getByText(REFERENCE)).toBeInTheDocument();
  });

  it('hands an answer back to the box when a call from another tab is running', async () => {
    const session = underway(['other-tab']);
    await open(session);

    await say(ANSWER);

    expect(box()).toHaveValue(ANSWER);
    expect(screen.getByText('The interviewer is replying…')).toBeInTheDocument();
    expect(send()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('Saved', { exact: true })).not.toBeInTheDocument();
  });

  it('asks before finishing, says when an answer being written is not sent, and Finish needs no call to the interviewer', async () => {
    const session = underway();
    await open(session);
    fireEvent.change(box(), { target: { value: 'Half a thought' } });

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByText('Finish the interview?')).toBeInTheDocument();
    expect(screen.getByText(/The answer you are writing has not been sent\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep going' }));
    expect(screen.queryByText('Finish the interview?')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await tick();

    expect(screen.getByText('Your interview is saved. You can close this page.')).toBeInTheDocument();
    expect(session.requests).toEqual([]);
  });

  it('says before finishing that an answer the store has not acknowledged has not been sent', async () => {
    const session = underway(['offline']);
    await open(session);
    await say(ANSWER);

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));

    expect(screen.getByText(/Your last answer has not been sent\./)).toBeInTheDocument();
  });

  it('reads the state when a Finish gets no reply: a Finish the store did not take says so, one it took shows the ending', async () => {
    const session = underway();
    const api = scriptedApi(scriptedLink(offered()), session);
    let commits = false;
    api.finish = async () => {
      if (commits) await session.finish();
      return { status: 'unreachable' };
    };
    render(<Interview api={api} handle={HANDLE} />);
    await tick();
    const finish = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
      fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
      await tick();
    };

    await finish();
    expect(screen.getByRole('alert')).toHaveTextContent('The interview could not be finished just now.');

    commits = true;
    await finish();
    expect(screen.getByText('Your interview is saved. You can close this page.')).toBeInTheDocument();
  });

  it('keeps the ending on screen when an older reading of the state arrives after it', async () => {
    const session = underway();
    const api = scriptedApi(scriptedLink(offered()), session);
    let holding = false;
    let release = () => {};
    api.state = async () => {
      const before = await session.state();
      if (holding) {
        holding = false;
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return before;
    };
    render(<Interview api={api} handle={HANDLE} />);
    await tick();
    holding = true;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await tick();
    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toBeInTheDocument();
    await act(async () => { release(); });
    await tick();

    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toBeInTheDocument();
  });

  it('thanks a participant who finishes before answering, and says nothing was saved by showing no reference', async () => {
    const session = new ScriptedSession(sessionPage('en'), conversation('en', 1));
    await open(session);

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await tick();

    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toBeInTheDocument();
    expect(screen.queryByText(/Your interview is saved/)).not.toBeInTheDocument();
    expect(screen.queryByText('Reference')).not.toBeInTheDocument();
  });

  it('adds every dictated phrase to the answer box, however many arrive at once', async () => {
    let recognizer!: SpeechRecognitionStub;
    class SpeechRecognitionStub {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: (() => void) | null = null;
      onend: (() => void) | null = null;
      onaudiostart: (() => void) | null = null;
      onnomatch: (() => void) | null = null;
      start() { recognizer = this; }
      stop() {}
      abort() {}
    }
    vi.stubGlobal('SpeechRecognition', SpeechRecognitionStub);
    try {
      await open(new ScriptedSession(sessionPage('en', 'browser'), conversation('en', 3)));
      fireEvent.change(box(), { target: { value: 'First' } });
      fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));

      await act(async () => {
        recognizer.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'second' } }, { isFinal: true, 0: { transcript: 'third' } }] });
      });

      expect(box()).toHaveValue('First second third');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the voice review prompt only after voice inserts text, and clears it when the draft is cleared or sent', async () => {
    let recognizer!: SpeechRecognitionStub;
    class SpeechRecognitionStub {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: (() => void) | null = null;
      onend: (() => void) | null = null;
      onaudiostart: (() => void) | null = null;
      onnomatch: (() => void) | null = null;
      start() { recognizer = this; }
      stop() {}
      abort() {}
    }
    vi.stubGlobal('SpeechRecognition', SpeechRecognitionStub);
    try {
      await open(new ScriptedSession(sessionPage('en', 'browser'), conversation('en', 3)));
      const review = () => screen.queryByText('Check the text before sending.');
      const startVoice = () => screen.getByRole('button', { name: 'Start voice input' });

      expect(startVoice()).not.toHaveAttribute('aria-pressed');

      // Keyboard typing alone never shows the voice review prompt.
      fireEvent.change(box(), { target: { value: 'Typed on keyboard' } });
      expect(review()).not.toBeInTheDocument();

      // Dictated text shows the review prompt once voice finishes inserting.
      fireEvent.click(startVoice());
      expect(screen.getByRole('button', { name: 'Stop recording' })).not.toHaveAttribute('aria-pressed');
      await act(async () => {
        recognizer.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'dictated phrase' } }] });
        recognizer.onend?.();
      });
      expect(box()).toHaveValue('Typed on keyboard dictated phrase');
      expect(review()).toBeInTheDocument();

      // Clearing the draft resets the review state so subsequent keyboard typing stays quiet.
      fireEvent.change(box(), { target: { value: '' } });
      expect(review()).not.toBeInTheDocument();
      fireEvent.change(box(), { target: { value: 'Typed after clearing' } });
      expect(review()).not.toBeInTheDocument();

      // Dictating again shows the review prompt; sending resets it for the next turn.
      fireEvent.click(startVoice());
      await act(async () => {
        recognizer.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'another phrase' } }] });
        recognizer.onend?.();
      });
      expect(review()).toBeInTheDocument();

      fireEvent.click(send());
      await tick();
      expect(review()).not.toBeInTheDocument();
      fireEvent.change(box(), { target: { value: 'Next typed turn' } });
      expect(review()).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('restores the voice review prompt when a limited turn hands a voice-inserted draft back', async () => {
    let recognizer!: SpeechRecognitionStub;
    class SpeechRecognitionStub {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: (() => void) | null = null;
      onend: (() => void) | null = null;
      onaudiostart: (() => void) | null = null;
      onnomatch: (() => void) | null = null;
      start() { recognizer = this; }
      stop() {}
      abort() {}
    }
    vi.stubGlobal('SpeechRecognition', SpeechRecognitionStub);
    try {
      await open(new ScriptedSession(sessionPage('en', 'browser'), conversation('en', 3), ['limited']));
      const review = () => screen.queryByText('Check the text before sending.');

      fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));
      await act(async () => {
        recognizer.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'dictated answer' } }] });
        recognizer.onend?.();
      });
      expect(box()).toHaveValue('dictated answer');
      expect(review()).toBeInTheDocument();

      // First send is rate-limited: handBack restores the draft and the voice review prompt returns.
      fireEvent.click(send());
      await tick();
      expect(box()).toHaveValue('dictated answer');
      expect(review()).toBeInTheDocument();

      // Retrying succeeds and clears the review prompt.
      fireEvent.click(send());
      await tick();
      expect(box()).toHaveValue('');
      expect(review()).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('deletes on Leave and delete after asking, and shows neither thank-you text nor reference', async () => {
    const session = underway();
    await open(session);

    fireEvent.click(screen.getByRole('button', { name: 'Leave and delete' }));
    expect(screen.getByText('Everything you have said in this interview is deleted now. This cannot be undone.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete my answers' }));
    await tick();

    expect(session.ended).toEqual({ how: 'withdrawn', reference: null });
    expect(screen.getByRole('heading', { level: 1, name: 'Your answers have been deleted' })).toBeInTheDocument();
    expect(screen.queryByText('Reference')).not.toBeInTheDocument();
    expect(screen.queryByText(/Thank you for your time/)).not.toBeInTheDocument();
  });

  it('counts characters from 16,000 and does not send past 20,000; nothing is cut', async () => {
    const session = underway();
    await open(session);

    fireEvent.change(box(), { target: { value: 'a'.repeat(15_999) } });
    expect(screen.queryByText(/of 20,000 characters/)).not.toBeInTheDocument();
    fireEvent.change(box(), { target: { value: 'a'.repeat(16_000) } });
    expect(screen.getByText('16,000 of 20,000 characters')).toBeInTheDocument();
    expect(send()).not.toHaveAttribute('aria-disabled');

    fireEvent.change(box(), { target: { value: 'a'.repeat(20_001) } });
    expect(send()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(send());
    expect(deliveries(session)).toHaveLength(0);
    expect(screen.getByText('This answer is over the limit. Shorten it to send it.')).toBeInTheDocument();
    expect((box() as HTMLTextAreaElement).value).toHaveLength(20_001);
  });

  it('says so when this browser has no session, and offers to try again when the store cannot be reached', async () => {
    const session = underway();
    session.reach = 'down';
    await open(session);
    expect(screen.getByText('The interview could not be loaded. Please try again in a moment.')).toBeInTheDocument();

    session.reach = 'ok';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await tick();
    expect(screen.getByText(EN.interviewer[1])).toBeInTheDocument();

    session.reach = 'gone';
    fireEvent.change(box(), { target: { value: ANSWER } });
    fireEvent.click(send());
    await tick();
    expect(screen.getByRole('heading', { level: 1, name: 'This interview is not open in this browser' })).toBeInTheDocument();
  });

  it('is in the session\'s language', async () => {
    await open(new ScriptedSession(sessionPage('fr'), conversation('fr', 5)));

    expect(screen.getByRole('textbox', { name: 'Votre réponse' })).toBeInTheDocument();
    expect(screen.getByText('Enregistrée')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('fr');
  });
});

describe('the interview page\'s address', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.location.hash = '';
  });

  it('follows the session the fragment names when it changes', async () => {
    const OTHER = '11111111-2222-4333-8444-555555555555';
    const sessions: Record<string, ScriptedSession> = {
      [HANDLE]: new ScriptedSession(sessionPage('en'), conversation('en', 3)),
      [OTHER]: new ScriptedSession(sessionPage('fr'), conversation('fr', 3)),
    };
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      const handle = new Headers(init.headers).get(PARTICIPANT_SESSION_HEADER)!;
      asked.push(handle);
      return Response.json(await sessions[handle].state());
    });
    window.location.hash = HANDLE;
    render(<InterviewPage />);
    await tick();
    expect(screen.getByRole('textbox', { name: 'Your response' })).toBeInTheDocument();

    await act(async () => {
      window.location.hash = OTHER;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await tick();

    expect(screen.getByRole('textbox', { name: 'Votre réponse' })).toBeInTheDocument();
    expect(asked.at(-1)).toBe(OTHER);
  });
});
