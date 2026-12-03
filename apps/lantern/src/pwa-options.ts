// Options for VitePWA (Req 10.1, 10.2). Kept as plain data so a unit test can
// check them without loading the plugin. The import is type-only and erased.
import type { VitePWAOptions } from 'vite-plugin-pwa';

export const pwaOptions = {
  // A new version waits until the user chooses "Reload to update".
  registerType: 'prompt',
  manifest: {
    name: 'Lantern',
    short_name: 'Lantern',
    theme_color: '#c47b2b',
    background_color: '#1c1410',
    display: 'standalone',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  },
  // Precache the App_Shell: built HTML, JS, CSS and the icons.
  workbox: {
    globPatterns: ['**/*.{html,js,css,png}'],
  },
  // No service worker in `vite dev`. DevOptions.enabled defaults to false;
  // it is set here so the choice is explicit.
  devOptions: {
    enabled: false,
  },
} satisfies Partial<VitePWAOptions>;
