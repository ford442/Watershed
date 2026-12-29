/** BAIL shows while a lesson asks for it; a raft gets JUMP while there is something to climb. */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameStore } from '../systems/GameState';
import { writableLessonView } from '../systems/lessons/lessonRun';
import { vehicleModeRun } from '../vehicles/vehicleModeRun';
import { TouchControls } from './TouchControls';

const frame = () => act(() => vi.advanceTimersByTimeAsync(20));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.assign(writableLessonView(), { lesson: null, bailed: false });
  vehicleModeRun().machine.mode = 'raft';
  useGameStore.getState().setVehicleType('runner');
});

const button = (id: string) => document.querySelector(`[data-touch="${id}"]`);

describe('TouchControls', () => {
  it('offers BAIL only on a lesson that asks for it, until the player is out', async () => {
    render(<TouchControls />);
    await frame();
    expect(button('dodge')).toBeNull();
    Object.assign(writableLessonView(), {
      lesson: { id: 'wipeout', segment: 4, prompt: 'wipeout', controls: ['bail'], complete: { recover: 1 } },
    });
    await frame();
    expect(screen.getByRole('button', { name: 'Bail out' })).toBe(button('dodge'));
    Object.assign(writableLessonView(), { bailed: true });
    await frame();
    expect(button('dodge')).toBeNull();
  });

  it('gives a raft JUMP while its paddler is in the water', async () => {
    useGameStore.getState().setVehicleType('raft');
    render(<TouchControls />);
    await frame();
    expect(button('paddleL')).not.toBeNull();
    expect(button('jump')).toBeNull();
    vehicleModeRun().machine.mode = 'swimming';
    await frame();
    expect(button('jump')).not.toBeNull();
  });
});
