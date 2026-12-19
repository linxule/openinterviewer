// The script `injectStimulusBootstrap` puts in a prototype's frame, run in a real
// document: what it tells the page about a participant's actions, what it never
// repeats, and the redacted view it draws when a participant points at something.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import {
  injectStimulusBootstrap,
  parseStimulusImagePostMessage,
  type StimulusBootstrapOptions,
} from '@/lib/stimulus/bridge';
import { MAX_STIMULUS_IMAGE_BYTES } from '@/lib/stimulus/image';

/** jsdom ships no types and nothing else here imports it: the little of it used is typed where it is used. */
type FrameWindow = Window & typeof globalThis;
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (
    html: string,
    options?: { runScripts?: 'dangerously'; url?: string; beforeParse?: (window: FrameWindow) => void },
  ) => { window: FrameWindow };
};

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

type Post = Record<string, unknown>;
type Frame = ReturnType<typeof openFrame>;

/** A frame whose parent records what it is sent, with the layout and canvas a document needs to be drawn. */
function openFrame(
  body: string,
  options: StimulusBootstrapOptions,
  { head = '', toDataURL }: { head?: string; toDataURL?: (type: string, canvas: unknown) => string } = {},
) {
  const parent = new JSDOM('').window;
  const posts: Post[] = [];
  vi.spyOn(parent, 'postMessage').mockImplementation(((message: Post) => { posts.push(message); }) as never);
  const ops: Array<[string, ...unknown[]]> = [];
  const timers: Array<() => void> = [];
  let now = 1_000_000;
  const dom = new JSDOM(
    injectStimulusBootstrap(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, options),
    {
      runScripts: 'dangerously',
      url: 'https://proto.example/app/index.html',
      beforeParse(window) {
        Object.defineProperty(window, 'parent', { value: parent, configurable: true });
        window.Date.now = () => now;
        window.setInterval = ((callback: () => void) => { timers.push(callback); return 0; }) as never;
        // jsdom lays nothing out: an element is where its data-rect says.
        window.Element.prototype.getBoundingClientRect = function (this: Element) {
          const [x, y, width, height] = (this.getAttribute('data-rect') ?? '0,0,0,0').split(',').map(Number);
          return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) } as DOMRect;
        };
        const context = new Proxy({} as Record<string, unknown>, {
          get: (target, name: string) => (name in target ? target[name] : (...args: unknown[]) => { ops.push([name, ...args]); }),
          set: (target, name: string, value) => { target[name] = value; return true; },
        });
        window.HTMLCanvasElement.prototype.getContext = (() => context) as never;
        window.HTMLCanvasElement.prototype.toDataURL = function (this: HTMLCanvasElement, type = 'image/png') {
          return toDataURL ? toDataURL(type, this) : PNG;
        };
        window.HTMLElement.prototype.scrollIntoView = () => {};
      },
    },
  );
  const { window } = dom;
  return {
    window,
    document: window.document,
    parent,
    posts,
    ops,
    texts: () => ops.filter(([name]) => name === 'fillText').map(([, text]) => text),
    events: () => posts.filter((post) => post.openinterviewer === 'stimulus-event'),
    /** The page tells the frame something; the frame trusts only its parent. */
    tell: (data: unknown, source: unknown = parent) => {
      const event = new window.Event('message');
      Object.assign(event, { data, source });
      window.dispatchEvent(event);
    },
    click: (element: Element, init: MouseEventInit = {}) =>
      element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, ...init })),
    key: (key: string, init: KeyboardEventInit = {}) => {
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      (window.document.activeElement ?? window.document.body).dispatchEvent(event);
      return event;
    },
    later: (ms: number) => { now += ms; },
    tick: () => timers.forEach((callback) => callback()),
    settled: () => new Promise((resolve) => setTimeout(resolve, 5)),
  };
}

const PAGE = `
  <h1 data-rect="10,10,300,30">Weekly planner</h1>
  <button id="save" data-rect="10,60,120,40">Save draft</button>
  <button id="quiet" aria-label="Open the menu" data-rect="140,60,40,40">...</button>
  <input id="note" data-rect="10,110,300,30" type="text">
  <textarea id="diary" data-rect="10,150,300,60">my private diary</textarea>
  <div id="editor" contenteditable data-rect="10,220,300,30">editable words <b data-rect="12,222,60,16">Save draft</b></div>
  <ul id="todos" data-rect="10,260,300,80"></ul>
  <canvas id="art" data-rect="320,10,100,100"></canvas>
`;

/** A button the prototype's script made after load: its words are in no HTML the host read. */
function addDynamicButton(frame: Frame, text: string) {
  const button = frame.document.createElement('button');
  button.textContent = text;
  button.setAttribute('data-rect', '10,350,150,40');
  frame.document.body.append(button);
  return button;
}

afterEach(() => vi.restoreAllMocks());

describe('automatic milestones', () => {
  it('say nothing unless the study opts in', async () => {
    const frame = openFrame(PAGE, { pointing: true });
    await frame.settled();
    frame.click(frame.document.getElementById('save')!);
    expect(frame.posts).toEqual([]);
  });

  it('name a pressed button by its static label, and by its role alone when the label is not in the prototype\'s own HTML', async () => {
    const frame = openFrame(PAGE, { observeInteractions: true });
    await frame.settled();
    expect(frame.events()[0]).toMatchObject({ kind: 'ready', label: 'Opened prototype' });

    frame.click(frame.document.getElementById('save')!);
    frame.later(1_000);
    frame.click(frame.document.getElementById('quiet')!);
    frame.later(1_000);
    // Typed or fetched text that the prototype's HTML never contained.
    frame.click(addDynamicButton(frame, 'Renew passport before Tuesday'));
    frame.later(1_000);
    // One word the HTML has and one it does not is still dynamic.
    frame.click(addDynamicButton(frame, 'Save passport'));

    expect(frame.events().slice(1).map(({ kind, label }) => [kind, label])).toEqual([
      ['action', 'Pressed button "Save draft"'],
      ['action', 'Pressed button "Open the menu"'],
      ['action', 'Pressed button'],
      ['action', 'Pressed button'],
    ]);
  });

  it('never reads a field: no events from typing in or clicking one, and no label from inside one', async () => {
    const frame = openFrame(PAGE, { observeInteractions: true });
    await frame.settled();
    const note = frame.document.getElementById('note') as HTMLInputElement;
    note.value = 'jane.doe@example.com';
    frame.click(note);
    frame.click(frame.document.getElementById('diary')!);
    frame.click(frame.document.getElementById('editor')!);
    // A button inside an editable region names nothing of what is written around it.
    const inside = frame.document.createElement('button');
    inside.textContent = 'Save draft';
    frame.document.getElementById('editor')!.append(inside);
    frame.click(inside);

    expect(frame.events().slice(1).map(({ label }) => label)).toEqual(['Pressed button']);
    expect(JSON.stringify(frame.posts)).not.toMatch(/jane|diary|editable/i);
  });

  it('leaves the words inside a field out of a label, even when they happen to be static words', async () => {
    const frame = openFrame(`<div id="tab" role="tab" data-rect="0,0,100,30"><span>Save draft</span><span contenteditable>draft</span></div>`, { observeInteractions: true });
    await frame.settled();
    frame.click(frame.document.getElementById('tab')!);
    expect(frame.events().at(-1)).toMatchObject({ label: 'Pressed tab "Save draft"' });
  });

  it('reports a submitted form with the submitter\'s static label', async () => {
    const frame = openFrame(`<form id="f"><input name="q"><button id="go" type="submit">Save draft</button></form>`, { observeInteractions: true });
    await frame.settled();
    const form = frame.document.getElementById('f')!;
    const submit = new frame.window.Event('submit', { bubbles: true, cancelable: true });
    Object.assign(submit, { submitter: frame.document.getElementById('go') });
    form.dispatchEvent(submit);
    expect(frame.events().at(-1)).toMatchObject({ kind: 'action', label: 'Submitted form with button "Save draft"' });
  });

  it('throttle and deduplicate: one press is one event', async () => {
    const frame = openFrame(PAGE, { observeInteractions: true });
    await frame.settled();
    const save = frame.document.getElementById('save')!;
    frame.click(save);
    frame.click(save);
    frame.click(save);
    expect(frame.events().filter((event) => event.kind === 'action')).toHaveLength(1);
  });

  it('records a step for hash and history changes with the path only, never a query string', async () => {
    const frame = openFrame(`<nav>app cart review checkout done</nav>${PAGE}`, { observeInteractions: true });
    await frame.settled();
    frame.window.history.pushState({}, '', '/app/cart?coupon=SECRET-42#/review?email=jane@example.com');
    frame.later(1_000);
    frame.window.history.replaceState({}, '', '/app/checkout?token=SECRET-43');
    frame.later(1_000);
    frame.window.location.hash = '#/done?x=SECRET-44';
    await frame.settled();

    expect(frame.events().filter((event) => event.kind === 'step').map((event) => event.label)).toEqual([
      'Moved to /app/cart#/review',
      'Moved to /app/checkout',
      'Moved to /app/checkout#/done',
    ]);
    expect(JSON.stringify(frame.posts)).not.toMatch(/SECRET|jane/);
  });

  it('redacts navigation hashes containing non-allowlisted words or numbers to "Moved to another view", while keeping static words', async () => {
    const frame = openFrame(`<nav><a href="#/tasks">tasks</a></nav>${PAGE}`, { observeInteractions: true });
    await frame.settled();
    frame.window.history.pushState({}, '', '/srcdoc#/search/JaneDoeSecret');
    frame.later(1_000);
    frame.window.history.pushState({}, '', '/srcdoc#/user/994821');
    frame.later(1_000);
    frame.window.history.pushState({}, '', '/srcdoc#/');
    frame.later(1_000);
    frame.window.history.pushState({}, '', '/srcdoc#/tasks');
    frame.later(1_000);
    frame.window.history.pushState({}, '', '/srcdoc#/planner');
    await frame.settled();

    expect(frame.events().filter((event) => event.kind === 'step').map((event) => event.label)).toEqual([
      'Moved to another view',
      'Moved to another view',
      'Moved to another view',
      'Moved to #/tasks',
      'Moved to #/planner',
    ]);
    expect(JSON.stringify(frame.posts)).not.toMatch(/JaneDoeSecret|994821/);
  });

  it('records a step when a dialog opens, named by its static heading', async () => {
    const frame = openFrame(`<dialog id="d"><h2>Save draft</h2><p>sure?</p></dialog>`, { observeInteractions: true });
    await frame.settled();
    frame.document.getElementById('d')!.setAttribute('open', '');
    await frame.settled();
    expect(frame.events().at(-1)).toMatchObject({ kind: 'step', label: 'Opened dialog "Save draft"' });
  });

  it('records stuck for repeated clicks in one place that do nothing, but not for fields or buttons', async () => {
    const frame = openFrame(`<p id="p" data-rect="0,0,100,20">Weekly planner</p>${PAGE}`, { observeInteractions: true });
    await frame.settled();
    const p = frame.document.getElementById('p')!;
    frame.click(p, { clientX: 10, clientY: 10 });
    frame.click(p, { clientX: 12, clientY: 11 });
    expect(frame.events().filter((event) => event.kind === 'stuck')).toHaveLength(0);
    frame.click(p, { clientX: 11, clientY: 10 });
    expect(frame.events().at(-1)).toMatchObject({ kind: 'stuck', label: 'Clicked repeatedly in the same place', detail: 'text "Weekly planner"' });

    const note = frame.document.getElementById('note')!;
    for (let i = 0; i < 4; i += 1) frame.click(note, { clientX: 5, clientY: 5 });
    expect(frame.events().filter((event) => event.kind === 'stuck')).toHaveLength(1);
  });

  it('records stuck after 25 seconds without activity, once, and starts counting again after the next action', async () => {
    const frame = openFrame(PAGE, { observeInteractions: true });
    await frame.settled();
    frame.later(24_000);
    frame.tick();
    expect(frame.events().filter((event) => event.kind === 'stuck')).toHaveLength(0);
    frame.later(2_000);
    frame.tick();
    frame.later(10_000);
    frame.tick();
    expect(frame.events().filter((event) => event.kind === 'stuck')).toEqual([
      expect.objectContaining({ label: 'No activity for 25 seconds' }),
    ]);

    frame.key('a');
    frame.later(26_000);
    frame.tick();
    expect(frame.events().filter((event) => event.kind === 'stuck')).toHaveLength(2);
  });

  it('reports a runtime error by its coarse name only, never its message, stack or address', async () => {
    const frame = openFrame(PAGE, { observeInteractions: true });
    await frame.settled();
    const error = new frame.window.TypeError('Cannot read secret-token of https://proto.example/?q=jane') as Error;
    frame.window.dispatchEvent(new frame.window.ErrorEvent('error', { error, message: error.message, filename: 'https://proto.example/app.js' }));
    frame.later(10_000);
    const rejection = new frame.window.Event('unhandledrejection');
    Object.assign(rejection, { reason: Object.assign(new frame.window.Error('jane@example.com'), { name: 'name with spaces and jane@example.com' }) });
    frame.window.dispatchEvent(rejection);

    expect(frame.events().filter((event) => event.kind === 'stuck')).toEqual([
      expect.objectContaining({ label: 'The prototype reported an error', detail: 'TypeError' }),
      expect.objectContaining({ label: 'The prototype reported an error', detail: 'Error' }),
    ]);
    expect(JSON.stringify(frame.posts)).not.toMatch(/secret|jane|proto\.example/);
  });
});

describe('static words', () => {
  it('count only the prototype\'s own text and labels, not its scripts, styles or comments', async () => {
    const frame = openFrame(
      `<!-- hidden note: Revealed --><script>var leak="Scripted";</script><style>.x::after{content:"Styled"}</style>
       <button id="a">Real label</button><button id="b" aria-label="Spoken name">?</button>`,
      { observeInteractions: true },
    );
    await frame.settled();
    frame.click(frame.document.getElementById('a')!);
    frame.later(1_000);
    frame.click(frame.document.getElementById('b')!);
    for (const text of ['Revealed', 'Scripted', 'Styled']) {
      frame.later(1_000);
      frame.click(addDynamicButton(frame, text));
    }
    expect(frame.events().slice(1).map((event) => event.label)).toEqual([
      'Pressed button "Real label"',
      'Pressed button "Spoken name"',
      'Pressed button',
      'Pressed button',
      'Pressed button',
    ]);
  });

  it('name only short labels: a long one, even of static words, is described by its role', async () => {
    const long = Array.from({ length: 6 }, () => 'extraordinarily').join(' ');
    const frame = openFrame(`<p>${long}</p>`, { observeInteractions: true });
    await frame.settled();
    frame.click(addDynamicButton(frame, long));
    frame.later(1_000);
    frame.click(addDynamicButton(frame, 'extraordinarily extraordinarily'));
    expect(frame.events().slice(1).map((event) => event.label)).toEqual(['Pressed button', 'Pressed button "extraordinarily extraordinarily"']);
  });

  it('are matched word by word in any script, with each Han character a word of its own', async () => {
    const frame = openFrame(`<p>保存草稿 草稿保存 Café Menü</p>`, { observeInteractions: true });
    await frame.settled();
    for (const text of ['保存', '草稿保存', '草稿 咖啡', 'Café, Menü!', 'MENU cafe']) {
      frame.later(1_000);
      frame.click(addDynamicButton(frame, text));
    }
    expect(frame.events().slice(1).map((event) => event.label)).toEqual([
      'Pressed button "保存"',
      'Pressed button "草稿保存"',
      'Pressed button',
      'Pressed button "Café, Menü!"',
      'Pressed button',
    ]);
  });

  it('stay within 16 KiB however much text the prototype has, keeping the earliest words', async () => {
    const many = Array.from({ length: 6_000 }, (_, i) => `word${i}x`).join(' ');
    const html = injectStimulusBootstrap(`<body><p>${many} lastword</p></body>`, { observeInteractions: true });
    const config = /var C=(\{[\s\S]*?\});\nvar W=window/.exec(html)![1];
    expect(new TextEncoder().encode(JSON.stringify((JSON.parse(config) as { allow: string[] }).allow)).length).toBeLessThanOrEqual(16_384);

    const frame = openFrame(`<p>${many} lastword</p>`, { observeInteractions: true });
    await frame.settled();
    frame.click(addDynamicButton(frame, 'word0x'));
    frame.later(1_000);
    frame.click(addDynamicButton(frame, 'lastword'));
    expect(frame.events().slice(1).map((event) => event.label)).toEqual(['Pressed button "word0x"', 'Pressed button']);
  });

  it('cannot close the script that carries them', () => {
    const html = injectStimulusBootstrap('<p>&lt;/script&gt;<img src=x onerror=1> </script> <!-- --> \u2028</p>', { observeInteractions: true });
    expect(html.match(/<\/script>/g)).toHaveLength(2);
  });
});

describe('pointing', () => {
  async function pointing(options: StimulusBootstrapOptions = { pointing: true }) {
    const frame = openFrame(PAGE, options);
    await frame.settled();
    return frame;
  }
  const pick = { openinterviewer: 'stimulus-pick', active: true };

  it('works without observation, and does nothing until the page asks', async () => {
    const frame = await pointing();
    expect(frame.document.querySelector('[data-oi-pick]')).toBeNull();
    frame.tell(pick);
    expect(frame.document.querySelector('[data-oi-pick]')).not.toBeNull();
    expect(frame.posts).toEqual([]);
  });

  it('listens only to its parent', async () => {
    const frame = await pointing();
    frame.tell(pick, new JSDOM('').window);
    frame.tell(pick, null);
    expect(frame.document.querySelector('[data-oi-pick]')).toBeNull();
  });

  it('is chosen with the keyboard: Tab moves, Enter picks, and what was focused before has focus again', async () => {
    const frame = await pointing();
    const save = frame.document.getElementById('save')!;
    save.focus();
    frame.tell(pick);
    // The headings and buttons are the parts, in page order; Tab lands on each in turn.
    expect(frame.document.activeElement?.tagName).toBe('H1');
    expect(frame.key('Tab').defaultPrevented).toBe(true);
    expect(frame.document.activeElement?.id).toBe('save');
    expect(frame.key('Enter').defaultPrevented).toBe(true);

    const [pointed, image] = frame.posts;
    expect(pointed).toMatchObject({ openinterviewer: 'stimulus-event', kind: 'custom', label: 'Pointed to button "Save draft"' });
    expect(parseStimulusImagePostMessage(image)).toEqual({ mediaType: 'image/png', data: PNG.split(',')[1] });
    expect(frame.document.querySelector('[data-oi-pick]')).toBeNull();
    expect(frame.document.activeElement).toBe(save);
    // Picking has ended: the page's own keys work again.
    expect(frame.key('Tab').defaultPrevented).toBe(false);
  });

  it('is chosen with a click, which presses nothing', async () => {
    const frame = await pointing({ pointing: true, observeInteractions: true });
    const pressed = vi.fn();
    frame.document.getElementById('save')!.addEventListener('click', pressed);
    frame.tell(pick);
    frame.posts.length = 0;
    const event = frame.click(frame.document.getElementById('save')!);
    expect(event).toBe(false);
    expect(pressed).not.toHaveBeenCalled();
    expect(frame.posts.map((post) => [post.openinterviewer, post.label])).toEqual([
      ['stimulus-event', 'Pointed to button "Save draft"'],
      ['stimulus-image', undefined],
    ]);
  });

  it('points at the part under the pointer, not the section around it, and reaches text with Tab', async () => {
    const frame = openFrame(
      `<main data-rect="0,0,400,400"><section role="region" data-rect="0,0,400,300">
         <p id="intro" data-rect="10,10,300,30">Welcome back</p>
         <ul><li id="first" data-rect="10,50,300,20">Weekly planner</li></ul>
         <button data-rect="10,80,100,30"><span id="inner" data-rect="12,82,60,16">Save draft</span></button>
         <form data-rect="0,120,400,60"><div id="tip" data-rect="10,125,200,20">Weekly planner</div></form>
       </section></main>`,
      { pointing: true },
    );
    await frame.settled();
    frame.tell(pick);
    frame.click(frame.document.getElementById('intro')!);
    frame.tell(pick);
    frame.click(frame.document.getElementById('first')!);
    frame.tell(pick);
    frame.click(frame.document.getElementById('inner')!);
    frame.tell(pick);
    frame.click(frame.document.getElementById('tip')!);
    expect(frame.events().map((post) => post.label)).toEqual([
      'Pointed to text "Welcome back"',
      'Pointed to list item "Weekly planner"',
      'Pointed to button "Save draft"',
      'Pointed to element "Weekly planner"',
    ]);

    frame.posts.length = 0;
    frame.tell(pick);
    expect(frame.document.activeElement?.id).toBe('intro');
    frame.key('Tab');
    expect(frame.document.activeElement?.id).toBe('first');
  });

  it('ends on Escape or when the page says so, telling the page only for Escape', async () => {
    const frame = await pointing();
    frame.tell(pick);
    frame.key('Escape');
    expect(frame.posts).toEqual([{ openinterviewer: 'stimulus-pick-cancelled' }]);
    expect(frame.document.querySelector('[data-oi-pick]')).toBeNull();

    frame.posts.length = 0;
    frame.tell(pick);
    frame.tell({ openinterviewer: 'stimulus-pick', active: false });
    expect(frame.posts).toEqual([]);
    expect(frame.document.querySelector('[data-oi-pick]')).toBeNull();
  });

  it('keeps the keys of a field out of the page while choosing', async () => {
    const frame = await pointing();
    frame.tell(pick);
    expect(frame.key('a').defaultPrevented).toBe(true);
    expect(frame.key(' ').defaultPrevented).toBe(true);
    expect(frame.key('c', { metaKey: true }).defaultPrevented).toBe(false);
  });

  it('names a field by its role alone, and draws its place as [field] with nothing typed', async () => {
    const frame = await pointing();
    (frame.document.getElementById('note') as HTMLInputElement).value = 'jane.doe@example.com';
    frame.tell(pick);
    frame.click(frame.document.getElementById('note')!);
    expect(frame.posts[0]).toMatchObject({ kind: 'custom', label: 'Pointed to field' });
    expect(JSON.stringify(frame.posts)).not.toContain('jane');
  });

  it('draws only static words and fields as [field], with a bullet mark for any other text, and frames what was pointed at', async () => {
    const frame = await pointing();
    const todos = frame.document.getElementById('todos')!;
    const item = frame.document.createElement('li');
    item.textContent = 'Renew passport before Tuesday';
    item.setAttribute('data-rect', '10,260,300,20');
    todos.append(item);
    (frame.document.getElementById('note') as HTMLInputElement).value = 'jane.doe@example.com';

    frame.tell(pick);
    frame.click(frame.document.getElementById('save')!);

    const texts = frame.texts();
    // Once, for the button: the same words typed inside an editable region are not drawn.
    expect(texts.filter((text) => text === 'Save draft')).toHaveLength(1);
    expect(texts).toContain('Weekly planner');
    expect(texts).toContain('\u2022\u2022\u2022');
    expect(texts.filter((text) => text === '[field]').length).toBeGreaterThanOrEqual(3);
    expect(texts.join(' ')).not.toMatch(/passport|jane|diary|editable/i);
    // The pointed element is framed in a strong colour over a white outline.
    const frames = frame.ops.filter(([name]) => name === 'strokeRect').slice(-2);
    expect(frames).toEqual([['strokeRect', 10, 60, 120, 40], ['strokeRect', 10, 60, 120, 40]]);
  });

  it('draws an embedded canvas, and draws without it when the canvas would taint the view', async () => {
    let first = true;
    const frame = openFrame(PAGE, { pointing: true }, {
      toDataURL: () => {
        if (first) { first = false; throw new Error('SecurityError'); }
        return PNG;
      },
    });
    await frame.settled();
    frame.tell(pick);
    frame.click(frame.document.getElementById('save')!);
    const drawn = frame.ops.filter(([name]) => name === 'drawImage');
    expect(drawn).toHaveLength(1);
    expect(drawn[0].slice(1)).toEqual([frame.document.getElementById('art'), 320, 10, 100, 100]);
    expect(frame.posts.at(-1)).toMatchObject({ openinterviewer: 'stimulus-image', mediaType: 'image/png' });
  });

  it('falls back to JPEG when the PNG is over the limit, and to nothing when neither fits', async () => {
    const big = `data:image/png;base64,${'A'.repeat(Math.ceil((MAX_STIMULUS_IMAGE_BYTES + 100) / 3) * 4)}`;
    const jpeg = openFrame(PAGE, { pointing: true }, { toDataURL: (type) => (type === 'image/png' ? big : JPEG) });
    await jpeg.settled();
    jpeg.tell(pick);
    jpeg.click(jpeg.document.getElementById('save')!);
    expect(jpeg.posts.at(-1)).toMatchObject({ openinterviewer: 'stimulus-image', mediaType: 'image/jpeg' });

    const none = openFrame(PAGE, { pointing: true }, { toDataURL: () => big });
    await none.settled();
    none.tell(pick);
    none.click(none.document.getElementById('save')!);
    expect(none.posts.at(-1)).toEqual({ openinterviewer: 'stimulus-pick-cancelled' });
    expect(none.posts.map((post) => post.openinterviewer)).not.toContain('stimulus-image');
  });

  it('rejects failed canvas data URLs ("data:,") or empty payloads instead of sending an invalid PNG', async () => {
    const emptyPng = openFrame(PAGE, { pointing: true }, { toDataURL: () => 'data:,' });
    await emptyPng.settled();
    emptyPng.tell(pick);
    emptyPng.click(emptyPng.document.getElementById('save')!);
    expect(emptyPng.posts.at(-1)).toEqual({ openinterviewer: 'stimulus-pick-cancelled' });
    expect(emptyPng.posts.map((post) => post.openinterviewer)).not.toContain('stimulus-image');

    const fallbackToJpeg = openFrame(PAGE, { pointing: true }, {
      toDataURL: (type) => (type === 'image/png' ? 'data:image/png;base64,' : JPEG),
    });
    await fallbackToJpeg.settled();
    fallbackToJpeg.tell(pick);
    fallbackToJpeg.click(fallbackToJpeg.document.getElementById('save')!);
    expect(fallbackToJpeg.posts.at(-1)).toMatchObject({ openinterviewer: 'stimulus-image', mediaType: 'image/jpeg' });
  });

  it('scales the view down to fit 960 by 720', async () => {
    const frame = await pointing();
    Object.defineProperty(frame.window, 'innerWidth', { value: 1920, configurable: true });
    Object.defineProperty(frame.window, 'innerHeight', { value: 1080, configurable: true });
    frame.tell(pick);
    frame.click(frame.document.getElementById('save')!);
    expect(frame.ops.find(([name]) => name === 'scale')?.slice(1)).toEqual([0.5, 0.5]);
  });
});
