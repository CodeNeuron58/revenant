// The only Lantern component that calls hooks. It reads the Camp_Doc from the
// local copy and the kit's sync status, holds form drafts, and passes plain
// props and callbacks to the hook-free Screen.
import '@revenant/kit/spirit-meter.css';
import { SpiritMeter, useDocValues, useSyncStatus } from '@revenant/kit';
import { useEffect, useState } from 'react';
import { addNeed, claimNeed, deliver, parseQuantity, raiseUrgency, saveName, stepQuantity } from './actions';
import { EMPTY_NEED_DRAFT, type NeedDraft } from './AddNeedForm';
import { campSession, type CampRevenantDoc } from './camp-session';
import type { FormatTime, ResolveName } from './claims';
import { boardExport, downloadCsv, logExport } from './export-files';
import type { NeedHandlers } from './NeedCard';
import { Screen } from './Screen';
import { boardRows } from './screen-model';
import { UpdateNotice } from './UpdateNotice';
import type { NeedField } from './validation';
import { resolveDisplayName } from './volunteers';

function useReady(doc: CampRevenantDoc): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => doc.onReady(() => setReady(true)), [doc]);
  return ready;
}

const formatTime: FormatTime = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

type TextMap = Readonly<Record<string, string>>;

function withKey(map: TextMap, key: string, value: string | null): TextMap {
  const next: Record<string, string> = { ...map };
  if (value === null) delete next[key];
  else next[key] = value;
  return next;
}

export function App() {
  const doc = campSession();
  const values = useDocValues(doc);
  const status = useSyncStatus(doc);
  const ready = useReady(doc);

  const [nameDraft, setNameDraft] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [needDraft, setNeedDraft] = useState<NeedDraft>(EMPTY_NEED_DRAFT);
  const [needErrors, setNeedErrors] = useState<Readonly<Partial<Record<NeedField, string>>>>({});
  const [claimNotes, setClaimNotes] = useState<TextMap>({});
  const [deliveryDrafts, setDeliveryDrafts] = useState<TextMap>({});
  const [deliveryErrors, setDeliveryErrors] = useState<TextMap>({});

  const resolve: ResolveName = (deviceId) => resolveDisplayName(values.volunteers, deviceId);
  const needs = boardRows(values.needs);

  const handlers: NeedHandlers = {
    onStep: (needId, step) => {
      stepQuantity(doc, needId, step);
    },
    onRaise: (needId, level) => {
      raiseUrgency(doc, needId, level);
    },
    onClaim: (needId) => {
      const view = claimNeed(doc, needId, resolve);
      setClaimNotes((m) => withKey(m, needId, view !== null && view.kind === 'already-claimed' ? view.text : null));
    },
    onDeliveryDraft: (needId, value) => setDeliveryDrafts((m) => withKey(m, needId, value)),
    onDeliver: (needId) => {
      const raw = Object.prototype.hasOwnProperty.call(deliveryDrafts, needId) ? (deliveryDrafts[needId] ?? '') : '';
      const result = deliver(doc, needId, parseQuantity(raw));
      if (result.ok) {
        setDeliveryDrafts((m) => withKey(m, needId, null));
        setDeliveryErrors((m) => withKey(m, needId, null));
      } else {
        const message = result.reason === 'invalid-quantity' ? result.error : 'This need is not on this device.';
        setDeliveryErrors((m) => withKey(m, needId, message));
      }
    },
  };

  return (
    <>
    <UpdateNotice />
    <Screen
      header={{
        displayName: resolve(doc.deviceId),
        nameDraft,
        nameError,
        onNameDraft: setNameDraft,
        onSaveName: () => {
          const result = saveName(doc, nameDraft);
          setNameError(result.ok ? null : result.error);
          if (result.ok) setNameDraft('');
        },
        status,
        spiritMeter: <SpiritMeter doc={doc} />,
      }}
      addNeed={{
        draft: needDraft,
        errors: needErrors,
        onChange: (field, value) => setNeedDraft((d) => ({ ...d, [field]: value })),
        onSubmit: () => {
          const result = addNeed(doc, {
            title: needDraft.title,
            unit: needDraft.unit,
            needed: parseQuantity(needDraft.needed),
            urgency: parseQuantity(needDraft.urgency),
          });
          setNeedErrors(result.ok ? {} : result.errors);
          if (result.ok) setNeedDraft(EMPTY_NEED_DRAFT);
        },
      }}
      board={{ ready, needs, resolve, formatTime, claimNotes, deliveryDrafts, deliveryErrors, handlers }}
      log={{ entries: values.deliveries, needs: values.needs, resolve, formatTime }}
      exports={{
        onExportBoard: () => downloadCsv(boardExport(needs, resolve, new Date())),
        onExportLog: () => downloadCsv(logExport(values.deliveries, values.needs, resolve, new Date())),
      }}
    />
    </>
  );
}
