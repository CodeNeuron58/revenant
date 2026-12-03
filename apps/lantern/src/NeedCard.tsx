// Hook-free card for one Need (Req 3.4, 3.5, 3.9, 4.1, 4.4, 4.5, 6.1–6.5,
// 6.8, 6.10, 7.1, 11.2, 11.3). Every control's accessible name includes the
// Need title. Step buttons are disabled only by `stepEnabled`, never by the
// connection state.
import { offeredUrgencies, urgencyLabel, type UrgencyLevel } from './board-order';
import { CLAIM_LABEL, claimView, conflictCard, type FormatTime, type ResolveName } from './claims';
import { ConflictCard } from './ConflictCard';
import { overByText, quantityDisplay, QUANTITY_STEPS, stepEnabled, type QuantityStep } from './quantity';
import type { BoardNeedRow } from './screen-model';
import { TOUCH_TARGET } from './touch-target';

export interface NeedHandlers {
  readonly onStep: (needId: string, step: QuantityStep) => void;
  readonly onRaise: (needId: string, level: UrgencyLevel) => void;
  readonly onClaim: (needId: string) => void;
  readonly onDeliveryDraft: (needId: string, value: string) => void;
  readonly onDeliver: (needId: string) => void;
}

export interface NeedCardProps {
  readonly need: BoardNeedRow;
  readonly resolve: ResolveName;
  readonly formatTime: FormatTime;
  /** "Already claimed by <name>" after a failed claim on this device, else null. */
  readonly claimNote: string | null;
  readonly deliveryDraft: string;
  readonly deliveryError: string | null;
  readonly handlers: NeedHandlers;
}

const stepText = (step: QuantityStep) => (step > 0 ? `+${step}` : `\u2212${-step}`);

export function stepAriaLabel(step: QuantityStep, title: string): string {
  return step > 0 ? `Increase ${title} by ${step}` : `Decrease ${title} by ${-step}`;
}

export function NeedCard(props: NeedCardProps) {
  const { need, resolve, formatTime, claimNote, deliveryDraft, deliveryError, handlers } = props;
  const { id, title, unit } = need;
  const quantity = quantityDisplay(need.needed);
  const label = urgencyLabel(need.urgency);
  const offered = offeredUrgencies(need.urgency);
  const claim = claimView(need.claim, resolve, formatTime);
  const card = conflictCard(need.claim.conflict, resolve, formatTime);
  const raiseId = `raise-${id}`;
  const deliverId = `deliver-${id}`;
  const deliverErrorId = `deliver-${id}-error`;

  return (
    <li className="need-card" data-need-id={id} data-urgency={label}>
      <h3 className="need-card__title">{title}</h3>
      <p className="need-card__quantity">
        {`${quantity.shown} ${unit}`}
        {quantity.overBy === null ? null : <span className="need-card__over">{` (${overByText(quantity.overBy)})`}</span>}
      </p>
      <p className="need-card__urgency">{`Urgency: ${label}`}</p>

      <div className="need-card__steps">
        {QUANTITY_STEPS.map((step) => (
          <button
            key={step}
            type="button"
            aria-label={stepAriaLabel(step, title)}
            disabled={!stepEnabled(need.needed, step)}
            onClick={() => handlers.onStep(id, step)}
            style={TOUCH_TARGET}
          >
            {stepText(step)}
          </button>
        ))}
      </div>

      {offered.length === 0 ? null : (
        <div className="need-card__raise">
          <label htmlFor={raiseId}>{`Raise urgency for ${title}`}</label>
          <select
            id={raiseId}
            value=""
            onChange={(e) => {
              const level = Number(e.target.value);
              if (offered.includes(level as UrgencyLevel)) handlers.onRaise(id, level as UrgencyLevel);
            }}
            style={TOUCH_TARGET}
          >
            <option value="">Choose a higher level</option>
            {offered.map((level) => (
              <option key={level} value={String(level)}>
                {urgencyLabel(level)}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="need-card__claim">
        {claim.kind === 'unclaimed' ? (
          <button
            type="button"
            aria-label={`${CLAIM_LABEL}: ${title}`}
            onClick={() => handlers.onClaim(id)}
            style={TOUCH_TARGET}
          >
            {CLAIM_LABEL}
          </button>
        ) : (
          <p className="need-card__claimed">{`${claim.text} at ${claim.time}`}</p>
        )}
        {claimNote === null ? null : <p className="need-card__claim-note">{claimNote}</p>}
      </div>

      <div className="need-card__conflict" aria-live="polite">
        {card === null ? null : <ConflictCard needTitle={title} card={card} />}
      </div>

      <form
        className="need-card__delivery"
        onSubmit={(e) => {
          e.preventDefault();
          handlers.onDeliver(id);
        }}
      >
        <label htmlFor={deliverId}>{`Delivered quantity for ${title}`}</label>
        <input
          id={deliverId}
          type="number"
          inputMode="numeric"
          value={deliveryDraft}
          onChange={(e) => handlers.onDeliveryDraft(id, e.target.value)}
          aria-describedby={deliveryError === null ? undefined : deliverErrorId}
          aria-invalid={deliveryError !== null}
          style={TOUCH_TARGET}
        />
        {deliveryError === null ? null : (
          <p id={deliverErrorId} className="field-error">
            {deliveryError}
          </p>
        )}
        <button type="submit" aria-label={`Record delivery: ${title}`} style={TOUCH_TARGET}>
          Record delivery
        </button>
      </form>
    </li>
  );
}
