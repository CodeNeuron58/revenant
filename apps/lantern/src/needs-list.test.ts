// Walks the NeedsList element tree without a DOM, the way the kit's
// spirit-meter.test.ts walks SpiritMeterView (Req 2.2).
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { NeedsList, OPENING_TEXT, type NeedListItem } from './NeedsList';

type Props = Record<string, unknown> & { children?: ReactNode };
interface Host {
  type: string;
  props: Props;
}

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

const NEEDS: NeedListItem[] = [
  { id: 'a', title: 'Drinking water', unit: 'litres', needed: 200, urgency: 3 },
  { id: 'b', title: 'Rope', unit: 'metres', needed: 30, urgency: 0 },
];

describe('NeedsList', () => {
  it('shows the opening text and no list until ready', () => {
    const nodes = hosts(createElement(NeedsList, { ready: false, needs: NEEDS }));
    expect(OPENING_TEXT).toBe("Opening this device's copy…");
    expect(nodes.some((n) => text(n.props.children) === OPENING_TEXT)).toBe(true);
    expect(nodes.some((n) => n.type === 'li')).toBe(false);
  });

  it('shows a bare list of the needs once ready', () => {
    const nodes = hosts(createElement(NeedsList, { ready: true, needs: NEEDS }));
    expect(nodes.some((n) => text(n.props.children) === OPENING_TEXT)).toBe(false);
    const items = nodes.filter((n) => n.type === 'li');
    expect(items.map((n) => n.props['data-need-id'])).toEqual(['a', 'b']);
    expect(text(items[0]?.props.children)).toContain('Drinking water');
    expect(text(items[0]?.props.children)).toContain('200 litres');
    expect(text(items[1]?.props.children)).toContain('Rope');
  });
});
