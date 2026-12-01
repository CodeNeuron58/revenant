// Markup rules for SpiritMeterView (Req 7.3-7.7) and the reduced-motion rule
// for spirit-meter.css (Req 7.8). No DOM renderer is installed, so the view's
// element tree is walked directly; it uses no hooks, so calling the function
// components is valid.
import { readFileSync } from 'node:fs';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { SyncStatus } from '../sync-status';
import { describeStatus } from './describe-status';
import { SpiritMeterView } from './SpiritMeter';

type Props = Record<string, unknown> & { children?: ReactNode };
interface Host {
  type: string;
  props: Props;
}

/** Expands function components and returns every host element in tree order. */
function hosts(node: ReactNode): Host[] {
  if (Array.isArray(node)) return node.flatMap(hosts);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Props>;
  if (typeof el.type === 'function') return hosts((el.type as (p: Props) => ReactNode)(el.props));
  return [{ type: el.type as string, props: el.props }, ...hosts(el.props.children)];
}

function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (isValidElement(node)) return text((node.props as Props).children);
  return '';
}

const BASE: SyncStatus = { connection: 'offline', unsentCount: 3, lastSyncAt: null, storageFailure: null };

function view(patch: Partial<SyncStatus> = {}): Host[] {
  return hosts(createElement(SpiritMeterView, { description: describeStatus({ ...BASE, ...patch }, 0) }));
}

describe('SpiritMeterView', () => {
  it('is an inline, non-interactive div with visible state, count and last sync', () => {
    const nodes = view();
    expect(nodes[0]?.type).toBe('div');
    expect(nodes[0]?.props['data-tone']).toBe('warn');
    for (const n of nodes) {
      expect(n.props).not.toHaveProperty('tabIndex');
      expect(n.props).not.toHaveProperty('role');
      expect(n.props).not.toHaveProperty('onClick');
      expect(['button', 'a', 'input', 'dialog']).not.toContain(n.type);
      expect(String(n.props.className ?? '')).not.toMatch(/spinner|modal|overlay/);
    }
    const visible = nodes.filter((n) => n.type === 'span' && n.props.className !== 'rv-visually-hidden').map((n) => text(n.props.children));
    expect(visible).toEqual(['Offline', '3 unsent', 'Never synced']);
  });

  it('hides the icon from assistive tech', () => {
    const svg = view().find((n) => n.type === 'svg');
    expect(svg?.props['aria-hidden']).toBe('true');
    expect(svg?.props.focusable).toBe('false');
  });

  it('announces only the state label, and does not speak the state twice', () => {
    const nodes = view({ connection: 'online', unsentCount: 42 });
    const live = nodes.filter((n) => n.props['aria-live'] !== undefined);
    expect(live).toHaveLength(1);
    expect(live[0]?.props['aria-live']).toBe('polite');
    expect(live[0]?.props.className).toBe('rv-visually-hidden');
    expect(text(live[0]?.props.children)).toBe('Online');
    const state = nodes.find((n) => n.props.className === 'rv-spirit-meter__state');
    expect(state?.props['aria-hidden']).toBe('true');
  });

  it('shows the storage badge only while storage fails, beside the state and count', () => {
    expect(view().some((n) => n.props.className === 'rv-spirit-meter__storage')).toBe(false);
    const nodes = view({ storageFailure: { kind: 'save', message: 'quota' } });
    const badge = nodes.find((n) => n.props.className === 'rv-spirit-meter__storage');
    expect(text(badge?.props.children)).toBe('Not saving on this device');
    const texts = nodes.map((n) => text(n.props.children));
    expect(texts).toContain('Offline');
    expect(texts).toContain('3 unsent');
  });
});

describe('spirit-meter.css', () => {
  it('uses animations and keyframes only inside the no-preference reduced-motion query', () => {
    const css = readFileSync(new URL('./spirit-meter.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const marker = '@media (prefers-reduced-motion: no-preference)';
    const start = css.indexOf(marker);
    expect(start).toBeGreaterThanOrEqual(0);
    // Find the end of the media block by brace matching.
    let depth = 0;
    let end = -1;
    for (let i = css.indexOf('{', start); i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    const inside = css.slice(start, end + 1);
    const outside = css.slice(0, start) + css.slice(end + 1);
    expect(outside).not.toMatch(/animation|@keyframes/);
    expect(inside).toMatch(/@keyframes flicker/);
    expect(inside).toMatch(/@keyframes drift/);
    expect(inside).toMatch(/animation:\s*flicker/);
    expect(inside).toMatch(/animation:\s*drift/);
  });
});
