// Shared Markdown escaping and quoting for exported study and project files.

export const TRANSCRIPTS_MARKDOWN_CONTENT_TYPE = 'text/markdown; charset=utf-8';

/** One line of inline text: no line breaks, Markdown and HTML syntax escaped. */
export function escapeMarkdownInline(value: string): string {
  return value
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .replace(/[\\`*_[\]<>#|~]/g, (character) => `\\${character}`)
    .trim();
}

/** Free text as a blockquote; every line, including blank ones, starts with `>`. */
export function quoteBlock(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
    .join('\n');
}
