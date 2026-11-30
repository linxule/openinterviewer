import { describe, expect, it } from 'vitest';
import { chosenSpan, nearestUnits, sentenceEnd, sentenceStart, units } from '@/components/passages/words';

const words = (text: string) => units(text).map((unit) => text.slice(unit.start, unit.end));

describe('the words of an answer', () => {
  it('are its runs between spaces, with their punctuation, at their own offsets', () => {
    const text = 'It was half-true, honestly.\n\n“My colleague” showed me.';
    expect(words(text)).toEqual(['It', 'was', 'half-true,', 'honestly.', '“My', 'colleague”', 'showed', 'me.']);
    expect(units(text)[4]).toEqual({ start: 29, end: 32 });
  });

  it('are found in writing that puts no spaces between them', () => {
    const text = '我同事星期五给我演示了。 然后我试了。';
    const found = words(text);
    expect(found.length).toBeGreaterThan(4);
    expect(found.join('')).toBe(text.replace(/\s/g, ''));
    // Punctuation stays with the word before it.
    expect(found.some((word) => word.endsWith('。'))).toBe(true);
    expect(found).not.toContain('。');
  });

  it('give a repeated phrase the offsets of the occurrence that was chosen', () => {
    const text = 'I was not sure. Later I was not sure again.';
    const all = units(text);
    // "was not sure" the second time: the seventh to ninth words.
    const span = chosenSpan(all, { from: 6, to: 8 });
    expect(text.slice(span.start, span.end)).toBe('was not sure');
    expect(span.start).toBe(text.lastIndexOf('was not sure'));
    expect(span.start).not.toBe(text.indexOf('was not sure'));
  });

  it('step by sentence', () => {
    const text = 'One two. Three four five! Six.';
    const all = units(text);
    expect(sentenceStart(text, all, 3)).toBe(2);
    expect(sentenceEnd(text, all, 2)).toBe(4);
    expect(sentenceEnd(text, all, 5)).toBe(5);
  });

  it('snap a pointer selection to whole words', () => {
    const text = 'my colleague showed me on a Friday';
    const all = units(text);
    // From inside "colleague" to inside "showed".
    expect(nearestUnits(all, 6, 15)).toEqual({ from: 1, to: 2 });
    // A selection of only the space between two words chooses nothing.
    expect(nearestUnits(all, 2, 3)).toBeNull();
  });
});
