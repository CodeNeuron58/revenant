// Display_Name resolution over the Volunteer_Log (Req 5.3–5.5).
import type { LogEntry } from '@revenant/kit';

/** The Display_Name for a Device_Id with no usable Volunteer_Log entry (Req 5.4). */
export function fallbackName(deviceId: string): string {
  return 'Volunteer ' + deviceId.slice(0, 4);
}

/** True when `a` beats `b`: greater `at`, then greater `id` under UTF-16 code-unit order. */
function later(a: LogEntry, b: LogEntry): boolean {
  if (a.at !== b.at) return a.at > b.at;
  return b.id < a.id;
}

function nameOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const name = (value as { name?: unknown }).name;
  return typeof name === 'string' ? name : null;
}

/**
 * The Display_Name of `deviceId`: the stored `name` of its entry with the
 * greatest `at`, ties broken by the greatest id. Falls back to
 * "Volunteer " + the first 4 characters of the id. Independent of entry
 * order; never mutates `log`.
 */
export function resolveDisplayName(log: ReadonlyArray<LogEntry>, deviceId: string): string {
  let best: LogEntry | null = null;
  for (const entry of log) {
    if (entry.by !== deviceId) continue;
    if (best === null || later(entry, best)) best = entry;
  }
  const name = best === null ? null : nameOf(best.value);
  return name ?? fallbackName(deviceId);
}
