// Shared constants for Exquisite Corpse's browser tests. Ports 41730 to 41732
// belong to the kit's e2e and Lantern's, so this app uses 41733 and 41734.
export const PREVIEW_HOST = '127.0.0.1';
export const PREVIEW_PORT = 41733;
export const SYNC_SERVER_PORT = 41734;
export const PREVIEW_URL = `http://${PREVIEW_HOST}:${PREVIEW_PORT}`;
export const SYNC_URL = `ws://${PREVIEW_HOST}:${SYNC_SERVER_PORT}`;
