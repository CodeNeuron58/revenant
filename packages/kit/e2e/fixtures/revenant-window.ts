// The `window.revenant` API the fixture page exposes to Playwright specs.
import type { closeDoc, DocDefinition, openDoc, RevenantDoc } from '../../src/index';
import type { FixtureBoard } from './fixture-board.doc';

type SchemaOf<D> = D extends DocDefinition<infer S> ? S : never;
export type FixtureSchema = SchemaOf<FixtureBoard>;

export interface RevenantWindowApi {
  /** The doc opened from the page URL: `?room=<id>&server=<ws url>|none`. */
  readonly doc: RevenantDoc<FixtureSchema>;
  readonly roomId: string;
  /** `undefined` when the page was opened with `server=none`. */
  readonly serverUrl: string | undefined;
  /** For specs that close and reopen a doc in the same page. */
  readonly openDoc: typeof openDoc;
  readonly closeDoc: typeof closeDoc;
  readonly fixtureBoard: FixtureBoard;
}

declare global {
  interface Window {
    revenant: RevenantWindowApi;
  }
}
