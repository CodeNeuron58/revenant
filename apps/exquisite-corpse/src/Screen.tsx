// The one screen (design.md, views table; Req 2.5, 9.1, 9.3). Hook-free: its
// output depends only on its props. The Spirit Meter arrives as an element.
import type { ReactNode } from 'react';
import type { ScreenModel } from './creature-model';
import { CreatureList } from './CreatureList';
import { Gallery } from './Gallery';
import { PlayArea, type PlayDrafts, type PlayHandlers } from './PlayArea';

export const OPENING_TEXT = "Reading this device's copy…";

export interface ScreenProps {
  readonly ready: boolean;
  readonly spiritMeter: ReactNode;
  readonly model: ScreenModel;
  readonly play: PlayHandlers & PlayDrafts;
  readonly onStart: () => void;
  readonly onSelect: (id: string) => void;
}

export function Screen({ ready, spiritMeter, model, play, onStart, onSelect }: ScreenProps) {
  const { titleDraft, notes, draft, ...handlers } = play;
  return (
    <>
      <header className="app-header">
        <h1>Exquisite Corpse</h1>
        {spiritMeter}
      </header>
      <main>
        {!ready ? (
          <p className="opening">{OPENING_TEXT}</p>
        ) : (
          <>
            <Gallery items={model.gallery} />
            <CreatureList
              items={model.inProgress}
              selectedId={model.play?.id ?? null}
              onSelect={onSelect}
              onStart={onStart}
            />
            <PlayArea view={model.play} titleDraft={titleDraft} notes={notes} draft={draft} handlers={handlers} />
          </>
        )}
      </main>
    </>
  );
}
