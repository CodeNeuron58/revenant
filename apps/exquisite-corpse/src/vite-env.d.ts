/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional ws:/wss: URL of the sync server (Sync_Url). */
  readonly VITE_SYNC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
