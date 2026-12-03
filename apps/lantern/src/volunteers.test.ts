import type { LogEntry } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { resolveDisplayName } from './volunteers';

const e = (id: string, at: number, by: string, name: unknown): LogEntry =>
  ({ id, at, by, value: { name } }) as LogEntry;

describe('resolveDisplayName', () => {
  it('picks the latest entry for the device', () => {
    const log = [e('1', 10, 'dev-a', 'Old'), e('2', 20, 'dev-a', 'New'), e('3', 30, 'dev-b', 'Other')];
    expect(resolveDisplayName(log, 'dev-a')).toBe('New');
  });

  it('breaks a tie on at by the greatest id', () => {
    const log = [e('b', 10, 'dev-a', 'B'), e('a', 10, 'dev-a', 'A')];
    expect(resolveDisplayName(log, 'dev-a')).toBe('B');
  });

  it('returns the stored name without trimming', () => {
    expect(resolveDisplayName([e('1', 1, 'dev-a', '  Asha ')], 'dev-a')).toBe('  Asha ');
  });

  it('falls back to "Volunteer" plus the first 4 characters', () => {
    expect(resolveDisplayName([], 'abcdef')).toBe('Volunteer abcd');
    expect(resolveDisplayName([], 'ab')).toBe('Volunteer ab');
    expect(resolveDisplayName([e('1', 1, 'abcdef', 42)], 'abcdef')).toBe('Volunteer abcd');
  });
});
