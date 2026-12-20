import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ANA, BEN, DANA, ROLES, shellFor, STUDIES, type As, type StudyName } from '@/app/dev/interviews/fixtures';
import { memoryPort, type MemoryStudy } from '@/app/dev/interviews/memoryPort';
import { defaultSpeakerRoles } from '@/components/interviews/ImportInterview';
import { InterviewFacts } from '@/components/interviews/InterviewFacts';
import { InterviewPage } from '@/components/interviews/InterviewPage';
import { InterviewsList } from '@/components/interviews/InterviewsList';
import type { InterviewsPort } from '@/components/interviews/port';
import { createZipStream } from '@/lib/export/zipStream';
import { DOCX_MIME_TYPE, MAX_DOCX_BYTES } from '@/lib/import/docx';
import { focusWhenDrawn } from '../../fixtures/focus';

const HREF = '/studies/study-classroom/interviews';
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

async function makeDocxFile(fileName: string, bodyXml: string): Promise<File> {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="${WORD_NS}"><w:body>${bodyXml}</w:body></w:document>`;
  const zip = createZipStream();
  const collect = (async () => {
    const reader = zip.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  })();
  await zip.addFile('[Content_Types].xml', '<Types/>');
  await zip.addFile('word/document.xml', xml);
  await zip.finish();
  const bytes = await collect;
  return new File([bytes], fileName, { type: DOCX_MIME_TYPE });
}

function wordParagraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function wordTable(rows: ReadonlyArray<ReadonlyArray<string | readonly string[]>>): string {
  return `<w:tbl>${rows
    .map(
      (cells) =>
        `<w:tr>${cells
          .map((cell) => {
            const paras = Array.isArray(cell) ? cell : [cell];
            return `<w:tc>${paras.map((line) => wordParagraph(line)).join('')}</w:tc>`;
          })
          .join('')}</w:tr>`,
    )
    .join('')}</w:tbl>`;
}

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

  it('prefills Source note from embedded JSON sourceLabel in single mode without overwriting a custom note', async () => {
    const { study } = openList('day1', 'editor');
    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const fileInput = screen.getByLabelText('Transcript file');
    expect(fileInput).toHaveAttribute('multiple');

    const diarized = JSON.stringify({
      sourceLabel: 'Clinic room B · transcribed by gemini',
      turns: [
        { speaker: 'Interviewer', text: 'How did triage start?' },
        { speaker: 'Participant', text: 'We wrote room numbers on masking tape.' },
      ],
    });
    fireEvent.change(fileInput, {
      target: { files: [new File([diarized], 'clinic-b.json', { type: 'application/json' })] },
    });

    await screen.findByRole('list', { name: 'Speakers found' });
    expect(screen.getByLabelText('Source note')).toHaveValue('Clinic room B · transcribed by gemini');

    // Picking a second single file while Source note is still auto-filled replaces it with the new file's label.
    const vtt = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:03.000',
      '<v Interviewer>What changed next?',
      '',
      '00:00:04.000 --> 00:00:07.000',
      '<v Participant>The night lead brought clipboards.',
    ].join('\n');
    fireEvent.change(fileInput, {
      target: { files: [new File([vtt], 'night-lead.vtt', { type: 'text/vtt' })] },
    });
    await screen.findByText('The night lead brought clipboards.');
    expect(screen.getByLabelText('Source note')).toHaveValue('night-lead.vtt');

    // Once the researcher edits Source note manually, uploading another file keeps their custom note.
    fireEvent.change(screen.getByLabelText('Source note'), { target: { value: 'Field notebook #12' } });
    fireEvent.change(fileInput, {
      target: { files: [new File([diarized], 'clinic-b.json', { type: 'application/json' })] },
    });
    await screen.findByText('We wrote room numbers on masking tape.');
    expect(screen.getByLabelText('Source note')).toHaveValue('Field notebook #12');

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 1\./);
    expect(study.interviews[0].transcript.kind === 'imported' && study.interviews[0].transcript.sourceLabel).toBe(
      'Field notebook #12',
    );
  });

  it('imports a 3-file batch (.vtt, .md, .json) with unified speaker mapping, progress, and readings', async () => {
    const readingCalls: Array<{ interviewId: string; expectedGeneration: number; idempotencyKey: string }> = [];
    const resolvers: Array<() => void> = [];

    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        return port.importInterview(input);
      },
      async requestReading(input) {
        readingCalls.push(input);
        return port.requestReading(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const file1 = new File(
      [
        [
          'WEBVTT',
          '',
          '00:00:01.000 --> 00:00:04.000',
          '<v Dr. Lin>How did the ward handle the power cut?',
          '',
          '00:00:05.000 --> 00:00:09.000',
          '<v Nurse Maya>We switched to paper medication charts.',
          '',
          '00:00:10.000 --> 00:00:12.000',
          '<v Observer>Alarm silenced in corridor.',
        ].join('\n'),
      ],
      'ward-01.vtt',
      { type: 'text/vtt' },
    );
    const file2 = new File(
      ['Dr. Lin: What helped most at handover?\nNurse Kai: Pairing senior and junior nurses on each trolley.'],
      'ward-02.md',
      { type: 'text/markdown' },
    );
    const file3 = new File(
      [
        JSON.stringify({
          sourceLabel: 'Ward C audio · transcribed by gemini',
          turns: [
            { speaker: 'Dr. Lin', offsetMs: 1_000, text: 'Did paper charts slow rounds down?' },
            { speaker: 'Nurse Maya', offsetMs: 6_500, text: 'Only for the first fifteen minutes.' },
          ],
        }),
      ],
      'ward-03.json',
      { type: 'application/json' },
    );

    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [file1, file2, file3] },
    });

    const filesList = await screen.findByRole('list', { name: 'Selected files' });
    expect(screen.getByText('3 files')).toBeInTheDocument();
    expect(screen.queryByLabelText('Transcript text')).toBeNull();
    expect(screen.queryByLabelText('Source note')).toBeNull();
    expect(screen.queryByLabelText('Date conducted')).toBeNull();
    expect(within(filesList).getByText('ward-01.vtt')).toBeInTheDocument();
    expect(within(filesList).getByText('ward-02.md')).toBeInTheDocument();
    expect(within(filesList).getByText('ward-03.json')).toBeInTheDocument();
    expect(within(filesList).getByText(/Ward C audio · transcribed by gemini/)).toBeInTheDocument();

    // Unified speaker list aggregates counts and file counts in first-appearance order.
    const speakersList = screen.getByRole('list', { name: 'Speakers found' });
    const speakerRows = within(speakersList).getAllByRole('listitem');
    expect(speakerRows.map((row) => row.querySelector('span')?.textContent)).toEqual([
      'Dr. Lin',
      'Nurse Maya',
      'Observer',
      'Nurse Kai',
    ]);
    expect(speakerRows[0]).toHaveTextContent('3 turns · 3 files');
    expect(speakerRows[1]).toHaveTextContent('2 turns · 2 files');
    expect(speakerRows[3]).toHaveTextContent('1 turn');
    expect(speakerRows[3]).not.toHaveTextContent('1 file');

    // Default role mapping omits Observer, maps Dr. Lin to Interviewer, and nurses to Participant.
    expect(within(screen.getByRole('group', { name: 'Role for Dr. Lin' })).getByRole('radio', { name: 'Interviewer' })).toBeChecked();
    expect(within(screen.getByRole('group', { name: 'Role for Observer' })).getByRole('radio', { name: 'Leave out' })).toBeChecked();
    expect(within(screen.getByRole('group', { name: 'Role for Nurse Maya' })).getByRole('radio', { name: 'Participant' })).toBeChecked();
    expect(within(screen.getByRole('group', { name: 'Role for Nurse Kai' })).getByRole('radio', { name: 'Participant' })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: 'Get a reading after importing' }));
    const submitButton = screen.getByRole('button', { name: 'Import 3 transcripts' });
    expect(submitButton).toBeEnabled();

    fireEvent.click(submitButton);
    expect(await screen.findByRole('button', { name: 'Importing 1 of 3…' })).toHaveAttribute('aria-busy', 'true');
    resolvers.shift()!();
    expect(await screen.findByRole('button', { name: 'Importing 2 of 3…' })).toBeInTheDocument();
    resolvers.shift()!();
    expect(await screen.findByRole('button', { name: 'Importing 3 of 3…' })).toBeInTheDocument();

    const focusedOutcome = await focusWhenDrawn(
      () => screen.queryByText('Imported 3 transcripts (Interviews 1, 2 and 3) and asked for readings.') !== null,
      () => {
        resolvers.shift()!();
      },
    );
    expect(focusedOutcome).toHaveAttribute('data-outcome', 'done');
    expect(focusedOutcome).toHaveTextContent('Imported 3 transcripts (Interviews 1, 2 and 3) and asked for readings.');
    expect(screen.queryByRole('heading', { name: 'Import a transcript' })).toBeNull();

    expect(readingCalls).toHaveLength(3);
    expect(readingCalls.every((call) => call.expectedGeneration === 0)).toBe(true);

    const register = screen.getByRole('list', { name: 'Interviews' });
    const links = within(register).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([`${HREF}/3`, `${HREF}/2`, `${HREF}/1`]);
    expect(links[0]).toHaveTextContent('Ward C audio · transcribed by gemini');
    expect(links[1]).toHaveTextContent('ward-02.md');
    expect(links[2]).toHaveTextContent('ward-01.vtt');

    expect(study.interviews).toHaveLength(3);
    expect(study.interviews[0].transcript.kind === 'imported' && study.interviews[0].transcript.turns).toEqual([
      { seq: 1, role: 'interviewer', speaker: 'Dr. Lin', text: 'How did the ward handle the power cut?', offsetMs: 1_000 },
      { seq: 2, role: 'participant', speaker: 'Nurse Maya', text: 'We switched to paper medication charts.', offsetMs: 5_000 },
    ]);
  });

  it('skips remaining requestReading calls in a batch after hitting the AI limit while still importing every file', async () => {
    const readingCalls: string[] = [];

    openList('day1', 'owner', (port) => ({
      ...port,
      async requestReading(input) {
        readingCalls.push(input.interviewId);
        if (readingCalls.length === 2) {
          return { status: 'limited', retryAfterSeconds: 180 };
        }
        return port.requestReading(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const files = [1, 2, 3].map(
      (n) =>
        new File([`Interviewer: Question ${n}?\nParticipant: Answer ${n}.`], `field-0${n}.md`, {
          type: 'text/markdown',
        }),
    );
    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files } });
    await screen.findByRole('list', { name: 'Selected files' });

    fireEvent.click(screen.getByRole('radio', { name: 'Get a reading after importing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 transcripts' }));

    expect(
      await screen.findByText(
        'Imported 3 transcripts (Interviews 1, 2 and 3) and asked for 1 reading. The installation’s limit on AI requests was reached, so 2 readings were not started — try again on their pages in 3 minutes.',
      ),
    ).toBeInTheDocument();
    // File 1 succeeded, file 2 hit limited, file 3 skipped requestReading altogether.
    expect(readingCalls).toHaveLength(2);
    expect(within(screen.getByRole('list', { name: 'Interviews' })).getAllByRole('link')).toHaveLength(3);
  });

  it('moves focus synchronously when removing files from a batch and transitions cleanly back to single mode (Law 13)', async () => {
    openList('day1', 'editor');
    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const goodOne = new File(
      [
        JSON.stringify({
          sourceLabel: 'Clinic room A · audio',
          turns: [
            { speaker: 'Interviewer', text: 'First question?' },
            { speaker: 'Participant', text: 'First answer.' },
          ],
        }),
      ],
      'good-01.json',
      { type: 'application/json' },
    );
    const badTwo = new File(['   '], 'empty-02.txt', { type: 'text/plain' });
    const goodThree = new File(['Interviewer: Third question?\nParticipant: Third answer.'], 'good-03.md', {
      type: 'text/markdown',
    });

    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [goodOne, badTwo, goodThree] },
    });

    const filesList = await screen.findByRole('list', { name: 'Selected files' });
    expect(within(filesList).getByText('Transcript is empty.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 3 transcripts' })).toBeDisabled();

    // Removing the middle bad file moves focus synchronously to the next file's Remove button and enables submit.
    const focusedAfterRemoveBad = await focusWhenDrawn(
      () => screen.queryByRole('button', { name: 'Remove empty-02.txt' }) === null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Remove empty-02.txt' })),
    );
    expect(focusedAfterRemoveBad).toBe(screen.getByRole('button', { name: 'Remove good-03.md' }));
    expect(screen.getByRole('button', { name: 'Import 2 transcripts' })).toBeEnabled();

    // Removing down to 1 file seamlessly transitions back to Single Mode with that file's text and sourceLabel,
    // and moves focus synchronously to the Transcript file input (never document.body).
    const focusedAfterDropToSingle = await focusWhenDrawn(
      () => screen.queryByLabelText('Transcript text') !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Remove good-03.md' })),
    );
    expect(focusedAfterDropToSingle).toBe(screen.getByLabelText('Transcript file'));
    expect(screen.queryByRole('list', { name: 'Selected files' })).toBeNull();
    expect(screen.getByLabelText('Source note')).toHaveValue('Clinic room A · audio');
    expect((screen.getByLabelText('Transcript text') as HTMLTextAreaElement).value).toContain('First answer.');
    expect(screen.getByRole('button', { name: 'Import transcript' })).toBeEnabled();

    // Entering batch mode again and clicking "Use pasted text instead" clears the batch and focuses the textarea synchronously.
    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [goodOne, goodThree] },
    });
    await screen.findByRole('list', { name: 'Selected files' });
    const focusedTextarea = await focusWhenDrawn(
      () => screen.queryByLabelText('Transcript text') !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Use pasted text instead' })),
    );
    expect(focusedTextarea).toBe(screen.getByLabelText('Transcript text'));
    expect(screen.getByLabelText('Transcript text')).toHaveValue('');
  });

  it('commits completed files before a mid-batch failure, preserves the failed file idempotencyKey, and finishes cleanly on retry', async () => {
    const calls: Array<{ sourceLabel: string | null | undefined; idempotencyKey: string }> = [];
    let failSecondAmbiguouslyOnce = true;

    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        calls.push({ sourceLabel: input.sourceLabel, idempotencyKey: input.idempotencyKey });
        const committed = await port.importInterview(input);
        if (input.sourceLabel === 'field-02.md' && failSecondAmbiguouslyOnce) {
          failSecondAmbiguouslyOnce = false;
          return { status: 'ambiguous' };
        }
        return committed;
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const files = [1, 2, 3].map(
      (n) =>
        new File([`Interviewer: Prompt ${n}?\nParticipant: Reply ${n}.`], `field-0${n}.md`, {
          type: 'text/markdown',
        }),
    );
    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files } });
    await screen.findByRole('list', { name: 'Selected files' });

    const failedOutcome = await focusWhenDrawn(
      () => screen.queryByText(/Imported 1 transcript before stopping on field-02\.md:/) !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Import 3 transcripts' })),
    );
    expect(failedOutcome).toHaveAttribute('data-outcome', 'failed');

    // File 1 is already merged into the register below; only files 2 and 3 remain in the open form.
    const remainingList = screen.getByRole('list', { name: 'Selected files' });
    expect(within(remainingList).queryByText('field-01.md')).toBeNull();
    expect(within(remainingList).getByText('field-02.md')).toBeInTheDocument();
    expect(within(remainingList).getByText('field-03.md')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Interviews' })).getByRole('link', { name: /Interview 1/ })).toBeInTheDocument();

    // Retrying imports only files 2 and 3, reuses file 2's exact idempotencyKey, and never duplicates file 1 or file 2.
    const retryOutcome = await focusWhenDrawn(
      () => screen.queryByText('Imported 2 transcripts (Interviews 2 and 3).') !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Import 2 transcripts' })),
    );
    expect(retryOutcome).toHaveAttribute('data-outcome', 'done');
    expect(screen.queryByRole('heading', { name: 'Import a transcript' })).toBeNull();

    expect(calls.map((call) => call.sourceLabel)).toEqual([
      'field-01.md',
      'field-02.md',
      'field-02.md',
      'field-03.md',
    ]);
    expect(calls[1].idempotencyKey).toBe(calls[2].idempotencyKey);
    expect(study.interviews).toHaveLength(3);
    expect(
      within(screen.getByRole('list', { name: 'Interviews' }))
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([`${HREF}/3`, `${HREF}/2`, `${HREF}/1`]);
  });

  it('freezes effective speaker roles on partial batch stop and file removal so remaining files never flip roles or break replay keys', async () => {
    const calls: Array<{ sourceLabel: string | null | undefined; idempotencyKey: string; roles: string[] }> = [];
    let failSecondAmbiguouslyOnce = true;

    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        calls.push({
          sourceLabel: input.sourceLabel,
          idempotencyKey: input.idempotencyKey,
          roles: input.turns.map((turn) => `${turn.speaker}:${turn.role}`),
        });
        const committed = await port.importInterview(input);
        if (input.sourceLabel === 'part-2.md' && failSecondAmbiguouslyOnce) {
          failSecondAmbiguouslyOnce = false;
          return { status: 'ambiguous' };
        }
        return committed;
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    // File 1 has Interviewer, so positional defaults assign Sam to Participant across the batch.
    // Once File 1 commits and is removed, Sam must stay Participant (not flip to Interviewer).
    const file1 = new File(['Interviewer: Opening?\nParticipant: Ready.'], 'part-1.md', { type: 'text/markdown' });
    const file2 = new File(['Sam: Follow-up from Sam.\nParticipant: Second reply.'], 'part-2.md', { type: 'text/markdown' });
    const file3 = new File(['Sam: Third note.\nParticipant: Third reply.'], 'part-3.md', { type: 'text/markdown' });

    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files: [file1, file2, file3] } });
    await screen.findByRole('list', { name: 'Selected files' });

    expect(within(screen.getByRole('group', { name: 'Role for Sam' })).getByRole('radio', { name: 'Participant' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Import 3 transcripts' }));
    expect(await screen.findByText(/Imported 1 transcript before stopping on part-2\.md:/)).toBeInTheDocument();

    // Sam remains Participant after part-1.md is removed from the batch.
    expect(within(screen.getByRole('group', { name: 'Role for Sam' })).getByRole('radio', { name: 'Participant' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Import 2 transcripts' }));
    expect(await screen.findByText('Imported 2 transcripts (Interviews 2 and 3).')).toBeInTheDocument();

    expect(calls.map((call) => call.sourceLabel)).toEqual(['part-1.md', 'part-2.md', 'part-2.md', 'part-3.md']);
    expect(calls[1].idempotencyKey).toBe(calls[2].idempotencyKey);
    expect(calls[1].roles).toEqual(['Sam:participant', 'Participant:participant']);
    expect(calls[2].roles).toEqual(['Sam:participant', 'Participant:participant']);
    expect(study.interviews).toHaveLength(3);

    // Manually removing File 1 from a 2-file batch also preserves Sam as Participant in Single Mode.
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files: [file1, file2] } });
    await screen.findByRole('list', { name: 'Selected files' });
    expect(within(screen.getByRole('group', { name: 'Role for Sam' })).getByRole('radio', { name: 'Participant' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Remove part-1.md' }));
    expect(await screen.findByLabelText('Transcript text')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Role for Sam' })).getByRole('radio', { name: 'Participant' })).toBeChecked();
  });

  it('keeps ImportInterview mounted with retry keys when the background refresh after ambiguous fails', async () => {
    const keys: string[] = [];
    let listCalls = 0;
    let failSecondAmbiguouslyOnce = true;

    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async listInterviews(input) {
        listCalls += 1;
        if (listCalls > 1) return { status: 'unavailable' };
        return port.listInterviews(input);
      },
      async importInterview(input) {
        keys.push(input.idempotencyKey);
        const committed = await port.importInterview(input);
        if (input.sourceLabel === 'batch-2.md' && failSecondAmbiguouslyOnce) {
          failSecondAmbiguouslyOnce = false;
          return { status: 'ambiguous' };
        }
        return committed;
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));
    const f1 = new File(['Interviewer: Q1?\nParticipant: A1.'], 'batch-1.md', { type: 'text/markdown' });
    const f2 = new File(['Interviewer: Q2?\nParticipant: A2.'], 'batch-2.md', { type: 'text/markdown' });
    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files: [f1, f2] } });
    await screen.findByRole('list', { name: 'Selected files' });

    fireEvent.click(screen.getByRole('button', { name: 'Import 2 transcripts' }));
    expect(await screen.findByText(/Imported 1 transcript before stopping on batch-2\.md:/)).toBeInTheDocument();

    // Even though background listInterviews returned unavailable, ImportInterview stayed mounted with batch-2.md.
    expect(screen.getByRole('heading', { name: 'Import a transcript' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Selected files' })).getByText('batch-2.md')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    expect(await screen.findByText(/Imported Interview 2\./)).toBeInTheDocument();
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[2]);
    expect(study.interviews).toHaveLength(2);
  });

  it('surfaces reading rate limits and failures for committed files when a batch stops partway through', async () => {
    let importCount = 0;

    openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        importCount += 1;
        if (importCount === 2) return { status: 'unavailable' };
        return port.importInterview(input);
      },
      async requestReading() {
        return { status: 'limited', retryAfterSeconds: 180 };
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));
    const f1 = new File(['Interviewer: Q1?\nParticipant: A1.'], 'read-1.md', { type: 'text/markdown' });
    const f2 = new File(['Interviewer: Q2?\nParticipant: A2.'], 'read-2.md', { type: 'text/markdown' });
    fireEvent.change(screen.getByLabelText('Transcript file'), { target: { files: [f1, f2] } });
    await screen.findByRole('list', { name: 'Selected files' });

    fireEvent.click(screen.getByRole('radio', { name: 'Get a reading after importing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 transcripts' }));

    const outcome = await screen.findByText(/Imported 1 transcript before stopping on read-2\.md:/);
    expect(outcome).toHaveTextContent(
      'The installation’s limit on AI requests is reached, so no reading was started — try again on its page in 3 minutes.',
    );
  });

  it('disables submit while replacement files are loading and ignores stale in-flight reads after clearing', async () => {
    openList('day1', 'editor');
    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const initial1 = new File(['Interviewer: Initial 1?\nParticipant: Answer 1.'], 'init-1.md', { type: 'text/markdown' });
    const initial2 = new File(['Interviewer: Initial 2?\nParticipant: Answer 2.'], 'init-2.md', { type: 'text/markdown' });
    const fileInput = screen.getByLabelText('Transcript file');
    fireEvent.change(fileInput, { target: { files: [initial1, initial2] } });
    await screen.findByRole('list', { name: 'Selected files' });
    expect(screen.getByRole('button', { name: 'Import 2 transcripts' })).toBeEnabled();

    let resolveSlowRead!: (buf: ArrayBuffer) => void;
    const slowFile = new File(['Interviewer: Slow?\nParticipant: Late.'], 'slow.md', { type: 'text/markdown' });
    Object.defineProperty(slowFile, 'arrayBuffer', {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveSlowRead = resolve;
        }),
    });

    fireEvent.change(fileInput, { target: { files: [slowFile] } });
    // Submit is disabled immediately while the new selection is reading.
    expect(screen.getByRole('button', { name: 'Import 2 transcripts' })).toBeDisabled();

    // Clearing the batch cancels the stale in-flight read.
    fireEvent.click(screen.getByRole('button', { name: 'Use pasted text instead' }));
    expect(screen.getByLabelText('Transcript text')).toHaveValue('');

    resolveSlowRead(new TextEncoder().encode('Interviewer: Slow?\nParticipant: Late.').buffer);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByLabelText('Transcript text')).toHaveValue('');
  });

  it('rejects malformed UTF-8 files without inserting replacement characters', async () => {
    openList('day1', 'editor');
    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const invalidUtf8 = new File([new Uint8Array([0xff, 0xfe, 0x80])], 'binary.txt', { type: 'text/plain' });
    const fileInput = screen.getByLabelText('Transcript file');

    // Single mode rejects invalid UTF-8 cleanly.
    fireEvent.change(fileInput, { target: { files: [invalidUtf8] } });
    expect(await screen.findByText('This file could not be read as text.')).toBeInTheDocument();
    expect(screen.getByLabelText('Transcript text')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Import transcript' })).toBeDisabled();

    // Batch mode flags the invalid UTF-8 file row and blocks batch submission.
    const valid = new File(['Interviewer: Hi?\nParticipant: Hello.'], 'good.md', { type: 'text/markdown' });
    fireEvent.change(fileInput, { target: { files: [valid, invalidUtf8] } });
    const filesList = await screen.findByRole('list', { name: 'Selected files' });
    expect(within(filesList).getByText('This file could not be read as text.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 2 transcripts' })).toBeDisabled();
  });

  it('maps __proto__ speakers safely and truncates emoji source labels without creating lone surrogates', async () => {
    const sent: Array<Parameters<InterviewsPort['importInterview']>[0]> = [];
    openList('day1', 'editor', (port) => ({
      ...port,
      async importInterview(input) {
        sent.push(input);
        return port.importInterview(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const emojiFileName = `${'a'.repeat(499)}🧪.json`;
    const json = JSON.stringify({
      turns: [
        { speaker: '__proto__', text: 'How did the switch go?' },
        { speaker: 'Participant', text: 'Smoothly after the first hour.' },
      ],
    });
    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [new File([json], emojiFileName, { type: 'application/json' })] },
    });

    await screen.findByRole('list', { name: 'Speakers found' });
    const sourceInput = screen.getByLabelText('Source note') as HTMLInputElement;
    expect(sourceInput.value).toHaveLength(499);
    expect(sourceInput.value).not.toMatch(/[\uD800-\uDFFF]/);

    const protoGroup = screen.getByRole('group', { name: 'Role for __proto__' });
    fireEvent.click(within(protoGroup).getByRole('radio', { name: 'Interviewer' }));
    expect(within(protoGroup).getByRole('radio', { name: 'Interviewer' })).toBeChecked();
    expect(({} as Record<string, unknown>).interviewer).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 1\./);
    expect(sent[0].sourceLabel).toHaveLength(499);
    expect(sent[0].sourceLabel).not.toMatch(/[\uD800-\uDFFF]/);
    expect(sent[0].turns[0]).toEqual({ role: 'interviewer', speaker: '__proto__', text: 'How did the switch go?' });
  });

  it('extracts a single .docx 3-column table into Transcript text and preserves offsetMs into port.importInterview', async () => {
    const sentPayloads: Array<Parameters<InterviewsPort['importInterview']>[0]> = [];
    openList('day1', 'editor', (port) => ({
      ...port,
      async importInterview(input) {
        sentPayloads.push(input);
        return port.importInterview(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const fileInput = screen.getByLabelText('Transcript file');
    const accept = fileInput.getAttribute('accept') ?? '';
    expect(accept).toContain('.docx');
    expect(accept).toContain(DOCX_MIME_TYPE);
    expect(
      screen.getByText('Optional. Supports .vtt, .srt, .md, .txt, .docx, .json and .jsonl.'),
    ).toBeInTheDocument();

    const docxFile = await makeDocxFile(
      'ward-table.docx',
      wordTable([
        ['Time', 'Speaker', 'Transcript'],
        ['00:00:05', 'Dr. Lin', 'Walk me through what happened during the outage.'],
        ['00:01:12.500', 'Nurse Maya', 'We moved to paper medication charts within five minutes.'],
      ]),
    );

    fireEvent.change(fileInput, { target: { files: [docxFile] } });

    const speakersList = await screen.findByRole('list', { name: 'Speakers found' });
    expect(within(speakersList).getByText('Dr. Lin')).toBeInTheDocument();
    expect(within(speakersList).getByText('Nurse Maya')).toBeInTheDocument();
    expect(screen.getByLabelText('Source note')).toHaveValue('ward-table.docx');

    const transcriptBox = screen.getByLabelText('Transcript text') as HTMLTextAreaElement;
    expect(transcriptBox.value).toContain('[00:00:05] Dr. Lin: Walk me through what happened during the outage.');
    expect(transcriptBox.value).toContain(
      '[00:01:12.500] Nurse Maya: We moved to paper medication charts within five minutes.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 1\./);

    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].sourceLabel).toBe('ward-table.docx');
    expect(sentPayloads[0].turns).toEqual([
      {
        role: 'interviewer',
        speaker: 'Dr. Lin',
        text: 'Walk me through what happened during the outage.',
        offsetMs: 5_000,
      },
      {
        role: 'participant',
        speaker: 'Nurse Maya',
        text: 'We moved to paper medication charts within five minutes.',
        offsetMs: 72_500,
      },
    ]);
  });

  it('imports a mixed 3-file batch (.docx, .vtt, .md) with unified speaker mapping', async () => {
    const sentPayloads: Array<Parameters<InterviewsPort['importInterview']>[0]> = [];
    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        sentPayloads.push(input);
        return port.importInterview(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const docxFile = await makeDocxFile(
      'shift-01.docx',
      wordTable([
        ['Time', 'Speaker', 'Transcript'],
        ['00:00:10', 'Dr. Lin', 'How did the ward handle the power cut?'],
        ['00:00:25', 'Nurse Maya', 'We switched to paper medication charts immediately.'],
      ]),
    );
    const vttFile = new File(
      [
        [
          'WEBVTT',
          '',
          '00:00:02.000 --> 00:00:05.000',
          '<v Dr. Lin>Did handover take longer?',
          '',
          '00:00:06.000 --> 00:00:11.000',
          '<v Nurse Maya>Only for the first ten minutes.',
        ].join('\n'),
      ],
      'shift-02.vtt',
      { type: 'text/vtt' },
    );
    const mdFile = new File(
      ['Dr. Lin: What helped most?\nNurse Kai: Pairing senior and junior nurses at each bay.'],
      'shift-03.md',
      { type: 'text/markdown' },
    );

    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [docxFile, vttFile, mdFile] },
    });

    const filesList = await screen.findByRole('list', { name: 'Selected files' });
    expect(within(filesList).getByText('shift-01.docx')).toBeInTheDocument();
    expect(within(filesList).getByText('shift-02.vtt')).toBeInTheDocument();
    expect(within(filesList).getByText('shift-03.md')).toBeInTheDocument();

    const speakersList = screen.getByRole('list', { name: 'Speakers found' });
    const speakerRows = within(speakersList).getAllByRole('listitem');
    expect(speakerRows.map((row) => row.querySelector('span')?.textContent)).toEqual([
      'Dr. Lin',
      'Nurse Maya',
      'Nurse Kai',
    ]);
    expect(speakerRows[0]).toHaveTextContent('3 turns · 3 files');
    expect(speakerRows[1]).toHaveTextContent('2 turns · 2 files');
    expect(speakerRows[2]).toHaveTextContent('1 turn');

    fireEvent.click(screen.getByRole('button', { name: 'Import 3 transcripts' }));
    expect(await screen.findByText('Imported 3 transcripts (Interviews 1, 2 and 3).')).toBeInTheDocument();

    expect(study.interviews).toHaveLength(3);
    expect(sentPayloads.map((payload) => payload.sourceLabel)).toEqual([
      'shift-01.docx',
      'shift-02.vtt',
      'shift-03.md',
    ]);
    expect(sentPayloads[0].turns).toEqual([
      {
        role: 'interviewer',
        speaker: 'Dr. Lin',
        text: 'How did the ward handle the power cut?',
        offsetMs: 10_000,
      },
      {
        role: 'participant',
        speaker: 'Nurse Maya',
        text: 'We switched to paper medication charts immediately.',
        offsetMs: 25_000,
      },
    ]);
  });

  it('surfaces actionable .docx and legacy .doc errors per row, allows removing bad files, and drops to single mode with .docx text', async () => {
    const { study } = openList('day1', 'editor');
    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const fileInput = screen.getByLabelText('Transcript file');
    const validDocx = await makeDocxFile(
      'field-valid.docx',
      [
        wordParagraph('Interviewer: What changed first?'),
        wordParagraph('Participant: Everyone wrote doses on clipboards.'),
      ].join(''),
    );
    const legacyDoc = new File(
      [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
      'legacy-notes.doc',
      { type: 'application/msword' },
    );
    const corruptDocx = new File(
      [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00])],
      'broken.docx',
      { type: DOCX_MIME_TYPE },
    );
    const validMd = new File(
      ['Interviewer: Any backup charts?\nParticipant: Two stacks at the main desk.'],
      'field-notes.md',
      { type: 'text/markdown' },
    );

    // Single mode surfaces OLE2 legacy .doc guidance cleanly.
    fireEvent.change(fileInput, { target: { files: [legacyDoc] } });
    expect(
      await screen.findByText(
        'Legacy .doc files are not supported. Save the document as .docx or .txt in Word and try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Transcript text')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Import transcript' })).toBeDisabled();

    // 3-file batch with a valid .docx, legacy .doc, and valid .md blocks submit until legacy .doc is removed.
    fireEvent.change(fileInput, { target: { files: [validDocx, legacyDoc, validMd] } });
    const filesList = await screen.findByRole('list', { name: 'Selected files' });
    expect(
      within(filesList).getByText(
        'Legacy .doc files are not supported. Save the document as .docx or .txt in Word and try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 3 transcripts' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove legacy-notes.doc' }));
    expect(screen.getByRole('button', { name: 'Import 2 transcripts' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 transcripts' }));
    expect(await screen.findByText('Imported 2 transcripts (Interviews 1 and 2).')).toBeInTheDocument();
    expect(study.interviews).toHaveLength(2);

    // Removing a corrupt .docx from a 2-file batch drops seamlessly to Single Mode with the remaining .docx text.
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [validDocx, corruptDocx] },
    });
    const twoFileList = await screen.findByRole('list', { name: 'Selected files' });
    expect(within(twoFileList).getByText('Word document ZIP archive is truncated.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 2 transcripts' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove broken.docx' }));
    const textarea = await screen.findByLabelText('Transcript text');
    expect((textarea as HTMLTextAreaElement).value).toContain('Everyone wrote doses on clipboards.');
    expect(screen.getByLabelText('Source note')).toHaveValue('field-valid.docx');
    expect(screen.getByRole('button', { name: 'Import transcript' })).toBeEnabled();
  });

  it('preserves authoritative .docx table speaker boundaries in single mode until the researcher manually edits Transcript text', async () => {
    const sentPayloads: Array<Parameters<InterviewsPort['importInterview']>[0]> = [];
    openList('day1', 'editor', (port) => ({
      ...port,
      async importInterview(input) {
        sentPayloads.push(input);
        return port.importInterview(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const quotedSpeakerDocx = await makeDocxFile(
      'quoted-cell.docx',
      wordTable([
        ['Speaker', 'Transcript'],
        ['Interviewer', 'What did you note on the chart?'],
        ['Participant', ['I wrote this down:', 'Interviewer: The exact wording.']],
      ]),
    );

    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [quotedSpeakerDocx] },
    });

    await screen.findByRole('list', { name: 'Speakers found' });
    const textarea = screen.getByLabelText('Transcript text') as HTMLTextAreaElement;
    expect(textarea.value).toContain('Interviewer: The exact wording.');
    // Authoritative table parse keeps the quoted line inside Participant's turn (2 turns, not 3).
    expect(screen.getByText('2 turns to import · 1 participant turn')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 1\./);
    expect(sentPayloads[0].turns).toEqual([
      { role: 'interviewer', speaker: 'Interviewer', text: 'What did you note on the chart?' },
      {
        role: 'participant',
        speaker: 'Participant',
        text: 'I wrote this down:\nInterviewer: The exact wording.',
      },
    ]);

    // Uploading again and manually editing Transcript text clears the cached docx parse and re-parses live text.
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript file'), {
      target: { files: [quotedSpeakerDocx] },
    });
    await screen.findByText('2 turns to import · 1 participant turn');

    fireEvent.change(screen.getByLabelText('Transcript text'), {
      target: { value: 'Interviewer: Edited question?\nParticipant: Edited answer.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    await screen.findByText(/Imported Interview 2\./);
    expect(sentPayloads[1].turns).toEqual([
      { role: 'interviewer', speaker: 'Interviewer', text: 'Edited question?' },
      { role: 'participant', speaker: 'Participant', text: 'Edited answer.' },
    ]);
  });

  it('preserves the single-mode idempotencyKey across ambiguous and unavailable replies so retries never duplicate', async () => {
    const seenKeys: string[] = [];
    let attempt = 0;

    const { study } = openList('day1', 'owner', (port) => ({
      ...port,
      async importInterview(input) {
        attempt += 1;
        seenKeys.push(input.idempotencyKey);
        if (attempt === 1) {
          await port.importInterview(input);
          return { status: 'ambiguous' };
        }
        if (attempt === 2) {
          return { status: 'unavailable' };
        }
        return port.importInterview(input);
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));
    fireEvent.change(screen.getByLabelText('Transcript text'), {
      target: { value: 'Interviewer: Question one?\nParticipant: Answer one.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    expect(await screen.findByText(/We couldn’t confirm whether the transcript was imported\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    expect(await screen.findByText('That didn’t go through. Nothing was saved.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Import transcript' }));
    expect(await screen.findByText(/Imported Interview 1\./)).toBeInTheDocument();

    expect(seenKeys).toHaveLength(3);
    expect(seenKeys[0]).toBe(seenKeys[1]);
    expect(seenKeys[1]).toBe(seenKeys[2]);
    expect(study.interviews).toHaveLength(1);
  });

  it('rejects oversized files before calling arrayBuffer() and bounds batch file-read concurrency', async () => {
    openList('day1', 'editor');
    fireEvent.click(await screen.findByRole('button', { name: 'Import transcript' }));

    const fileInput = screen.getByLabelText('Transcript file');

    let oversizedDocxReadCalls = 0;
    const oversizedDocx = new File(['x'], 'too-large.docx', { type: DOCX_MIME_TYPE });
    Object.defineProperty(oversizedDocx, 'size', { value: MAX_DOCX_BYTES + 1 });
    Object.defineProperty(oversizedDocx, 'arrayBuffer', {
      value: () => {
        oversizedDocxReadCalls += 1;
        return Promise.resolve(new ArrayBuffer(1));
      },
    });

    fireEvent.change(fileInput, { target: { files: [oversizedDocx] } });
    expect(await screen.findByText('Word document exceeds the 4 MiB size limit.')).toBeInTheDocument();
    expect(oversizedDocxReadCalls).toBe(0);
    expect(screen.getByRole('button', { name: 'Import transcript' })).toBeDisabled();

    let oversizedZipTxtReadCalls = 0;
    const oversizedZipTxt = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'disguised.txt', {
      type: 'text/plain',
    });
    Object.defineProperty(oversizedZipTxt, 'size', { value: MAX_DOCX_BYTES + 1 });
    Object.defineProperty(oversizedZipTxt, 'arrayBuffer', {
      value: () => {
        oversizedZipTxtReadCalls += 1;
        return Promise.resolve(new ArrayBuffer(4));
      },
    });

    fireEvent.change(fileInput, { target: { files: [oversizedZipTxt] } });
    expect(await screen.findByText('Word document exceeds the 4 MiB size limit.')).toBeInTheDocument();
    expect(oversizedZipTxtReadCalls).toBe(0);

    let oversizedTextReadCalls = 0;
    const oversizedText = new File(['Interviewer: Hi'], 'giant.txt', { type: 'text/plain' });
    Object.defineProperty(oversizedText, 'size', { value: 9 * 1024 * 1024 });
    Object.defineProperty(oversizedText, 'arrayBuffer', {
      value: () => {
        oversizedTextReadCalls += 1;
        return Promise.resolve(new ArrayBuffer(15));
      },
    });

    fireEvent.change(fileInput, { target: { files: [oversizedText] } });
    expect(await screen.findByText('Transcript file exceeds the 8 MiB size limit.')).toBeInTheDocument();
    expect(oversizedTextReadCalls).toBe(0);

    // Multi-file selection bounds concurrent file reads to at most 4 while preserving file order.
    let inFlight = 0;
    let maxInFlight = 0;
    const batchFiles = Array.from({ length: 6 }, (_, index) => {
      const content = `Interviewer: Q${index + 1}?\nParticipant: A${index + 1}.`;
      const encoded = new TextEncoder().encode(content).buffer;
      const file = new File([content], `ordered-0${index + 1}.md`, { type: 'text/markdown' });
      Object.defineProperty(file, 'arrayBuffer', {
        value: () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          return new Promise<ArrayBuffer>((resolve) => {
            setTimeout(() => {
              inFlight -= 1;
              resolve(encoded);
            }, 5);
          });
        },
      });
      return file;
    });

    fireEvent.change(fileInput, { target: { files: batchFiles } });
    const filesList = await screen.findByRole('list', { name: 'Selected files' });
    const renderedNames = within(filesList)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('span')?.textContent);
    expect(renderedNames).toEqual([
      'ordered-01.md',
      'ordered-02.md',
      'ordered-03.md',
      'ordered-04.md',
      'ordered-05.md',
      'ordered-06.md',
    ]);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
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
