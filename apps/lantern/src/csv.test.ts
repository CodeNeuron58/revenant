import type { Claimant } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv-parser.test-util';
import { boardCsvRows, exportFilename, guardCell, logCsvRows, printCsv, type BoardCsvNeed } from './csv';
import type { DeliveryEntry } from './deliveries';

const names: Record<string, string> = { 'dev-a': 'Asha', 'dev-b': 'Ben', 'dev-c': '=Cmd' };
const resolve = (id: string): string => names[id] ?? 'Volunteer ' + id;

const asha: Claimant = { claimId: 'c1', deviceId: 'dev-a', at: 1000 };
const ben: Claimant = { claimId: 'c2', deviceId: 'dev-b', at: 2000 };

function need(over: Partial<BoardCsvNeed> & Pick<BoardCsvNeed, 'id' | 'title'>): BoardCsvNeed {
  return { unit: 'units', needed: 5, urgency: 1, claim: { winner: null, conflict: null }, ...over };
}

describe('boardCsvRows', () => {
  const rows = boardCsvRows(
    [
      need({ id: 'n1', title: 'Water', unit: 'litres', needed: -3, urgency: 3 }),
      need({
        id: 'n2',
        title: 'Blankets',
        urgency: 2,
        claim: { winner: asha, conflict: { field: 'courier', winner: asha, claimants: [asha, ben] } },
      }),
      need({ id: 'n3', title: 'Rice', unit: 'kg', urgency: 0, claim: { winner: ben, conflict: null } }),
    ],
    resolve,
  );

  it('starts with the board header', () => {
    expect(rows[0]).toEqual(['title', 'unit', 'urgency', 'needed', 'claimed_by', 'claim_conflict']);
  });

  it('orders active rows by urgency, met rows last, with negative needed printed raw', () => {
    expect(rows.slice(1).map((r) => r[0])).toEqual(['Blankets', 'Rice', 'Water']);
    expect(rows[3]).toEqual(['Water', 'litres', 'critical', "'-3", '', '']);
  });

  it('joins every conflict claimant with "; "', () => {
    expect(rows[1]).toEqual(['Blankets', 'units', 'high', '5', 'Asha', 'Asha; Ben']);
  });

  it('leaves claim_conflict empty beside a filled claimed_by', () => {
    expect(rows[2]).toEqual(['Rice', 'kg', 'low', '5', 'Ben', '']);
  });

  it('guards data cells such as a dangerous display name', () => {
    const r = boardCsvRows([need({ id: 'x', title: 'Soap', claim: { winner: { claimId: 'c', deviceId: 'dev-c', at: 1 }, conflict: null } })], resolve);
    expect(r[1]?.[4]).toBe("'=Cmd");
  });
});

describe('logCsvRows', () => {
  const entries: DeliveryEntry[] = [
    { id: 'e1', at: Date.UTC(2026, 0, 5, 7, 3, 9), by: 'dev-a', value: { needId: 'n1', quantity: 4 } },
    { id: 'e2', at: Date.UTC(2026, 0, 5, 8, 0, 0), by: 'dev-b', value: { needId: 'gone', quantity: 2 } },
  ];
  const rows = logCsvRows(entries, { n1: { title: 'Water', unit: 'litres' } }, resolve);

  it('starts with the log header', () => {
    expect(rows[0]).toEqual(['time', 'need', 'quantity', 'unit', 'delivered_by']);
  });

  it('writes ISO UTC time, newest first, with Unknown need and an empty unit', () => {
    expect(rows[1]).toEqual(['2026-01-05T08:00:00.000Z', 'Unknown need', '2', '', 'Ben']);
    expect(rows[2]).toEqual(['2026-01-05T07:03:09.000Z', 'Water', '4', 'litres', 'Asha']);
  });
});

describe('exportFilename', () => {
  const date = new Date(2026, 0, 5, 7, 3, 9);
  it('uses local calendar fields, 24-hour, zero padded, no seconds', () => {
    expect(exportFilename('board', date)).toBe('lantern-camp-7-board-20260105-0703.csv');
    expect(exportFilename('deliveries', date)).toBe('lantern-camp-7-deliveries-20260105-0703.csv');
    expect(exportFilename('board', new Date(2026, 11, 31, 23, 59))).toBe('lantern-camp-7-board-20261231-2359.csv');
  });
});

describe('printCsv', () => {
  it('prints an empty table as ""', () => {
    expect(printCsv([])).toBe('');
  });

  it('quotes a cell with a comma, quote or newline and doubles inner quotes', () => {
    expect(printCsv([['a', 'say "hi", ok', 'x\ny']])).toBe('a,"say ""hi"", ok","x\ny"\r\n');
  });

  it('ends every row with CRLF and does not guard cells itself', () => {
    expect(printCsv([['=1'], ['b']])).toBe('=1\r\nb\r\n');
  });

  it('round-trips a guarded cell as "\'=1"', () => {
    expect(parseCsv(printCsv([[guardCell('=1')]]))).toEqual([["'=1"]]);
  });
});

describe('parseCsv (test util)', () => {
  it('reads "" as [] and "\\r\\n" as one empty cell', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\r\n')).toEqual([['']]);
  });
});
