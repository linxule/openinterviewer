import { describe, expect, it } from 'vitest';
import {
  analysisCsvHeader,
  analysisCsvRow,
  DEFINITION_UNAVAILABLE,
} from '@/lib/export/analysisFiles';

// Parse quoted multiline CSV, as an importing spreadsheet would (no formula evaluation).
function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const text = csv.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === ',') { row.push(cell); cell = ''; }
    else if (!quoted && ch === '\r' && text[i + 1] === '\n') {
      row.push(cell); rows.push(row); row = []; i++;
      cell = '';
    } else cell += ch;
  }
  return rows;
}

describe('CSV export cell and row builders', () => {
  it('guards every CSV cell including headers; quotes commas, quotes, CJK and CRLF with a UTF-8 BOM', () => {
    const cells = ['=calc', ' +calc', '-1', '@fn', '\tfoo', '\nbar', '研究,"引文"'];
    const csv = analysisCsvHeader(cells) + analysisCsvRow(cells);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect([...new TextEncoder().encode(csv).slice(0, 3)]).toEqual([239, 187, 191]);
    expect(csv.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const parsed = parseCsv(csv);
    expect(parsed[0]).toEqual(parsed[1]);
    expect(parsed[0]).toEqual(["'=calc", "' +calc", "'-1", "'@fn", "'\tfoo", "'\r\nbar", '研究,"引文"']);
    expect(analysisCsvRow([-0.5, 12, '-0.5'])).toBe(`"-0.5","12","'-0.5"\r\n`);
    expect(analysisCsvRow([null, undefined])).toBe(`"",""\r\n`);
    expect(DEFINITION_UNAVAILABLE).toBe('(definition unavailable)');
  });
});
