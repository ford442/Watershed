// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const workflow = read('.github/workflows/build.yml');
const jobs = new Map(
  [...workflow.matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|$(?![\s\S]))/gm)]
    .map((match) => [match[1], match[2]]),
);

/** The jobs of a workflow file: each top-level key under `jobs:` with its body. */
function parseJobs(text: string): Map<string, string> {
  const start = text.search(/^jobs:\n/m);
  return new Map(
    [...text.slice(start).matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|$(?![\s\S]))/gm)]
      .map((match) => [match[1] as string, match[2] as string]),
  );
}

describe('browser gates remain independent of unit tests (#592)', () => {
  it.each(['visual-smoke', 'a11y', 'warmup-report', 'determinism', 'race-smoke', 'perf-trace', 'perf-trace-expedition', 'spawn-profile'])(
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

describe('the league service is checked with what a browser recorded, on both architectures (#660 D)', () => {
  it('re-simulates the runs `determinism` uploads, on x86 and ARM, against a Postgres', () => {
    expect(jobs.get('determinism')).toMatch(/name: recorded-runs\n\s+path: verification\/output\/input-smoke\/\*\.wsrun\n\s+if-no-files-found: error/);
    const body = jobs.get('league') ?? '';
    expect(body).toMatch(/^ {4}needs: determinism$/m);
    expect(body).toContain('os: [ubuntu-24.04, ubuntu-24.04-arm]');
    expect(body).toMatch(/download-artifact@v\d+\n\s+with:\n\s+name: recorded-runs\n\s+path: recorded-runs/);
    expect(body).toContain("format('{0}/recorded-runs', github.workspace)");
    expect(body).toContain('run: pnpm test:league');
    expect(body).toContain('image: postgres:');
  });

  it('tests the service when determinism fails; only the browser’s recordings wait on it', () => {
    const body = jobs.get('league') ?? '';
    expect(body).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
    expect(body).toMatch(/id: recorded\n\s+continue-on-error: true\n\s+uses: actions\/download-artifact/);
    // The missing recordings are still a red job, after the tests have run.
    expect(body).toMatch(/steps\.recorded\.outcome != 'success'[\s\S]*exit 1/);
    expect(jobs.get('determinism')).toMatch(/name: Upload the recorded runs\n\s+if: success\(\) \|\| failure\(\)/);
  });

  it('plays a league run in a page that has one; the page everyone gets has none', () => {
    const smoke = jobs.get('league-smoke') ?? '';
    expect(smoke).toContain('VITE_LEAGUE_URL: http://127.0.0.1:8787');
    expect(smoke).toContain('run: pnpm test:league-smoke');
    expect(smoke).toContain('A11Y_ONLY=league pnpm test:a11y');
    expect(jobs.get('build-without-emscripten')).not.toContain('VITE_LEAGUE_URL');
  });
});

describe('the spawn profile is report only and cannot turn a check red (#639 B.3)', () => {
  it('is not a step of the gated perf trace', () => {
    expect(jobs.get('perf-trace')).not.toContain('profile:spawn');
  });

  it('runs in its own job whose step can fail without failing the job, and says so', () => {
    const body = jobs.get('spawn-profile') ?? '';
    expect(body).toContain('pnpm profile:spawn');
    const step = body.match(/^ {6}- name: Spawn profile against its baseline\n([\s\S]*?)(?=^ {6}- name:)/m)?.[1] ?? '';
    expect(step).toMatch(/^ {8}id: spawn$/m);
    expect(step).toMatch(/^ {8}continue-on-error: true$/m);
    // A failure or timeout is a warning and a summary note, not silence.
    expect(body).toMatch(/steps\.spawn\.outcome != 'success'/);
    expect(body).toContain('::warning');
  });

  it('has a timeout that fits the harness bounds: 2 qualities x (26 appends x 31 s + ~3 min boot) ~ 33 min', () => {
    const body = jobs.get('spawn-profile') ?? '';
    const stepMinutes = Number(body.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1]);
    const jobMinutes = Number(body.match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]);
    expect(stepMinutes).toBeGreaterThanOrEqual(35);
    expect(jobMinutes).toBeGreaterThan(stepMinutes);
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

describe('the deploy workflow publishes only on purpose (#639 D)', () => {
  const deploy = read('.github/workflows/deploy.yml');
  const deployJobs = parseJobs(deploy);
  const on = deploy.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1] ?? '';
  const body = (name: string) => deployJobs.get(name) ?? '';

  it('is dispatched by hand only: no push, pull_request, schedule or workflow_run trigger', () => {
    expect(on).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(on).not.toMatch(
      /^ {2}(?:push|pull_request|pull_request_target|schedule|workflow_run|release|repository_dispatch|workflow_call):/m,
    );
  });

  it('defaults to a dry run and needs a typed confirmation to publish', () => {
    expect(on).toMatch(/dry_run:[\s\S]*?default: true/);
    expect(body('guard')).toContain('"$CONFIRM" != "deploy"');
  });

  it('only deploys main, and only a commit whose Build run on main is green', () => {
    const guard = body('guard');
    expect(guard).toContain('refs/heads/main');
    expect(guard).toContain('actions/workflows/build.yml/runs');
    expect(guard).toContain('head_sha=$GITHUB_SHA');
    expect(guard).toContain('"$status" != "completed"');
    expect(guard).toContain('"$conclusion" != "success"');
  });

  it('never overlaps itself and never cancels an upload half way', () => {
    expect(deploy).toMatch(/^concurrency:\n {2}group: deploy-live\n {2}cancel-in-progress: false$/m);
  });

  it('runs the existing scripts: build:full, deploy.py, verify:deploy', () => {
    expect(body('build')).toContain('pnpm build:full');
    expect(body('deploy')).toMatch(/deploy-venv\/bin\/python" deploy\.py$/m);
    expect(body('deploy')).toContain('pnpm verify:deploy');
  });

  it('chains guard -> build -> deploy, the last one only for a real run', () => {
    expect(body('build')).toMatch(/^ {4}needs: guard$/m);
    expect(body('deploy')).toMatch(/^ {4}needs: build$/m);
    expect(body('deploy')).toMatch(/^ {4}if: inputs\.dry_run == false$/m);
  });

  it('uses the production environment, so the owner can require approval', () => {
    expect(body('deploy')).toMatch(/^ {4}environment: production$/m);
    expect(body('guard')).not.toContain('environment:');
    expect(body('build')).not.toContain('environment:');
  });

  it('reads the token only from secrets, only in the one step that runs deploy.py, and never echoes it', () => {
    // Comments may name the secret; what runs may not use it anywhere else.
    const code = deploy.replace(/^\s*#.*$/gm, '');
    expect(code.match(/secrets\./g)).toHaveLength(1);
    // Ten spaces: an `env:` entry of a step (a job-level one has six, the workflow's four).
    expect(code).toMatch(/^ {10}DEPLOY_TOKEN: \$\{\{ secrets\.DEPLOY_TOKEN \}\}$/m);
    expect(body('guard')).not.toContain('DEPLOY_TOKEN');
    expect(body('build')).not.toContain('DEPLOY_TOKEN');
    expect(code).not.toMatch(/echo[^\n]*\$\{?DEPLOY_TOKEN/);
    expect(code).not.toMatch(/set -x|--debug/);
    expect(workflow).not.toContain('DEPLOY_TOKEN');
  });

  it('fails unless verify:deploy reports exactly VERDICT: LIVE (not the render-skipped variant)', () => {
    const step = body('deploy').split('- name: Verify what is live')[1] ?? '';
    expect(step).toContain('set -o pipefail');
    expect(step).toContain("grep -qx 'VERDICT: LIVE'");
    expect(step).not.toContain('--skip-render');
  });
});
