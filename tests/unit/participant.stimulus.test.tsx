import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Interview } from '@/components/participant/Interview';
import { STIMULUS_VIEW_WORDS, StimulusFrame } from '@/components/participant/StimulusFrame';
import { sha256Hex } from '@/lib/digest';
import type { ProtocolStimulus } from '@/lib/protocol/types';
import type { ParticipantApi } from '@/services/participantApi';
import {
  conversation,
  HANDLE,
  offered,
  scriptedApi,
  scriptedLink,
  ScriptedSession,
  sessionPage,
  type Step,
} from '@/app/dev/participant/fixtures';

const SAMPLE_HTML = '<!doctype html><html><head><title>Proto</title></head><body><button id="step1">Step 1</button></body></html>';

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function sessionWithStimulus(stimulus: ProtocolStimulus, steps: Step[] = []) {
  const page = { ...sessionPage('en'), stimulus };
  return new ScriptedSession(page, conversation('en', 3), steps);
}

describe('participant StimulusFrame and split-pane Interview', () => {
  it('loads HTML stimulus once via ParticipantApi, sandboxes srcdoc without allow-same-origin, captures postMessage milestones only from iframe.contentWindow, and flushes/clears them on Send', async () => {
    const sha256 = await sha256Hex(SAMPLE_HTML);
    const stimulus: ProtocolStimulus = {
      title: 'Checkout flow',
      task: 'Try completing step 1 before answering.',
      source: { kind: 'html', stimulusId: 'stim-checkout', sha256 },
    };
    const session = sessionWithStimulus(stimulus);
    const stimulusCalls: Array<{ handle: string; stimulusId: string }> = [];
    const api: ParticipantApi = {
      ...scriptedApi(scriptedLink(offered()), session),
      stimulus: async (handle, stimulusId) => {
        stimulusCalls.push({ handle, stimulusId });
        return { status: 'found', html: SAMPLE_HTML, sha256 };
      },
    };

    render(<Interview api={api} handle={HANDLE} />);
    await tick();

    expect(stimulusCalls).toEqual([{ handle: HANDLE, stimulusId: 'stim-checkout' }]);
    const taskPrompt = screen.getByText('Try completing step 1 before answering.');
    expect(taskPrompt).toBeInTheDocument();
    expect(taskPrompt).toHaveClass('font-serif');
    expect('taskLabel' in STIMULUS_VIEW_WORDS.en).toBe(false);

    const iframe = screen.getByTitle('Checkout flow') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('srcdoc')).toContain('data-oi-stimulus-bootstrap');
    expect(iframe.getAttribute('srcdoc')).toContain('<button id="step1">Step 1</button>');

    const iframeWindow = {} as Window;
    const foreignWindow = {} as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: iframeWindow, configurable: true });

    await act(async () => {
      // Foreign window messages and malformed messages must be ignored!
      window.dispatchEvent(
        new MessageEvent('message', {
          source: foreignWindow,
          data: { openinterviewer: 'stimulus-event', kind: 'action', label: 'Spoofed foreign event' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: null,
          data: { openinterviewer: 'stimulus-event', kind: 'action', label: 'Null source event' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframeWindow,
          origin: 'null',
          data: { openinterviewer: 'not-stimulus', label: 'Wrong tag' },
        }),
      );
      // The frame's own window, but not a sandboxed srcdoc's origin: a frame that navigated itself away is no longer the prototype.
      for (const origin of ['', 'https://evil.example', window.location.origin]) {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: iframeWindow,
            origin,
            data: { openinterviewer: 'stimulus-event', kind: 'action', label: `Forged from ${origin || 'nowhere'}` },
          }),
        );
      }
      // Valid messages from iframe.contentWindow are queued!
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframeWindow,
          origin: 'null',
          data: { openinterviewer: 'stimulus-event', kind: 'ready', label: 'Checkout loaded' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframeWindow,
          origin: 'null',
          data: { openinterviewer: 'stimulus-event', kind: 'stuck', label: 'Promo code modal', detail: 'dismissed twice' },
        }),
      );
    });

    const box = screen.getByRole('textbox', { name: 'Your response' });
    const send = screen.getByRole('button', { name: 'Send' });
    fireEvent.change(box, { target: { value: 'The promo code modal got in my way.' } });
    fireEvent.click(send);
    await tick();

    const answerRequests = session.requests.filter((r) => r.kind === 'answer');
    expect(answerRequests).toHaveLength(1);
    expect(answerRequests[0]).toEqual({
      kind: 'answer',
      messageId: expect.any(String),
      text: 'The promo code modal got in my way.',
      stimulusEvents: [
        { kind: 'ready', label: 'Checkout loaded', detail: null, atMs: expect.any(Number) },
        { kind: 'stuck', label: 'Promo code modal', detail: 'dismissed twice', atMs: expect.any(Number) },
      ],
    });

    // Queue was cleared on recording: a second answer with no new milestones sends no stale stimulusEvents!
    fireEvent.change(box, { target: { value: 'After that it was straightforward.' } });
    fireEvent.click(send);
    await tick();

    const secondRequests = session.requests.filter((r) => r.kind === 'answer');
    expect(secondRequests).toHaveLength(2);
    expect(secondRequests[1]).toEqual({
      kind: 'answer',
      messageId: expect.any(String),
      text: 'After that it was straightforward.',
    });
    expect(stimulusCalls).toHaveLength(1);
  });

  it('preserves queued milestone events across network failure and rate-limit hand-back until the answer is recorded', async () => {
    const sha256 = await sha256Hex(SAMPLE_HTML);
    const stimulus: ProtocolStimulus = {
      title: 'Checkout flow',
      task: '',
      source: { kind: 'html', stimulusId: 'stim-checkout', sha256 },
    };
    // First delivery hits offline (redelivered automatically after 2s -> hits limited -> handed back -> resent manually -> recorded).
    const session = sessionWithStimulus(stimulus, ['offline', 'limited', 'reply']);
    const api: ParticipantApi = {
      ...scriptedApi(scriptedLink(offered()), session),
      stimulus: async () => ({ status: 'found', html: SAMPLE_HTML, sha256 }),
    };

    render(<Interview api={api} handle={HANDLE} />);
    await tick();

    const iframe = screen.getByTitle('Checkout flow') as HTMLIFrameElement;
    const iframeWindow = {} as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: iframeWindow, configurable: true });

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframeWindow,
          origin: 'null',
          data: { openinterviewer: 'stimulus-event', kind: 'completed', label: 'Finished checkout' },
        }),
      );
    });

    const box = screen.getByRole('textbox', { name: 'Your response' });
    fireEvent.change(box, { target: { value: 'Completed the whole flow.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await tick();

    // Advance 2s for automatic redelivery, which hits 429 limited and hands the answer + events back!
    await tick(2_000);
    expect(box).toHaveValue('Completed the whole flow.');

    // Resending after rate limit carries the preserved milestone event!
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await tick();

    const lastDelivery = session.requests.filter((r) => r.kind === 'answer').at(-1);
    expect(lastDelivery).toEqual({
      kind: 'answer',
      messageId: expect.any(String),
      text: 'Completed the whole flow.',
      stimulusEvents: [
        { kind: 'completed', label: 'Finished checkout', detail: null, atMs: expect.any(Number) },
      ],
    });
  });

  it('switches mobile Segment views (Prototype | Interview) while keeping the iframe mounted in the DOM and preserving answer box focus', async () => {
    const sha256 = await sha256Hex(SAMPLE_HTML);
    const stimulus: ProtocolStimulus = {
      title: 'Checkout flow',
      task: 'Explore the cart.',
      source: { kind: 'html', stimulusId: 'stim-checkout', sha256 },
    };
    const session = sessionWithStimulus(stimulus);
    const api: ParticipantApi = {
      ...scriptedApi(scriptedLink(offered()), session),
      stimulus: async () => ({ status: 'found', html: SAMPLE_HTML, sha256 }),
    };

    render(<Interview api={api} handle={HANDLE} />);
    await tick();

    // Law 8: focus starts on the answer box when the page opens on a question to answer.
    const box = screen.getByRole('textbox', { name: 'Your response' });
    expect(box).toHaveFocus();

    const initialIframe = screen.getByTitle('Checkout flow');
    const protoTab = screen.getByTestId('participant-pane-stimulus');
    const interviewTab = screen.getByTestId('participant-pane-interview');
    expect(interviewTab).toHaveAttribute('aria-current', 'page');
    expect(protoTab).not.toHaveAttribute('aria-current');

    // Switch to Prototype view: iframe stays the exact same DOM node!
    fireEvent.click(protoTab);
    expect(protoTab).toHaveAttribute('aria-current', 'page');
    expect(interviewTab).not.toHaveAttribute('aria-current');
    expect(screen.getByTitle('Checkout flow')).toBe(initialIframe);

    // Switch back to Interview view: iframe is still mounted (hidden via CSS class only, never unmounted)!
    fireEvent.click(interviewTab);
    expect(interviewTab).toHaveAttribute('aria-current', 'page');
    expect(document.querySelector('iframe[title="Checkout flow"]')).toBe(initialIframe);
  });

  it('renders cross-origin HTTPS URL stimuli with sandbox + Open prototype in a new tab link, and refuses same-origin or HTTP URLs', async () => {
    const crossOrigin: ProtocolStimulus = {
      title: 'Figma prototype',
      task: 'Walk through onboarding.',
      source: { kind: 'url', url: 'https://figma.example.com/proto/onboarding' },
    };
    const first = render(
      <Interview
        api={scriptedApi(scriptedLink(offered()), sessionWithStimulus(crossOrigin))}
        handle={HANDLE}
      />,
    );
    await tick();

    const iframe = screen.getByTitle('Figma prototype') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('https://figma.example.com/proto/onboarding');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');

    const newTabLink = screen.getByRole('link', { name: 'Open prototype in a new tab' });
    expect(newTabLink).toHaveAttribute('href', 'https://figma.example.com/proto/onboarding');
    expect(newTabLink).toHaveAttribute('target', '_blank');
    expect(newTabLink).toHaveAttribute('rel', 'noopener noreferrer');
    first.unmount();

    // Same-origin URL must NEVER render an iframe or link!
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      value: new URL('https://interviews.uni.example/p/interview'),
      configurable: true,
    });
    try {
      const sameOrigin: ProtocolStimulus = {
        title: 'Same-origin trap',
        task: '',
        source: { kind: 'url', url: 'https://interviews.uni.example/studies' },
      };
      render(
        <Interview
          api={scriptedApi(scriptedLink(offered()), sessionWithStimulus(sameOrigin))}
          handle={HANDLE}
        />,
      );
      await tick();

      expect(document.querySelector('iframe')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Open prototype in a new tab' })).toBeNull();
      expect(screen.getByText('This prototype address cannot be displayed here.')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'location', { value: originalLocation, configurable: true });
    }
  });

  it('takes messages from a URL prototype only from the opaque sandbox origin ("null")', async () => {
    const onMilestone = vi.fn();
    render(
      <StimulusFrame
        stimulus={{ title: 'Figma prototype', task: '', source: { kind: 'url', url: 'https://figma.example.com/proto/onboarding' } }}
        language="en"
        onMilestone={onMilestone}
      />,
    );
    const iframe = screen.getByTitle('Figma prototype') as HTMLIFrameElement;
    const iframeWindow = {} as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: iframeWindow, configurable: true });
    const say = (origin: string, label: string) => window.dispatchEvent(new MessageEvent('message', {
      source: iframeWindow, origin, data: { openinterviewer: 'stimulus-event', kind: 'action', label },
    }));

    await act(async () => {
      say('https://figma.example.com', 'Forged external origin');
      say('https://figma.example.com.evil.example', 'From a look-alike host');
      say('https://other.example.com', 'From elsewhere');
      say('http://figma.example.com', 'From the same host over http');
      say('', 'Empty origin');
      say('null', 'From the sandboxed prototype');
    });
    expect(onMilestone.mock.calls.map(([event]) => event.label)).toEqual(['From the sandboxed prototype']);
  });

  it('shows Prototype once as the heading when a prototype has no title', () => {
    render(
      <StimulusFrame
        stimulus={{ title: '', task: '', source: { kind: 'html', stimulusId: 'stim-untitled', sha256: 'unused' } }}
        language="en"
        inlineHtml={SAMPLE_HTML}
      />,
    );
    expect(screen.getAllByText('Prototype')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: 'Prototype' })).toBeInTheDocument();
  });
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

describe('pointing at part of a prototype', () => {
  const htmlStimulus: ProtocolStimulus = {
    title: 'Checkout flow',
    task: '',
    source: { kind: 'html', stimulusId: 'stim-checkout', sha256: 'unused' },
  };
  const POINT = 'Point to part of the prototype';

  /** A frame whose window records what the page tells it. */
  function frameWindow(iframe: HTMLElement) {
    const told: unknown[] = [];
    const contentWindow = { postMessage: (message: unknown) => { told.push(message); } } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: contentWindow, configurable: true });
    return { contentWindow, told };
  }
  const post = (source: Window, data: unknown, origin = 'null') =>
    window.dispatchEvent(new MessageEvent('message', { source, origin, data }));

  function renderFrame(extra: Partial<React.ComponentProps<typeof StimulusFrame>> = {}) {
    const onStimulusImage = vi.fn();
    const view = render(
      <StimulusFrame stimulus={htmlStimulus} language="en" inlineHtml={SAMPLE_HTML} onStimulusImage={onStimulusImage} {...extra} />,
    );
    const iframe = screen.getByTitle('Checkout flow');
    return { ...view, onStimulusImage, iframe, ...frameWindow(iframe) };
  }

  it('is offered on an HTML prototype that can receive a view, and on nothing else', () => {
    const { unmount } = renderFrame();
    expect(screen.getByRole('button', { name: POINT })).toBeInTheDocument();
    unmount();

    render(<StimulusFrame stimulus={htmlStimulus} language="en" inlineHtml={SAMPLE_HTML} />);
    expect(screen.queryByRole('button', { name: POINT })).toBeNull();
    cleanup();

    render(
      <StimulusFrame
        stimulus={{ title: 'Figma prototype', task: '', source: { kind: 'url', url: 'https://figma.example.com/x' } }}
        language="en"
        onStimulusImage={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: POINT })).toBeNull();
  });

  it('asks the frame to choose, with a Cancel and a line saying how, and Cancel gives focus back', async () => {
    const { contentWindow, told } = renderFrame();
    const point = screen.getByRole('button', { name: POINT });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    fireEvent.click(point);
    expect(told).toEqual([{ openinterviewer: 'stimulus-pick', active: true }]);
    expect(point).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toHaveTextContent(/Tab to move, Enter to choose and Escape to cancel/);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(told.at(-1)).toEqual({ openinterviewer: 'stimulus-pick', active: false });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(point).toHaveFocus();
    expect(point).not.toHaveAttribute('aria-disabled');
    expect(contentWindow).toBeDefined();
  });

  it('ends on Escape, from the page or from the frame, with focus on the way in', async () => {
    const { contentWindow, told } = renderFrame();
    const point = screen.getByRole('button', { name: POINT });

    fireEvent.click(point);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(told.at(-1)).toEqual({ openinterviewer: 'stimulus-pick', active: false });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(point).toHaveFocus();

    fireEvent.click(point);
    (document.activeElement as HTMLElement).blur();
    await act(async () => post(contentWindow, { openinterviewer: 'stimulus-pick-cancelled' }));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(point).toHaveFocus();
    // The frame ended it itself: the page does not tell it again.
    expect(told.filter((message) => (message as { active: boolean }).active === false)).toHaveLength(1);
  });

  it('hands over a view only when it is a valid image from the prototype\'s own frame', async () => {
    const { contentWindow, onStimulusImage } = renderFrame();
    const point = screen.getByRole('button', { name: POINT });
    fireEvent.click(point);
    const view = { openinterviewer: 'stimulus-image', mediaType: 'image/png', data: `data:image/png;base64,${PNG}` };

    await act(async () => {
      post(contentWindow, view, 'https://evil.example');
      post({} as Window, view);
      post(contentWindow, { ...view, mediaType: 'image/jpeg' });
      post(contentWindow, { ...view, data: 'AAAA' });
    });
    expect(onStimulusImage).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    await act(async () => post(contentWindow, view));
    expect(onStimulusImage).toHaveBeenCalledExactlyOnceWith({ mediaType: 'image/png', data: PNG });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(point).toHaveFocus();
  });

  it('ignores unsolicited stimulus-image and stimulus-pick-cancelled messages when picking is not active and never moves focus', async () => {
    const { contentWindow, onStimulusImage } = renderFrame();
    const otherButton = document.createElement('button');
    otherButton.textContent = 'Other control';
    document.body.appendChild(otherButton);
    otherButton.focus();
    expect(otherButton).toHaveFocus();

    const unsolicitedView = { openinterviewer: 'stimulus-image', mediaType: 'image/png', data: `data:image/png;base64,${PNG}` };
    await act(async () => {
      post(contentWindow, unsolicitedView);
      post(contentWindow, { openinterviewer: 'stimulus-pick-cancelled' });
    });

    expect(onStimulusImage).not.toHaveBeenCalled();
    expect(otherButton).toHaveFocus();
    expect(screen.getByRole('button', { name: POINT })).not.toHaveFocus();
    otherButton.remove();
  });

  it('says what happens to the view while one is waiting for the next answer', () => {
    const { rerender } = renderFrame({ pointedAttached: false });
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    rerender(<StimulusFrame stimulus={htmlStimulus} language="en" inlineHtml={SAMPLE_HTML} onStimulusImage={vi.fn()} pointedAttached />);
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Attached the pointed area to your next answer.');
  });

  it('asks the frame to watch what the participant does only when the study or the page says so', () => {
    const source = (observeInteractions?: boolean) => ({ kind: 'html' as const, stimulusId: 's', sha256: 'x', ...(observeInteractions === undefined ? {} : { observeInteractions }) });
    const frame = (stimulus: ProtocolStimulus, observeInteractions?: boolean) => {
      const { unmount } = render(<StimulusFrame stimulus={stimulus} language="en" inlineHtml={SAMPLE_HTML} observeInteractions={observeInteractions} />);
      const srcdoc = screen.getByTitle('Checkout flow').getAttribute('srcdoc') ?? '';
      unmount();
      return srcdoc;
    };
    const base = { title: 'Checkout flow', task: '' };
    expect(frame({ ...base, source: source() })).not.toContain('"observe":true');
    expect(frame({ ...base, source: source(true) })).toContain('"observe":true');
    expect(frame({ ...base, source: source(true) }, false)).not.toContain('"observe":true');
    expect(frame({ ...base, source: source(false) }, true)).toContain('"observe":true');
  });

  describe('in the interview', () => {
    async function interview(steps: Step[] = []) {
      const sha256 = await sha256Hex(SAMPLE_HTML);
      const session = sessionWithStimulus({ ...htmlStimulus, source: { kind: 'html', stimulusId: 'stim-checkout', sha256 } }, steps);
      const api: ParticipantApi = {
        ...scriptedApi(scriptedLink(offered()), session),
        stimulus: async () => ({ status: 'found', html: SAMPLE_HTML, sha256 }),
      };
      render(<Interview api={api} handle={HANDLE} />);
      await tick();
      const iframe = screen.getByTitle('Checkout flow');
      return { session, iframe, ...frameWindow(iframe) };
    }
    const send = async (text: string) => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Your response' }), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await tick();
    };
    const view = { openinterviewer: 'stimulus-image', mediaType: 'image/png', data: `data:image/png;base64,${PNG}` };

    it('travels with the next answer only, and the note under the button goes with it', async () => {
      const { session, contentWindow, iframe } = await interview();
      expect(iframe.getAttribute('srcdoc')).toContain('stimulus-pick');

      fireEvent.click(screen.getByRole('button', { name: POINT }));
      await act(async () => post(contentWindow, view));
      expect(screen.getByRole('status')).toHaveTextContent('Attached the pointed area to your next answer.');

      await send('This part confused me.');
      expect(session.requests.filter((r) => r.kind === 'answer')[0]).toEqual({
        kind: 'answer',
        messageId: expect.any(String),
        text: 'This part confused me.',
        stimulusImage: { mediaType: 'image/png', data: PNG },
      });
      expect(screen.getByRole('status')).toBeEmptyDOMElement();

      await send('Otherwise it was fine.');
      expect(session.requests.filter((r) => r.kind === 'answer')[1]).toEqual({
        kind: 'answer',
        messageId: expect.any(String),
        text: 'Otherwise it was fine.',
      });
    });

    it('is kept when the answer is handed back, unless the participant has pointed again since', async () => {
      const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
      const { session, contentWindow } = await interview(['limited', 'reply', 'limited', 'reply']);
      const note = () => screen.queryByText('Attached the pointed area to your next answer.');
      fireEvent.click(screen.getByRole('button', { name: POINT }));
      await act(async () => post(contentWindow, view));
      await send('This part confused me.');
      // The store limited the answer and handed it back, with its view.
      expect(note()).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await tick();
      expect(session.requests.filter((r) => r.kind === 'answer').at(-1)).toMatchObject({ text: 'This part confused me.', stimulusImage: { mediaType: 'image/png', data: PNG } });
      expect(note()).toBeNull();

      // Handed back again, but the participant has pointed somewhere else meanwhile: the newer view stays.
      fireEvent.click(screen.getByRole('button', { name: POINT }));
      await act(async () => post(contentWindow, view));
      const box = screen.getByRole('textbox', { name: 'Your response' });
      fireEvent.change(box, { target: { value: 'And this one.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      fireEvent.click(screen.getByRole('button', { name: POINT }));
      await act(async () => post(contentWindow, { ...view, mediaType: 'image/jpeg', data: JPEG }));
      await tick();
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await tick();
      expect(session.requests.filter((r) => r.kind === 'answer').at(-1)).toMatchObject({ text: 'And this one.', stimulusImage: { mediaType: 'image/jpeg', data: JPEG } });
    });
  });
});
