// Hook-free Met_Section: Needs whose Needed_Quantity is 0 or less, below the
// active Needs (Req 3.2). The cards keep their Conflict_Cards (Req 6.8).
import type { ReactNode } from 'react';

export interface MetSectionProps {
  readonly count: number;
  /** The NeedCard elements, already in board order. */
  readonly children?: ReactNode;
}

export function MetSection({ count, children }: MetSectionProps) {
  return (
    <section className="met-section" aria-labelledby="met-heading">
      <h2 id="met-heading">Met</h2>
      {count === 0 ? <p>No met needs yet.</p> : <ul className="met-section__list">{children}</ul>}
    </section>
  );
}
