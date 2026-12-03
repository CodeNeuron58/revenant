import { configDefaults, defineConfig } from 'vitest/config';

// Exquisite Corpse tests run in Node with no DOM. Views are checked by walking
// the element tree they return. Playwright owns e2e/.
export default defineConfig({
  test: {
    name: '@revenant/exquisite-corpse',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
});
