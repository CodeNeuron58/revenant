// The Spirit Meter: an inline sync-status readout (design.md, "Spirit Meter";
// Req 7.3-7.8). Styles live in ./spirit-meter.css, which the app imports.
//
// The candle carries the connection state: lit (online), flickering flame
// (connecting), unlit wick with a ghost (offline). The ghost holds the unsent
// count: the spirits not yet delivered. The icon is decorative; the same
// facts are always in visible text.

import type { ReactElement } from 'react';
import type { SchemaInput } from '../define-doc';
import type { RevenantDoc } from '../open-doc';
import { useSyncStatus } from '../react-hooks';
import { describeStatus, type StatusDescription } from './describe-status';

export interface SpiritMeterViewProps {
  description: Readonly<StatusDescription>;
}

function CandleIcon({ tone }: { tone: StatusDescription['tone'] }): ReactElement {
  return (
    <svg className="rv-spirit-meter__icon" viewBox="0 0 32 32" width="1.5em" height="1.5em" aria-hidden="true" focusable="false">
      <rect className="rv-spirit-meter__candle" x="11" y="14" width="10" height="16" rx="1" />
      <line className="rv-spirit-meter__wick" x1="16" y1="14" x2="16" y2="10" />
      {tone === 'warn' ? (
        <path
          className="rv-spirit-meter__ghost"
          d="M23 2c-3 0-5 2.2-5 5v7l1.7-1.4L21.3 14 23 12.6 24.7 14l1.6-1.4L28 14V7c0-2.8-2-5-5-5z"
        />
      ) : (
        <path className="rv-spirit-meter__flame" d="M16 2c-2.5 3.2-3.5 5.2-3.5 7a3.5 3.5 0 0 0 7 0c0-1.8-1-3.8-3.5-7z" />
      )}
    </svg>
  );
}

/** Pure presentation of a `describeStatus` result. No hooks, so it can be tested without a renderer. */
export function SpiritMeterView({ description }: SpiritMeterViewProps): ReactElement {
  const { stateLabel, countText, lastSyncText, storageText, tone } = description;
  return (
    <div className={`rv-spirit-meter rv-spirit-meter--${tone}`} data-tone={tone}>
      <CandleIcon tone={tone} />
      {/* Visible text is aria-hidden only for the state, which the live region below already speaks. */}
      <span className="rv-spirit-meter__state" aria-hidden="true">
        {stateLabel}
      </span>
      <span className="rv-spirit-meter__count">{countText}</span>
      <span className="rv-spirit-meter__last-sync">{lastSyncText}</span>
      {storageText === null ? null : <span className="rv-spirit-meter__storage">{storageText}</span>}
      <span className="rv-visually-hidden" aria-live="polite">
        {stateLabel}
      </span>
    </div>
  );
}

/** `<SpiritMeter doc={doc} />`: live sync status of `doc`, shown in the user's local clock time. */
export function SpiritMeter<S extends SchemaInput>({ doc }: { doc: RevenantDoc<S> }): ReactElement {
  const status = useSyncStatus(doc);
  // Last sync shows a clock time, so no ticking timer is needed: the text only
  // changes when the status changes, which re-renders through the hook.
  const now = Date.now();
  const description = describeStatus(status, now, { utcOffsetMinutes: -new Date(now).getTimezoneOffset() });
  return <SpiritMeterView description={description} />;
}
