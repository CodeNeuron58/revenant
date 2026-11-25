import { existsSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Root config only lists projects. Each package under packages/ is its own
// Vitest project and runs every *.test.ts, including *.props.test.ts.
// Vitest refuses to start when a projects glob matches nothing, so the glob is
// only added once a package exists. Until then passWithNoTests lets the run exit 0.
const packagesDir = new URL('./packages/', import.meta.url);
const hasPackages =
  existsSync(packagesDir) &&
  readdirSync(packagesDir, { withFileTypes: true }).some((entry) => entry.isDirectory());

export default defineConfig({
  test: {
    ...(hasPackages ? { projects: ['packages/*'] } : {}),
    passWithNoTests: true,
  },
});
