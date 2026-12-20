import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InterviewPage } from '@/components/interviews/InterviewPage';
import type { InterviewsPort } from '@/components/interviews/port';
import { ROLES, shellFor, STUDIES, type As } from '@/app/dev/interviews/fixtures';
import { memoryPort } from '@/app/dev/interviews/memoryPort';

const HREF = '/studies/study-classroom/interviews';
type Requests = Parameters<InterviewsPort['requestReading']>[0][];

/** Interview 35 of the day-60 study has two finished readings, by two models, that share some of their words. */
async function open(number: number, as: As = 'owner', wrap: (port: InterviewsPort) => InterviewsPort = (port) => port, studyName: 'day10' | 'day60' = 'day60') {
  const study = STUDIES[studyName]();
  const port = wrap(memoryPort(study, { person: ROLES[as].me, role: ROLES[as].role }));
  render(<InterviewPage {...shellFor(study, as, number)} port={port} href={HREF} number={number} />);
  await screen.findByRole('list', { name: 'Transcript' });
  await screen.findByRole('heading', { name: 'Reading' });
  return study;
}

const section = () => screen.getByRole('region', { name: 'Reading' });
const made = () => within(section()).getByText(/^Reading by/).closest('p')!;
const margin = (name: RegExp) => screen.queryByRole('group', { name });

/** Records what a reading was asked with, and lets the page's own port answer. */
function recording(requests: Requests, reply?: () => ReturnType<InterviewsPort['requestReading']>) {
  return (port: InterviewsPort): InterviewsPort => ({
    ...port,
    requestReading: (input) => {
      requests.push(input);
      return reply ? reply() : port.requestReading(input);
    },
  });
}

/** Opens the chooser if closed and picks `<provider>\u0000<model>` in `#reading-lens-model`. */
function chooseModel(provider: string, model: string) {
  let select = section().querySelector<HTMLSelectElement>('#reading-lens-model');
  if (!select) {
    fireEvent.click(within(section()).getByRole('button', { name: 'Choose the model' }));
    select = section().querySelector<HTMLSelectElement>('#reading-lens-model')!;
  }
  fireEvent.change(select, { target: { value: `${provider}\u0000${model}` } });
}

describe('readings by more than one model', () => {
  it('shows the latest reading by default, names its model as a machine fact, and the model the provider served when it differs', async () => {
    await open(35);
    expect(within(section()).getByRole('combobox', { name: 'Reading shown' })).toHaveValue('reading-35-2');
    expect(made()).toHaveTextContent(/^Reading by gemini:gemini-4-neon, .*2026.* · codebook of version 7$/);
    expect(within(made()).getByText('gemini:gemini-4-neon').className).toContain('font-mono');
    // The margin shows this reading's suggestions and not the other's.
    expect(margin(/^Passage in turn 6: “I had been doing the same thing/)).toBeInTheDocument();
    expect(margin(/^Passage in turn 6: “we agreed, loosely/)).toBeNull();

    fireEvent.change(within(section()).getByRole('combobox', { name: 'Reading shown' }), { target: { value: 'reading-35-1' } });
    expect(made()).toHaveTextContent(/^Reading by claude:claude-sonnet-5-5, .*2026.* · served as claude-sonnet-5-5-20261015 · codebook of version 7$/);
    expect(margin(/^Passage in turn 6: “we agreed, loosely/)).toBeInTheDocument();
    expect(margin(/^Passage in turn 6: “I had been doing the same thing/)).toBeNull();
  });

  it('says which words both readings marked, with each reading’s code where they differ, and which only one marked', async () => {
    await open(35);
    const compared = within(section()).getByRole('heading', { name: 'Compared with claude:claude-sonnet-5-5' }).parentElement!;

    const both = within(compared).getByRole('heading', { name: 'Both marked' }).parentElement!;
    // Same words, same code: said once.
    const agreed = within(both).getByText('none of us would write').closest('li')!;
    expect(within(agreed).getByText('t. 4')).toBeInTheDocument();
    expect(within(agreed).getAllByText('Telling people')).toHaveLength(1);
    // Same words, two codes: each beside the reading that gave it.
    const differed = within(both).getByText('it is allowed, that we should say when we use it').closest('li')!;
    expect(within(differed).getByText('School policy').nextElementSibling).toHaveTextContent('gemini:gemini-4-neon');
    expect(within(differed).getByText('Telling people').nextElementSibling).toHaveTextContent('claude:claude-sonnet-5-5');

    const onlyGemini = within(compared).getByRole('heading', { name: 'Only gemini:gemini-4-neon' }).parentElement!;
    expect(within(onlyGemini).getByText('I had been doing the same thing for a year and not saying')).toBeInTheDocument();
    expect(within(onlyGemini).getByText('Hidden use')).toBeInTheDocument();
    const onlyClaude = within(compared).getByRole('heading', { name: 'Only claude:claude-sonnet-5-5' }).parentElement!;
    expect(within(onlyClaude).getByText('we agreed, loosely, to put a line at the top of anything that came from a tool')).toBeInTheDocument();
    // A passage is in one group only.
    expect(within(compared).queryAllByText('I had been doing the same thing for a year and not saying')).toHaveLength(1);

    // Showing the other reading compares it with this one.
    fireEvent.change(within(section()).getByRole('combobox', { name: 'Reading shown' }), { target: { value: 'reading-35-1' } });
    expect(within(section()).getByRole('heading', { name: 'Compared with gemini:gemini-4-neon' })).toBeInTheDocument();
  });

  it('names a reading by its place when two readings are by the same model, and compares none when there is one reading', async () => {
    const study = STUDIES.day60();
    // The same model read it again.
    study.readings.find((reading) => reading.id === 'reading-35-1')!.model = { provider: 'gemini', model: 'gemini-4-neon' };
    const port = memoryPort(study, { person: ROLES.owner.me, role: ROLES.owner.role });
    render(<InterviewPage {...shellFor(study, 'owner', 35)} port={port} href={HREF} number={35} />);
    await screen.findByRole('heading', { name: 'Reading' });
    expect(await within(section()).findByRole('heading', { name: 'Compared with gemini:gemini-4-neon, reading 1' })).toBeInTheDocument();
    expect(within(section()).getByRole('heading', { name: 'Only gemini:gemini-4-neon, reading 2' })).toBeInTheDocument();
    cleanup();

    await open(12, 'owner', (wrapped) => wrapped);
    // Interview 12's two readings share no words: each is only its own.
    expect(within(section()).queryByRole('heading', { name: 'Both marked' })).toBeNull();
    expect(within(section()).getByRole('heading', { name: 'Only gemini:gemini-4-neon' })).toBeInTheDocument();
    cleanup();

    await open(7, 'owner', (wrapped) => wrapped, 'day10');
    expect(within(section()).queryByText(/^Compared with/)).toBeNull();
  });

  it('asks for a new reading by the study’s model unless another is chosen, focuses #reading-lens-model on open and restores focus on Escape, and sends only the choice that differs', async () => {
    const requests: Requests = [];
    const study = await open(35, 'owner', recording(requests));
    // At rest with the default model, the cost paragraph stays quiet until the model chooser opens.
    expect(within(section()).queryByText(/made by/)).toBeNull();
    const chooseBtn = within(section()).getByRole('button', { name: 'Choose the model' });
    fireEvent.click(chooseBtn);
    const modelSelect = section().querySelector<HTMLSelectElement>('#reading-lens-model')!;
    expect(document.activeElement).toBe(modelSelect);
    expect(within(section()).getByText(/made by the study’s reading model/)).toBeInTheDocument();
    expect(within(section()).queryByRole('button', { name: 'Done' })).toBeNull();
    fireEvent.keyDown(modelSelect, { key: 'Escape' });
    expect(document.activeElement).toBe(chooseBtn);
    expect(within(section()).queryByText(/made by/)).toBeNull();
    fireEvent.click(within(section()).getByRole('button', { name: 'Get a new reading' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({ interviewId: study.interviews.find((entry) => entry.item.number === 35)!.item.id, expectedGeneration: 2, idempotencyKey: expect.any(String) });
    expect(requests[0]).not.toHaveProperty('model');
    expect(study.readings.at(-1)).toMatchObject({ generation: 3, model: { provider: 'claude', model: 'claude-haiku-5-5' } });
  });

  it('asks for a new reading by the model and thinking level that were chosen, says so, and goes back to the study’s model afterwards', async () => {
    const requests: Requests = [];
    const study = await open(35, 'owner', recording(requests));
    chooseModel('openai', 'gpt-6.2-sol');
    expect(within(section()).getByText(/made by/)).toHaveTextContent('A new reading is made by openai:gpt-6.2-sol with the codebook as it stands now. The study’s reading model is unchanged');
    fireEvent.change(section().querySelector<HTMLSelectElement>('#reading-lens-effort')!, { target: { value: 'high' } });
    expect(within(section()).getByText(/made by/)).toHaveTextContent('A new reading is made by openai:gpt-6.2-sol (High) with the codebook as it stands now. The study’s reading model is unchanged');
    fireEvent.keyDown(section().querySelector<HTMLSelectElement>('#reading-lens-model')!, { key: 'Escape' });
    // With a non-default model active, the notice stays visible even after collapsing the chooser.
    expect(within(section()).getByText(/made by/)).toHaveTextContent('A new reading is made by openai:gpt-6.2-sol (High) with the codebook as it stands now. The study’s reading model is unchanged');
    fireEvent.click(within(section()).getByRole('button', { name: 'Get a new reading' }));

    expect(await screen.findByText(/^A new reading was asked for\./)).toBeInTheDocument();
    expect(requests).toHaveLength(1);
    expect(requests[0].model).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' });
    expect(study.readings.at(-1)).toMatchObject({ generation: 3, model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' } });
    // Once it is done it is the reading shown, by the model asked of.
    fireEvent.click(await screen.findByRole('button', { name: 'Check for it' }));
    await waitFor(() => expect(made()).toHaveTextContent(/^Reading by openai:gpt-6\.2-sol, /));
    // The next one is the study's again, so the cost paragraph clears at rest and names the study's model when choosing.
    expect(within(section()).queryByText(/made by/)).toBeNull();
    fireEvent.click(within(section()).getByRole('button', { name: 'Choose the model' }));
    expect(within(section()).getByText(/made by the study’s reading model/)).toBeInTheDocument();
  });

  it('keeps an unlisted study reading model selectable in 1 click without forcing custom mode', async () => {
    const requests: Requests = [];
    const study = STUDIES.day60();
    study.readingModel = { provider: 'openai', model: 'gpt-6.9-preview', effort: 'high' };
    const shell = shellFor(study, 'owner', 35);
    if (shell.found.status === 'found') shell.found.current.protocol.models.reading = study.readingModel;
    const port = recording(requests)(memoryPort(study, { person: ROLES.owner.me, role: ROLES.owner.role }));
    render(<InterviewPage {...shell} port={port} href={HREF} number={35} />);
    await screen.findByRole('heading', { name: 'Reading' });

    fireEvent.click(within(section()).getByRole('button', { name: 'Choose the model' }));
    const modelSelect = section().querySelector<HTMLSelectElement>('#reading-lens-model')!;
    const effortSelect = section().querySelector<HTMLSelectElement>('#reading-lens-effort')!;
    expect(modelSelect.value).toBe('openai\u0000gpt-6.9-preview');
    expect(effortSelect.value).toBe('high');
    expect(section().querySelector('#reading-lens-model-id')).toBeNull();

    chooseModel('openai', 'gpt-6.2-sol');
    expect(within(section()).getByText(/made by/)).toHaveTextContent('openai:gpt-6.2-sol');
    chooseModel('openai', 'gpt-6.9-preview');
    fireEvent.change(effortSelect, { target: { value: 'high' } });
    fireEvent.click(within(section()).getByRole('button', { name: 'Get a new reading' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).not.toHaveProperty('model');
  });

  it('takes a model the list does not hold, typed in, as an OpenRouter identifier', async () => {
    const requests: Requests = [];
    await open(35, 'owner', recording(requests));
    fireEvent.click(within(section()).getByRole('button', { name: 'Choose the model' }));
    fireEvent.change(section().querySelector<HTMLSelectElement>('#reading-lens-model')!, { target: { value: '__custom__' } });
    fireEvent.change(within(section()).getByLabelText('Service'), { target: { value: 'openrouter' } });
    fireEvent.change(within(section()).getByLabelText('Model identifier'), { target: { value: 'mistralai/mistral-large-2511' } });
    fireEvent.click(within(section()).getByRole('button', { name: 'Get a new reading' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].model).toEqual({ provider: 'openrouter', model: 'mistralai/mistral-large-2511', effort: 'medium' });
  });

  it('repeats an unconfirmed ask with its own key, and asks afresh with a new key once the model or thinking level changes', async () => {
    const requests: Requests = [];
    const lost = () => Promise.resolve({ status: 'ambiguous' as const });
    await open(35, 'owner', recording(requests, lost));
    const ask = () => fireEvent.click(within(section()).getByRole('button', { name: 'Get a new reading' }));

    ask();
    expect(await screen.findByText(/^We couldn’t confirm whether a reading was asked for\./)).toBeInTheDocument();
    ask();
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].idempotencyKey).toBe(requests[0].idempotencyKey);

    fireEvent.click(within(section()).getByRole('button', { name: 'Choose the model' }));
    fireEvent.change(section().querySelector<HTMLSelectElement>('#reading-lens-effort')!, { target: { value: 'max' } });
    ask();
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2].model).toEqual({ provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' });
    expect(requests[2].idempotencyKey).not.toBe(requests[1].idempotencyKey);

    chooseModel('openai', 'gpt-6.2-sol');
    ask();
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(requests[3].model).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'max' });
    expect(requests[3].idempotencyKey).not.toBe(requests[2].idempotencyKey);
  });

  it('lets a reader see and compare the readings but ask for none', async () => {
    await open(35, 'reader');
    expect(within(section()).queryByRole('button', { name: 'Get a new reading' })).toBeNull();
    expect(within(section()).queryByRole('button', { name: 'Choose the model' })).toBeNull();
    expect(within(section()).getByRole('heading', { name: 'Both marked' })).toBeInTheDocument();
    fireEvent.change(within(section()).getByRole('combobox', { name: 'Reading shown' }), { target: { value: 'reading-35-1' } });
    expect(made()).toHaveTextContent(/^Reading by claude:claude-sonnet-5-5/);
  });
});
