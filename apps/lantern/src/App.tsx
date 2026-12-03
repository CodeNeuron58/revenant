// The only component that calls hooks. It reads the Camp_Doc from the local
// copy and passes plain props to hook-free views.
import { useDocValues } from '@revenant/kit';
import { useEffect, useState } from 'react';
import { campSession, type CampRevenantDoc } from './camp-session';
import { NeedsList, type NeedListItem } from './NeedsList';

function useReady(doc: CampRevenantDoc): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => doc.onReady(() => setReady(true)), [doc]);
  return ready;
}

export function App() {
  const doc = campSession();
  const values = useDocValues(doc);
  const ready = useReady(doc);
  const needs: NeedListItem[] = Object.entries(values.needs).map(([id, n]) => ({
    id,
    title: n.title,
    unit: n.unit,
    needed: n.needed,
    urgency: n.urgency,
  }));
  return (
    <main>
      <h1>Lantern</h1>
      <NeedsList ready={ready} needs={needs} />
    </main>
  );
}
