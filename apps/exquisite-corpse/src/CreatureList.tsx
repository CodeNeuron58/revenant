// Creatures not yet revealed, plus "Start a new creature" (design.md, views table; Req 4.1, 7.6). Hook-free.
import type { CreatureSummary } from './creature-model';
import { PARTS } from './parts';
import { statusText } from './PlayArea';
import { TOUCH_TARGET } from './touch-target';

export interface CreatureListProps {
  readonly items: readonly CreatureSummary[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onStart: () => void;
}

/** For example "head: done, torso: in progress, legs: free". */
export function partStatusLine(item: CreatureSummary): string {
  return PARTS.map((p) => `${p}: ${statusText(item.parts[p])}`).join(', ');
}

export function CreatureList({ items, selectedId, onSelect, onStart }: CreatureListProps) {
  return (
    <section aria-labelledby="list-heading" className="creature-list">
      <h2 id="list-heading">Creatures in progress</h2>
      <button type="button" style={TOUCH_TARGET} onClick={onStart}>
        Start a new creature
      </button>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              style={TOUCH_TARGET}
              aria-pressed={item.id === selectedId}
              data-creature-id={item.id}
              onClick={() => onSelect(item.id)}
            >
              {`${item.title} (${partStatusLine(item)})`}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
