// CSV_Printer and the Board_Export / Log_Export row builders (Req 8.1–8.8).
// Pure: the caller passes local state, display names through `resolve`, and
// the export date. Nothing here touches the network or a document.
import { orderBoard, urgencyLabel, type BoardNeed, type UrgencyLevel } from './board-order';
import type { ResolveName, StoredClaim } from './claims';
import { deliveryRow, orderDeliveries, type DeliveryEntry, type NeedLabel } from './deliveries';

const DANGEROUS_FIRST = new Set(['=', '+', '-', '@', '\t', '\r']);

/**
 * Formula-injection guard (Req 8.7): prefixes one `'` when the cell starts
 * with `=`, `+`, `-`, `@`, a tab or a carriage return. Every other string,
 * including '', is returned unchanged. Runs before `printCsv`.
 */
export function guardCell(cell: string): string {
  return cell.length > 0 && DANGEROUS_FIRST.has(cell.charAt(0)) ? "'" + cell : cell;
}

const NEEDS_QUOTES = /[",\r\n]/;

function printCell(cell: string): string {
  return NEEDS_QUOTES.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell;
}

/**
 * RFC 4180 printer (Req 8.6). Quotes a cell holding a comma, double quote,
 * CR or LF and doubles each inner quote; every row ends with CRLF. It never
 * applies the formula guard. An empty table prints ''.
 */
export function printCsv(table: readonly (readonly string[])[]): string {
  let out = '';
  for (const row of table) out += row.map(printCell).join(',') + '\r\n';
  return out;
}

export const BOARD_HEADER = ['title', 'unit', 'urgency', 'needed', 'claimed_by', 'claim_conflict'] as const;
export const LOG_HEADER = ['time', 'need', 'quantity', 'unit', 'delivered_by'] as const;

/** A Need as App holds it for the board: the NeedRow shape in design.md. */
export interface BoardCsvNeed extends BoardNeed {
  readonly unit: string;
  readonly urgency: UrgencyLevel;
  readonly claim: StoredClaim;
}

/**
 * Board_Export rows (Req 8.2, 8.3): the header, then one row per Need in
 * board order with Met rows last. The header is a constant and is not
 * guarded; every data cell goes through `guardCell`.
 */
export function boardCsvRows(needs: readonly BoardCsvNeed[], resolve: ResolveName): string[][] {
  const { active, met } = orderBoard(needs);
  const rows: string[][] = [[...BOARD_HEADER]];
  for (const need of [...active, ...met]) {
    const winner = need.claim.winner;
    const conflict = need.claim.conflict;
    rows.push(
      [
        need.title,
        need.unit,
        urgencyLabel(need.urgency),
        String(need.needed),
        winner === null ? '' : resolve(winner.deviceId),
        conflict === null ? '' : conflict.claimants.map((c) => resolve(c.deviceId)).join('; '),
      ].map(guardCell),
    );
  }
  return rows;
}

const isoTime = (at: number): string => new Date(at).toISOString();

/**
 * Log_Export rows (Req 8.4, 8.5): the header, then one row per delivery in
 * Delivery_Log display order, with an ISO 8601 UTC time. The header is not
 * guarded; every data cell goes through `guardCell`.
 */
export function logCsvRows(
  entries: readonly DeliveryEntry[],
  needs: Readonly<Record<string, NeedLabel>>,
  resolve: ResolveName,
): string[][] {
  const rows: string[][] = [[...LOG_HEADER]];
  for (const entry of orderDeliveries(entries)) {
    const row = deliveryRow(entry, needs, resolve, isoTime);
    rows.push([row.time, row.title, String(row.quantity), row.unit, row.name].map(guardCell));
  }
  return rows;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** `lantern-camp-7-<kind>-YYYYMMDD-HHmm.csv` from the date's local fields (Req 8.1, 8.4). */
export function exportFilename(kind: 'board' | 'deliveries', date: Date): string {
  const stamp =
    String(date.getFullYear()).padStart(4, '0') +
    pad2(date.getMonth() + 1) +
    pad2(date.getDate()) +
    '-' +
    pad2(date.getHours()) +
    pad2(date.getMinutes());
  return `lantern-camp-7-${kind}-${stamp}.csv`;
}
