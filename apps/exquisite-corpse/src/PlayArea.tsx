// The selected Creature: title, one row per Part, and the reveal
// (design.md, views table; Req 4.2-4.6, 5.1, 5.6, 6.1, 7.1-7.5). Hook-free.
import { ConflictCard } from './ConflictCard';
import { CreatureCanvas } from './CreatureCanvas';
import type { PartView, PartStatus, PlayView } from './creature-model';
import type { Gesture } from './gesture';
import { PartCanvas, type PenCallbacks } from './PartCanvas';
import type { Part } from './parts';
import { TOUCH_TARGET } from './touch-target';

export interface PlayHandlers extends PenCallbacks {
  readonly onTitleDraft: (value: string) => void;
  readonly onSaveTitle: () => void;
  readonly onClaim: (part: Part) => void;
  readonly onDone: (part: Part) => void;
}

export interface PlayDrafts {
  readonly titleDraft: string;
  readonly notes: Readonly<Partial<Record<Part, string>>>;
  readonly draft: Gesture | null;
}

export interface PlayAreaProps extends PlayDrafts {
  readonly view: PlayView | null;
  readonly handlers: PlayHandlers;
}

const STATUS_TEXT: Readonly<Record<PartStatus, string>> = {
  free: 'free',
  claimed: 'claimed',
  'in-progress': 'in progress',
  done: 'done',
};

export function statusText(status: PartStatus): string {
  return STATUS_TEXT[status];
}

function strokeCountText(n: number): string {
  return n === 1 ? '1 stroke' : `${n} strokes`;
}

interface PartRowProps {
  readonly pv: PartView;
  readonly revealed: boolean;
  readonly note: string | undefined;
  readonly draft: Gesture | null;
  readonly handlers: PlayHandlers;
}

function PartRow({ pv, revealed, note, draft, handlers }: PartRowProps) {
  const { part } = pv;
  return (
    <li
      className="part-row"
      data-part={part}
      data-status={pv.status}
      data-done={String(pv.status === 'done')}
      data-artist-id={pv.artistId ?? ''}
    >
      <h3>{part}</h3>
      <p>
        {statusText(pv.status)}
        {pv.artistLabel !== null && ` · artist: ${pv.artistLabel}`}
        {` · ${strokeCountText(pv.strokeCount)}`}
      </p>
      {pv.canClaim && (
        <button type="button" style={TOUCH_TARGET} onClick={() => handlers.onClaim(part)}>
          Claim {part}
        </button>
      )}
      {note !== undefined && <p className="note">{note}</p>}
      <ConflictCard card={pv.conflict} />
      {!revealed && pv.strokes !== null && (
        <PartCanvas
          part={part}
          strokes={pv.strokes}
          neckStrip={pv.neckStrip}
          draft={draft !== null && draft.part === part ? draft.points : null}
          canDraw={pv.canDraw}
          onPenDown={handlers.onPenDown}
          onPenMove={handlers.onPenMove}
          onPenUp={handlers.onPenUp}
          onPenCancel={handlers.onPenCancel}
        />
      )}
      {pv.canDone && (
        <button type="button" style={TOUCH_TARGET} onClick={() => handlers.onDone(part)}>
          Done with {part}
        </button>
      )}
    </li>
  );
}

export function PlayArea({ view, titleDraft, notes, draft, handlers }: PlayAreaProps) {
  if (view === null) {
    return (
      <section aria-labelledby="play-heading" className="play-area">
        <h2 id="play-heading">Play</h2>
        <p>Pick a creature or start a new one.</p>
      </section>
    );
  }
  return (
    <section aria-labelledby="play-heading" className="play-area" data-creature-id={view.id}>
      <h2 id="play-heading">{view.title}</h2>
      <form
        className="title-form"
        onSubmit={(e) => {
          e.preventDefault();
          handlers.onSaveTitle();
        }}
      >
        <label htmlFor="creature-title">Creature title</label>
        <input
          id="creature-title"
          type="text"
          style={TOUCH_TARGET}
          value={titleDraft}
          placeholder={view.title}
          onChange={(e) => handlers.onTitleDraft(e.currentTarget.value)}
        />
        <button type="submit" style={TOUCH_TARGET}>
          Save title
        </button>
      </form>
      <ul className="part-rows">
        {view.parts.map((pv) => (
          <PartRow
            key={pv.part}
            pv={pv}
            revealed={view.revealed}
            note={notes[pv.part]}
            draft={draft}
            handlers={handlers}
          />
        ))}
      </ul>
      {view.reveal !== null && <CreatureCanvas title={view.title} reveal={view.reveal} />}
    </section>
  );
}
