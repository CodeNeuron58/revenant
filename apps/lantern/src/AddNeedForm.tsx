// Hook-free add-need form. App holds the draft and the errors; each error is
// shown right after its input (Req 3.6, 3.7).
import type { FormEvent } from 'react';
import { URGENCY_LEVELS, urgencyLabel } from './board-order';
import { TOUCH_TARGET } from './touch-target';
import type { NeedField } from './validation';

/** The form's raw text. `needed` and `urgency` are parsed on submit. */
export interface NeedDraft {
  readonly title: string;
  readonly unit: string;
  readonly needed: string;
  readonly urgency: string;
}

export const EMPTY_NEED_DRAFT: NeedDraft = Object.freeze({ title: '', unit: '', needed: '', urgency: '0' });

export interface AddNeedFormProps {
  readonly draft: NeedDraft;
  readonly errors: Readonly<Partial<Record<NeedField, string>>>;
  readonly onChange: (field: NeedField, value: string) => void;
  readonly onSubmit: () => void;
}

const inputId = (field: NeedField) => `add-need-${field}`;
const errorId = (field: NeedField) => `add-need-${field}-error`;

function FieldError({ field, error }: { field: NeedField; error: string | undefined }) {
  if (error === undefined) return null;
  return (
    <p id={errorId(field)} className="field-error">
      {error}
    </p>
  );
}

export function AddNeedForm({ draft, errors, onChange, onSubmit }: AddNeedFormProps) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  const described = (field: NeedField) => (errors[field] === undefined ? undefined : errorId(field));
  return (
    <form className="add-need" aria-labelledby="add-need-heading" onSubmit={submit}>
      <h2 id="add-need-heading">Add a need</h2>
      <div className="add-need__field">
        <label htmlFor={inputId('title')}>Title</label>
        <input
          id={inputId('title')}
          type="text"
          value={draft.title}
          onChange={(e) => onChange('title', e.target.value)}
          aria-describedby={described('title')}
          aria-invalid={errors.title !== undefined}
          style={TOUCH_TARGET}
        />
        <FieldError field="title" error={errors.title} />
      </div>
      <div className="add-need__field">
        <label htmlFor={inputId('unit')}>Unit</label>
        <input
          id={inputId('unit')}
          type="text"
          value={draft.unit}
          onChange={(e) => onChange('unit', e.target.value)}
          aria-describedby={described('unit')}
          aria-invalid={errors.unit !== undefined}
          style={TOUCH_TARGET}
        />
        <FieldError field="unit" error={errors.unit} />
      </div>
      <div className="add-need__field">
        <label htmlFor={inputId('needed')}>Quantity needed</label>
        <input
          id={inputId('needed')}
          type="number"
          inputMode="numeric"
          value={draft.needed}
          onChange={(e) => onChange('needed', e.target.value)}
          aria-describedby={described('needed')}
          aria-invalid={errors.needed !== undefined}
          style={TOUCH_TARGET}
        />
        <FieldError field="needed" error={errors.needed} />
      </div>
      <div className="add-need__field">
        <label htmlFor={inputId('urgency')}>Urgency</label>
        <select
          id={inputId('urgency')}
          value={draft.urgency}
          onChange={(e) => onChange('urgency', e.target.value)}
          aria-describedby={described('urgency')}
          aria-invalid={errors.urgency !== undefined}
          style={TOUCH_TARGET}
        >
          {URGENCY_LEVELS.map((level) => (
            <option key={level} value={String(level)}>
              {urgencyLabel(level)}
            </option>
          ))}
        </select>
        <FieldError field="urgency" error={errors.urgency} />
      </div>
      <button type="submit" style={TOUCH_TARGET}>
        Add need
      </button>
    </form>
  );
}
