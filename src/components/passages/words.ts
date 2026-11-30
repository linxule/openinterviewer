// The words of one answer, as the places a passage can start and end. Offsets
// are UTF-16 code units into the stored turn text, so a chosen range is a
// `Span`'s `start` and `end` as it stands and a repeated phrase is the
// occurrence that was chosen.

/** One word with the punctuation written against it. */
export interface Unit {
  start: number;
  end: number;
}

/** A run of chosen words, both ends included. */
export interface Chosen {
  from: number;
  to: number;
}

// Scripts written without spaces between words: a run of them is split by the platform's word rules.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

function splitUnspaced(run: string, offset: number): Unit[] {
  if (typeof Intl.Segmenter !== 'function') {
    // No word rules here: every character is a place a passage can start or end.
    const found: Unit[] = [];
    let at = offset;
    for (const character of run) {
      found.push({ start: at, end: at + character.length });
      at += character.length;
    }
    return found;
  }
  const found: Unit[] = [];
  let lead: number | null = null;
  for (const segment of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(run)) {
    const start = offset + segment.index;
    const end = start + segment.segment.length;
    if (segment.isWordLike) {
      found.push({ start: lead ?? start, end });
      lead = null;
    } else if (found.length > 0 && lead === null) {
      found[found.length - 1].end = end;
    } else {
      lead ??= start;
    }
  }
  if (lead !== null) found.push({ start: lead, end: offset + run.length });
  return found;
}

/** The answer's words in order. Whitespace belongs to no word. */
export function units(text: string): Unit[] {
  const found: Unit[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    if (UNSPACED.test(match[0])) found.push(...splitUnspaced(match[0], match.index));
    else found.push({ start: match.index, end: match.index + match[0].length });
  }
  return found;
}

/** The offsets of a chosen run of words: from the first one's start to the last one's end. */
export function chosenSpan(all: readonly Unit[], chosen: Chosen): { start: number; end: number } {
  return { start: all[chosen.from].start, end: all[chosen.to].end };
}

/** The whole words a range of offsets touches, or null when it touches none. */
export function nearestUnits(all: readonly Unit[], start: number, end: number): Chosen | null {
  const from = all.findIndex((unit) => unit.end > start);
  const to = all.findLastIndex((unit) => unit.start < end);
  return from === -1 || to === -1 || from > to ? null : { from, to };
}

const ENDS_SENTENCE = /[.!?。！？…][)"'’”」』]*$/u;

function startsSentence(text: string, all: readonly Unit[], index: number): boolean {
  if (index === 0) return true;
  const before = all[index - 1];
  return ENDS_SENTENCE.test(text.slice(before.start, before.end)) || text.slice(before.end, all[index].start).includes('\n');
}

/** The first word of the sentence that word `index` is in. */
export function sentenceStart(text: string, all: readonly Unit[], index: number): number {
  let at = index;
  while (!startsSentence(text, all, at)) at -= 1;
  return at;
}

/** The last word of the sentence that word `index` is in. */
export function sentenceEnd(text: string, all: readonly Unit[], index: number): number {
  let at = index;
  while (at < all.length - 1 && !startsSentence(text, all, at + 1)) at += 1;
  return at;
}
