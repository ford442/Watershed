/**
 * The Journey screen (#611 A): the balance, buy / equip against the ledger, the
 * cosmetics runtime the raft and sky read, and Back. Role / name selectors only.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JourneyPanel } from './JourneyPanel';
import { resetStoreForTests } from '../systems/persistence/store';
import { resetPersistenceForTests } from '../systems/persistence/PersistenceSystem';
import { getLedger, resetJourneyStoreForTests } from '../systems/journey/journeyStore';
import { awardRun } from '../systems/journey/awardRun';
import { getEquippedCosmetic, resetCosmeticsForTests } from '../systems/journey/cosmeticsRuntime';
import { freshRun } from '../sim/core/runScope';

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  resetJourneyStoreForTests();
  resetCosmeticsForTests();
  freshRun();
});

const bank = () =>
  act(() => {
    awardRun({
      map: 'meander',
      seq: 1,
      splits: Array.from({ length: 20 }, (_, i) => ({ segmentIndex: i, tSec: i * 4 })),
      previousSplits: null,
      hazardsSurvived: 2,
      assistBits: 0,
      dailyKey: '2026-12-10',
    });
  });

describe('JourneyPanel', () => {
  it('starts empty: nothing to buy yet, the free items already equipped', () => {
    render(<JourneyPanel onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Journey' })).toBeTruthy();
    expect(screen.getByText('0 River Stones')).toBeTruthy();
    const birch = screen.getByRole('button', { name: 'Unlock Birch hull for 10 stones' }) as HTMLButtonElement;
    expect(birch.disabled).toBe(true);
    expect(screen.getByText('Finish a map to earn your first stones.')).toBeTruthy();
  });

  it('a run’s stones buy and equip a hull, which the raft then reads', () => {
    bank();
    render(<JourneyPanel onClose={() => {}} />);
    const balance = getLedger().balance;
    expect(balance).toBeGreaterThanOrEqual(10);
    expect(screen.getByText(`${balance} River Stones`)).toBeTruthy();
    expect(screen.getAllByRole('listitem').some((li) => li.textContent?.includes('Meander'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Unlock Birch hull for 10 stones' }));
    expect(screen.getByRole('status').textContent).toBe('Unlocked Birch hull.');
    expect(getLedger().balance).toBe(balance - 10);
    expect(getEquippedCosmetic('raftSkin')).toBe('raftSkin.birch');

    // Back to the classic hull, then the birch is one Equip away.
    fireEvent.click(screen.getByRole('button', { name: 'Equip Classic hull' }));
    expect(getEquippedCosmetic('raftSkin')).toBe('raftSkin.classic');
    expect(screen.getByRole('button', { name: 'Equip Birch hull' })).toBeTruthy();
  });

  it('Back closes it', () => {
    const onClose = vi.fn();
    render(<JourneyPanel onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
