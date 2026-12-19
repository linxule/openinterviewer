import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ANA, BEN, DANA, ROLES, shellFor, STUDIES, type As, type StudyName } from '@/app/dev/interviews/fixtures';
import { memoryPort, type MemoryStudy } from '@/app/dev/interviews/memoryPort';
import { defaultSpeakerRoles } from '@/components/interviews/ImportInterview';
import { InterviewFacts } from '@/components/interviews/InterviewFacts';
import { InterviewPage } from '@/components/interviews/InterviewPage';
import { InterviewsList } from '@/components/interviews/InterviewsList';
import type { InterviewsPort } from '@/components/interviews/port';
import { focusWhenDrawn } from '../../fixtures/focus';

const HREF = '/studies/study-classroom/interviews';

function openList(
  studyName: StudyName,
  as: As = 'editor',
  wrap: (port: InterviewsPort, study: MemoryStudy) => InterviewsPort = (port) => port,
) {
  const study = STUDIES[studyName]();
  const basePort = memoryPort(study, { person: ROLES[as].me, role: ROLES[as].role });
  const port = wrap(basePort, study);
  const shell = shellFor(study, as, null);
  render(
    <InterviewsList
      frame={shell.frame}
      defaultLanguage={shell.found.current.protocol.languages[0]}
      port={port}
      href={HREF}
    />,
  );
  return { study, port };
}

describe('human transcript import in the Interviews place', () => {
  it('hides Import transcript completely for Can read on both empty and populated studies (Law 6)', async () => {
    const emptyView = render(
      <InterviewsList
        frame={shellFor(STUDIES.day1(), 'reader', null).frame}
        port={memoryPort(STUDIES.day1(), { person: ROLES.reader.me, role: 'read' })}
        href={HREF}
      />,
    );
    expect(await screen.findByText('No interviews yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import transcript' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Import a transcript' })).toBeNull();
    emptyView.unmount();

    openList('day10', 'reader');
    await screen.findByRole('list', { name: 'Interviews' });
    expect(screen.queryByRole('button', { name: 'Import transcript' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Import a transcript' })).toBeNull();
  });

  it('parses uploaded files and pasted transcripts, maps speaker roles, and lands focus synchronously on Outcome (Law 14)', async () => {
    expect(defaultSpeakerRoles(['Interviewer', 'Nurse Maya', 'Transcriber'])).toEqual({
      Interviewer: 'interviewer',
      'Nurse Maya': 'participant',
      Transcriber: 'omit',
    });
    expect(defaultSpeakerRoles(['Solo Informant'])).toEqual({ 'Solo Informant': 'participant' });

    const { study } = openList('day1', 'editor');
    const trigger = await screen.findByRole('button', { name: 'Import transcript' });

    // Opening the form moves focus synchronously to the first control, and Cancel returns focus synchronously to the trigger.
    const focusedOnOpen = await focusWhenDrawn(
      () => screen.queryByLabelText('Transcript file') !== null,
      () => fireEvent.click(trigger),
    );
    expect(focusedOnOpen).toBe(screen.getByLabelText('Transcript file'));

    const returnedOnCancel = await focusWhenDrawn(
      () => screen.queryByRole('button', { name: 'Import transcript' }) !== null && screen.queryByLabelText('Transcript file') === null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })),
    );
    expect(returnedOnCancel).toBe(screen.getByRole('button', { name: 'Import transcript' }));

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    expect(screen.getByLabelText('Transcript file').closest('form')).not.toHaveClass('border-l-2');

    // Upload a WebVTT transcript with 3 speakers: moderator, side note to leave out, and two cues from the nurse.
    const vtt = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:04.000',
      '<v Dr. Lin>How did the ward handle the power cut?',
      '',
      '00:00:05.000 --> 00:00:07.000',
      '<v Observer>Door opens; pager beeps.',
      '',
      '00:00:08.000 --> 00:00:12.000',
      '<v Nurse Maya>We switched to paper medication charts within five minutes.',
      '',
      '00:00:13.000 --> 00:00:17.000',
      '<v Nurse Maya>Everyone checked dosages aloud in pairs.',
    ].join('\n');
    const file = new File([vtt], 'ward-night.vtt', { type: 'text/vtt' });
    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files: [file] } });

    const speakersList = await screen.findByRole('list', { name: 'Speakers found' });
    expect(screen.getByLabelText('Source note')).toHaveValue('ward-night.vtt');
    expect(within(speakersList).getByText('Dr. Lin')).toBeInTheDocument();
    expect(within(speakersList).getByText('Observer')).toBeInTheDocument();
    expect(within(speakersList).getByText('Nurse Maya')).toBeInTheDocument();
    expect(within(speakersList).getByText(/2 turns/)).toBeInTheDocument();
    const mayaSample = within(speakersList).getByText('We switched to paper medication charts within five minutes.');
    expect(mayaSample).toHaveClass('font-serif');
    expect(mayaSample.textContent).not.toMatch(/[“”"]/);
    expect(screen.getByText('Leave blank if unknown. The import date is always recorded.')).toBeInTheDocument();

    // Smart defaults assigned first unmatched speaker to Interviewer and remaining to Participant.
    const linGroup = screen.getByRole('group', { name: 'Role for Dr. Lin' });
    const observerGroup = screen.getByRole('group', { name: 'Role for Observer' });
    const mayaGroup = screen.getByRole('group', { name: 'Role for Nurse Maya' });
    expect(within(linGroup).getByRole('radio', { name: 'Interviewer' })).toBeChecked();
    expect(within(mayaGroup).getByRole('radio', { name: 'Participant' })).toBeChecked();

    // Exclude Observer ("Leave out"). If Nurse Maya is also set to Leave out, importing is blocked until a participant exists.
    fireEvent.click(within(observerGroup).getByRole('radio', { name: 'Leave out' }));
    fireEvent.click(within(mayaGroup).getByRole('radio', { name: 'Leave out' }));
    expect(screen.getByText('Imported transcript must include at least one participant turn.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import transcript' })).toBeDisabled();

    // Map Nurse Maya back to Participant, set French and a conducted date, and submit.
    fireEvent.click(within(mayaGroup).getByRole('radio', { name: 'Participant' }));
    expect(screen.getByText('2 turns to import · 1 participant turn')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Interview language'), { target: { value: 'fr' } });
    fireEvent.change(screen.getByLabelText('Date conducted'), { target: { value: '2026-11-28' } });

    const focusedOutcome = await focusWhenDrawn(
      () => screen.queryByText(/Imported Interview 1\./) !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Import transcript' })),
    );
    expect(focusedOutcome).toHaveAttribute('data-outcome', 'done');
    expect(focusedOutcome).not.toHaveAttribute('role');
    expect(focusedOutcome).not.toHaveAttribute('aria-live');
    expect(focusedOutcome).toHaveTextContent('Imported Interview 1. Open Interview 1');
    expect(screen.getByRole('link', { name: 'Open Interview 1' })).toHaveAttribute('href', `${HREF}/1`);

    // Register immediately shows Interview 1 as "Imported · ward-night.vtt", never "Ending unknown".
    const register = screen.getByRole('list', { name: 'Interviews' });
    const row = within(register).getByRole('link', { name: /Interview 1/ });
    expect(row).toHaveTextContent('Imported');
    expect(row).toHaveTextContent('ward-night.vtt');
    expect(row).not.toHaveTextContent('Ending unknown');

    // Stored transcript merged Nurse Maya's two consecutive cues, omitted Observer, and kept speaker names.
    expect(study.interviews).toHaveLength(1);
    const stored = study.interviews[0].transcript;
    expect(stored.kind).toBe('imported');
    if (stored.kind !== 'imported') throw new Error(stored.kind);
    expect(stored.language).toBe('fr');
    expect(stored.importedBy).toBe(BEN.id);
    expect(stored.sourceLabel).toBe('ward-night.vtt');
    expect(stored.conductedAt).not.toBeNull();
    expect(stored.turns).toEqual([
      { seq: 1, role: 'interviewer', speaker: 'Dr. Lin', text: 'How did the ward handle the power cut?', offsetMs: 1000 },
      {
        seq: 2,
        role: 'participant',
        speaker: 'Nurse Maya',
        text: 'We switched to paper medication charts within five minutes. Everyone checked dosages aloud in pairs.',
        offsetMs: 8000,
      },
    ]);
  });

  it('forwards recording offsetMs to port.importInterview for timed .srt, Otter and JSON transcripts and omits it for untimed text', async () => {
    const sentPayloads: Array<Parameters<InterviewsPort['importInterview']>[0]> = [];
    openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        sentPayloads.push(input);
        return port.importInterview(input);
      },
    }));

    await screen.findByText('No interviews yet.');

    // 1. SubRip (.srt)
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    const srt = [
      '1',
      '00:00:12,500 --> 00:00:15,000',
      'Interviewer: How did the session open?',
      '',
      '2',
      '00:14:32,000 --> 00:14:40,000',
      'Participant: Everyone brought printed drafts.',
    ].join('\n');
    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [new File([srt], 'session.srt', { type: 'text/plain' })] },
    });
    await screen.findByRole('list', { name: 'Speakers found' });
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 1\./);

    expect(sentPayloads[0].turns).toEqual([
      { role: 'interviewer', speaker: 'Interviewer', text: 'How did the session open?', offsetMs: 12_500 },
      { role: 'participant', speaker: 'Participant', text: 'Everyone brought printed drafts.', offsetMs: 872_000 },
    ]);

    // 2. Otter-style timestamped transcript
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    const otter = [
      'Dr. Lin  0:05',
      'What happened next?',
      '',
      'Nurse Maya  1:04:32',
      'We stayed on paper charts until dawn.',
    ].join('\n');
    fireEvent.change(screen.getByLabelText('Transcript text'), { target: { value: otter } });
    await screen.findByRole('list', { name: 'Speakers found' });
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 2\./);

    expect(sentPayloads[1].turns).toEqual([
      { role: 'interviewer', speaker: 'Dr. Lin', text: 'What happened next?', offsetMs: 5_000 },
      { role: 'participant', speaker: 'Nurse Maya', text: 'We stayed on paper charts until dawn.', offsetMs: 3_872_000 },
    ]);

    // 3. Diarized JSON with offsetMs + untimed markdown turns
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    const json = JSON.stringify({
      turns: [
        { speaker: 'Interviewer', offsetMs: 31_000, text: 'Did anyone push back?' },
        { speaker: 'Participant', offsetMs: 45_250, text: 'Only on the evening shift.' },
      ],
    });
    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [new File([json], 'diarized.json', { type: 'application/json' })] },
    });
    await screen.findByRole('list', { name: 'Speakers found' });
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 3\./);

    expect(sentPayloads[2].turns).toEqual([
      { role: 'interviewer', speaker: 'Interviewer', text: 'Did anyone push back?', offsetMs: 31_000 },
      { role: 'participant', speaker: 'Participant', text: 'Only on the evening shift.', offsetMs: 45_250 },
    ]);

    // 4. Untimed plain transcript omits offsetMs cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript text'), {
      target: { value: 'Interviewer: Untimed check?\nParticipant: Untimed answer.' },
    });
    await screen.findByRole('list', { name: 'Speakers found' });
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 4\./);

    expect(sentPayloads[3].turns).toEqual([
      { role: 'interviewer', speaker: 'Interviewer', text: 'Untimed check?' },
      { role: 'participant', speaker: 'Participant', text: 'Untimed answer.' },
    ]);
    expect(Object.hasOwn(sentPayloads[3].turns[0], 'offsetMs')).toBe(false);
    expect(Object.hasOwn(sentPayloads[3].turns[1], 'offsetMs')).toBe(false);
  });

  it('chains requestReading at expectedGeneration 0 when requested and preserves the imported interview if limited', async () => {
    const readingCalls: Array<{ interviewId: string; expectedGeneration: number; idempotencyKey: string }> = [];
    let limitNextReading = false;

    openList('day10', 'owner', (port) => ({
      ...port,
      async requestReading(input) {
        readingCalls.push(input);
        if (limitNextReading) return { status: 'limited', retryAfterSeconds: 180 };
        return port.requestReading(input);
      },
    }));

    await screen.findByRole('list', { name: 'Interviews' });
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript text'), {
      target: {
        value: '访谈者：停电之后你们先做了什么？\n受访者：五分钟内全部改用纸质给药单。',
      },
    });
    fireEvent.change(screen.getByLabelText('Interview language'), { target: { value: 'zh' } });
    fireEvent.change(screen.getByLabelText('Source note'), { target: { value: 'Field recording #8' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Get a reading after importing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));

    expect(await screen.findByText(/Imported Interview 8 and asked for a reading\./)).toBeInTheDocument();
    expect(readingCalls).toHaveLength(1);
    expect(readingCalls[0]).toMatchObject({ expectedGeneration: 0 });
    expect(readingCalls[0].idempotencyKey.length).toBeGreaterThan(0);

    // Second import when researcher AI request limit is reached: Interview 9 is still kept and listed!
    limitNextReading = true;
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript text'), {
      target: { value: 'Interviewer: Any other backup?\nParticipant: Handwritten wristbands.' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Get a reading after importing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));

    expect(
      await screen.findByText(
        /Imported Interview 9\. The installation’s limit on AI requests is reached, so no reading was started — try again on its page in 3 minutes\./,
      ),
    ).toBeInTheDocument();
    const links = within(screen.getByRole('list', { name: 'Interviews' })).getAllByRole('link');
    expect(links[0]).toHaveAttribute('href', `${HREF}/9`);
    expect(links[1]).toHaveAttribute('href', `${HREF}/8`);
  });

  it('reuses the same idempotencyKey after an ambiguous reply so retrying never creates a duplicate interview', async () => {
    const seenKeys: string[] = [];
    let failAmbiguouslyOnce = true;

    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        seenKeys.push(input.idempotencyKey);
        const committed = await port.importInterview(input);
        if (failAmbiguouslyOnce) {
          failAmbiguouslyOnce = false;
          return { status: 'ambiguous' };
        }
        return committed;
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript text'), {
      target: { value: 'Interviewer: Question one?\nParticipant: Answer one.' },
    });

    const ambiguousFocus = await focusWhenDrawn(
      () => screen.queryByText(/We couldn’t confirm whether the transcript was imported\./) !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Import transcript' })),
    );
    expect(ambiguousFocus).toHaveAttribute('data-outcome', 'failed');

    // Retrying unchanged sends the identical idempotencyKey and replays Interview 1 instead of creating Interview 2.
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    expect(await screen.findByText(/Imported Interview 1\./)).toBeInTheDocument();
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).toBe(seenKeys[1]);
    expect(study.interviews).toHaveLength(1);
  });
});

describe('InterviewFacts and InterviewPage on imported transcripts', () => {
  it('resolves importedBy display name or email and never claims a protocol version, consent page or interviewer model', () => {
    const importedAt = Date.UTC(2026, 11, 3, 14, 0);
    const conductedAt = Date.UTC(2026, 10, 28, 12, 0);
    const interview = {
      id: 'interview-imp-14',
      studyId: 'study-classroom',
      number: 14,
      ended: null,
      imported: { at: importedAt, by: ANA.id, conductedAt, sourceLabel: 'Field notebook #4' },
      completedAt: conductedAt,
    };

    const { rerender } = render(
      <InterviewFacts
        interview={interview}
        transcript={{
          kind: 'imported',
          language: 'es',
          turns: [{ seq: 1, role: 'participant', speaker: 'Marta', text: 'Usamos listas en papel.' }],
          importedAt,
          importedBy: ANA.id,
          conductedAt,
          sourceLabel: 'Field notebook #4',
        }}
        guide={[]}
        people={[ANA]}
      />,
    );

    expect(screen.getByText('Imported by Ana Silva')).toBeInTheDocument();
    expect(screen.getByText(/· conducted/)).toBeInTheDocument();
    expect(screen.getByText('· Spanish')).toBeInTheDocument();
    expect(screen.getByText('· Field notebook #4')).toBeInTheDocument();
    expect(screen.queryByText(/version/i)).toBeNull();
    expect(screen.queryByText(/consent/i)).toBeNull();
    expect(screen.queryByText(/Interviewer/)).toBeNull();

    // Person without a display name falls back to email; unknown person id falls back to "Imported".
    rerender(
      <InterviewFacts
        interview={interview}
        transcript={{
          kind: 'imported',
          language: 'en',
          turns: [{ seq: 1, role: 'participant', speaker: null, text: 'Paper charts.' }],
          importedAt,
          importedBy: DANA.id,
          conductedAt: null,
          sourceLabel: null,
        }}
        guide={[]}
        people={[DANA]}
      />,
    );
    expect(screen.getByText(`Imported by ${DANA.email}`)).toBeInTheDocument();

    rerender(
      <InterviewFacts
        interview={interview}
        transcript={{
          kind: 'imported',
          language: 'en',
          turns: [{ seq: 1, role: 'participant', speaker: null, text: 'Paper charts.' }],
          importedAt,
          importedBy: 'person-missing',
          conductedAt: null,
          sourceLabel: null,
        }}
        guide={[]}
        people={[]}
      />,
    );
    expect(screen.getByText('Imported')).toBeInTheDocument();
  });

  it('preserves Turn serif/sans voices and UTF-16 passage marking when rendering original speaker names on imported turns', async () => {
    const study = STUDIES.day1();
    const port = memoryPort(study, { person: ANA, role: 'owner' });
    const imported = await port.importInterview({
      studyId: study.studyId,
      idempotencyKey: 'page-speaker-voices',
      language: 'en',
      sourceLabel: 'Ward debrief',
      turns: [
        { role: 'interviewer', speaker: 'Dr. Lin', text: 'How did you track infusions?' },
        { role: 'participant', speaker: 'Nurse Maya', text: 'We taped 🧪 backup labels onto every syringe pump.' },
        { role: 'interviewer', speaker: 'Interviewer', text: 'Did anyone miss a dose?' },
        { role: 'participant', speaker: 'Participant', text: 'No doses were missed that night.' },
      ],
    });
    if (imported.status !== 'imported') throw new Error(imported.status);

    render(
      <InterviewPage
        {...shellFor(study, 'owner', 1)}
        port={port}
        href={HREF}
        number={1}
      />,
    );

    const transcript = await screen.findByRole('list', { name: 'Transcript' });
    await screen.findByRole('heading', { name: 'Reading' });
    expect(screen.getByText('Imported by Ana Silva')).toBeInTheDocument();

    const items = within(transcript).getAllByRole('listitem');
    expect(items).toHaveLength(4);

    // Distinct speakers appear in sans (never serif) with accessible role+speaker screen-reader prefixes.
    expect(within(items[0]).getByText('Interviewer (Dr. Lin):')).toHaveClass('sr-only');
    const linByline = within(items[0]).getByText('Dr. Lin');
    expect(linByline).toHaveAttribute('aria-hidden', 'true');
    expect(linByline.closest('.font-serif')).toBeNull();

    expect(within(items[1]).getByText('Participant (Nurse Maya):')).toHaveClass('sr-only');
    const mayaWords = within(items[1]).getByText(/backup labels/);
    expect(mayaWords.closest('.font-serif.quote-hang')).not.toBeNull();
    const mayaByline = within(items[1]).getByText('Nurse Maya');
    expect(mayaByline).toHaveAttribute('aria-hidden', 'true');
    expect(mayaByline).toHaveClass('font-sans');

    // Generic "Interviewer" / "Participant" speaker labels do not render redundant visible bylines.
    expect(within(items[2]).getByText('Interviewer:')).toHaveClass('sr-only');
    expect(within(items[2]).queryByText('Interviewer', { selector: '[aria-hidden="true"]' })).toBeNull();
    expect(within(items[3]).getByText('Participant:')).toHaveClass('sr-only');
    expect(within(items[3]).queryByText('Participant', { selector: '[aria-hidden="true"]' })).toBeNull();

    // Pointer passage selection on the emoji participant turn still slices exact UTF-16 offsets unaffected by the speaker byline.
    const answerNode = document.querySelector('[data-turn-words="2"] [data-offset]')!.firstChild!;
    const from = answerNode.textContent!.indexOf('backup labels');
    window.getSelection()!.setBaseAndExtent(answerNode, from, answerNode, from + 'backup labels'.length);
    fireEvent(document, new Event('selectionchange'));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark the selected words in turn 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark passage' }));

    await screen.findByRole('group', { name: 'Passage in turn 2: “backup labels”' });
    expect(study.passages).toEqual([
      expect.objectContaining({
        text: 'backup labels',
        span: { turn: 2, start: from, end: from + 'backup labels'.length },
      }),
    ]);
  });
});
