import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ProtocolPlace } from '@/components/protocol/ProtocolPlace';
import { writeDraft } from '@/components/protocol/draftStore';
import { VOICE_SENTENCES } from '@/lib/protocol/startingTexts';
import { ANA, BEN, STUDY_ID, sharedStudy, upgradedProtocol, upgradedVersion } from './fixtures';

const region = (name: string) => screen.getByRole('region', { name });
const consent = () => region('Consent page');
const preview = () => within(consent()).getByRole('figure');

function open(version = upgradedVersion(), person = ANA, canEdit = true) {
  const study = sharedStudy(version);
  render(<ProtocolPlace studyId={STUDY_ID} person={person} canEdit={canEdit} start={{ kind: 'saved', version }} store={study.asPerson(person)} />);
  return study;
}

/** Opens a consent block by the words it shows and types new words into its field. */
function rewriteConsentBlock(shown: RegExp, words: string) {
  fireEvent.click(within(consent()).getByRole('button', { name: shown }));
  fireEvent.change(within(consent()).getByRole('textbox', { name: /^Block text/ }), { target: { value: words } });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Protocol place', () => {
  it('opens an upgraded 5.4 study with its own words in English and French, beside the participant’s page', () => {
    open();
    expect(within(consent()).getByRole('button', { name: /This study asks teachers how they use AI in lessons/ })).toBeInTheDocument();
    expect(within(preview()).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(within(preview()).getByRole('heading', { name: 'Classroom AI, spring' })).toBeInTheDocument();
    expect(within(region('Interview guide')).getByText('How did you first use AI in a lesson?')).toBeInTheDocument();

    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(within(consent()).getByRole('button', { name: /Cette étude demande aux enseignants/ })).toBeInTheDocument();
    expect(within(preview()).getByText('Consentement à la recherche')).toBeInTheDocument();
    expect(within(preview()).getByText(/Vous pouvez arrêter à tout moment/)).toBeInTheDocument();
  });

  it('shows a missing translation as a gap in the preview, refuses the save and shows the block', async () => {
    const study = open();
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    rewriteConsentBlock(/Cette étude demande/, '');
    expect(within(preview()).getByText('No French text for this block (1)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Add French text for 1 part, or stop offering French\./)).toBeInTheDocument();
    expect(study.saves).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Block text (French)' }));
  });

  it('offers a setting’s consent sentence once, and never again after it is removed', () => {
    open();
    const settings = region('Settings');
    fireEvent.click(within(settings).getByRole('radio', { name: /browser turns speech into text/ }));
    fireEvent.click(within(settings).getByRole('button', { name: 'Add this sentence to the consent page' }));

    const blocks = within(consent()).getAllByRole('listitem');
    expect(blocks.at(-1)).toHaveTextContent(VOICE_SENTENCES.browser.en!);
    expect(within(settings).getByText(`Added as block ${blocks.length}.`)).toBeInTheDocument();

    fireEvent.click(within(blocks.at(-1)!).getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: `Remove, consent block ${blocks.length}` }));
    expect(within(consent()).queryByText(VOICE_SENTENCES.browser.en!)).toBeNull();
    expect(within(settings).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();
  });

  it('“Try it” runs a practice interview on the unsaved draft', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      bodies.push({ url, ...JSON.parse(init.body as string) });
      return Response.json({ reply: { text: 'Tell me about the first lesson.', covered: [], revisit: [], profile: [], concludes: false } });
    }));
    open();
    rewriteConsentBlock(/This study asks teachers/, 'A draft sentence nobody has saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }));

    expect(screen.getByText(/This is a practice interview\. It uses the study’s model and won’t appear in Interviews\./)).toBeInTheDocument();
    expect(screen.getByText('A draft sentence nobody has saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I consent — begin the interview' }));

    expect(await screen.findByText('Tell me about the first lesson.')).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toBe(`/api/studies/${STUDY_ID}/try`);
    expect(bodies[0]).toMatchObject({ language: 'en', turns: [] });
    expect((bodies[0].protocol as { consent: { blocks: { text: { en: string } }[] } }).consent.blocks[0].text.en)
      .toBe('A draft sentence nobody has saved.');

    fireEvent.click(screen.getByRole('button', { name: 'Back to the protocol' }));
    expect(within(consent()).getByRole('textbox', { name: 'Block text (English)' })).toHaveValue('A draft sentence nobody has saved.');
  });

  it('when someone else saved first, says who, shows both texts where they differ, and saves the draft as the next version', async () => {
    const version = upgradedVersion();
    const study = sharedStudy(version);

    const ana = render(<ProtocolPlace studyId={STUDY_ID} person={ANA} canEdit start={{ kind: 'saved', version }} store={study.asPerson(ANA)} />);
    rewriteConsentBlock(/This study asks teachers/, 'Ana’s first block.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved as version 4. Anyone opening the participant link now will see this version.', { selector: 'p' })).toBeInTheDocument();
    ana.unmount();

    render(<ProtocolPlace studyId={STUDY_ID} person={BEN} canEdit start={{ kind: 'saved', version }} store={study.asPerson(BEN)} />);
    fireEvent.click(within(region('Interview guide')).getByRole('button', { name: /How did you first use AI in a lesson\?/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'What to ask' }), { target: { value: 'When did AI first come into your lessons?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const stale = await screen.findByRole('region', { name: 'Ana Silva saved version 4 while you were editing; your draft is still here.' });
    const consentDifference = within(stale).getByText('Consent page (English)').parentElement!;
    expect(within(consentDifference).getByText('Saved version (4)').nextElementSibling).toHaveTextContent('Ana’s first block.');
    expect(within(consentDifference).getByText('My draft').nextElementSibling).toHaveTextContent('This study asks teachers how they use AI in lessons.');
    const guideDifference = within(stale).getByText('Interview guide').parentElement!;
    expect(within(guideDifference).getByText('My draft').nextElementSibling).toHaveTextContent('When did AI first come into your lessons?');

    fireEvent.click(within(stale).getByRole('button', { name: 'Save my draft as the next version' }));
    expect(await screen.findByText('Saved as version 5. Anyone opening the participant link now will see this version.', { selector: 'p' })).toBeInTheDocument();
    expect(study.saves.map((save) => [save.by, save.expectedRevision])).toEqual([[ANA.id, 3], [BEN.id, 3], [BEN.id, 4]]);
    expect(study.current().revision.protocol.consent.blocks[0].text.en).toBe('This study asks teachers how they use AI in lessons.\n\nYou may stop at any time.');
  });

  it('restores only this person’s draft from this starting version, and only for someone who can edit', () => {
    const draft = upgradedProtocol();
    draft.name = 'A draft name';
    const at = Date.UTC(2026, 10, 2, 14, 2);
    writeDraft({ personId: BEN.id, studyId: STUDY_ID, startingVersion: 3 }, draft, at);
    writeDraft({ personId: ANA.id, studyId: STUDY_ID, startingVersion: 2 }, draft, at);

    open();
    expect(screen.getByRole('textbox', { name: 'Study name' })).toHaveValue('Classroom AI, spring');
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    cleanup();

    writeDraft({ personId: ANA.id, studyId: STUDY_ID, startingVersion: 3 }, draft, at);
    open(upgradedVersion(), ANA, false);
    expect(screen.getByText('Classroom AI, spring', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText('A draft name')).toBeNull();
    cleanup();

    open();
    expect(screen.getByRole('textbox', { name: 'Study name' })).toHaveValue('A draft name');
    expect(screen.getByText(/Restored your unsaved changes from/)).toBeInTheDocument();
  });

  it('shows a person who can only read the same words, with no controls and one line saying so', () => {
    open(upgradedVersion(), BEN, false);
    expect(screen.getByText('You can read this project')).toBeInTheDocument();
    expect(within(within(consent()).getByRole('list')).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    const buttons = screen.queryAllByRole('button').map((button) => button.textContent);
    expect(buttons.every((label) => /what a participant reads/.test(label ?? ''))).toBe(true);
  });
});
