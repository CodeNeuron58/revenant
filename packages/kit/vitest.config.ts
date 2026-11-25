import { configDefaults, defineConfig } from 'vitest/config';

// Kit tests run in Node. Vitest never touches IndexedDB: unit and property
// tests use the in-memory Local_Store. Playwright owns e2e/.
export default defineConfig({
  test: {
    name: '@revenant/kit',
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
});
