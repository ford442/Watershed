import { describe, expect, it } from 'vitest';
// @ts-expect-error — a plain .mjs build script, no declarations.
import { BOARD_JOB, boardToken, mainVerdict, parseTitle, renderTable, spliceBoard } from './board.mjs';

describe('board.mjs (#574 C)', () => {
  it('prefers environment credentials without invoking gh', () => {
    const exec = () => { throw new Error('must not run'); };
    expect(boardToken({ GH_TOKEN: 'test-env' }, exec)).toBe('test-env');
    expect(boardToken({ GITHUB_TOKEN: 'test-github' }, exec)).toBe('test-github');
  });

  it('falls back to local gh authentication and refuses missing credentials', () => {
    expect(boardToken({}, (command: string, args: string[]) => {
      expect(command).toBe('gh');
      expect(args).toEqual(['auth', 'token']);
      return 'test-local\n';
    })).toBe('test-local');
    expect(() => boardToken({}, () => { throw new Error('not installed'); })).toThrow(/--offline/);
    expect(() => boardToken({}, () => '\n')).toThrow(/--offline/);
  });

  it('strips the model tag and lifts the priority out of a title', () => {
    expect(parseTitle('[Opus 5.5 high] P1 Native: one ABI source')).toEqual({ priority: 'P1', title: 'Native: one ABI source' });
    expect(parseTitle('[Claude Sonnet 5 high] #555 B.1 — TSL parity')).toEqual({ priority: '—', title: '#555 B.1 — TSL parity' });
  });

  it('sorts by priority then number and escapes pipes', () => {
    const table = renderTable([
      { number: 9, title: 'P2 Late', labels: [] },
      { number: 7, title: 'P1 a | b', labels: [{ name: 'epic' }, { name: 'api' }] },
      { number: 3, title: 'P1 Early', labels: [] },
    ]);
    const rows = table.split('\n').filter((l: string) => l.startsWith('| #'));
    expect(rows).toEqual(['| #3 | P1 | Early |  |', '| #7 | P1 | a \\| b | api, epic |', '| #9 | P2 | Late |  |']);
  });

  it('replaces only the generated block, and refuses a board without one', () => {
    const board = 'head\n<!-- board:issues:start -->\nold\n<!-- board:issues:end -->\ntail\n';
    const next = spliceBoard(board, renderTable([]));
    expect(next.startsWith('head\n<!-- board:issues:start -->')).toBe(true);
    expect(next).toContain('_No open issues._');
    expect(next.endsWith('<!-- board:issues:end -->\ntail\n')).toBe(true);
    expect(() => spliceBoard('no markers', renderTable([]))).toThrow(/board:issues:start/);
  });

  describe('main is green (#623 A.4)', () => {
    const run = (id: number, conclusion: string, jobs: [string, string][] = [], status = 'completed') => ({
      id, status, conclusion, head_sha: `sha${id}`, jobs: jobs.map(([name, c]) => ({ name, conclusion: c })),
    });

    it('is red when the newest decided run has a failed job, and names it', () => {
      const v = mainVerdict([run(2, 'failure', [['Typecheck', 'success'], ['Perf trace baseline', 'failure'], ['Visual smoke', 'skipped']])]);
      expect(v.green).toBe(false);
      expect(v.run.id).toBe(2);
      expect(v.failed).toEqual(['Perf trace baseline (failure)']);
    });

    it("does not count the board job's own result, so a stale board cannot keep main red", () => {
      const v = mainVerdict([run(3, 'failure', [['Typecheck', 'success'], [BOARD_JOB, 'failure']])]);
      expect(v).toMatchObject({ green: true, failed: [] });
    });

    it('skips cancelled and unfinished runs for the newest decided one', () => {
      const v = mainVerdict([
        run(9, 'cancelled', [['Typecheck', 'cancelled']]),
        run(8, 'success', [['Typecheck', 'success']]),
        run(7, 'failure', [['Typecheck', 'failure']]),
      ]);
      expect(v.run.id).toBe(8);
      expect(v.green).toBe(true);
      expect(mainVerdict([{ ...run(5, ''), status: 'in_progress' }]).run).toBeNull();
    });

    it('passes with no decided run (a new repository)', () => {
      expect(mainVerdict([])).toEqual({ green: true, run: null, failed: [] });
    });
  });
});
