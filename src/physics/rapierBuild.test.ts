import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { RAPIER_BUILD } from './rapierBuild';

it('names the Rapier the lockfile installs', () => {
  const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  const name = '@dimforge/rapier3d-deterministic';
  expect(RAPIER_BUILD).toBe(`${name}@${pkg.dependencies[name]}`);
});
