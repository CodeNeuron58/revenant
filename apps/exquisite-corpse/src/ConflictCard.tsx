// Visible record of a contested Part claim (design.md, views table; Req 4.6, 5.6). Hook-free.
import type { ConflictCardView } from './creature-model';

export interface ConflictCardProps {
  readonly card: ConflictCardView | null;
}

export function ConflictCard({ card }: ConflictCardProps) {
  if (card === null) return null;
  return (
    <section role="status" className="conflict-card" aria-label={`Claim conflict on the ${card.part}`}>
      <p>More than one device claimed the {card.part}:</p>
      <ul>
        {card.claimants.map((c, i) => (
          <li key={`${i}-${c.id}`} data-claimant-id={c.id}>
            {c.won ? c.label + ' (won)' : c.label}
          </li>
        ))}
      </ul>
      <p>{card.hiddenText}</p>
    </section>
  );
}
