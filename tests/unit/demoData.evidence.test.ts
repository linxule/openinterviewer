// @vitest-environment node

import { assert, describe, expect, it } from 'vitest';
import { buildSampleStudyFixture } from '@/lib/demoData';

describe('installation sample evidence', () => {
  const sample = buildSampleStudyFixture('sample-researcher', 1_800_000_000_000);

  it('traces each reading and human mark to the participant’s own words across all four interviews', () => {
    expect(sample.interviews).toHaveLength(4);
    for (const interview of sample.interviews) {
      expect(interview.reading.passages.length).toBeGreaterThan(0);
      for (const passage of [...interview.reading.passages, ...interview.humanPassages]) {
        const { span } = passage;
        assert.isNotNull(span, passage.id);
        const turn = interview.turns[span.turn - 1];
        expect(turn?.role, passage.id).toBe('participant');
        expect(turn.text.slice(span.start, span.end), passage.id).toBe(passage.text);
      }
    }
  });

  it('cites only the frozen source passages in its comparison patterns and divergences', () => {
    const { sources, reading } = sample.crossCase;
    const sourceIds = new Set(sources.flatMap((source) => source.passages.map((passage) => passage.id)));
    const citations = [
      ...reading.patterns.flatMap((pattern) => [...pattern.supporting, ...pattern.challenging]),
      ...reading.divergences.flatMap((divergence) => divergence.positions.flatMap((position) => position.passages)),
    ];
    expect(citations.length).toBeGreaterThan(0);
    for (const id of citations) expect(sourceIds).toContain(id);
  });
});
