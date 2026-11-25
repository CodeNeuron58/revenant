import { describe, expect, it } from 'vitest';
import { KIT_NAME } from './index';

describe('@revenant/kit entry point', () => {
  it('loads and names the package', () => {
    expect(KIT_NAME).toBe('@revenant/kit');
  });
});
