import { configDefaults, defineConfig } from 'vitest/config';
// Lantern tests run in Node with no DOM. Views are checked by walking the
// element tree they return. Playwright owns e2e/.
export default defineConfig({
  test: {
    name: '@revenant/lantern',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
});
