// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8');
const jobs = new Map(
  [...workflow.matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|$(?![\s\S]))/gm)]
    .map((match) => [match[1], match[2]]),
);

describe('browser gates remain independent of unit tests (#592)', () => {
  it.each(['visual-smoke', 'visual-smoke-glsl', 'a11y', 'render-parity', 'determinism', 'perf-trace'])(
    '%s depends only on the production build',
    (job) => {
      const body = jobs.get(job);
      expect(body).toBeDefined();
      expect(body?.match(/^ {4}needs: (.+)$/m)?.[1]).toBe('build-without-emscripten');
    },
  );

  it('keeps unit tests out of the build job that gates browser checks', () => {
    const build = jobs.get('build-without-emscripten');
    expect(build).toContain('run: pnpm build');
    expect(build).not.toMatch(/^\s+(?:needs:|run:.*(?:pnpm test(?:\s|$)|vitest))/m);
    expect(jobs.get('unit')).toContain('pnpm test');
  });
});
