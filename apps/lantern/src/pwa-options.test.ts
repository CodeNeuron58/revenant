import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pwaOptions } from './pwa-options';

// Req 10.1, 10.2, 10.4: installable manifest, App_Shell precache, prompt update.

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('pwaOptions', () => {
  it('waits for the user before updating', () => {
    expect(pwaOptions.registerType).toBe('prompt');
  });

  it('declares the Lantern manifest', () => {
    const { manifest } = pwaOptions;
    expect(manifest.name).toBe('Lantern');
    expect(manifest.short_name).toBe('Lantern');
    expect(manifest.theme_color).toBe('#c47b2b');
    expect(manifest.background_color).toBe('#1c1410');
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
    const patterns = pwaOptions.workbox.globPatterns.join(',');
    for (const ext of ['html', 'js', 'css', 'png']) expect(patterns).toContain(ext);
  });

  it('keeps the service worker off in dev', () => {
    expect(pwaOptions.devOptions.enabled).toBe(false);
  });
});
