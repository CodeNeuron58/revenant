// Hook-free screen header: Display_Name with a change-name control, the
// unsent count from the kit's sync status, and the Spirit_Meter element App
// creates (Req 5.6, 9.1, 9.2).
import type { SyncStatus } from '@revenant/kit';
import type { FormEvent, ReactNode } from 'react';
import { unsentText } from './screen-model';
import { TOUCH_TARGET } from './touch-target';

export const NAME_INPUT_ID = 'lantern-name';
export const NAME_ERROR_ID = 'lantern-name-error';

export interface HeaderProps {
  readonly displayName: string;
  readonly nameDraft: string;
  readonly nameError: string | null;
  readonly onNameDraft: (value: string) => void;
  readonly onSaveName: () => void;
  /** The kit's sync status. The unsent count shown comes only from here. */
  readonly status: Readonly<SyncStatus>;
  /** `<SpiritMeter doc={doc} />`, created by App. */
  readonly spiritMeter: ReactNode;
}

export function Header(props: HeaderProps) {
  const { displayName, nameDraft, nameError, onNameDraft, onSaveName, status, spiritMeter } = props;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSaveName();
  };
  return (
    <header className="lantern-header">
      <h1>Lantern</h1>
      <div className="lantern-header__meter">{spiritMeter}</div>
      <p className="lantern-header__unsent">{unsentText(status.unsentCount)}</p>
      <p className="lantern-header__name">{`You are ${displayName}`}</p>
      <form className="lantern-header__name-form" onSubmit={submit}>
        <label htmlFor={NAME_INPUT_ID}>Your name</label>
        <input
          id={NAME_INPUT_ID}
          type="text"
          value={nameDraft}
          onChange={(e) => onNameDraft(e.target.value)}
          aria-describedby={nameError === null ? undefined : NAME_ERROR_ID}
          aria-invalid={nameError !== null}
          style={TOUCH_TARGET}
        />
        {nameError === null ? null : (
          <p id={NAME_ERROR_ID} className="field-error">
            {nameError}
          </p>
        )}
        <button type="submit" style={TOUCH_TARGET}>
          Save name
        </button>
      </form>
    </header>
  );
}
