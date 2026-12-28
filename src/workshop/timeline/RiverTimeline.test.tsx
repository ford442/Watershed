/**
 * The Workshop timeline (#611 B): select, reorder by keyboard and by drag,
 * add / duplicate / delete — each one undo step — and the Verify marks.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RiverTimeline, type TimelineVerify } from './RiverTimeline';
import { resetWorkshopForTests, useWorkshop, workshopStore } from '../workshopStore';
import { createBlankRiver } from '../workshopTemplates';

function Harness({ verify = null }: { verify?: TimelineVerify | null }) {
  const level = useWorkshop((s) => s.level);
  const selected = useWorkshop((s) => s.selectedSegmentIndex);
  return level ? <RiverTimeline level={level} selectedIndex={selected} verify={verify} /> : null;
}

const names = () => workshopStore.getState().level?.segments.map((s) => s.name);
const header = (n: number) => screen.getByRole('button', { name: new RegExp(`^Segment ${n} of`) });

// jsdom has no PointerEvent: without one, fireEvent.pointer* drops clientX and pointerId.
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventShim extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventShim;
}

beforeEach(() => {
  resetWorkshopForTests();
  workshopStore.getState().loadLevel(createBlankRiver());
  workshopStore.temporal.getState().clear();
});
afterEach(() => resetWorkshopForTests());

describe('RiverTimeline', () => {
  it('shows one column per segment across the tracks, and selects by header', () => {
    render(<Harness />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(6);
    for (const track of ['Biome', 'Hazards', 'Water & weather', 'Gameplay']) {
      expect(within(table).getByRole('rowheader', { name: track })).toBeTruthy();
    }
    expect(header(5).getAttribute('aria-label')).toContain('finish');
    fireEvent.click(header(3));
    expect(workshopStore.getState().selectedSegmentIndex).toBe(2);
    expect(header(3).getAttribute('aria-pressed')).toBe('true');
  });

  it('reorders from the keyboard: arrows move the selection, Alt+arrows move the segment (one undo step)', () => {
    render(<Harness />);
    fireEvent.keyDown(header(1), { key: 'ArrowRight' });
    expect(workshopStore.getState().selectedSegmentIndex).toBe(1);
    fireEvent.keyDown(header(2), { key: 'ArrowRight', altKey: true });
    expect(names()).toEqual(['Segment 1', 'Segment 3', 'Segment 2', 'Segment 4', 'Segment 5']);
    expect(workshopStore.getState().selectedSegmentIndex).toBe(2);
    expect(screen.getByRole('status').textContent).toBe('Moved segment 2 to position 3.');
    act(() => workshopStore.getState().undo());
    expect(names()).toEqual(['Segment 1', 'Segment 2', 'Segment 3', 'Segment 4', 'Segment 5']);
  });

  it('reorders by dragging a header past the others', () => {
    render(<Harness />);
    const columns = screen.getAllByRole('columnheader').slice(1);
    columns.forEach((th, i) => {
      th.getBoundingClientRect = () => ({ left: i * 100, width: 100, right: i * 100 + 100, top: 0, bottom: 20, height: 20, x: i * 100, y: 0, toJSON: () => ({}) });
    });
    const first = header(1);
    fireEvent.pointerDown(first, { button: 0, pointerId: 1, clientX: 50 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 260 });
    expect(columns[2]?.className).toContain('is-drop-target');
    fireEvent.pointerUp(first, { pointerId: 1, clientX: 260 });
    fireEvent.click(first);
    expect(names()).toEqual(['Segment 2', 'Segment 3', 'Segment 1', 'Segment 4', 'Segment 5']);
    expect(workshopStore.getState().selectedSegmentIndex).toBe(2);
  });

  it('adds, duplicates and deletes from the toolbar, keeping the finish last', () => {
    render(<Harness />);
    fireEvent.click(header(5));
    fireEvent.click(screen.getByRole('button', { name: '+ Add after' }));
    expect(workshopStore.getState().level?.segments).toHaveLength(6);
    expect(workshopStore.getState().level?.segments[5]?.journeyComplete).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(workshopStore.getState().level?.segments).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(workshopStore.getState().level?.segments).toHaveLength(5);
    expect(workshopStore.temporal.getState().pastStates).toHaveLength(4);
  });

  it('marks where the verify run fell and finished', () => {
    const verify: TimelineVerify = {
      stale: false,
      result: {
        finished: true,
        stop: 'finished',
        timeSec: 80,
        finishSegment: 4,
        furthestSegment: 4,
        deaths: [{ segmentIndex: 2, cause: 'drown', tSec: 30 }],
        deathsBySegment: { '2': 1 },
        trace: { legs: [], deaths: [], end: [0, 0, 0, 0] },
        hazards: { activated: 0, hits: 0, survived: 0 },
        steps: 4800,
        wallMs: 900,
      },
    };
    render(<Harness verify={verify} />);
    const row = screen.getByRole('rowheader', { name: 'Verify' }).closest('tr') as HTMLElement;
    expect(within(row).getByText('☠ 1 fall')).toBeTruthy();
    expect(within(row).getByText('⚑ Finished')).toBeTruthy();
  });
});
