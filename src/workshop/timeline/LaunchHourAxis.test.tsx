import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { MAP_REGISTRY } from '../../maps/registry';
import { workshopStore } from '../workshopStore';
import { LaunchHourAxis, launchHourRows } from './LaunchHourAxis';

const level: LevelData = {
  ...MAP_REGISTRY.meander.levelData,
  hydroEvents: [{ id: 'pulse', segmentIndex: 3, kind: 'inflowPulse', radius: 8, strength: 1, hours: [14] }],
  hazards: [
    { id: 'dam', segmentIndex: 8, kind: 'damRelease', hydroEventId: 'pulse', trigger: { type: 'delay', seconds: 1 } },
    { id: 'jam', segmentIndex: 2, kind: 'logJam', trigger: { type: 'delay', seconds: 1 } },
  ],
};

const liveHours = (name: string) =>
  launchHourRows(level)
    .find((r) => r.id === name)!
    .live.flatMap((live, hour) => (live ? [hour] : []));

describe('LaunchHourAxis', () => {
  it('fills the hours each thing is live: its own, its event\'s, or all of them', () => {
    expect(liveHours('water:pulse')).toEqual([14]);
    expect(liveHours('hazard:dam')).toEqual([14]);
    expect(liveHours('hazard:jam')).toHaveLength(24);
  });

  it('lists them down the river and takes a row\'s click to its segment', () => {
    const select = vi.spyOn(workshopStore.getState(), 'selectSegment');
    render(<LaunchHourAxis level={level} />);
    const rows = screen.getAllByRole('button', { hidden: true }).map((b) => b.textContent);
    expect(rows.map((r) => r!.split(' · ')[1])).toEqual(['Log jam', 'Inflow pulse', 'Dam release']);
    fireEvent.click(screen.getByRole('button', { name: /Dam release/, hidden: true }));
    expect(select).toHaveBeenCalledWith(8);
  });
});
