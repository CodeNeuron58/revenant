import { existsSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
// Root config only lists projects. Each package under packages/ and each app
// under apps/ is its own Vitest project and runs every *.test.ts, including
// *.props.test.ts.
// Vitest refuses to start when a projects glob matches nothing, so each glob is
// only added once a subdirectory exists. Until then passWithNoTests lets the run exit 0.
function hasSubdirectory(dir: URL): boolean {
  return (
    existsSync(dir) && readdirSync(dir, { withFileTypes: true }).some((entry) => entry.isDirectory())
  );
}
const hasPackages = hasSubdirectory(new URL('./packages/', import.meta.url));
const hasApps = hasSubdirectory(new URL('./apps/', import.meta.url));
const projects = [...(hasPackages ? ['packages/*'] : []), ...(hasApps ? ['apps/*'] : [])];
export default defineConfig({
  test: {
    ...(projects.length > 0 ? { projects } : {}),
    passWithNoTests: true,
  },
});
