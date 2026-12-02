// The `window.spiritMeterPage` API that spirit-meter.html exposes to
// e2e/spirit-meter.spec.ts (task 17.6).
import type { RevenantDoc } from '../../src/index';
import type { FixtureSchema } from './revenant-window';

/** One mutation the page saw, with the meter text at that moment. */
export interface MeterRecord {
  readonly text: string;
  readonly at: number;
}

export interface SpiritMeterPageApi {
  /** The doc opened from the page URL: `?room=<id>&server=<ws url>|none`. */
  readonly doc: RevenantDoc<FixtureSchema>;
  readonly roomId: string;
  /** Every DOM mutation inside the meter's `aria-live` region, in order. */
  readonly liveRecords: MeterRecord[];
  /** Every DOM mutation inside the meter's count text, in order. */
  readonly countRecords: MeterRecord[];
}

declare global {
  interface Window {
    spiritMeterPage?: SpiritMeterPageApi;
  }
}
