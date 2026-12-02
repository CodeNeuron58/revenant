// Vite config for the Playwright fixture pages. Root is this folder; the pages
// import the kit source by relative path (../../src/index), which Vite serves
// because the workspace root is in its default `server.fs.allow`.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { FIXTURE_PORT } from '../env';

export default defineConfig({
  root: dirname(fileURLToPath(import.meta.url)),
  // No HMR: its client WebSocket would reload pages when a spec takes the
  // network offline and back, and would add a socket the specs do not own.
  server: { host: '127.0.0.1', port: FIXTURE_PORT, strictPort: true, hmr: false },
  clearScreen: false,
});
