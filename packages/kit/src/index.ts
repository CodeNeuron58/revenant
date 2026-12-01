// Public entry point of @revenant/kit (design.md, "Public API"; Req 8.1).
// Apps import only from here. Internals (engine, stores, sync session,
// transport, wire codec, origins, policy objects) are never re-exported.

// Schema declaration
export { defineDoc, f } from './define-doc';
export type { DocDefinition, FieldSpec, PolicyName, JsonValue, MaxValue, SetMember } from './define-doc';
// The design lists these under './define-doc' and './open-doc'; they live in './doc-engine'.
export type { FieldValues, RecordValues, FieldHandles, RecordHandle } from './doc-engine';

// Opening documents
export { openDoc, closeDoc } from './open-doc';
export type { RevenantDoc, OpenOptions } from './open-doc';

// Policy-specific handle types. The design lists the handles under
// './policies'; they live in './doc-engine'.
export type {
  LwwHandle,
  CounterHandle,
  MaxHandle,
  SetHandle,
  TextHandle,
  LogHandle,
  ClaimHandle,
} from './doc-engine';
export type { LogEntry, ClaimResult, Claimant, ConflictRecord } from './policies';

// Sync status
export type { SyncStatus, ConnectionState, StorageFailure, KitErrorEvent } from './sync-status';

// Extension point
export type { UpdateChannel } from './update-channel';
export { InvalidUpdateError, InvalidStateSummaryError } from './errors';

// UI
export { SpiritMeter } from './spirit-meter/SpiritMeter';
export { useSyncStatus, useDocValues } from './react-hooks';
