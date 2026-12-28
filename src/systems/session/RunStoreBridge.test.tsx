import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRun, disposeRun, getBrowserRun, withRun } from '../../sim/core/runScope';
import { restartBrowserRun } from '../../sim/core/browserRestart';
import { runGameStore, useGameStore } from '../GameState';
import { followRun } from './RunStoreBridge';
import { useSessionStore } from './sessionStore';

const Segment = () => <p>{useGameStore((s) => s.currentSegmentIndex)}</p>;
const Both = () => <p>{`${useGameStore((s) => s.score)} ${useSessionStore((s) => s.renderScale)}`}</p>;

describe('RunStoreBridge — the page follows its run (#658 A)', () => {
  afterEach(() => {
    act(() => void restartBrowserRun());
  });

  it('a mounted subscriber binds to the new run when the run is replaced', () => {
    act(() => useGameStore.setState({ currentSegmentIndex: 7 }));
    render(<Segment />);
    expect(screen.getByText('7')).toBeInTheDocument();
    act(() => void restartBrowserRun());
    expect(screen.getByText('0')).toBeInTheDocument();
    act(() => useGameStore.setState({ currentSegmentIndex: 3 }));
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('a second run stepping, even while the session store notifies, never shows through', () => {
    act(() => useGameStore.setState({ score: 5 }));
    render(<Both />);
    const other = createRun('preview');
    act(() =>
      withRun(other, () => {
        useGameStore.setState({ score: 99 });
        useSessionStore.getState().setRenderScale(0.8);
      }),
    );
    expect(screen.getByText('5 0.8')).toBeInTheDocument();
    act(() => useSessionStore.getState().setRenderScale(1));
    disposeRun(other);
  });

  it('followRun leaves the old run and binds the new one, once each', () => {
    const bound: number[] = [];
    const heard = vi.fn();
    const stop = followRun((run) => {
      bound.push(run.id);
      return runGameStore(run).hook.subscribe(heard);
    });
    const first = getBrowserRun().id;
    const next = restartBrowserRun().id;
    expect(bound).toEqual([first, next]);
    useGameStore.setState({ score: 1 });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    useGameStore.setState({ score: 2 });
    restartBrowserRun();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(bound).toHaveLength(2);
  });
});
