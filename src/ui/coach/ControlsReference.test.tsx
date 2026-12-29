/** The controls page reads the same table as the prompts: every row, and a rebind shows. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../../systems/settings/useSettingsStore';
import { ControlsReference, REFERENCE_CONTROLS } from './ControlsReference';

afterEach(() => {
  cleanup();
  useSettingsStore.getState().resetToDefaults();
});

describe('ControlsReference', () => {
  it('lists each control for all three devices, with the current bindings', () => {
    render(<ControlsReference onBack={() => {}} />);
    const rows = document.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(REFERENCE_CONTROLS.length);
    const jump = () => document.querySelector('tr[data-control="jump"] td[data-device="keyboard"]')!.textContent;
    expect(jump()).toBe('Space');
    act(() => useSettingsStore.getState().bindAction('jump', { kind: 'key', code: 'KeyJ' }));
    expect(jump()).toBe('J');
  });

  it('goes back on the button and on Escape', () => {
    const back = vi.fn();
    render(<ControlsReference onBack={back} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.keyDown(window, { code: 'Escape' });
    expect(back).toHaveBeenCalledTimes(2);
  });
});
