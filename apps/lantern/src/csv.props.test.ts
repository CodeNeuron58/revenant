import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv-parser.test-util';
import { guardCell, printCsv } from './csv';

// Fixed seeds so any failure replays (testing steering).
const P14 = { seed: 0x0c5714, numRuns: 200 } as const;
const P15 = { seed: 0x0c5715, numRuns: 200 } as const;

const DANGEROUS = ['=', '+', '-', '@', '\t', '\r'] as const;

// Characters that matter for CSV: dangerous first chars, quoting triggers,
// the guard's own quote, and plain letters.
const csvChar = fc.constantFrom(...DANGEROUS, ',', '"', '\n', "'", ' ', 'a', 'b', 'Z', '1', 'é', '😀');
const biasedString = fc.oneof(
  fc.array(csvChar, { maxLength: 8 }).map((cs) => cs.join('')),
  fc.string({ maxLength: 8 }),
);

// About half the generated cells start with a dangerous character.
const cellForGuard = fc.oneof(
  fc.tuple(fc.constantFrom(...DANGEROUS), biasedString).map(([c, rest]) => c + rest),
  biasedString,
);

describe('Feature: lantern, Property 14: CSV formula-injection guard', () => {
  /** **Validates: Requirements 8.7** */
  it("prefixes ' exactly when the first char is = + - @ tab or CR, else leaves the cell unchanged", () => {
    fc.assert(
      fc.property(cellForGuard, (cell) => {
        const dangerous = cell.length > 0 && (DANGEROUS as readonly string[]).includes(cell[0] as string);
        expect(guardCell(cell)).toBe(dangerous ? "'" + cell : cell);
      }),
      P14,
    );
  });
});

// Rows have at least one cell so the round trip is exact ("\r\n" reads as [""]).
const table = fc.array(fc.array(biasedString, { minLength: 1, maxLength: 5 }), { maxLength: 6 });

describe('Feature: lantern, Property 15: CSV print/parse round-trip', () => {
  /** **Validates: Requirements 8.6, 8.8** */
  it('parses printCsv output back to the table, quoting special cells and ending rows with CRLF', () => {
    fc.assert(
      fc.property(table, (t) => {
        const text = printCsv(t);
        expect(parseCsv(text)).toEqual(t);
        // Rebuild the expected text cell by cell: special cells quoted with
        // doubled inner quotes, every row (including the last) ending CRLF.
        let expected = '';
        for (const row of t) {
          const cells = row.map((cell) => {
            if (/[",\r\n]/.test(cell)) return '"' + cell.split('"').join('""') + '"';
            return cell;
          });
          expected += cells.join(',') + '\r\n';
        }
        expect(text).toBe(expected);
        if (t.length > 0) expect(text.endsWith('\r\n')).toBe(true);
        else expect(text).toBe('');
      }),
      P15,
    );
  });
});
