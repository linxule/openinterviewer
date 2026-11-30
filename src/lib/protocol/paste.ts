// Pasted text split into blocks by code, in source order. No line is reworded,
// reordered or classified: a numbered line stays where it was pasted, and the
// researcher moves anything that belongs elsewhere. Only whitespace around a
// line changes.

const LINE_BREAK = /\r\n|\r|\n/;

/** Consent text: one block per paragraph, a paragraph ending at a blank line. */
export function splitConsent(text: string): string[] {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  const close = () => {
    if (paragraph.length > 0) blocks.push(paragraph.join('\n').trim());
    paragraph = [];
  };
  for (const line of text.split(LINE_BREAK)) {
    if (line.trim() === '') close();
    else paragraph.push(line.trimEnd());
  }
  close();
  return blocks;
}

/** An interview guide: one item per non-blank line. */
export function splitGuide(text: string): string[] {
  return text.split(LINE_BREAK).map((line) => line.trim()).filter((line) => line !== '');
}
