// The only Exquisite Corpse component that calls hooks (design.md, "src/App.tsx";
// Req 2.5-2.8, 4.5, 9.3). It reads the Corpse_Doc from the local copy, holds
// view state that is never stored, and passes plain props and callbacks to the
// hook-free Screen. No handler awaits anything; sync shows only in the Spirit Meter.
import { SpiritMeter, useDocValues } from '@revenant/kit';
import { useEffect, useRef, useState } from 'react';
import { claimPart, markDone, saveTitle, startCreature } from './actions';
import { corpseSession } from './corpse-session';
import { buildScreen, type CorpseRevenantDoc } from './creature-model';
import { cancelGesture, claimNote, endGesture, extendGesture, startGesture, type Gesture } from './gesture';
import type { PlayDrafts, PlayHandlers } from './PlayArea';
import type { Part } from './parts';
import { Screen } from './Screen';

type Notes = Readonly<Partial<Record<Part, string>>>;

function useReady(doc: CorpseRevenantDoc): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => doc.onReady(() => setReady(true)), [doc]);
  return ready;
}

function withNote(notes: Notes, part: Part, note: string | null): Notes {
  const next: Partial<Record<Part, string>> = { ...notes };
  if (note === null) delete next[part];
  else next[part] = note;
  return next;
}

export function App() {
  const doc = corpseSession();
  const values = useDocValues(doc);
  const ready = useReady(doc);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [notes, setNotes] = useState<Notes>({});
  const [gesture, setGestureState] = useState<Gesture | null>(null);
  // Mirror of `gesture` that pointer handlers read and write synchronously, so
  // a pen up right after fast moves sees every point even before a re-render.
  const gestureRef = useRef<Gesture | null>(null);

  const model = buildScreen(values, doc.deviceId, selectedId);
  const canDraw = (part: Part): boolean => model.play?.parts.find((p) => p.part === part)?.canDraw === true;

  const setGesture = (g: Gesture | null): void => {
    gestureRef.current = g;
    setGestureState(g);
  };

  const select = (id: string): void => {
    setSelectedId(id);
    setTitleDraft('');
    setNotes({});
    setGesture(null);
  };

  const handlers: PlayHandlers = {
    onTitleDraft: setTitleDraft,
    onSaveTitle: () => {
      if (model.play === null) return;
      saveTitle(doc, model.play.id, titleDraft);
      setTitleDraft('');
    },
    onClaim: (part) => {
      if (model.play === null) return;
      const note = claimNote(claimPart(doc, model.play.id, part), doc.deviceId);
      setNotes((n) => withNote(n, part, note));
    },
    onDone: (part) => {
      if (model.play === null) return;
      markDone(doc, model.play.id, part);
    },
    onPenDown: (part, sample) => setGesture(startGesture(part, canDraw(part), sample)),
    onPenMove: (part, sample) => {
      const current = gestureRef.current;
      const next = extendGesture(current, part, sample);
      if (next !== current) setGesture(next);
    },
    onPenUp: (part) => {
      if (model.play !== null) endGesture(doc, model.play.id, gestureRef.current, part, canDraw(part));
      setGesture(null);
    },
    onPenCancel: () => setGesture(cancelGesture()),
  };

  const drafts: PlayDrafts = { titleDraft, notes, draft: gesture };

  return (
    <Screen
      ready={ready}
      spiritMeter={<SpiritMeter doc={doc} />}
      model={model}
      play={{ ...drafts, ...handlers }}
      onStart={() => {
        const id = startCreature(doc);
        if (id !== null) select(id);
      }}
      onSelect={select}
    />
  );
}
