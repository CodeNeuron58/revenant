// Start wrapper for the stock, unmodified @y/websocket-server.
// Sets env defaults, makes sure the persistence directory exists, then imports
// the package's own bin entry in this process so it starts listening.
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.HOST ??= '0.0.0.0';
process.env.PORT ??= '1234';
process.env.YPERSISTENCE ??= 'data/';

mkdirSync(process.env.YPERSISTENCE, { recursive: true });

console.log(
  `sync-server: host ${process.env.HOST}, port ${process.env.PORT}, persistence ${resolve(process.env.YPERSISTENCE)}`,
);

// The package exports only ./package.json, ./utils and ./callback, so locate the
// bin entry through the exported manifest instead of a non-exported subpath.
const require = createRequire(import.meta.url);
const manifestPath = require.resolve('@y/websocket-server/package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.['y-websocket-server'];
if (typeof bin !== 'string') {
  throw new Error('sync-server: @y/websocket-server package.json has no y-websocket-server bin entry');
}
const binPath = resolve(dirname(manifestPath), bin);

await import(pathToFileURL(binPath).href);
