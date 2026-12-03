// Builds the two CSV exports from local values and downloads them through a
// Blob object URL (Req 8.1, 8.4, 8.9). No fetch and no socket.
import type { ResolveName } from './claims';
import { boardCsvRows, exportFilename, logCsvRows, printCsv, type BoardCsvNeed } from './csv';
import type { DeliveryEntry, NeedLabel } from './deliveries';

export interface CsvFile {
  readonly filename: string;
  readonly text: string;
}

export function boardExport(needs: readonly BoardCsvNeed[], resolve: ResolveName, date: Date): CsvFile {
  return { filename: exportFilename('board', date), text: printCsv(boardCsvRows(needs, resolve)) };
}

export function logExport(
  entries: readonly DeliveryEntry[],
  needs: Readonly<Record<string, NeedLabel>>,
  resolve: ResolveName,
  date: Date,
): CsvFile {
  return { filename: exportFilename('deliveries', date), text: printCsv(logCsvRows(entries, needs, resolve)) };
}

/** Saves `file` on the device with a temporary anchor. Browser only; not unit-tested. */
export function downloadCsv(file: CsvFile): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    // Revoke after the click has been handled, so the download can start.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
