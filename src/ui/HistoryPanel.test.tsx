/**
 * The History screen (#578 C.2): the aggregates read off the store, in words as well as shapes,
 * a map picker, and Back. Role / name selectors only.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryPanel } from './HistoryPanel';
import { resetStoreForTests } from '../systems/persistence/store';
import { recordHistoryEntry, resetHistoryStoreForTests } from '../systems/history/historyStore';
import type { HistoryEntry } from '../systems/history/runHistory';

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  at: 1, outcome: 'finish', vehicle: 'runner', timeMs: 90_000, launchHour: 6, assists: 0,
  splits: [[0, 10_000], [1, 30_000], [2, 90_000]], deaths: [], hazardHits: 0, hazardsSurvived: 0, ...over,
});

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetHistoryStoreForTests();
});

describe('HistoryPanel', () => {
  it('says what is missing when there is no history', () => {
    render(<HistoryPanel onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'History' })).toBeTruthy();
    expect(screen.getByText('Finish a run, or fall in one, and it will show up here.')).toBeTruthy();
  });

  it('charts the trend, names the deadliest segment and tabulates the best per hour', () => {
    recordHistoryEntry('meander', entry({ at: 1, timeMs: 100_000, launchHour: 6 }));
    recordHistoryEntry('meander', entry({ at: 2, timeMs: 88_000, launchHour: 6, deaths: [[2, 2]] }));
    recordHistoryEntry('meander', entry({ at: 3, outcome: 'dnf', timeMs: 0, splits: [], deaths: [[2, 1], [1, 1]] }));
    recordHistoryEntry('meander', entry({ at: 4, timeMs: 70_000, launchHour: 14, assists: 1 }));
    render(<HistoryPanel onClose={() => {}} />);

    expect(screen.getByText(/4 runs kept/)).toBeTruthy();
    expect(screen.getByText(/3 finishes/)).toBeTruthy();
    expect(screen.getByText(/4 wipeouts/)).toBeTruthy();

    // The trend: a chart with a text alternative, and the same facts in words.
    const chart = screen.getByRole('img', { name: /3 finishes, from 1:40.00 to 1:10.00, 1:10.00 best/ });
    expect(chart.querySelectorAll('circle')).toHaveLength(3);
    expect(chart.querySelectorAll('circle.is-assisted')).toHaveLength(1);
    expect(screen.getByText('Best 1:10.00')).toBeTruthy();
    expect(screen.getByText(/Solid dots: no assists/)).toBeTruthy();

    // Deaths: every segment is a labelled item with its count; the worst is said in words.
    const strip = screen.getByRole('list', { name: 'Wipeouts by segment, upstream to downstream' });
    expect(within(strip).getAllByRole('listitem')).toHaveLength(3);
    expect(within(strip).getByRole('listitem', { name: 'Segment 2: 3 wipeouts' })).toBeTruthy();
    expect(screen.getByText('Deadliest: segment 2, 3 wipeouts')).toBeTruthy();

    // Best per launch hour counts only unassisted finishes (the 14:00 run had an assist).
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(2); // header + the 06:00 row
    expect(within(rows[1]!).getByText('1:28.00')).toBeTruthy();
    expect(within(rows[1]!).getByText('Segment 0 · 0:10.00')).toBeTruthy();
  });

  it('switches maps and puts the one played last first', () => {
    recordHistoryEntry('glacial', entry({ at: 1 }));
    recordHistoryEntry('meander', entry({ at: 2, deaths: [[1, 1]] }));
    render(<HistoryPanel onClose={() => {}} />);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/Meander/i), expect.stringMatching(/Glacial/i)]));
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true');
    expect(radios[0]!.textContent).toMatch(/Meander/i);
    fireEvent.click(radios[1]!);
    expect(screen.getByText('No wipeouts recorded on this map.')).toBeTruthy();
  });

  it('a map with no finish says so instead of drawing an empty chart', () => {
    recordHistoryEntry('meander', entry({ outcome: 'dnf', timeMs: 0, splits: [], deaths: [[3, 1]] }));
    render(<HistoryPanel onClose={() => {}} />);
    expect(screen.getByText('No finished run on this map yet.')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('Finish this map without assists to fill this in.')).toBeTruthy();
  });

  it('updates when a run lands while it is open, and Back closes it', () => {
    const onClose = vi.fn();
    render(<HistoryPanel onClose={onClose} />);
    act(() => {
      recordHistoryEntry('meander', entry());
    });
    expect(screen.getByText(/1 run kept/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onClose).toHaveBeenCalled();
  });
});
