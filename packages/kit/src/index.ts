// Public entry point of @revenant/kit (design.md, "Public API"; Req 8.1).
// Apps import only from here. Internals (engine, stores, sync session,
// transport, wire codec, origins, policy objects) are never re-exported.

// Schema declaration
export { defineDoc, f } from './define-doc';
export type {
  DocDefinition,
  FieldSpec,
  PolicyName,
  JsonValue,
  MaxValue,
  SetMember,
  SchemaInput,
} from './define-doc';
export type { FieldValues, RecordValues, FieldHandles, RecordHandle, CollectionHandle } from './doc-engine';

// Opening documents
export { openDoc, closeDoc } from './open-doc';
export type { RevenantDoc, OpenOptions } from './open-doc';

// Policy-specific handle types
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

// Errors Apps catch with `instanceof`
export { SchemaError, UnknownFieldError, PolicyOperationError, CounterRangeError } from './errors';

// UI
export { SpiritMeter } from './spirit-meter/SpiritMeter';
export { useSyncStatus, useDocValues } from './react-hooks';
