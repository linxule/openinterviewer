import { describe, expect, it, vi } from 'vitest';
import { serializedBytes } from '@/lib/byteSize';
import {
  appendBoundedStimulusEvent,
  formatStimulusObservations,
  hasLoneSurrogate,
  injectStimulusBootstrap,
  isSafeExternalStimulusUrl,
  isStimulusPickCancelled,
  MAX_STIMULUS_DETAIL_CHARS,
  MAX_STIMULUS_EVENTS_PER_TURN,
  MAX_STIMULUS_LABEL_CHARS,
  MAX_STIMULUS_TURN_BYTES,
  parseStimulusImagePostMessage,
  parseStimulusPostMessage,
  STIMULUS_MILESTONE_KINDS,
  validateStimulusMilestoneEvents,
  type StimulusMilestoneEvent,
} from '@/lib/stimulus/bridge';

function extractBootstrapScript(injectedHtml: string): string {
  const match = /<script data-oi-stimulus-bootstrap>([\s\S]*?)<\/script>/.exec(
    injectedHtml
  );
  if (!match) {
    throw new Error('Expected bootstrap script tag in injected HTML');
  }
  return match[1];
}

describe('parseStimulusPostMessage', () => {
  it('validates every milestone kind, defaults omitted kind to custom, and clamps label and detail lengths', () => {
    for (const kind of STIMULUS_MILESTONE_KINDS) {
      const event = parseStimulusPostMessage(
        {
          openinterviewer: 'stimulus-event',
          kind,
          label: '  Opened   checkout\nmodal  ',
          detail: '  Step 2\tof 3 ',
        },
        4_200
      );
      expect(event).toEqual({
        atMs: 4_200,
        kind,
        label: 'Opened   checkout modal',
        detail: 'Step 2 of 3',
      });
    }

    const defaultKind = parseStimulusPostMessage(
      {
        openinterviewer: 'stimulus-event',
        label: 'Toggled billing period',
      },
      1_000
    );
    expect(defaultKind).toEqual({
      atMs: 1_000,
      kind: 'custom',
      label: 'Toggled billing period',
      detail: null,
    });

    const clamped = parseStimulusPostMessage(
      {
        openinterviewer: 'stimulus-event',
        kind: 'stuck',
        label: 'L'.repeat(MAX_STIMULUS_LABEL_CHARS + 45),
        detail: 'D'.repeat(MAX_STIMULUS_DETAIL_CHARS + 90),
      },
      9_500
    );
    expect(clamped?.label).toHaveLength(MAX_STIMULUS_LABEL_CHARS);
    expect(clamped?.detail).toHaveLength(MAX_STIMULUS_DETAIL_CHARS);

    const blankDetail = parseStimulusPostMessage(
      {
        openinterviewer: 'stimulus-event',
        kind: 'ready',
        label: 'App mounted',
        detail: '   \n  ',
      },
      0
    );
    expect(blankDetail?.detail).toBeNull();
  });

  it('never splits a UTF-16 surrogate pair at maxChars and strips lone surrogates cleanly', () => {
    const emojiAtBoundaryLabel = `${'a'.repeat(MAX_STIMULUS_LABEL_CHARS - 1)}🧪`;
    const emojiAtBoundaryDetail = `${'b'.repeat(MAX_STIMULUS_DETAIL_CHARS - 1)}🧪`;
    const parsed = parseStimulusPostMessage(
      {
        openinterviewer: 'stimulus-event',
        kind: 'step',
        label: emojiAtBoundaryLabel,
        detail: emojiAtBoundaryDetail,
      },
      1_500
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.label).toBe('a'.repeat(MAX_STIMULUS_LABEL_CHARS - 1));
    expect(parsed!.detail).toBe('b'.repeat(MAX_STIMULUS_DETAIL_CHARS - 1));
    expect(hasLoneSurrogate(parsed!.label)).toBe(false);
    expect(hasLoneSurrogate(parsed!.detail!)).toBe(false);
    expect(validateStimulusMilestoneEvents([parsed])).toEqual([parsed]);

    // Lone surrogates in untrusted postMessage text are stripped rather than poisoning the wire payload
    const stripped = parseStimulusPostMessage(
      {
        openinterviewer: 'stimulus-event',
        kind: 'action',
        label: 'Clicked\uD800Save\uDC00',
      },
      2_000
    );
    expect(stripped?.label).toBe('ClickedSave');
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: '\uD800\uDC00'.slice(0, 1) },
        2_000
      )
    ).toBeNull();
  });

  it('rejects non-stimulus payloads, unknown kinds, missing labels, non-string details, and invalid timestamps', () => {
    expect(parseStimulusPostMessage(null, 100)).toBeNull();
    expect(parseStimulusPostMessage('stimulus-event', 100)).toBeNull();
    expect(parseStimulusPostMessage(['stimulus-event'], 100)).toBeNull();
    expect(
      parseStimulusPostMessage({ openinterviewer: 'other', label: 'Clicked' }, 100)
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', kind: 'hover', label: 'Clicked' },
        100
      )
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: '   \n\t ' },
        100
      )
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: 42 },
        100
      )
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: 'Clicked', detail: { code: 500 } },
        100
      )
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: 'Clicked' },
        -1
      )
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: 'Clicked' },
        Number.NaN
      )
    ).toBeNull();
    expect(
      parseStimulusPostMessage(
        { openinterviewer: 'stimulus-event', label: 'Clicked' },
        Number.POSITIVE_INFINITY
      )
    ).toBeNull();
  });
});

describe('appendBoundedStimulusEvent', () => {
  it('enforces MAX_STIMULUS_EVENTS_PER_TURN by dropping the oldest events while preserving the latest', () => {
    let events: StimulusMilestoneEvent[] = [];
    for (let i = 1; i <= MAX_STIMULUS_EVENTS_PER_TURN + 5; i += 1) {
      events = appendBoundedStimulusEvent(events, {
        atMs: i * 100,
        kind: 'action',
        label: `Step ${i}`,
        detail: null,
      });
    }

    expect(events).toHaveLength(MAX_STIMULUS_EVENTS_PER_TURN);
    expect(events[0].label).toBe('Step 6');
    expect(events[events.length - 1].label).toBe(
      `Step ${MAX_STIMULUS_EVENTS_PER_TURN + 5}`
    );
  });

  it('enforces MAX_STIMULUS_TURN_BYTES across multi-byte UTF-8 CJK events without mutating the input array', () => {
    let events: StimulusMilestoneEvent[] = [];
    const cjkLabel = '点击结账按钮但未收到确认提示'.repeat(10).slice(0, MAX_STIMULUS_LABEL_CHARS);
    const cjkDetail = '用户在填写配送地址后反复点击主按钮，页面停留原处'.repeat(16).slice(
      0,
      MAX_STIMULUS_DETAIL_CHARS
    );

    for (let i = 0; i < 30; i += 1) {
      const snapshot = [...events];
      events = appendBoundedStimulusEvent(events, {
        atMs: i * 500,
        kind: 'stuck',
        label: `${i}:${cjkLabel}`.slice(0, MAX_STIMULUS_LABEL_CHARS),
        detail: cjkDetail,
      });
      expect(events.length).toBeLessThanOrEqual(MAX_STIMULUS_EVENTS_PER_TURN);
      expect(serializedBytes(events)).toBeLessThanOrEqual(MAX_STIMULUS_TURN_BYTES);
      if (i > 0) {
        expect(snapshot).not.toBe(events);
      }
    }

    expect(events.length).toBeGreaterThan(0);
    expect(events.length).toBeLessThan(20);
    expect(serializedBytes(events)).toBeLessThanOrEqual(MAX_STIMULUS_TURN_BYTES);
    expect(events[events.length - 1].label.startsWith('29:')).toBe(true);
  });
});

describe('isSafeExternalStimulusUrl', () => {
  it('accepts valid external https: URLs and rejects http:, javascript:, data:, credentials, malformed hosts, and same-origin URLs', () => {
    expect(
      isSafeExternalStimulusUrl(
        'https://proto.example.com/checkout?variant=b',
        'https://interviews.uni.example'
      )
    ).toBe(true);

    expect(isSafeExternalStimulusUrl('https://figma.com/proto/abc123')).toBe(true);

    // Non-HTTPS protocols
    expect(isSafeExternalStimulusUrl('http://proto.example.com/test')).toBe(false);
    expect(isSafeExternalStimulusUrl('javascript:void(0)')).toBe(false);
    expect(
      isSafeExternalStimulusUrl('data:text/html,<h1>untrusted</h1>')
    ).toBe(false);
    expect(isSafeExternalStimulusUrl('blob:https://proto.example.com/123')).toBe(
      false
    );
    expect(isSafeExternalStimulusUrl('/p/opaque-link')).toBe(false);
    expect(isSafeExternalStimulusUrl('')).toBe(false);

    // Embedded credentials
    expect(
      isSafeExternalStimulusUrl('https://user:secret@proto.example.com/')
    ).toBe(false);
    expect(isSafeExternalStimulusUrl('https://user@proto.example.com/')).toBe(
      false
    );

    // Malformed hostnames or internal whitespace
    expect(isSafeExternalStimulusUrl('https://.')).toBe(false);
    expect(isSafeExternalStimulusUrl('https://bad..example.com/')).toBe(false);
    expect(
      isSafeExternalStimulusUrl('https://proto.example.com/path with spaces')
    ).toBe(false);

    // Same-origin framing prevention
    expect(
      isSafeExternalStimulusUrl(
        'https://interviews.uni.example/studies/123',
        'https://interviews.uni.example'
      )
    ).toBe(false);
    expect(
      isSafeExternalStimulusUrl(
        'https://interviews.uni.example:443/p/code',
        'https://interviews.uni.example/installation'
      )
    ).toBe(false);

    // Invalid appOrigin fails closed
    expect(
      isSafeExternalStimulusUrl('https://proto.example.com/', 'not-a-valid-origin')
    ).toBe(false);
  });
});

describe('injectStimulusBootstrap', () => {
  it('injects once at top of <head>, <html>, <!DOCTYPE>, or bare fragments without duplicating on repeat calls', () => {
    const withHead = '<!DOCTYPE html><html><head lang="en"><meta charset="utf-8"></head><body>Hi</body></html>';
    const injectedHead = injectStimulusBootstrap(withHead);
    expect(injectedHead).toMatch(
      /<head lang="en"><script data-oi-stimulus-bootstrap>[\s\S]+?<\/script><meta charset="utf-8">/
    );
    expect(injectStimulusBootstrap(injectedHead)).toBe(injectedHead);

    const withHtmlOnly = '<html lang="zh"><body><div>原型</div></body></html>';
    expect(injectStimulusBootstrap(withHtmlOnly)).toMatch(
      /^<html lang="zh"><head><script data-oi-stimulus-bootstrap>[\s\S]+?<\/script><\/head><body>/
    );

    const withDoctypeOnly = '<!doctype html><div>React root</div>';
    expect(injectStimulusBootstrap(withDoctypeOnly)).toMatch(
      /^<!doctype html><script data-oi-stimulus-bootstrap>[\s\S]+?<\/script><div>React root<\/div>$/
    );

    const fragment = '<button type="button">Try prototype</button>';
    expect(injectStimulusBootstrap(fragment)).toMatch(
      /^<script data-oi-stimulus-bootstrap>[\s\S]+?<\/script><button type="button">/
    );
  });

  it('catches SecurityError on localStorage/sessionStorage in null-origin sandboxes, installs isolated in-memory Storage polyfills, and posts milestone events to window.parent', () => {
    const postMessage = vi.fn();
    const sandboxWindow: Record<string, unknown> = {
      parent: { postMessage },
    };

    const throwSecurityError = () => {
      const err = new Error('Failed to read storage in sandboxed null-origin frame');
      err.name = 'SecurityError';
      throw err;
    };

    Object.defineProperty(sandboxWindow, 'localStorage', {
      configurable: true,
      enumerable: true,
      get: throwSecurityError,
    });
    Object.defineProperty(sandboxWindow, 'sessionStorage', {
      configurable: true,
      enumerable: true,
      get: throwSecurityError,
    });

    const script = extractBootstrapScript(
      injectStimulusBootstrap('<!DOCTYPE html><html><head></head><body></body></html>')
    );
    const runner = new Function('window', script);
    expect(() => runner(sandboxWindow)).not.toThrow();

    const local = sandboxWindow.localStorage as Storage;
    const session = sandboxWindow.sessionStorage as Storage;

    expect(local.length).toBe(0);
    expect(local.getItem('__proto__')).toBeNull();
    local.setItem('draftStep', '2');
    local.setItem('__proto__', 'safe');
    expect(local.length).toBe(2);
    expect(local.getItem('draftStep')).toBe('2');
    expect(local.getItem('__proto__')).toBe('safe');
    expect(local.key(0)).toBe('draftStep');
    expect(local.key(-1)).toBeNull();
    expect(local.key(99)).toBeNull();

    // Isolated from sessionStorage
    expect(session.length).toBe(0);
    expect(session.getItem('draftStep')).toBeNull();

    local.removeItem('draftStep');
    expect(local.getItem('draftStep')).toBeNull();
    local.clear();
    expect(local.length).toBe(0);

    // Test milestone bridge -> parseStimulusPostMessage round-trip
    const bridge = sandboxWindow.openinterviewer as {
      milestone: (label: string, detail?: string | null, kind?: string) => void;
    };
    bridge.milestone('   ');
    expect(postMessage).not.toHaveBeenCalled();

    bridge.milestone('Completed onboarding', 'Selected team workspace', 'completed');
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      {
        openinterviewer: 'stimulus-event',
        kind: 'completed',
        label: 'Completed onboarding',
        detail: 'Selected team workspace',
      },
      '*'
    );

    const parsed = parseStimulusPostMessage(postMessage.mock.calls[0][0], 18_400);
    expect(parsed).toEqual({
      atMs: 18_400,
      kind: 'completed',
      label: 'Completed onboarding',
      detail: 'Selected team workspace',
    });
  });

  it('preserves working native Storage when no SecurityError is thrown', () => {
    const storeData = new Map<string, string>([['existing', 'kept']]);
    const nativeStorage = {
      get length() {
        return storeData.size;
      },
      clear: () => storeData.clear(),
      getItem: (k: string) => storeData.get(k) ?? null,
      key: (i: number) => Array.from(storeData.keys())[i] ?? null,
      removeItem: (k: string) => {
        storeData.delete(k);
      },
      setItem: (k: string, v: string) => {
        storeData.set(k, v);
      },
    };
    const hostWindow: Record<string, unknown> = {
      localStorage: nativeStorage,
      sessionStorage: nativeStorage,
      parent: { postMessage: vi.fn() },
    };

    const script = extractBootstrapScript(injectStimulusBootstrap('<div>ok</div>'));
    new Function('window', script)(hostWindow);

    expect(hostWindow.localStorage).toBe(nativeStorage);
    expect((hostWindow.localStorage as Storage).getItem('existing')).toBe('kept');
    expect(
      (hostWindow.localStorage as Storage).getItem('__oi_storage_probe__')
    ).toBeNull();
  });
});

describe('injectStimulusBootstrap around comments and scripts', () => {
  const tagCount = (html: string) => html.match(/<script data-oi-stimulus-bootstrap>/g)?.length ?? 0;

  it('injects into the real <head>, not one a comment or a script mentions first', () => {
    const html = '<!-- <head> --><html><head lang="en"></head><body><script>var s = "<head>";</script></body></html>';
    const injected = injectStimulusBootstrap(html);
    expect(injected.indexOf('<script data-oi-stimulus-bootstrap>')).toBe(
      html.indexOf('<head lang="en">') + '<head lang="en">'.length
    );
    expect(tagCount(injected)).toBe(1);
  });

  it('injects when only a comment or script names the head or the html element', () => {
    expect(injectStimulusBootstrap('<!-- <html><head> --><p>Hi</p>')).toMatch(/^<script data-oi-stimulus-bootstrap>[\s\S]+<\/script><!-- <html><head> --><p>Hi<\/p>$/);
    expect(injectStimulusBootstrap('<p>Hi</p><script>var s = "<html><head>";</script>')).toMatch(/^<script data-oi-stimulus-bootstrap>[\s\S]+<\/script><p>Hi<\/p><script>var s = "<html><head>";<\/script>$/);
  });

  it('is not fooled into skipping by a comment or a script that mentions the bootstrap', () => {
    const html = '<head><!-- <script data-oi-stimulus-bootstrap> --><script>var a = "data-oi-stimulus-bootstrap";</script></head>';
    const injected = injectStimulusBootstrap(html);
    expect(injected.startsWith('<head><script data-oi-stimulus-bootstrap>(function')).toBe(true);
    expect(injectStimulusBootstrap(injected)).toBe(injected);
  });

  it('keeps the doctype first, also behind a comment', () => {
    expect(injectStimulusBootstrap('<!-- note --><!DOCTYPE html><div>x</div>')).toMatch(
      /^<!-- note --><!DOCTYPE html><script data-oi-stimulus-bootstrap>[\s\S]+<\/script><div>x<\/div>$/
    );
  });

  it('is the same one-argument script as before unless interactions or pointing are asked for', () => {
    const html = '<head></head><button>Save draft</button>';
    const plain = injectStimulusBootstrap(html);
    expect(injectStimulusBootstrap(html, undefined)).toBe(plain);
    expect(injectStimulusBootstrap(html, {})).toBe(plain);
    expect(injectStimulusBootstrap(html, { observeInteractions: false })).toBe(plain);
    expect(plain).not.toContain('stimulus-pick');
    expect(plain).not.toContain('save');

    const observing = injectStimulusBootstrap(html, { observeInteractions: true });
    const pointing = injectStimulusBootstrap(html, { pointing: true });
    expect(observing).toContain('"observe":true');
    expect(pointing).toContain('"observe":false');
    for (const injected of [observing, pointing]) {
      expect(injected).toContain('stimulus-pick');
      expect(injected).toContain('"allow":["save","draft"]');
      expect(tagCount(injected)).toBe(1);
    }
  });
});

describe('what a stimulus frame posts back after pointing', () => {
  it('accepts a snapshot only when it is a valid image, bare or as a data URL', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    expect(parseStimulusImagePostMessage({ openinterviewer: 'stimulus-image', mediaType: 'image/png', data: png })).toEqual({ mediaType: 'image/png', data: png });
    expect(parseStimulusImagePostMessage({ openinterviewer: 'stimulus-image', mediaType: 'image/png', data: `data:image/png;base64,${png}` })).toEqual({ mediaType: 'image/png', data: png });
    for (const bad of [
      { openinterviewer: 'stimulus-event', mediaType: 'image/png', data: png },
      { openinterviewer: 'stimulus-image', mediaType: 'image/gif', data: png },
      { openinterviewer: 'stimulus-image', mediaType: 'image/jpeg', data: png },
      { openinterviewer: 'stimulus-image', mediaType: 'image/png', data: 'not base64' },
      { openinterviewer: 'stimulus-image', mediaType: 'image/png' },
      null,
      'stimulus-image',
    ]) {
      expect(parseStimulusImagePostMessage(bad)).toBeNull();
    }
  });

  it('knows when pointing ended without one', () => {
    expect(isStimulusPickCancelled({ openinterviewer: 'stimulus-pick-cancelled' })).toBe(true);
    expect(isStimulusPickCancelled({ openinterviewer: 'stimulus-pick' })).toBe(false);
    expect(isStimulusPickCancelled(null)).toBe(false);
  });
});

describe('validateStimulusMilestoneEvents', () => {
  it('validates and normalizes wire milestone events and rejects malformed kinds, surrogates, counts, or oversized payloads', () => {
    expect(
      validateStimulusMilestoneEvents([
        {
          atMs: 1250.9,
          kind: 'action',
          label: '  Clicked Submit  ',
          detail: '   ',
        },
      ])
    ).toEqual([
      {
        atMs: 1250,
        kind: 'action',
        label: 'Clicked Submit',
        detail: null,
      },
    ]);

    expect(validateStimulusMilestoneEvents('not-an-array')).toBeNull();
    expect(
      validateStimulusMilestoneEvents([{ atMs: 100, label: 'Missing kind' }])
    ).toBeNull();
    expect(
      validateStimulusMilestoneEvents([
        { atMs: 100, kind: 'unknown', label: 'Bad kind' },
      ])
    ).toBeNull();
    expect(
      validateStimulusMilestoneEvents([
        { atMs: 100, kind: 'step', label: 'Bad\uD800surrogate' },
      ])
    ).toBeNull();
    expect(
      validateStimulusMilestoneEvents([
        { atMs: 100, kind: 'step', label: 'Bad\nnewline' },
      ])
    ).toBeNull();
    expect(
      validateStimulusMilestoneEvents(
        Array.from({ length: MAX_STIMULUS_EVENTS_PER_TURN + 1 }, (_, i) => ({
          atMs: i,
          kind: 'step',
          label: 'x',
          detail: null,
        }))
      )
    ).toBeNull();
    expect(
      validateStimulusMilestoneEvents([
        {
          atMs: 1,
          kind: 'step',
          label: 'ok',
          detail: null,
          bloatedExtra: 'z'.repeat(MAX_STIMULUS_TURN_BYTES + 100),
        },
      ])
    ).toBeNull();
  });
});

describe('formatStimulusObservations', () => {
  it('returns empty string when events are empty and renders plain-fact lines with surrogate-safe clamping', () => {
    expect(formatStimulusObservations([])).toBe('');

    const events: StimulusMilestoneEvent[] = [
      { atMs: 10_000, kind: 'ready', label: 'Prototype ready', detail: null },
      {
        atMs: 24_400,
        kind: 'action',
        label: 'Switched billing cycle',
        detail: 'Annual selected',
      },
      {
        atMs: 39_600,
        kind: 'stuck',
        label: 'Submitted order form',
        detail: 'Tax ID validation error',
      },
    ];

    expect(formatStimulusObservations(events)).toBe(
      [
        'STIMULUS OBSERVATIONS',
        '- (ready) Prototype ready',
        '- (action) Switched billing cycle: Annual selected',
        '- (stuck) Submitted order form: Tax ID validation error',
      ].join('\n')
    );

    const splitEmojiOut = formatStimulusObservations([
      {
        atMs: 1_000,
        kind: 'custom',
        label: `${'x'.repeat(MAX_STIMULUS_LABEL_CHARS - 1)}🧪`,
        detail: null,
      },
    ]);
    expect(hasLoneSurrogate(splitEmojiOut)).toBe(false);
  });
});
