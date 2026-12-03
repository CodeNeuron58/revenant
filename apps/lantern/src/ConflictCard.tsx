// Hook-free Conflict_Card: every claimant in record order, the winner marked,
// and the "check with the winner" text (Req 6.5–6.7). NeedCard places it in a
// polite live region.
import type { ConflictCardView } from './claims';

export interface ConflictCardProps {
  readonly needTitle: string;
  readonly card: ConflictCardView;
}

export function ConflictCard({ needTitle, card }: ConflictCardProps) {
  return (
    <div className="conflict-card">
      <p className="conflict-card__heading">
        <strong>{`Claim conflict on ${needTitle}`}</strong>
      </p>
      <ol className="conflict-card__claimants">
        {card.claimants.map((c) => (
          <li key={c.claimId} data-winner={c.isWinner ? 'true' : 'false'}>
            {`${c.name}, ${c.time}${c.isWinner ? ' (winner)' : ''}`}
          </li>
        ))}
      </ol>
      <p className="conflict-card__text">{card.text}</p>
    </div>
  );
}
