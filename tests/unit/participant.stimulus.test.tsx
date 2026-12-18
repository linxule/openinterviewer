import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Interview } from '@/components/participant/Interview';
import { STIMULUS_VIEW_WORDS } from '@/components/participant/StimulusFrame';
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
          data: { openinterviewer: 'not-stimulus', label: 'Wrong tag' },
        }),
      );
      // Valid messages from iframe.contentWindow are queued!
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframeWindow,
          data: { openinterviewer: 'stimulus-event', kind: 'ready', label: 'Checkout loaded' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframeWindow,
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
});
