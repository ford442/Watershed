/**
 * Photo mode's panel (E.1): the sliders write the look the post pass reads, the sky is scrubbed
 * and put back, capture asks the stage once, Escape / DONE leave, and the move buttons feed the
 * camera input. Role / name selectors only.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PhotoPanel from './PhotoPanel';
import { clearPhotoInput, photoInput, usePhotoStore } from '../systems/photo/photoState';
import { photoLook } from '../systems/photo/photoLook';
import { getSkyClock, resetSkyClock } from '../systems/sky/skyClock';

beforeEach(() => resetSkyClock(9));
afterEach(() => clearPhotoInput());

describe('PhotoPanel', () => {
  it('opens photo mode, edits the look, and closes it all on unmount', () => {
    const { unmount } = render(<PhotoPanel onClose={() => {}} />);
    expect(usePhotoStore.getState().open).toBe(true);
    fireEvent.change(screen.getByLabelText(/Field of view/), { target: { value: '95' } });
    expect(usePhotoStore.getState().fov).toBe(95);
    fireEvent.change(screen.getByLabelText(/Exposure/), { target: { value: '1.5' } });
    expect(photoLook.exposureEv).toBe(1.5);
    fireEvent.click(screen.getByRole('button', { name: 'DEPTH OF FIELD: OFF' }));
    expect(photoLook.dofOn).toBe(true);
    fireEvent.change(screen.getByLabelText(/Focus distance/), { target: { value: '30' } });
    expect(photoLook.dofFocusM).toBe(30);
    unmount();
    expect(usePhotoStore.getState().open).toBe(false);
    expect(photoLook.exposureEv).toBe(0);
    expect(photoLook.dofOn).toBe(false);
  });

  it('scrubs the sky and restores the run’s own on leaving', () => {
    const before = getSkyClock().hour;
    const { unmount } = render(<PhotoPanel onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/Time of day/), { target: { value: '20' } });
    expect(getSkyClock().hour).toBeCloseTo(20, 3);
    unmount();
    expect(getSkyClock().hour).toBe(before);
  });

  it('asks for one capture at a time, ×1 and ×2', () => {
    render(<PhotoPanel onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save a PNG at twice the screen’s size' }));
    expect(usePhotoStore.getState().request?.scale).toBe(2);
    expect((screen.getByRole('button', { name: 'Save a PNG at the screen’s size' }) as HTMLButtonElement).disabled).toBe(true);
    act(() => usePhotoStore.getState().finishShot({ ok: true, name: 'a.png', width: 2000, height: 1000 }));
    expect(screen.getByRole('status').textContent).toContain('a.png');
    expect(usePhotoStore.getState().request).toBeNull();
  });

  it('Escape and DONE leave; H hides the panel and the button brings it back', () => {
    const onClose = vi.fn();
    render(<PhotoPanel onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Leave photo mode and go back to the pause menu' }));
    fireEvent.keyDown(window, { code: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { code: 'KeyH' });
    expect(screen.queryByRole('group', { name: 'Photo mode' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'SHOW PANEL' }));
    expect(screen.getByRole('group', { name: 'Photo mode' })).toBeTruthy();
  });

  it('the touch buttons hold a move axis while pressed', () => {
    render(<PhotoPanel onClose={() => {}} />);
    const forward = screen.getByRole('button', { name: 'Forward' });
    fireEvent.pointerDown(forward, { pointerId: 1 });
    expect(photoInput.forward).toBe(1);
    fireEvent.pointerUp(forward, { pointerId: 1 });
    expect(photoInput.forward).toBe(0);
  });

  it('a drag on the view accumulates look deltas and the wheel dollies', () => {
    render(<PhotoPanel onClose={() => {}} />);
    const surface = screen.getByRole('img', { name: /Camera view/ });
    // jsdom has no PointerEvent: a MouseEvent of that name carries the coordinates.
    const at = (type: string, clientX: number, clientY: number) =>
      fireEvent(surface, new MouseEvent(type, { bubbles: true, clientX, clientY }));
    at('pointerdown', 10, 10);
    at('pointermove', 40, 25);
    expect(photoInput.dragDx).toBe(30);
    expect(photoInput.dragDy).toBe(15);
    fireEvent.wheel(surface, { deltaY: -100 });
    expect(photoInput.dolly).toBeGreaterThan(0);
  });
});
