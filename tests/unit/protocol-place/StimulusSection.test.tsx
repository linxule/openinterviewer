import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readDraft } from '@/components/protocol/draftStore';
import { ProtocolPlace } from '@/components/protocol/ProtocolPlace';
import type { RequestPracticeTurn } from '@/components/protocol/practiceApi';
import type { ProtocolPort } from '@/components/protocol/store';
import type { UploadStudyStimulus } from '@/components/protocol/stimulusApi';
import type { Person, ProjectRole } from '@/lib/people/types';
import { extractInterviewProtocol } from '@/lib/protocol/slices';
import { aboutObservedStimulus, STARTING_CONSENT_BLOCKS } from '@/lib/protocol/startingTexts';
import { MAX_STIMULUS_HTML_BYTES, type StudyRevision } from '@/lib/protocol/types';
import { ANA, BEN, MEI, newProtocol, PROJECT_ID, STUDY_ID, sharedStudy, tabStorage, upgradedProtocol, upgradedRevision } from './fixtures';

const region = (name: string | RegExp) => screen.getByRole('region', { name });
const consent = () => region('Consent page');
const stimulusRegion = () => region('2. Prototype or stimulus');
const versionHref = (version: number | null) => (version === null ? '/interview-protocol' : `/interview-protocol?version=${version}`);
const openStimulus = () => fireEvent.click(screen.getByRole('button', { name: 'Change Prototype or stimulus' }));
const closeStimulus = () => fireEvent.keyDown(stimulusRegion(), { key: 'Escape' });
const openConsentStage = () => fireEvent.click(screen.getByRole('button', { name: 'Change Participant consent and ending' }));

function open({
  who = ANA,
  role = 'owner',
  study = sharedStudy(),
  drafts = tabStorage(),
  start,
  requestTurn,
}: {
  who?: Person;
  role?: ProjectRole;
  study?: ReturnType<typeof sharedStudy>;
  drafts?: Storage;
  start?: StudyRevision;
  requestTurn?: RequestPracticeTurn;
} = {}) {
  const utils = render(
    <ProtocolPlace
      frame={{
        studyId: STUDY_ID,
        studyName: 'Classroom AI, spring',
        project: { name: 'Teachers and AI', href: '/projects/p' },
        place: 'interview-protocol',
        heading: 'Interview protocol',
        role,
      }}
      projectId={PROJECT_ID}
      person={who}
      start={study.start(start)}
      port={study.portFor(who)}
      versionHref={versionHref}
      requestTurn={requestTurn}
      uploadStimulus={study.uploadStimulus}
      readStimulus={study.readStimulus}
      drafts={drafts}
    />,
  );
  return { study, drafts, ...utils };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('StimulusSection in the Interview protocol place', () => {
  it('enforces Law 6 role absence for Can read viewers when stimulus is off or attached', () => {
    const withHtml = upgradedProtocol();
    withHtml.stimulus = {
      title: 'Triage prototype',
      task: 'Assign two patients to bays.',
      source: { kind: 'html', stimulusId: 'stim-triage', sha256: 'a'.repeat(64) },
    };
    const study = sharedStudy([upgradedRevision(withHtml)]);
    open({ who: MEI, role: 'read', study });

    expect(within(stimulusRegion()).getByText(/Triage prototype/)).toBeInTheDocument();
    expect(within(stimulusRegion()).getByText(/HTML prototype/)).toBeInTheDocument();

    const readonlyTask = within(stimulusRegion()).getByText('Assign two patients to bays.');
    expect(readonlyTask).toBeInTheDocument();
    expect(readonlyTask).toHaveClass('font-serif');
    expect(within(stimulusRegion()).getByText(`SHA-256 ${'a'.repeat(12)}`)).toBeInTheDocument();
    expect(within(stimulusRegion()).queryAllByRole('radio')).toHaveLength(0);
    expect(within(stimulusRegion()).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(stimulusRegion()).queryByLabelText('HTML file')).toBeNull();
    expect(within(stimulusRegion()).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();
    expect(within(stimulusRegion()).queryByRole('button', { name: /Change|Done|Continue/ })).toBeNull();
  });

  it('uploads an HTML prototype, focuses Outcome synchronously (Law 14), previews unsaved draft HTML + milestones in Try interview, and saves a new version', async () => {
    const practiceCalls: Parameters<RequestPracticeTurn>[0][] = [];
    const requestTurn: RequestPracticeTurn = async (input) => {
      practiceCalls.push(input);
      return {
        status: 'reply',
        reply: {
          text: input.turns.length === 0 ? 'Welcome. Try the prototype.' : 'What happened when you clicked Assign?',
          covered: [],
          revisit: [],
          profile: [],
          concludes: false,
        },
      };
    };

    const { study } = open({ requestTurn });
    openStimulus();

    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    const taskBox = within(stimulusRegion()).getByRole('textbox', { name: 'Task (optional)' });
    expect(taskBox).toHaveClass('font-serif');
    fireEvent.change(taskBox, {
      target: { value: 'Try assigning Patient A.' },
    });

    const html = '<!doctype html><html><head></head><body><button id="assign">Assign</button></body></html>';
    const file = new File([html], 'triage-board.html', { type: 'text/html' });
    const fileInput = within(stimulusRegion()).getByLabelText('HTML file');
    fireEvent.change(fileInput, { target: { files: [file] } });

    const attachedOutcome = await within(stimulusRegion()).findByText('Attached triage-board.html.');
    expect(document.activeElement).toBe(attachedOutcome);
    expect(attachedOutcome.closest('[role="status"], [aria-live]')).toBeNull();
    // Internal stimulusId (stim-...) is never exposed on screen (Law 4).
    expect(within(stimulusRegion()).queryByText(/^stim-/)).toBeNull();
    // Blank title defaults from filename without extension.
    expect(within(stimulusRegion()).getByRole('textbox', { name: 'Title' })).toHaveValue('triage-board');

    // Preview in Try interview BEFORE saving a version!
    fireEvent.click(screen.getByRole('button', { name: 'Try interview' }));
    fireEvent.click(screen.getByRole('button', { name: 'I consent — begin the interview' }));
    expect(await screen.findByText('Welcome. Try the prototype.')).toBeInTheDocument();

    const iframe = screen.getByTitle('triage-board') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('srcdoc')).toContain('data-oi-stimulus-bootstrap');
    expect(iframe.getAttribute('srcdoc')).toContain('<button id="assign">Assign</button>');

    // Simulate a milestone postMessage from the prototype iframe's contentWindow.
    const fakeFrameWindow = {} as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: fakeFrameWindow, configurable: true });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: fakeFrameWindow,
          origin: 'null',
          data: { openinterviewer: 'stimulus-event', kind: 'action', label: 'Clicked Assign', detail: 'Bay 2' },
        }),
      );
    });

    fireEvent.change(screen.getByRole('textbox', { name: 'Your response' }), {
      target: { value: 'I assigned the first patient.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('What happened when you clicked Assign?')).toBeInTheDocument();
    expect(practiceCalls).toHaveLength(2);
    expect(practiceCalls[1].stimulusEvents).toEqual([
      expect.objectContaining({ kind: 'action', label: 'Clicked Assign', detail: 'Bay 2' }),
    ]);

    // Return to Interview protocol and save as version 2.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the protocol' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.stimulus).toMatchObject({
      title: 'triage-board',
      task: 'Try assigning Patient A.',
      source: { kind: 'html', stimulusId: expect.stringMatching(/^stim-/) },
    });
  });

  it('rejects an HTML file larger than 1 MiB with a focused failure Outcome', async () => {
    open();
    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));

    const huge = new File(['x'.repeat(MAX_STIMULUS_HTML_BYTES + 10)], 'huge.html', { type: 'text/html' });
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), { target: { files: [huge] } });

    const failed = await within(stimulusRegion()).findByText('The HTML file must be 1 MiB or smaller.');
    expect(failed).toHaveAttribute('data-outcome', 'failed');
    expect(document.activeElement).toBe(failed);
  });

  it('offers the stimulus consent sentence once in every study language, and never re-prompts after removal', () => {
    open();
    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Web address (HTTPS)' }));

    expect(within(stimulusRegion()).getByText(STARTING_CONSENT_BLOCKS.aboutStimulus.text.en)).toBeInTheDocument();
    fireEvent.click(within(stimulusRegion()).getByRole('button', { name: 'Add this sentence to the consent page' }));
    expect(within(stimulusRegion()).getByText('Added as block 6.')).toBeInTheDocument();

    openConsentStage();
    // Single open stage: opening Stage 4 settles Stage 2 with a "Changed" badge.
    expect(stimulusRegion()).toHaveAttribute('data-stage', 'settled');
    expect(within(stimulusRegion()).getByText('Changed')).toBeInTheDocument();
    const textboxes = within(consent()).getAllByRole('textbox', { name: 'Block text (English)' });
    expect(textboxes.at(-1)).toHaveValue(STARTING_CONSENT_BLOCKS.aboutStimulus.text.en);

    // Also populated in French, the study's second language!
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    const frTextboxes = within(consent()).getAllByRole('textbox', { name: 'Block text (French)' });
    expect(frTextboxes.at(-1)).toHaveValue(STARTING_CONSENT_BLOCKS.aboutStimulus.text.fr);

    // Removing the block never brings the one-time offer back.
    fireEvent.focus(frTextboxes.at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: `Remove, consent block ${frTextboxes.length}` }));
    openStimulus();
    expect(within(stimulusRegion()).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();
  });

  it('offers observing interactions for an HTML prototype only, with its own consent sentence beside the prototype’s', () => {
    open();
    openStimulus();
    const observe = () => within(stimulusRegion()).queryByRole('checkbox', { name: 'Observe prototype interactions' });
    expect(observe()).toBeNull();

    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Web address (HTTPS)' }));
    expect(observe()).toBeNull();
    expect(within(stimulusRegion()).queryByText(/Words typed into the prototype’s fields are not recorded/)).toBeNull();

    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    expect(observe()).not.toBeChecked();
    expect(observe()).toHaveAccessibleDescription(/button presses, screen changes, pauses and the parts a participant points out on screen/);
    expect(within(stimulusRegion()).queryByText(aboutObservedStimulus.en!)).toBeNull();

    fireEvent.click(observe()!);
    expect(observe()).toBeChecked();
    expect(within(stimulusRegion()).getByText(aboutObservedStimulus.en!)).toBeInTheDocument();
    // The prototype's own sentence is still offered: two sentences, two buttons.
    const add = within(stimulusRegion()).getAllByRole('button', { name: 'Add this sentence to the consent page' });
    expect(add).toHaveLength(2);
    fireEvent.click(add[0]);
    expect(within(stimulusRegion()).getAllByRole('button', { name: 'Add this sentence to the consent page' })).toHaveLength(1);
    openConsentStage();
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' }).at(-1))
      .toHaveValue(aboutObservedStimulus.fr!);
    openStimulus();
    expect(within(stimulusRegion()).getAllByRole('button', { name: 'Add this sentence to the consent page' })).toHaveLength(1);

    // Unticked, it is the absence of the setting; a web address has none.
    fireEvent.click(observe()!);
    expect(within(stimulusRegion()).queryByText(aboutObservedStimulus.en!)).toBeNull();
    fireEvent.click(observe()!);
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Web address (HTTPS)' }));
    expect(observe()).toBeNull();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    expect(observe()).toBeChecked();
  });

  it('keeps observing interactions on when a new build of the HTML prototype is uploaded, and shows it to a reader', async () => {
    const { study, unmount } = open();
    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    const attachFile = (name: string, body: string) =>
      fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
        target: { files: [new File([`<!doctype html><html><body>${body}</body></html>`], name, { type: 'text/html' })] },
      });

    attachFile('board-1.html', '<p>First build</p>');
    await within(stimulusRegion()).findByText('Attached board-1.html.');
    fireEvent.click(within(stimulusRegion()).getByRole('checkbox', { name: 'Observe prototype interactions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(stimulusRegion()).toHaveAttribute('data-stage', 'settled');
    const first = study.current().protocol.stimulus!.source;
    expect(first).toMatchObject({ kind: 'html', observeInteractions: true });

    openStimulus();
    attachFile('board-2.html', '<p>Second build</p>');
    await within(stimulusRegion()).findByText('Attached board-2.html.');
    expect(within(stimulusRegion()).getByRole('checkbox', { name: 'Observe prototype interactions' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    const second = study.current().protocol.stimulus!.source;
    expect(second).toMatchObject({ kind: 'html', observeInteractions: true });
    expect(second).not.toMatchObject({ stimulusId: (first as { stimulusId: string }).stimulusId });
    unmount();

    open({ who: MEI, role: 'read', study });
    expect(within(stimulusRegion()).getByText('Observe prototype interactions').closest('dt')!.nextElementSibling)
      .toHaveTextContent(/^On/);
    expect(within(stimulusRegion()).queryByRole('checkbox')).toBeNull();
  });

  it('keeps observing interactions on when a new study’s prototype is stored at its first save', async () => {
    const study = sharedStudy([]);
    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Untitled study',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'New study',
          role: 'owner',
          unsaved: true,
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={{ status: 'new', protocol: newProtocol() }}
        port={study.portFor(ANA)}
        versionHref={versionHref}
        uploadStimulus={study.uploadStimulus}
        readStimulus={study.readStimulus}
        drafts={tabStorage()}
      />,
    );
    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File(['<!doctype html><html><body><p>Proto</p></body></html>'], 'proto.html', { type: 'text/html' })] },
    });
    await within(stimulusRegion()).findByText('Attached proto.html.');
    fireEvent.click(within(stimulusRegion()).getByRole('checkbox', { name: 'Observe prototype interactions' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.stimulus!.source).toMatchObject({ kind: 'html', observeInteractions: true });
  });

  it('validates external HTTPS URLs, flags same-origin URLs, and opens Stage 2 to focus the URL input on Show me', async () => {
    const { study } = open();
    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Web address (HTTPS)' }));
    fireEvent.change(within(stimulusRegion()).getByRole('textbox', { name: 'Title' }), {
      target: { value: 'External prototype' },
    });

    const urlInput = within(stimulusRegion()).getByLabelText('Web address');
    fireEvent.change(urlInput, { target: { value: 'http://insecure.example.org/demo' } });
    expect(within(stimulusRegion()).getByText('Enter an https:// address without sign-in details.')).toBeInTheDocument();

    const sameOriginUrl = `https://${window.location.host}/studies`;
    Object.defineProperty(window, 'location', {
      value: new URL(sameOriginUrl),
      configurable: true,
    });
    fireEvent.change(urlInput, { target: { value: sameOriginUrl } });
    expect(within(stimulusRegion()).getByText('Enter an address on another site, not this installation.')).toBeInTheDocument();

    // Settle Stage 2, try to Save, and verify Show me opens Stage 2 and focuses #stimulus-url synchronously.
    closeStimulus();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    expect(study.saves).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(within(stimulusRegion()).getByLabelText('Web address'));

    // Valid cross-origin HTTPS URL saves cleanly.
    fireEvent.change(within(stimulusRegion()).getByLabelText('Web address'), {
      target: { value: 'https://proto.example.org/checkout' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.stimulus).toEqual({
      title: 'External prototype',
      task: '',
      source: { kind: 'url', url: 'https://proto.example.org/checkout' },
    });
  });

  it('preserves the HTML prototype draft without falsely announcing Saved when upload fails on a new study, and attaches it cleanly on retry', async () => {
    const study = sharedStudy([]);
    const drafts = tabStorage();
    const refresh = vi.fn();
    let failUploadOnce = true;
    let uploadAttempts = 0;

    const uploadStimulus: UploadStudyStimulus = async (studyId, html) => {
      uploadAttempts += 1;
      if (failUploadOnce) {
        failUploadOnce = false;
        return { status: 'unavailable' };
      }
      return study.uploadStimulus(studyId, html);
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Untitled study',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'New study',
          role: 'owner',
          unsaved: true,
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={{ status: 'new', protocol: newProtocol() }}
        refresh={refresh}
        port={study.portFor(ANA)}
        versionHref={versionHref}
        uploadStimulus={uploadStimulus}
        readStimulus={study.readStimulus}
        drafts={drafts}
      />,
    );

    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    fireEvent.change(within(stimulusRegion()).getByRole('textbox', { name: 'Task (optional)' }), {
      target: { value: 'Try assigning a patient.' },
    });
    const html = '<!doctype html><html><body><button>Assign</button></body></html>';
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([html], 'triage.html', { type: 'text/html' })] },
    });
    await within(stimulusRegion()).findByText('Attached triage.html.');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('The HTML file could not be stored just now. Try again.')).toBeInTheDocument();
    expect(screen.queryByText(/Saved as version/)).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(uploadAttempts).toBe(1);

    // The researcher's prototype draft and tab copy (now against version 1) remain intact.
    expect(within(stimulusRegion()).getByRole('textbox', { name: 'Title' })).toHaveValue('triage');
    expect(within(stimulusRegion()).getByRole('textbox', { name: 'Task (optional)' })).toHaveValue('Try assigning a patient.');
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 0 })).toBeNull();
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 })?.protocol.stimulus).toMatchObject({
      title: 'triage',
      task: 'Try assigning a patient.',
      source: { kind: 'html' },
    });

    // Clicking Save again uploads the pending HTML against version 1 and saves version 2 with the prototype attached.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(uploadAttempts).toBe(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 })).toBeNull();
    expect(study.current().revision).toBe(2);
    expect(study.current().protocol.stimulus).toMatchObject({
      title: 'triage',
      task: 'Try assigning a patient.',
      source: { kind: 'html', stimulusId: expect.stringMatching(/^stim-/) },
    });
  });

  it('surfaces unavailable, ambiguous, and stale failures when attaching an HTML prototype to a new study without wiping the draft', async () => {
    // 1. unavailable then ambiguous on the attach saveInterviewProtocol step, followed by successful retry without re-uploading.
    const study = sharedStudy([]);
    const basePort = study.portFor(ANA);
    const refresh = vi.fn();
    let uploadCalls = 0;
    const scriptedAttachReplies: Array<'unavailable' | 'ambiguous'> = ['unavailable', 'ambiguous'];

    const port: ProtocolPort = {
      ...basePort,
      async saveInterviewProtocol(input) {
        if (scriptedAttachReplies.length > 0) {
          const next = scriptedAttachReplies.shift()!;
          return { status: next };
        }
        return basePort.saveInterviewProtocol(input);
      },
    };
    const uploadStimulus: UploadStudyStimulus = async (studyId, html) => {
      uploadCalls += 1;
      return study.uploadStimulus(studyId, html);
    };

    const first = render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Untitled study',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'New study',
          role: 'owner',
          unsaved: true,
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={{ status: 'new', protocol: newProtocol() }}
        refresh={refresh}
        port={port}
        versionHref={versionHref}
        uploadStimulus={uploadStimulus}
        readStimulus={study.readStimulus}
        drafts={tabStorage()}
      />,
    );

    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    const html = '<!doctype html><html><body><p>Proto</p></body></html>';
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([html], 'proto.html', { type: 'text/html' })] },
    });
    await within(stimulusRegion()).findByText('Attached proto.html.');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That didn’t go through. Nothing was saved.')).toBeInTheDocument();
    expect(screen.queryByText(/Saved as version/)).toBeNull();
    expect(uploadCalls).toBe(1);
    expect(within(stimulusRegion()).getByRole('textbox', { name: 'Title' })).toHaveValue('proto');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('We couldn’t confirm whether that was saved.')).toBeInTheDocument();
    expect(screen.queryByText(/Saved as version/)).toBeNull();
    // HTML was already uploaded on the first attempt, so retry did not upload again.
    expect(uploadCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(uploadCalls).toBe(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(study.current().protocol.stimulus).toMatchObject({
      title: 'proto',
      source: { kind: 'html' },
    });
    first.unmount();

    // 2. stale conflict on the attach saveInterviewProtocol step when a collaborator saved an interview-protocol change concurrently.
    const conflictStudy = sharedStudy([]);
    const anaBase = conflictStudy.portFor(ANA);
    const benBase = conflictStudy.portFor(BEN);
    let injectedConcurrentSave = false;

    const conflictPort: ProtocolPort = {
      ...anaBase,
      async saveInterviewProtocol(input) {
        if (!injectedConcurrentSave) {
          injectedConcurrentSave = true;
          const v1 = conflictStudy.current().protocol;
          const benSlice = extractInterviewProtocol({ ...v1, voice: 'browser' });
          await benBase.saveInterviewProtocol({
            studyId: STUDY_ID,
            base: extractInterviewProtocol(v1),
            interview: benSlice,
            idempotencyKey: 'ben-concurrent-v2',
          });
        }
        return anaBase.saveInterviewProtocol(input);
      },
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Untitled study',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'New study',
          role: 'owner',
          unsaved: true,
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={{ status: 'new', protocol: newProtocol() }}
        port={conflictPort}
        versionHref={versionHref}
        uploadStimulus={conflictStudy.uploadStimulus}
        readStimulus={conflictStudy.readStimulus}
        drafts={tabStorage()}
      />,
    );

    openStimulus();
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([html], 'conflict-proto.html', { type: 'text/html' })] },
    });
    await within(stimulusRegion()).findByText('Attached conflict-proto.html.');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stale = await screen.findByRole('region', {
      name: 'Ben Okafor saved version 2 while you were editing; your draft is still here.',
    });
    expect(screen.queryByText(/Saved as version/)).toBeNull();

    fireEvent.click(within(stale).getByRole('button', { name: 'Save my draft as the next version' }));
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    expect(conflictStudy.current().revision).toBe(3);
    expect(conflictStudy.current().protocol.stimulus).toMatchObject({
      title: 'conflict-proto',
      source: { kind: 'html' },
    });
  });

  it('ignores stale HTML uploads after switching to Off or Web address and prevents an earlier upload from overwriting a newer file', async () => {
    const study = sharedStudy();
    const pending: Array<{
      html: string;
      resolve: (reply: Awaited<ReturnType<UploadStudyStimulus>>) => void;
    }> = [];

    const uploadStimulus: UploadStudyStimulus = (_studyId, html) =>
      new Promise((resolve) => {
        pending.push({ html, resolve });
      });

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study.start()}
        port={study.portFor(ANA)}
        versionHref={versionHref}
        uploadStimulus={uploadStimulus}
        readStimulus={study.readStimulus}
        drafts={tabStorage()}
      />,
    );

    openStimulus();

    // 1. Start uploading first.html, then switch to Off before it resolves.
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    const firstHtml = '<!doctype html><html><body><p>First</p></body></html>';
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([firstHtml], 'first.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(pending).toHaveLength(1));

    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Off' }));
    expect(within(stimulusRegion()).getByRole('radio', { name: 'Off' })).toBeChecked();

    const firstStored = await study.uploadStimulus(STUDY_ID, firstHtml);
    await act(async () => {
      pending.shift()!.resolve(firstStored);
    });

    // Stimulus MUST stay Off — the stale upload must not re-attach an HTML stimulus or flash an Outcome.
    expect(within(stimulusRegion()).getByRole('radio', { name: 'Off' })).toBeChecked();
    expect(within(stimulusRegion()).queryByLabelText('HTML file')).toBeNull();
    expect(within(stimulusRegion()).queryByText(/Attached first\.html/)).toBeNull();

    // 2. Start uploading failing.html, switch to Web address (HTTPS), then fail the stale upload.
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    expect(within(stimulusRegion()).getByLabelText('HTML file')).not.toBeDisabled();
    const failHtml = '<!doctype html><html><body><p>Failing</p></body></html>';
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([failHtml], 'failing.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(pending).toHaveLength(1));

    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Web address (HTTPS)' }));
    await act(async () => {
      pending.shift()!.resolve({ status: 'unavailable' });
    });

    expect(within(stimulusRegion()).getByRole('radio', { name: 'Web address (HTTPS)' })).toBeChecked();
    expect(within(stimulusRegion()).queryByText('The HTML file could not be stored just now. Try again.')).toBeNull();

    // 3. Start slow.html, toggle away and back to upload fast.html which finishes first, then settle slow.html.
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    expect(within(stimulusRegion()).queryByText('The HTML file could not be stored just now. Try again.')).toBeNull();
    const slowHtml = '<!doctype html><html><body><p>Slow</p></body></html>';
    const fastHtml = '<!doctype html><html><body><p>Fast</p></body></html>';
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([slowHtml], 'slow.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(pending).toHaveLength(1));

    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'Off' }));
    fireEvent.click(within(stimulusRegion()).getByRole('radio', { name: 'HTML prototype' }));
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([fastHtml], 'fast.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(pending).toHaveLength(2));

    const fastStored = await study.uploadStimulus(STUDY_ID, fastHtml);
    const slowStored = await study.uploadStimulus(STUDY_ID, slowHtml);
    expect(fastStored.status).toBe('stored');
    expect(slowStored.status).toBe('stored');

    // Fast finishes first, then slow finishes second — fast MUST remain attached.
    await act(async () => {
      pending[1].resolve(fastStored);
    });
    expect(await within(stimulusRegion()).findByText('Attached fast.html.')).toBeInTheDocument();

    await act(async () => {
      pending[0].resolve(slowStored);
    });
    expect(within(stimulusRegion()).getByText('Attached fast.html.')).toBeInTheDocument();
    expect(within(stimulusRegion()).queryByText('Attached slow.html.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.stimulus?.source).toMatchObject({
      kind: 'html',
      stimulusId: fastStored.status === 'stored' ? fastStored.stimulusId : '',
    });
  });

  it('invalidates an in-flight HTML upload when discarding changes or taking a saved version whose base is also HTML', async () => {
    const baseProtocol = upgradedProtocol();
    baseProtocol.stimulus = {
      title: 'Base prototype',
      task: 'Inspect base.',
      source: { kind: 'html', stimulusId: 'stim-base', sha256: 'a'.repeat(64) },
    };
    const study = sharedStudy([upgradedRevision(baseProtocol)]);
    const pending: Array<{
      resolve: (reply: Awaited<ReturnType<UploadStudyStimulus>>) => void;
    }> = [];
    const uploadStimulus: UploadStudyStimulus = () =>
      new Promise((resolve) => {
        pending.push({ resolve });
      });

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study.start()}
        port={study.portFor(ANA)}
        versionHref={versionHref}
        uploadStimulus={uploadStimulus}
        readStimulus={study.readStimulus}
        drafts={tabStorage()}
      />,
    );

    openStimulus();
    // Make the draft dirty while staying in HTML mode, then start uploading a replacement file.
    fireEvent.change(within(stimulusRegion()).getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Edited prototype' },
    });
    const nextHtml = '<!doctype html><html><body><p>Replacement</p></body></html>';
    fireEvent.change(within(stimulusRegion()).getByLabelText('HTML file'), {
      target: { files: [new File([nextHtml], 'replacement.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(pending).toHaveLength(1));

    // Discard changes while the upload is in flight (both draft and base have mode === 'html').
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(within(stimulusRegion()).getByRole('textbox', { name: 'Title' })).toHaveValue('Base prototype');
    expect(within(stimulusRegion()).getByLabelText('HTML file')).not.toBeDisabled();

    // Settling the discarded upload MUST NOT re-dirty the draft, attach replacement.html, or flash an Outcome.
    const stored = await study.uploadStimulus(STUDY_ID, nextHtml);
    expect(stored.status).toBe('stored');
    await act(async () => {
      pending.shift()!.resolve(stored);
    });

    expect(within(stimulusRegion()).getByText(`SHA-256 ${'a'.repeat(12)}`)).toBeInTheDocument();
    expect(within(stimulusRegion()).queryByText('Attached replacement.html.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});
