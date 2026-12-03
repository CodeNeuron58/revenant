// Hook-free view of the bare needs list (task 3). App passes plain props.
// Ordering and the full board come later (board-order.ts).

export interface NeedListItem {
  readonly id: string;
  readonly title: string;
  readonly unit: string;
  readonly needed: number;
  readonly urgency: number;
}

export interface NeedsListProps {
  readonly ready: boolean;
  readonly needs: readonly NeedListItem[];
}

export const OPENING_TEXT = "Opening this device's copy\u2026";

export function NeedsList({ ready, needs }: NeedsListProps) {
  return (
    <section aria-label="Needs board">
      {ready ? (
        <ul>
          {needs.map((n) => (
            <li key={n.id} data-need-id={n.id}>
              {`${n.title}: ${n.needed} ${n.unit} (urgency ${n.urgency})`}
            </li>
          ))}
        </ul>
      ) : (
        <p>{OPENING_TEXT}</p>
      )}
    </section>
  );
}
