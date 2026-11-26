// In-memory LocalStore for Vitest and the chaos harness (Req 9.10): plain JS
// maps, no IndexedDB and no emulation library. It follows the reload rule in
// local-store.ts: it stores updates and pending rows, never a client id.
//
// Failure injection (all mutable, so a test can flip them mid-run):
// - `failLoad = true`: `load` rejects with kind `load` until reset.
// - `failNextSaves(n)`: the next `n` calls to `saveUpdate`, `writePendingRows`
//   or `storeFullState` (one shared counter) reject with kind `save`. A
//   rejected save stores nothing.
// - `unavailable = true`: every method except `getOrCreateDeviceId` rejects
//   with kind `unavailable`, and consumes no `failNextSaves` count.
//   `getOrCreateDeviceId` then resolves with a session-only id: made once per
//   store instance with `uuid`, kept in memory, never written to the stored
//   Device_Id (design error table). Clearing `unavailable` brings back the
//   stored Device_Id, or creates one if none was stored.

import type { LoadedRoom, LocalStore } from './local-store';
import { LocalStoreError } from './local-store';
import type { UnsentRow } from './unsent-tracker';

export interface MemoryLocalStoreOptions {
  /** Device_Id generator. Default `crypto.randomUUID`. */
  readonly uuid?: () => string;
}

interface RoomData {
  updates: Uint8Array[];
  pendingRows: UnsentRow[];
}

function copyRow(row: UnsentRow): UnsentRow {
  return { roomId: row.roomId, clientId: row.clientId, clocks: [...row.clocks] };
}

export class MemoryLocalStore implements LocalStore {
  /** `load` rejects with kind `load` while true. */
  failLoad = false;
  /** Every method except `getOrCreateDeviceId` rejects with kind `unavailable` while true. */
  unavailable = false;

  private readonly uuid: () => string;
  private readonly rooms = new Map<string, RoomData>();
  private deviceId: string | null = null;
  private sessionDeviceId: string | null = null;
  private savesToFail = 0;

  constructor(options: MemoryLocalStoreOptions = {}) {
    this.uuid = options.uuid ?? (() => crypto.randomUUID());
  }

  /** Makes the next `n` saves (any of the three save methods) reject with kind `save`. */
  failNextSaves(n: number): void {
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('failNextSaves: n must be a non-negative integer');
    this.savesToFail = n;
  }

  /** Test view: copies of what is stored for `roomId` (empty when nothing is). */
  stored(roomId: string): LoadedRoom {
    const room = this.rooms.get(roomId);
    return {
      updates: room ? room.updates.map((u) => u.slice()) : [],
      pendingRows: room ? room.pendingRows.map(copyRow) : [],
    };
  }

  /** Test view: the stored Device_Id, or `null` if none was stored. Session-only ids never appear here. */
  storedDeviceId(): string | null {
    return this.deviceId;
  }

  async load(roomId: string): Promise<LoadedRoom> {
    this.checkAvailable();
    if (this.failLoad) throw new LocalStoreError('load', `Loading room '${roomId}' failed (injected)`);
    return this.stored(roomId);
  }

  async saveUpdate(roomId: string, update: Uint8Array): Promise<void> {
    this.checkSave(roomId);
    this.room(roomId).updates.push(update.slice());
  }

  async writePendingRows(roomId: string, rows: readonly UnsentRow[]): Promise<void> {
    this.checkSave(roomId);
    this.room(roomId).pendingRows = rows.map(copyRow);
  }

  async storeFullState(roomId: string, state: Uint8Array): Promise<void> {
    this.checkSave(roomId);
    this.room(roomId).updates = [state.slice()];
  }

  async getOrCreateDeviceId(): Promise<string> {
    if (this.unavailable) {
      this.sessionDeviceId ??= this.uuid();
      return this.sessionDeviceId;
    }
    this.deviceId ??= this.uuid();
    return this.deviceId;
  }

  async flush(): Promise<void> {
    // Writes complete synchronously, so nothing is ever in flight.
    this.checkAvailable();
  }

  async close(): Promise<void> {
    this.checkAvailable();
  }

  private checkAvailable(): void {
    if (this.unavailable) throw new LocalStoreError('unavailable', 'Local storage is unavailable (injected)');
  }

  private checkSave(roomId: string): void {
    this.checkAvailable();
    if (this.savesToFail > 0) {
      this.savesToFail--;
      throw new LocalStoreError('save', `Saving to room '${roomId}' failed (injected)`);
    }
  }

  private room(roomId: string): RoomData {
    let room = this.rooms.get(roomId);
    if (room === undefined) {
      room = { updates: [], pendingRows: [] };
      this.rooms.set(roomId, room);
    }
    return room;
  }
}
