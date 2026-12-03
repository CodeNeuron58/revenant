// Options for VitePWA. Kept as plain data so a unit test can check them
// without loading the plugin. The import is type-only and erased.
// Keys checked against vite-plugin-pwa 2.0.0 dist/index.d.ts.
import type { VitePWAOptions } from 'vite-plugin-pwa';

export const pwaOptions = {
  // A new version waits until the user chooses to reload.
  registerType: 'prompt',
  // The plugin injects the register script unless virtual:pwa-register is imported.
  injectRegister: 'auto',
  manifest: {
    name: 'Exquisite Corpse',
    short_name: 'Exquisite Corpse',
    theme_color: '#5b2a6e',
    background_color: '#141016',
    display: 'standalone',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  },
  // Precache the app shell: built HTML, JS, CSS and the icons.
  workbox: {
    globPatterns: ['**/*.{html,js,css,png}'],
  },
  // No service worker in `vite dev`. The default is false; set here so the
  // choice is explicit.
  devOptions: {
    enabled: false,
  },
} satisfies Partial<VitePWAOptions>;
