// Test-only RFC 4180 CSV_Parser. Imported only by tests, never by app code.
// The name ends in `.test-util.ts`, so Vitest's `src/**/*.test.ts` include
// does not collect it, while tsconfig's `src` include still type-checks it.
//
// Every row must end with CRLF, as `printCsv` writes. '' parses to [].
// Ambiguity: a row with zero cells and a row with one empty cell both print
// as "\r\n"; this parser reads "\r\n" as one row with one empty cell [''].

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let i = 0;
  let atCellStart = true;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (atCellStart && ch === '"') {
      // Quoted cell: read until a lone closing quote.
      i++;
      for (;;) {
        if (i >= text.length) throw new Error('unterminated quoted cell');
        const q = text.charAt(i);
        if (q === '"') {
          if (text.charAt(i + 1) === '"') {
            cell += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        cell += q;
        i++;
      }
      atCellStart = false;
      const next = text.charAt(i);
      if (next !== ',' && next !== '\r') throw new Error(`unexpected ${JSON.stringify(next)} after quoted cell`);
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      atCellStart = true;
      i++;
    } else if (ch === '\r') {
      if (text.charAt(i + 1) !== '\n') throw new Error('bare CR outside a quoted cell');
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      atCellStart = true;
      i += 2;
    } else if (ch === '\n' || ch === '"') {
      throw new Error(`unquoted ${JSON.stringify(ch)} in a cell`);
    } else {
      cell += ch;
      atCellStart = false;
      i++;
    }
  }
  if (row.length > 0 || cell !== '' || !atCellStart) throw new Error('last row does not end with CRLF');
  return rows;
}
