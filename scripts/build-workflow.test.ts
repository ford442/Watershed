// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const workflow = read('.github/workflows/build.yml');
const jobs = new Map(
  [...workflow.matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|$(?![\s\S]))/gm)]
    .map((match) => [match[1], match[2]]),
);

describe('browser gates remain independent of unit tests (#592)', () => {
  it.each(['visual-smoke', 'a11y', 'warmup-report', 'determinism', 'perf-trace'])(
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

describe('every action runs on Node 24 (#639 C.3)', () => {
  /**
   * The first major whose action.yml declares `runs.using: node24`, read from each action's own
   * repository at its tags (2026-12-16). Not "the next major": upload-artifact v5 and
   * download-artifact v5 / v6 are still node20. Upload and download move together (v7 / v8 is the
   * pair download-artifact's README documents). `mymindstorm/setup-emsdk` was transferred to
   * `emscripten-core/` (identical tag SHAs); use the canonical name.
   */
  const NODE24_FLOOR = new Map<string, number>([
    ['actions/checkout', 5],
    ['actions/setup-node', 5],
    ['actions/cache', 5],
    ['actions/upload-artifact', 6],
    ['actions/download-artifact', 7],
    ['pnpm/action-setup', 5],
    ['emscripten-core/setup-emsdk', 15],
  ]);

  const files = [
    ...readdirSync(new URL('../.github/workflows/', import.meta.url)).map((f) => `.github/workflows/${f}`),
    ...readdirSync(new URL('../.github/actions/', import.meta.url)).map((d) => `.github/actions/${d}/action.yml`),
  ];
  const refs = files.flatMap((file) =>
    [...read(file).matchAll(/^\s*(?:-\s+)?uses:\s*([\w.-]+\/[\w.-]+)@v(\d+)\s*$/gm)].map((m) => ({
      file,
      action: m[1] as string,
      major: Number(m[2]),
    })),
  );

  it('finds the actions this repository uses', () => {
    expect(new Set(refs.map((r) => r.action))).toEqual(new Set(NODE24_FLOOR.keys()));
  });

  it.each([...NODE24_FLOOR])('%s is at a Node 24 major (>= v%i) everywhere', (action, floor) => {
    const uses = refs.filter((r) => r.action === action);
    expect(uses.length).toBeGreaterThan(0);
    expect(Math.min(...uses.map((r) => r.major))).toBeGreaterThanOrEqual(floor);
  });

  it('uses one version of each action across every workflow and composite action', () => {
    for (const action of NODE24_FLOOR.keys()) {
      const majors = new Set(refs.filter((r) => r.action === action).map((r) => r.major));
      expect(majors.size, `${action} at v${[...majors].join(', v')}`).toBe(1);
    }
  });
});
