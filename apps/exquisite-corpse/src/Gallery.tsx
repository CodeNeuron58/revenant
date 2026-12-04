// Every revealed Creature, seed creatures included (design.md, views table; Req 7.4, 8.5). Hook-free.
import { CreatureCanvas } from './CreatureCanvas';
import type { ScreenModel } from './creature-model';

export interface GalleryProps {
  readonly items: ScreenModel['gallery'];
}

export function Gallery({ items }: GalleryProps) {
  return (
    <section aria-labelledby="gallery-heading" className="gallery">
      <h2 id="gallery-heading">Gallery</h2>
      {items.length === 0 && <p>No creature has been revealed yet.</p>}
      {items.map((item) => (
        <figure key={item.id} data-creature-id={item.id}>
          <CreatureCanvas title={item.title} reveal={item.reveal} />
          <figcaption>{item.title}</figcaption>
        </figure>
      ))}
    </section>
  );
}
