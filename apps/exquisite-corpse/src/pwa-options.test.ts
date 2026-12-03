import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pwaOptions } from './pwa-options';

// Req 9.2: installable manifest, app-shell precache, prompt-before-update.

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('pwaOptions', () => {
  it('waits for the user before updating and lets the plugin inject the register script', () => {
    expect(pwaOptions.registerType).toBe('prompt');
    expect(pwaOptions.injectRegister).toBe('auto');
  });

  it('declares the Exquisite Corpse manifest as a standalone app', () => {
    const { manifest } = pwaOptions;
    expect(manifest.name).toBe('Exquisite Corpse');
    expect(manifest.short_name).toBe('Exquisite Corpse');
    expect(manifest.display).toBe('standalone');
  });

  it('lists 192 and 512 px PNG icons that exist in public/', () => {
    const icons = pwaOptions.manifest.icons;
    for (const size of [192, 512]) {
      const icon = icons.find((i) => i.sizes === `${size}x${size}`);
      expect(icon).toBeDefined();
      if (icon === undefined) continue;
      expect(icon.type).toBe('image/png');
      const file = `${publicDir}${icon.src}`;
      expect(existsSync(file)).toBe(true);
      expect(pngSize(file)).toEqual({ width: size, height: size });
    }
  });

  it('precaches html, js, css and png', () => {
    expect(pwaOptions.workbox.globPatterns).toEqual(['**/*.{html,js,css,png}']);
  });

  it('keeps the service worker off in dev', () => {
    expect(pwaOptions.devOptions.enabled).toBe(false);
  });
});
