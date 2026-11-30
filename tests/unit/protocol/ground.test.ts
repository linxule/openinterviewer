import { describe, expect, it } from 'vitest';
import { GROUNDS, groundOf, isGround, nextGround, studyGround } from '@/lib/protocol/ground';
import { projectProtocol } from '@/lib/protocol/project';
import { startingProtocol } from '@/lib/protocol/startingTexts';

describe('a study\'s colour', () => {
  it('is the one the study holds, or the one its id gives it', () => {
    expect(studyGround('study-a', 'plum')).toBe('plum');
    expect(studyGround('study-a')).toBe(groundOf('study-a'));
    expect(studyGround('study-a', null)).toBe(groundOf('study-a'));
  });

  it('starts a new study on the first colour no other study in the project stands on', () => {
    expect(nextGround([])).toBe('vermilion');
    expect(nextGround(['vermilion', 'marigold'])).toBe('forest');
    expect(nextGround(GROUNDS.slice(0, 11))).toBe('lime');
    // Past twelve: the one used least, earliest in the order.
    expect(nextGround([...GROUNDS, 'vermilion', 'forest'])).toBe('marigold');
  });

  it('is only ever a colour the palette has', () => {
    expect(isGround('teal')).toBe(true);
    expect(isGround('#006E6C')).toBe(false);
    expect(isGround(undefined)).toBe(false);
  });

  it('reads a stored colour this release does not offer as none', () => {
    const stored = { ...startingProtocol({ name: 'N', researchQuestion: '', languages: ['en'], model: { provider: 'claude', model: 'claude-haiku-5-5' }, readingLanguage: 'en' }), ground: 'chartreuse' };
    expect(projectProtocol(stored).ground).toBeUndefined();
    expect(projectProtocol({ ...stored, ground: 'sky' }).ground).toBe('sky');
  });
});
