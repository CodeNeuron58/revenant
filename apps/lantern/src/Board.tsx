// Hook-free Needs_Board: the opening text until the doc is ready, then the
// active Needs in board order and the Met_Section (Req 2.2, 3.1, 3.2).
import { orderBoard } from './board-order';
import type { FormatTime, ResolveName } from './claims';
import { MetSection } from './MetSection';
import { NeedCard, type NeedHandlers } from './NeedCard';
import type { BoardNeedRow } from './screen-model';

export const OPENING_TEXT = "Opening this device's copy\u2026";

export interface BoardProps {
  readonly ready: boolean;
  readonly needs: readonly BoardNeedRow[];
  readonly resolve: ResolveName;
  readonly formatTime: FormatTime;
  /** Per Need id: "Already claimed by <name>" after a failed claim. */
  readonly claimNotes: Readonly<Record<string, string>>;
  /** Per Need id: the delivery quantity text. */
  readonly deliveryDrafts: Readonly<Record<string, string>>;
  /** Per Need id: the delivery validation message. */
  readonly deliveryErrors: Readonly<Record<string, string>>;
  readonly handlers: NeedHandlers;
}

function lookup(map: Readonly<Record<string, string>>, id: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : undefined;
}

export function Board(props: BoardProps) {
  const { ready, needs, resolve, formatTime, claimNotes, deliveryDrafts, deliveryErrors, handlers } = props;
  if (!ready) {
    return (
      <section className="board" aria-labelledby="board-heading">
        <h2 id="board-heading">Needs</h2>
        <p className="board__opening">{OPENING_TEXT}</p>
      </section>
    );
  }
  const { active, met } = orderBoard(needs);
  const card = (need: BoardNeedRow) => (
    <NeedCard
      key={need.id}
      need={need}
      resolve={resolve}
      formatTime={formatTime}
      claimNote={lookup(claimNotes, need.id) ?? null}
      deliveryDraft={lookup(deliveryDrafts, need.id) ?? ''}
      deliveryError={lookup(deliveryErrors, need.id) ?? null}
      handlers={handlers}
    />
  );
  return (
    <section className="board" aria-labelledby="board-heading">
      <h2 id="board-heading">Needs</h2>
      {active.length === 0 ? <p>Every need is met.</p> : <ul className="board__active">{active.map(card)}</ul>}
      <MetSection count={met.length}>{met.map(card)}</MetSection>
    </section>
  );
}
