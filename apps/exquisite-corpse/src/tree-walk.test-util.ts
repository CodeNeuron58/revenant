// Test-only React element walker, a copy of Lantern's (apps never import from
// each other): expands function components by calling them as plain functions
// and collects host elements in tree order. A hook call inside a view would
// throw here, because no renderer is active. The kit's SpiritMeter calls hooks,
// so it is kept as a leaf with type 'SpiritMeter' and never called.
import { SpiritMeter } from '@revenant/kit';
import { isValidElement, type ReactElement, type ReactNode } from 'react';

export type Props = Record<string, unknown> & { children?: ReactNode };

export interface Host {
  readonly type: string;
  readonly props: Props;
}

export function hosts(node: ReactNode): Host[] {
  if (Array.isArray(node)) return node.flatMap(hosts);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Props>;
  if (el.type === SpiritMeter) return [{ type: 'SpiritMeter', props: el.props }];
  if (typeof el.type === 'function') return hosts((el.type as (p: Props) => ReactNode)(el.props));
  if (typeof el.type !== 'string') return hosts(el.props.children); // Fragment and friends
  return [{ type: el.type, props: el.props }, ...hosts(el.props.children)];
}

/** Concatenated text of a node, expanding function components. */
export function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (!isValidElement(node)) return '';
  const el = node as ReactElement<Props>;
  if (el.type === SpiritMeter) return '';
  if (typeof el.type === 'function') return text((el.type as (p: Props) => ReactNode)(el.props));
  return text(el.props.children);
}

export const isControl = (h: Host): boolean => h.type === 'button' || h.type === 'input' || h.type === 'select';

/** aria-label, else the text of the `label` whose htmlFor is the control's id, else the button text. */
export function accessibleName(control: Host, all: readonly Host[]): string {
  const aria = control.props['aria-label'];
  if (typeof aria === 'string') return aria;
  const id = control.props.id;
  if (typeof id === 'string') {
    const label = all.find((h) => h.type === 'label' && h.props.htmlFor === id);
    if (label !== undefined) return text(label.props.children);
  }
  return control.type === 'button' ? text(control.props.children) : '';
}

/** The host elements inside the first host matching `pick` (excluding it). */
export function inside(node: ReactNode, pick: (h: Host) => boolean): Host[] {
  const found = hosts(node).find(pick);
  return found === undefined ? [] : hosts(found.props.children);
}
