/**
 * The prompt channel: the lesson that is up with the key for the device in hand,
 * and a tip that stops after its third showing.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInputStore } from '../../input/InputHub';
import { resetCoachMemory } from '../../systems/coach/coachStore';
import { gameEvents } from '../../systems/events/GameEvents';
import { writableLessonView } from '../../systems/lessons/lessonRun';
import { useSettingsStore } from '../../systems/settings/useSettingsStore';
import CoachHud from './CoachHud';
import { TIP_LIMIT, TIP_SHOW_MS } from './coachTips';

const frame = () => act(() => vi.advanceTimersByTimeAsync(20));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.assign(writableLessonView(), { lesson: null, index: 0, total: 0, progress: 0 });
  useInputStore.setState({ activeSourceId: 'none' });
  useSettingsStore.getState().resetToDefaults();
  resetCoachMemory();
});

describe('CoachHud', () => {
  it('names the binding of the device in hand, and follows a rebind', async () => {
    Object.assign(writableLessonView(), {
      lesson: { id: 'jump', segment: 1, prompt: 'jump', controls: ['jump'], complete: { hurdle: 0 } },
      index: 1,
      total: 5,
    });
    render(<CoachHud />);
    await frame();
    const prompt = screen.getByTestId('coach-prompt');
    expect(prompt.textContent).toContain('Jump the fallen log');
    expect(prompt.textContent).toContain('Lesson 2 of 5');
    expect(prompt.querySelector('kbd')?.textContent).toBe('Space');

    act(() => useInputStore.setState({ activeSourceId: 'gamepad' }));
    expect(prompt.querySelector('kbd')?.textContent).toBe('A');
    act(() => useInputStore.setState({ activeSourceId: 'touch' }));
    expect(prompt.querySelector('kbd')?.textContent).toBe('JUMP button');

    act(() => {
      useInputStore.setState({ activeSourceId: 'keyboard-mouse' });
      useSettingsStore.getState().bindAction('jump', { kind: 'key', code: 'KeyJ' });
    });
    expect(prompt.querySelector('kbd')?.textContent).toBe('J');
  });

  it('puts a lesson up when the run says so, with no frame drawn', async () => {
    render(<CoachHud />);
    Object.assign(writableLessonView(), {
      lesson: { id: 'jump', segment: 1, prompt: 'jump', controls: ['jump'], complete: { hurdle: 0 } },
      index: 1,
      total: 5,
    });
    act(() => gameEvents.emit('lesson-view', undefined));
    expect(screen.getByTestId('coach-prompt').dataset['lesson']).toBe('jump');
  });

  it(`shows a tip ${TIP_LIMIT} times, then stays quiet`, async () => {
    render(<CoachHud />);
    const prompt = screen.getByTestId('coach-prompt');
    for (let i = 0; i < TIP_LIMIT + 2; i += 1) {
      act(() => gameEvents.emit('portage-offer', { segmentIndex: 3, seconds: 20 }));
      expect(prompt.textContent?.includes('A portage is offered')).toBe(i < TIP_LIMIT);
      await act(() => vi.advanceTimersByTimeAsync(TIP_SHOW_MS + 50));
    }
  });
});
