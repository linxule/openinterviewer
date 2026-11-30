// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { locateQuote, type TranscriptTurn } from '@/lib/reading/locate';
import { readingFromReply } from '@/lib/reading/passages';
import { buildReadingPrompt } from '@/lib/prompts/reading';
import type { Code } from '@/lib/protocol/types';

// Position 1 is a 5.x system message: it still counts in turn numbers.
const transcript: TranscriptTurn[] = [
  { role: 'system', text: 'Interview started' },
  { role: 'interviewer', text: 'Tell me about your commute.' },
  { role: 'participant', text: 'Honestly 😅 the bus was late 🚌 again. Then the bus was late most days.' },
  { role: 'interviewer', text: 'So the bus was late. What did you do?' },
  { role: 'participant', text: 'I walked.\nIt took  an hour.' },
  { role: 'interviewer', text: 'And in winter?' },
  { role: 'participant', text: 'I walked, even then.' },
];

function textAt(span: { turn: number; start: number; end: number }): string {
  return transcript[span.turn - 1].text.slice(span.start, span.end);
}

describe('locating a quote', () => {
  it('gives UTF-16 offsets into the stored turn, so an emoji before the quote counts twice', () => {
    const span = locateQuote(transcript, 3, 'the bus was late 🚌 again');
    expect(span).toEqual({ turn: 3, start: 12, end: 37 });
    expect(textAt(span!)).toBe('the bus was late 🚌 again');
  });

  it('places a quote repeated across turns in the turn the model named, and never picks among repeats in one turn', () => {
    expect(locateQuote(transcript, 7, 'I walked')).toEqual({ turn: 7, start: 0, end: 8 });
    expect(locateQuote(transcript, 5, 'I walked')).toEqual({ turn: 5, start: 0, end: 8 });
    // Twice in turn 3: ambiguous, so unlocated rather than the first match.
    expect(locateQuote(transcript, 3, 'the bus was late')).toBeNull();
    // In two participant turns, and the named turn holds neither.
    expect(locateQuote(transcript, 2, 'I walked')).toBeNull();
  });

  it('finds a quote that occurs once among participant turns even when the model named the wrong turn', () => {
    expect(locateQuote(transcript, 5, 'even then')).toEqual({ turn: 7, start: 10, end: 19 });
  });

  it('never locates text that is only in an interviewer or system turn', () => {
    expect(locateQuote(transcript, 4, 'What did you do?')).toBeNull();
    expect(locateQuote(transcript, 1, 'Interview started')).toBeNull();
  });

  it('matches across whitespace differences and keeps the stored characters', () => {
    const span = locateQuote(transcript, 5, ' I walked. It took an hour. ');
    expect(span).toEqual({ turn: 5, start: 0, end: 27 });
    expect(textAt(span!)).toBe('I walked.\nIt took  an hour.');
  });

  it('does not match a quote the model reworded', () => {
    expect(locateQuote(transcript, 3, 'the train was late')).toBeNull();
    expect(locateQuote(transcript, 3, 'The bus was late 🚌 again')).toBeNull();
    expect(locateQuote(transcript, 3, '')).toBeNull();
  });
});

describe('a reading from the model reply', () => {
  const codebook: Code[] = [{ id: 'code-delay', label: 'Delay', addedBy: 'person-a' }];

  it('is asked of the interview and codebook as stored, with turns numbered over every position', () => {
    const prompt = buildReadingPrompt({
      researchQuestion: 'How do people commute?',
      reading: { focus: 'What they did when the bus failed.', codebook, language: 'fr' },
    }, transcript);
    const data = JSON.parse(prompt.input);
    expect(data.focus).toBe('What they did when the bus failed.');
    expect(data.codebook).toEqual([{ id: 'code-delay', label: 'Delay', definition: null }]);
    expect(data.transcript[0]).toEqual({ turn: 2, speaker: 'interviewer', text: 'Tell me about your commute.' });
    expect(data.transcript[3]).toEqual({ turn: 5, speaker: 'participant', text: 'I walked.\nIt took  an hour.' });
    expect(prompt.system).toContain('in French');
  });

  it('keeps every passage, an unlocated one with the model quote as given, and tags codes by where they came from', () => {
    const draft = readingFromReply({
      summary: 'They describe a late bus and walking instead.',
      passages: [
        { turn: 3, quote: 'the bus was late 🚌 again', codeId: 'code-delay', proposedCode: null, reason: 'Names the delay.' },
        { turn: 3, quote: 'the bus was late', codeId: null, proposedCode: 'Lateness', reason: 'Repeated.' },
        { turn: 5, quote: 'I walked …an hour', codeId: null, proposedCode: null, reason: 'Spliced.' },
        { turn: 7, quote: 'I walked, even then.', codeId: 'code-invented', proposedCode: null, reason: 'Persists.' },
      ],
    }, transcript, codebook);

    expect(draft.summary).toBe('They describe a late bus and walking instead.');
    expect(draft.passages).toEqual([
      { span: { turn: 3, start: 12, end: 37 }, text: 'the bus was late 🚌 again', code: { codeId: 'code-delay' },
        modelReason: 'Names the delay.', source: 'reading' },
      { span: null, text: 'the bus was late', code: { proposed: 'Lateness' }, modelReason: 'Repeated.', source: 'reading' },
      { span: null, text: 'I walked …an hour', code: null, modelReason: 'Spliced.', source: 'reading' },
      // An id the codebook does not hold is never read as a codebook code.
      { span: { turn: 7, start: 0, end: 20 }, text: 'I walked, even then.', code: { proposed: 'code-invented' },
        modelReason: 'Persists.', source: 'reading' },
    ]);
  });

  it('refuses a reply that is not the reading format', () => {
    expect(() => readingFromReply({ summary: null, passages: [{ turn: 0, quote: 'x', codeId: null, proposedCode: null, reason: '' }] },
      transcript, codebook)).toThrow();
    expect(() => readingFromReply({ summary: null }, transcript, codebook)).toThrow();
  });
});
