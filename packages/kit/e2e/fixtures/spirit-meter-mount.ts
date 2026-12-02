// Mounts the kit's Spirit Meter markup for a doc on a fixture page.
// No DOM renderer (react-dom) is a dependency of the kit, so this walks the
// element tree of `SpiritMeterView`, the hook-free presentation component that
// `<SpiritMeter>` renders, and builds real DOM from it. It does what
// `<SpiritMeter>` does: `describeStatus` on the current Sync_Status in the
// local clock time, re-rendered when the status changes. Renders are
// coalesced to one per microtask, as a React renderer batches updates.
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { RevenantDoc, SchemaInput } from '../../src/index';
import { describeStatus } from '../../src/spirit-meter/describe-status';
import { SpiritMeterView } from '../../src/spirit-meter/SpiritMeter';
import '../../src/spirit-meter/spirit-meter.css';

type Props = Record<string, unknown> & { children?: ReactNode };
const SVG_NS = 'http://www.w3.org/2000/svg';

function toDom(node: ReactNode, svg: boolean): Node[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [document.createTextNode(String(node))];
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => toDom(n, svg));
  if (!isValidElement(node)) throw new Error('Spirit Meter mount: unsupported node');
  const el = node as ReactElement<Props>;
  // Function components in the view use no hooks, so calling them is valid.
  if (typeof el.type === 'function') return toDom((el.type as (p: Props) => ReactNode)(el.props), svg);
  if (typeof el.type !== 'string') throw new Error('Spirit Meter mount: unsupported element type');
  const inSvg = svg || el.type === 'svg';
  const out = inSvg ? document.createElementNS(SVG_NS, el.type) : document.createElement(el.type);
  for (const [key, value] of Object.entries(el.props)) {
    if (key === 'children' || value === undefined || value === null || value === false) continue;
    out.setAttribute(key === 'className' ? 'class' : key, String(value));
  }
  out.append(...toDom(el.props.children, inSvg));
  return [out];
}

/** Renders the Spirit Meter of `doc` into `host` until the returned function is called. */
export function mountSpiritMeter<S extends SchemaInput>(doc: RevenantDoc<S>, host: Element): () => void {
  let queued = false;
  let live = true;
  const render = (): void => {
    queued = false;
    if (!live) return;
    const now = Date.now();
    const description = describeStatus(doc.syncStatus(), now, {
      utcOffsetMinutes: -new Date(now).getTimezoneOffset(),
    });
    host.replaceChildren(...toDom(createElement(SpiritMeterView, { description }), false));
  };
  render();
  const off = doc.onSyncStatus(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(render);
  });
  return () => {
    live = false;
    off();
    host.replaceChildren();
  };
}
