import { csvCell } from '@/lib/csv';

export const DEFINITION_UNAVAILABLE = '(definition unavailable)';

/** CSV record separators AND embedded text newlines are CRLF; JSONL retains exact text. */
export function analysisCsvRow(cells: readonly unknown[]): string {
  return cells.map(cell => {
    // A finite number cannot carry a formula; guarding it would turn -0.5 into text.
    if (typeof cell === 'number' && Number.isFinite(cell)) return `"${String(cell)}"`;
    return csvCell(cell === undefined || cell === null ? '' : String(cell).replace(/\r\n?|\n/g, '\r\n'));
  }).join(',') + '\r\n';
}

export const analysisCsvHeader = (cells: readonly string[]) => '\uFEFF' + analysisCsvRow(cells);
