// The `window.revenant` API the fixture page exposes to Playwright specs.
import type { closeDoc, DocDefinition, openDoc, RevenantDoc } from '../../src/index';
import type { FixtureBoard } from './fixture-board.doc';
import type { allPolicies, applySeededEdits } from './seeded-edits';
import type { mountSpiritMeter } from './spirit-meter-mount';
import type { StoreProbe } from './store-probe';

type SchemaOf<D> = D extends DocDefinition<infer S> ? S : never;
export type FixtureSchema = SchemaOf<FixtureBoard>;

/** `performance.now()` marks of the page doc's open. */
export interface OpenTimeline {
  /** Just before `openDoc` was called. */
  readonly openedAt: number;
  /** When `onReady` first fired, or `null` before that. */
  readonly readyAt: number | null;
  /** How many times the `onReady` callback ran (must end at 1). */
  readonly readyCalls: number;
}

export interface RevenantWindowApi {
  /** The doc opened from the page URL: `?room=<id>&server=<ws url>|none`. */
  readonly doc: RevenantDoc<FixtureSchema>;
  readonly roomId: string;
  /** `undefined` when the page was opened with `server=none`. */
  readonly serverUrl: string | undefined;
  /** The test sync server URL (also when the page doc uses `server=none`). */
  readonly syncServerUrl: string;
  readonly timeline: OpenTimeline;
  /** For specs that close and reopen a doc in the same page. */
  readonly openDoc: typeof openDoc;
  readonly closeDoc: typeof closeDoc;
  readonly fixtureBoard: FixtureBoard;
  /** The seven-policy schema, for round trips over every Field type. */
  readonly allPolicies: typeof allPolicies;
  readonly applySeededEdits: typeof applySeededEdits;
  /** Reads IndexedDB directly, through its own connections. */
  readonly probe: StoreProbe;
  /** Renders the kit's Spirit Meter markup for a doc into an element; returns an unmount function. */
  readonly mountSpiritMeter: typeof mountSpiritMeter;
}

declare global {
  interface Window {
    revenant: RevenantWindowApi;
  }
}
