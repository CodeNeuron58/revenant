// Hook-free Delivery_Log, newest first, with "Unknown need" for a Need this
// device does not hold (Req 7.3–7.5). Deliveries are recorded from each
// NeedCard's quantity input; this view only lists them.
import type { FormatTime, ResolveName } from './claims';
import { deliveryRow, orderDeliveries, type DeliveryEntry, type NeedLabel } from './deliveries';

export interface DeliveryLogProps {
  readonly entries: readonly DeliveryEntry[];
  readonly needs: Readonly<Record<string, NeedLabel>>;
  readonly resolve: ResolveName;
  readonly formatTime: FormatTime;
}

export function DeliveryLog({ entries, needs, resolve, formatTime }: DeliveryLogProps) {
  const rows = orderDeliveries(entries).map((e) => deliveryRow(e, needs, resolve, formatTime));
  return (
    <section className="delivery-log" aria-labelledby="delivery-log-heading">
      <h2 id="delivery-log-heading">Delivery log</h2>
      {rows.length === 0 ? (
        <p>No deliveries yet.</p>
      ) : (
        <ol className="delivery-log__list">
          {rows.map((r) => (
            <li key={r.id} data-entry-id={r.id}>
              {`${r.time} \u00b7 ${r.title} \u00b7 ${r.quantity}${r.unit === '' ? '' : ' ' + r.unit} \u00b7 ${r.name}`}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
